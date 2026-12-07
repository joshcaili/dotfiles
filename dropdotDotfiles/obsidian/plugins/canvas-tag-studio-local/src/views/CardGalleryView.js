const import_obsidian = require("obsidian");
const { normalizeGallerySettings } = require("../plugin/saved-preview-gallery-commands.js");
const { mountCodeMirrorSearchInput } = require("../ui/search/CodeMirrorSearchInput.js");
const { Vim, getCM } = require("@replit/codemirror-vim");
const {
    normalizeGalleryPath,
    resolveGalleryFolder,
    isPathInGalleryFolder
} = require("../gallery/gallery-path.js");
const {
    getGalleryMediaKind,
    isGalleryMediaFile: isTagStudioGalleryMediaFile,
    shouldRenderCanvasMediaFileNode
} = require("../gallery/gallery-media.js");
const {
    galleryCardKey,
    isGalleryMultiSelectEvent,
    toggleGallerySelection,
    replaceGallerySelection,
    toggleGallerySelections,
    getSelectedGalleryTargets,
    remapVaultFileGalleryState
} = require("../gallery/gallery-selection.js");
const { isHouseGalleryTarget } = require("../gallery/gallery-sidebar-routing.js");
const { getGalleryGroupContents } = require("../gallery/gallery-group-contents.js");
const import_tagstudio_panel_view = require("./CanvasAndGallerySidebarPanelView.js");
const {
    parseQueryLanguage,
    evaluateEntryQueryAsync,
    isRawCypherQuery,
    isLegacyGallerySearchQuery
} = require("../domain/services/query-language.js");
const { connectedEntryToGalleryHit, projectGallerySearchHits } = require("../domain/services/full-graph-entry-search.js");
const { isGallerySearchMatch, splitGallerySearchPolarity } = require("../domain/services/gallery/gallery-search-result-filter.js");
const { parseGalleryNodeSearch } = require("../domain/services/gallery/gallery-node-search.js");
const { graphPathDestinationCandidates, canonicalGraphPathCandidateId } = require("../plugin/graph-path-destination-candidates.ts");
const { promptForGraphPathDestination } = require("../modals/graph-path-picker.ts");
const { exactSubtreeQuery, gallerySearchTermInsertion } = require("../ui/search/gallery-search-insertion.js");
const { gallerySearchCompletionCatalog } = require("../ui/search/gallery-search-completions.js");
const {
    resolveGroupLabelHoverArea,
    normalizeCanvasGroupLabel,
    bindGalleryGroupLabelHover
} = require("../gallery/gallery-group-labels.js");

const TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE = "tagstudio-preview-gallery-view";
const TAGSTUDIO_VAULT_FILE_SENTINEL = "__tagstudio_vault_file__";
const TAGSTUDIO_UNIVERSAL_PANEL_VIEW_TYPE = "tagstudio-universal-sidebar";
const TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE = "tagstudio-house-sidebar";

class CardGalleryView extends import_obsidian.ItemView {
    constructor(leaf, plugin) {
        super(leaf);
        this.plugin = plugin;
        this.selectedGalleryCardKeys = new Set();
        this.galleryCardDescriptors = new Map();
        this.renderedGalleryCards = new Map();
        this.galleryCardLayouts = new Map();
        this._galleryResizeFrame = null;
        this.latestSelectedGalleryCardKey = null;
        this._galleryGridCleanup = null;
        this._galleryGridEl = null;
        this._gallerySelectionOverlayEl = null;
        this._galleryMarquee = null;
        this._suppressedGalleryClickKey = null;
        this._galleryKeyboardHandlerInstalled = false;
        this._reactViewHost = null;
        this._searchFocusTimers = [];
        this._searchRequestId = 0;
        this.activeSearchHitMode = "include";
        this.activeNodeSearchClauses = [];
        this._mountSearchEditor = (editorWrapper) => this.mountSearchEditor(editorWrapper);
        this._mountGallery = (gridContainer) => this.mountGallery(gridContainer);
        this._commitZoom = (setting, value) => this.commitZoom(setting, value);
        this._submitSearchFromUi = () => {
            if (this.searchEditorView) void this.submitQuery(this.searchEditorView);
        };
        this._focusSearchSoon = () => {
            const timer = window.setTimeout(() => this.focusSearch(), 10);
            this._searchFocusTimers.push(timer);
        };
    }

    getViewType() { return TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE; }
    get galleryState() {
        return (this.savedGalleryId && this.plugin.savedPreviewGalleries?.find(row => row.id === this.savedGalleryId))
            || this.unsavedGalleryState || null;
    }

    get gallerySettings() { return this.galleryState?.settings || this.plugin; }

    getGallerySearchQuery() { return this.galleryState ? this.galleryState.searchQuery : this.plugin.galleryLastSearchQuery || ""; }

    setGallerySearchQuery(value) {
        if (this.galleryState) this.galleryState.searchQuery = value;
        else this.plugin.galleryLastSearchQuery = value;
    }

    async flushGallerySearchSave() {
        if (this._saveSearchTimer == null) return;
        globalThis.clearTimeout(this._saveSearchTimer);
        this._saveSearchTimer = null;
        await this.plugin.saveSettings();
    }

    getState() {
        if (this.savedGalleryId) return { savedGalleryId: this.savedGalleryId };
        if (this.unsavedGalleryState) return { unsavedGalleryState: this.unsavedGalleryState };
        return {};
    }

    async setState(state = {}, result) {
        await this.flushGallerySearchSave();
        const mounted = !!this._reactViewHost;
        if (mounted) {
            this._reactViewHost.unmount();
            this._reactViewHost = null;
        }
        this._searchRequestId++;
        this.activeSearchHits = null;
        this.activeSearchHitMode = "include";
        this.activeNodeSearchClauses = [];
        const definition = this.plugin.savedPreviewGalleries?.find(row => row.id === state.savedGalleryId);
        this.savedGalleryId = definition?.id || null;
        this.unsavedGalleryState = !definition && state.unsavedGalleryState ? {
            name: String(state.unsavedGalleryState.name || "Unsaved gallery"),
            searchQuery: typeof state.unsavedGalleryState.searchQuery === "string" ? state.unsavedGalleryState.searchQuery : "",
            settings: normalizeGallerySettings(state.unsavedGalleryState.settings)
        } : null;
        if (mounted) await this.onOpen();
        await super.setState(state, result);
        this.leaf.updateHeader?.();
    }

    detachSavedGallery() {
        const state = this.galleryState;
        if (!state) return;
        this.unsavedGalleryState = { name: state.name, searchQuery: state.searchQuery, settings: { ...state.settings } };
        this.savedGalleryId = null;
        this.leaf.updateHeader?.();
        this.app.workspace.requestSaveLayout?.();
    }

    getDisplayText() { return this.galleryState ? `${this.galleryState.name}${this.unsavedGalleryState ? " (unsaved)" : ""}` : "Canvas & Media Previews"; }
    getIcon() { return "bounding-box"; }

    createGalleryCardDescriptor(canvasPath, nodeId) {
        if (!canvasPath || nodeId == null) return null;
        const target = { canvasPath: String(canvasPath), nodeId: String(nodeId) };
        return { key: galleryCardKey(target.canvasPath, target.nodeId), target };
    }

    rememberGalleryCardDescriptor(catalog, canvasPath, nodeId) {
        const descriptor = this.createGalleryCardDescriptor(canvasPath, nodeId);
        if (!descriptor) return null;
        if (catalog) catalog.set(descriptor.key, descriptor);
        // A render may await between canvases. Keep newly-discovered cards usable
        // before the complete catalog is committed at the end of the render.
        this.galleryCardDescriptors.set(descriptor.key, descriptor);
        return descriptor;
    }

    remapVaultFileTarget(oldPath, newPath, vaultFileSentinel) {
        const addedAt = this.plugin.galleryCardAddedAt;
        const oldAddedKey = galleryCardKey(vaultFileSentinel, oldPath);
        if (addedAt && Object.hasOwn(addedAt, oldAddedKey)) {
            addedAt[galleryCardKey(vaultFileSentinel, newPath)] = addedAt[oldAddedKey];
            delete addedAt[oldAddedKey];
        }
        const remapped = remapVaultFileGalleryState(
            this.galleryCardDescriptors,
            this.selectedGalleryCardKeys,
            vaultFileSentinel,
            oldPath,
            newPath
        );
        if (!remapped.changed) return false;
        const { oldKey, newKey, descriptor } = remapped;
        this.selectedGalleryCardKeys = remapped.selectedKeys;
        if (this.latestSelectedGalleryCardKey === oldKey) this.latestSelectedGalleryCardKey = newKey;
        if (this._suppressedGalleryClickKey === oldKey) this._suppressedGalleryClickKey = newKey;

        const card = this.renderedGalleryCards.get(oldKey);
        if (card) {
            this.renderedGalleryCards.delete(oldKey);
            this.renderedGalleryCards.set(newKey, card);
            card.dataset.galleryCardKey = newKey;
        }
        if (this.focusedSelectedCard && this.focusedSelectedCard.key === oldKey) {
            this.focusedSelectedCard = descriptor;
        }
        if (this.plugin.focusedGalleryCard && this.plugin.focusedGalleryCard.gallery === this
            && this.plugin.focusedGalleryCard.key === oldKey) {
            this.plugin.setFocusedGalleryCard(this, descriptor);
        }
        this.updateRenderedGallerySelection();
        return true;
    }

    commitGalleryCardCatalog(catalog) {
        this.galleryCardDescriptors = new Map(catalog || []);
        const permitted = new Set(this.galleryCardDescriptors.keys());
        this.selectedGalleryCardKeys = new Set(
            Array.from(this.selectedGalleryCardKeys).filter((key) => permitted.has(key))
        );
        this.repairLatestSelectedGalleryCard();
        this.updateRenderedGallerySelection();
        if (this.plugin.focusedGalleryCard && this.plugin.focusedGalleryCard.gallery === this
            && !this.galleryCardDescriptors.has(this.plugin.focusedGalleryCard.key)) {
            this.plugin.clearFocusedGalleryCard(this);
        }
        if (!this.selectedGalleryCardKeys.size && this.plugin.gallerySelectionOwner === this) {
            this.plugin.gallerySelectionOwner = null;
        }
    }

    repairLatestSelectedGalleryCard() {
        if (this.latestSelectedGalleryCardKey && this.selectedGalleryCardKeys.has(this.latestSelectedGalleryCardKey)
            && this.galleryCardDescriptors.has(this.latestSelectedGalleryCardKey)) {
            return;
        }
        let latest = null;
        for (const [key] of this.galleryCardDescriptors) {
            if (this.selectedGalleryCardKeys.has(key)) latest = key;
        }
        this.latestSelectedGalleryCardKey = latest;
    }

    getLatestSelectedGalleryCard() {
        this.repairLatestSelectedGalleryCard();
        return this.latestSelectedGalleryCardKey
            ? this.galleryCardDescriptors.get(this.latestSelectedGalleryCardKey) || null
            : null;
    }

    getSelectedTagTargets() {
        return getSelectedGalleryTargets(this.selectedGalleryCardKeys, this.galleryCardDescriptors);
    }

    updateRenderedGallerySelection() {
        for (const [key, card] of this.renderedGalleryCards) {
            if (!card || !card.isConnected) continue;
            const isSelected = this.selectedGalleryCardKeys.has(key);
            card.classList.toggle("is-gallery-selected", isSelected);
            card.setAttribute("aria-selected", isSelected ? "true" : "false");
        }
    }

    setGallerySelection(nextKeys, options = {}) {
        this.selectedGalleryCardKeys = new Set(nextKeys || []);
        if (options.latestKey && this.selectedGalleryCardKeys.has(options.latestKey)) {
            this.latestSelectedGalleryCardKey = options.latestKey;
        }
        this.repairLatestSelectedGalleryCard();
        this.updateRenderedGallerySelection();
        if (this.selectedGalleryCardKeys.size) {
            this.plugin.gallerySelectionOwner = this;
            // Card commands must leave the search editor/sidebar graph keyboard
            // context when the user selects a card.
            if (this.gridContainer) {
                this.gridContainer.tabIndex = -1;
                this.gridContainer.focus?.({ preventScroll: true });
            }
            if (options.syncSidebar !== false) {
                void this.syncGallerySelectionSidebar();
            }
        } else if (this.plugin.gallerySelectionOwner === this) {
            this.plugin.gallerySelectionOwner = null;
        }
    }

    toggleGalleryCardSelection(descriptor) {
        if (!descriptor) return;
        const next = toggleGallerySelection(this.selectedGalleryCardKeys, descriptor.key);
        // The card the user just toggled is always the sidebar focus, even
        // when this action removes it from the selection.
        this.setGallerySelection(next, {
            latestKey: next.has(descriptor.key) ? descriptor.key : null,
            syncSidebar: false
        });
        void this.syncGallerySelectionSidebar(descriptor);
    }

    replaceGalleryCardSelection(descriptor) {
        if (!descriptor) return;
        this.setGallerySelection(replaceGallerySelection(descriptor.key), { latestKey: descriptor.key });
    }

    clearGallerySelection() {
        this.latestSelectedGalleryCardKey = null;
        this.focusedSelectedCard = null;
        this.setGallerySelection(new Set(), { syncSidebar: false });
    }

    selectAllGalleryCards() {
        const next = new Set(this.galleryCardDescriptors.keys());
        if (!next.size) return;
        const currentLatest = this.latestSelectedGalleryCardKey;
        this.setGallerySelection(next, { latestKey: next.has(currentLatest) ? currentLatest : null });
    }

    isMacOS() {
        if (import_obsidian.Platform && typeof import_obsidian.Platform.isMacOS === "boolean") {
            return import_obsidian.Platform.isMacOS;
        }
        return typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform || "");
    }

    isGalleryMultiSelectEvent(event) {
        return isGalleryMultiSelectEvent(
            event,
            this.plugin.galleryMultiSelectModifier === "alt" ? "alt" : "primary",
            this.isMacOS()
        );
    }

    isGalleryInteractiveMediaTarget(target) {
        return !!(target && target instanceof Element && target.closest("video, audio"));
    }

    stopGalleryEvent(event) {
        if (!event) return;
        event.preventDefault();
        event.stopPropagation();
        if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
    }

    suppressNextGalleryClick(key = "*") {
        this._suppressedGalleryClickKey = key;
    }

    consumeSuppressedGalleryClick(key) {
        if (!this._suppressedGalleryClickKey) return false;
        if (this._suppressedGalleryClickKey !== "*" && this._suppressedGalleryClickKey !== key) {
            return false;
        }
        this._suppressedGalleryClickKey = null;
        return true;
    }

    registerGalleryCardOpeners(card, openTarget) {
        // Capture before media controls so auxiliary gestures always act on the card.
        const stop = event => { event.preventDefault(); event.stopPropagation(); };
        card.addEventListener('pointerdown', event => {
            if (event.button === 1) stop(event);
        }, true);
        card.addEventListener('mousedown', event => {
            if (event.button === 1) stop(event);
        }, true);
        card.addEventListener('contextmenu', event => {
            stop(event);
            const options = { leaf: this.leaf, action: event.metaKey ? 'external' : event.shiftKey ? 'split' : 'current' };
            if (options.action === 'current') options.preserveZoom = true;
            void openTarget(options);
        }, true);
        card.addEventListener('auxclick', event => {
            if (event.button !== 1) return;
            stop(event);
            void openTarget({ leaf: this.leaf, action: event.metaKey ? 'reveal' : 'tab' });
        }, true);
    }

    registerGalleryCard(card, descriptor, onNormalClick) {
        if (!card || !descriptor) return;
        card._galleryRecord = this._creatingGalleryRecord || null;
        card._galleryComponent = this._creatingGalleryComponent || null;
        card.dataset.galleryCardKey = descriptor.key;
        // Stamp the initial selected state directly — do NOT call
        // updateRenderedGallerySelection() here because that iterates every
        // rendered card and becomes O(n²) during a render that adds many cards.
        const isSelected = this.selectedGalleryCardKeys.has(descriptor.key);
        card.classList.toggle("is-gallery-selected", isSelected);
        card.setAttribute("aria-selected", isSelected ? "true" : "false");
        this.renderedGalleryCards.set(descriptor.key, card);
        // Capture before native media controls so a modifier-click is always a
        // card-selection gesture rather than a play/pause or scrub action.
        card.addEventListener("pointerdown", (event) => {
            if (event.button !== 0) return;
            if (this.isGalleryMultiSelectEvent(event)) {
                this.stopGalleryEvent(event);
                this.toggleGalleryCardSelection(descriptor);
                // Prevent a following synthetic click from toggling the card a
                // second time on platforms that still emit one after pointerdown.
                this.suppressNextGalleryClick(descriptor.key);
            } else {
                // If the prior gesture did not generate a click, a new physical
                // pointerdown proves this is an unrelated interaction.
                this._suppressedGalleryClickKey = null;
            }
        }, true);
        card.addEventListener("click", (event) => {
            void this.handleGalleryCardClick(event, descriptor, onNormalClick);
        }, true);
    }

    async handleGalleryCardClick(event, descriptor, onNormalClick) {
        if (!event || event.button !== 0) return;
        if (this.consumeSuppressedGalleryClick(descriptor.key) || event.shiftKey) {
            this.stopGalleryEvent(event);
            return;
        }
        if (this.isGalleryMultiSelectEvent(event)) {
            this.stopGalleryEvent(event);
            this.toggleGalleryCardSelection(descriptor);
            return;
        }
        if (this.selectedGalleryCardKeys.size > 0) {
            this.stopGalleryEvent(event);
            this.replaceGalleryCardSelection(descriptor);
            return;
        }
        // With no active selection, video/audio controls retain their native
        // behavior. Once selection mode is active, the branch above takes
        // precedence and treats this same click as card replacement instead.
        if (this.isGalleryInteractiveMediaTarget(event.target)) {
            return;
        }
        if (typeof onNormalClick === "function") {
            // Preview images pass pointer events through to their enclosing
            // link. Claim clicks over the image while leaving link text active.
            const link = event.detail > 0 && event.target?.closest?.("a[href]");
            if (link && event.currentTarget.contains(link) && Array.from(link.querySelectorAll("img")).some(image => {
                const { left, right, top, bottom } = image.getBoundingClientRect();
                return event.clientX >= left && event.clientX < right && event.clientY >= top && event.clientY < bottom;
            })) {
                this.stopGalleryEvent(event);
            }
            this.setGallerySelection(replaceGallerySelection(descriptor.key), {
                latestKey: descriptor.key, syncSidebar: false
            });
            this.focusedSelectedCard = descriptor;
            if (this.plugin && typeof this.plugin.setFocusedGalleryCard === "function") {
                this.plugin.setFocusedGalleryCard(this, descriptor);
            }
            await onNormalClick(event);
        }
    }

    async activateGalleryCardNormally(target) {
        if (!target) return;
        if (this.plugin && typeof this.plugin.ensureHouseGalleryTargetEntry === "function") {
            await this.plugin.ensureHouseGalleryTargetEntry(target);
        }
        this.plugin.addToCanvasJumplist(target.canvasPath, target.nodeId);
        await this.updateGallerySidebar(target);
    }

    async syncGallerySelectionSidebar(focusedSelectedCard = null) {
        const descriptor = focusedSelectedCard || this.getLatestSelectedGalleryCard();
        this.focusedSelectedCard = descriptor || null;
        if (descriptor && this.plugin && typeof this.plugin.setFocusedGalleryCard === "function") {
            this.plugin.setFocusedGalleryCard(this, descriptor);
        }
        if (!descriptor) return;
        const { canvasPath, nodeId } = descriptor.target;
        this.plugin.addToCanvasJumplist(canvasPath, nodeId);
        await this.updateGallerySidebar(descriptor.target);
    }

    async updateGallerySidebar(target) {
        const behavior = this.plugin.gallerySidebarBehavior || "onSelect";
        if (behavior !== "never" && behavior !== "onSelect" && !this.isGallerySidebarVisible()) return;
        this.plugin.pinSidebarToCanvasNode(target.canvasPath, target.nodeId);
        if (behavior === "never") {
            this.plugin.refreshSidebarViews(false, "context");
            return;
        }
        if (behavior === "onSelect") this.plugin.refreshSidebarViews();
        await this.plugin.activateSidebarView(this.getGallerySidebarViewType(target), { focus: false });
    }

    isGallerySidebarVisible() {
        const sidebarTypes = [
            import_tagstudio_panel_view.TAGSTUDIO_PANEL_VIEW_TYPE,
            TAGSTUDIO_UNIVERSAL_PANEL_VIEW_TYPE,
            TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE
        ];
        return sidebarTypes.some((type) => this.app.workspace.getLeavesOfType(type).some((leaf) => {
            const el = leaf && leaf.view && leaf.view.containerEl;
            if (!el) return false;
            if (typeof el.isShown === "function") return el.isShown();
            return el.getClientRects().length > 0;
        }));
    }

    getGallerySidebarViewType(target) {
        if (isHouseGalleryTarget(target, this.plugin.housePath, TAGSTUDIO_VAULT_FILE_SENTINEL, this.plugin.iconsPath)) {
            this.plugin.houseCardSidebarMode = 'house';
            return TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE;
        }
        return import_tagstudio_panel_view.TAGSTUDIO_PANEL_VIEW_TYPE;
    }

    isGalleryKeyboardContext(event) {
        const activeLeaf = this.app.workspace.activeLeaf;
        if (activeLeaf && activeLeaf.view === this) return true;
        if (!this.selectedGalleryCardKeys.size || this.plugin.gallerySelectionOwner !== this || !activeLeaf || !activeLeaf.view) {
            return false;
        }
        const viewType = typeof activeLeaf.view.getViewType === "function" ? activeLeaf.view.getViewType() : null;
        return viewType === import_tagstudio_panel_view.TAGSTUDIO_PANEL_VIEW_TYPE
            || viewType === TAGSTUDIO_UNIVERSAL_PANEL_VIEW_TYPE
            || viewType === TAGSTUDIO_HOUSE_SIDEBAR_VIEW_TYPE;
    }

    isGalleryEditableKeyTarget(target) {
        if (!(target instanceof Element)) return false;
        return !!target.closest("input, textarea, select, [contenteditable='true'], .cm-editor");
    }

    handleGallerySelectionShortcut(event) {
        if (event.defaultPrevented || event.isComposing) return false;
        if (require("../ui/entry-clipboard-shortcuts.js").handleGalleryClipboardKey(this, event)) return true;
        if (!this.isGalleryKeyboardContext(event) || this.isGalleryEditableKeyTarget(event.target)
            || document.querySelector(".modal-container")) {
            return false;
        }
        if (event.key === "Escape" && this.selectedGalleryCardKeys.size) {
            this.stopGalleryEvent(event);
            this.clearGallerySelection();
            return true;
        }
        const key = String(event.key || "").toLowerCase();
        const isSelectAllShortcut = this.isMacOS()
            ? event.metaKey && !event.ctrlKey
            : event.ctrlKey && !event.metaKey;
        if (isSelectAllShortcut && !event.altKey && !event.shiftKey && key === "a") {
            if (require("../ui/entry-clipboard-shortcuts.js").graphHasKeyboardFocus(this.plugin, event)) return false;
            this.stopGalleryEvent(event);
            this.selectAllGalleryCards();
            return true;
        }
        return false;
    }

    installGalleryKeyboardHandler() {
        if (this._galleryKeyboardHandlerInstalled) return;
        this._galleryKeyboardHandlerInstalled = true;
        this.registerDomEvent(window, "keydown", (event) => {
            this.handleGallerySelectionShortcut(event);
        }, true);
    }

    attachGalleryGridInteractions(grid) {
        if (this._galleryGridCleanup) this._galleryGridCleanup();
        this._galleryGridEl = grid;
        this._gallerySelectionOverlayEl = null;
        const onPointerDown = (event) => this.handleGalleryMarqueePointerDown(event);
        const onPointerMove = (event) => this.handleGalleryMarqueePointerMove(event);
        const onPointerUp = (event) => this.handleGalleryMarqueePointerUp(event);
        const onPointerCancel = (event) => this.handleGalleryMarqueePointerCancel(event);
        grid.addEventListener("pointerdown", onPointerDown, true);
        grid.addEventListener("pointermove", onPointerMove, true);
        grid.addEventListener("pointerup", onPointerUp, true);
        grid.addEventListener("pointercancel", onPointerCancel, true);
        this._galleryGridCleanup = () => {
            grid.removeEventListener("pointerdown", onPointerDown, true);
            grid.removeEventListener("pointermove", onPointerMove, true);
            grid.removeEventListener("pointerup", onPointerUp, true);
            grid.removeEventListener("pointercancel", onPointerCancel, true);
            if (this._galleryGridEl === grid) this._galleryGridEl = null;
            this._gallerySelectionOverlayEl = null;
        };
    }

    getGalleryPointerPosition(event) {
        const grid = this._galleryGridEl;
        if (!grid) return null;
        const rect = grid.getBoundingClientRect();
        return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    }

    handleGalleryMarqueePointerDown(event) {
        const grid = this._galleryGridEl;
        if (!event || event.button !== 0 || !grid || this._galleryMarquee) return;
        // Ordinary background dragging draws a selection rectangle. Keep
        // Shift+drag over cards as the existing toggle gesture; unmodified
        // card/media interactions still belong to those controls.
        if (!event.shiftKey && (event.target !== grid || event.altKey || event.metaKey || event.ctrlKey)) return;
        const point = this.getGalleryPointerPosition(event);
        if (!point) return;
        this.stopGalleryEvent(event);
        this._galleryMarquee = { pointerId: event.pointerId, start: point, current: point, moved: false, toggle: !!event.shiftKey };
        try {
            this._galleryGridEl.setPointerCapture(event.pointerId);
        } catch (error) {
        }
        this.renderGalleryMarquee();
    }

    handleGalleryMarqueePointerMove(event) {
        const marquee = this._galleryMarquee;
        if (!marquee || marquee.pointerId !== event.pointerId) return;
        const point = this.getGalleryPointerPosition(event);
        if (!point) return;
        this.stopGalleryEvent(event);
        marquee.current = point;
        const dx = point.x - marquee.start.x;
        const dy = point.y - marquee.start.y;
        if (dx * dx + dy * dy > 16) marquee.moved = true;
        this.renderGalleryMarquee();
    }

    handleGalleryMarqueePointerUp(event) {
        const marquee = this._galleryMarquee;
        if (!marquee || marquee.pointerId !== event.pointerId) return;
        const point = this.getGalleryPointerPosition(event);
        if (point) marquee.current = point;
        this.stopGalleryEvent(event);
        this.finishGalleryMarquee();
    }

    handleGalleryMarqueePointerCancel(event) {
        const marquee = this._galleryMarquee;
        if (!marquee || marquee.pointerId !== event.pointerId) return;
        this.stopGalleryEvent(event);
        this.finishGalleryMarquee(false);
    }

    renderGalleryMarquee() {
        const marquee = this._galleryMarquee;
        const grid = this._galleryGridEl;
        if (!marquee || !grid) return;
        if (this._gallerySelectionOverlayEl) this._gallerySelectionOverlayEl.remove();
        const x = Math.min(marquee.start.x, marquee.current.x);
        const y = Math.min(marquee.start.y, marquee.current.y);
        const width = Math.abs(marquee.current.x - marquee.start.x);
        const height = Math.abs(marquee.current.y - marquee.start.y);
        const overlay = grid.createDiv({ cls: "tagstudio-gallery-selection-overlay" });
        overlay.createDiv({
            cls: "tagstudio-gallery-selection-marquee",
            attr: { style: `left:${x}px; top:${y}px; width:${width}px; height:${height}px;` }
        });
        this._gallerySelectionOverlayEl = overlay;
    }

    finishGalleryMarquee(applySelection = true) {
        const marquee = this._galleryMarquee;
        this._galleryMarquee = null;
        if (this._gallerySelectionOverlayEl) this._gallerySelectionOverlayEl.remove();
        this._gallerySelectionOverlayEl = null;
        if (marquee && this._galleryGridEl) {
            try {
                this._galleryGridEl.releasePointerCapture(marquee.pointerId);
            } catch (error) {
            }
        }
        if (applySelection && marquee && marquee.moved) {
            const hitKeys = this.getGalleryMarqueeHitKeys(marquee.start, marquee.current);
            if (hitKeys.length || !marquee.toggle) {
                this.setGallerySelection(marquee.toggle
                    ? toggleGallerySelections(this.selectedGalleryCardKeys, hitKeys)
                    : new Set(hitKeys));
            }
        }
        this.suppressNextGalleryClick();
    }

    getGalleryMarqueeHitKeys(start, current) {
        const grid = this._galleryGridEl;
        if (!grid || !start || !current) return [];
        if (this._virtualGallery) {
            return this._virtualGallery.hitTest(
                Math.min(start.x, current.x), Math.min(start.y, current.y),
                Math.max(start.x, current.x), Math.max(start.y, current.y)
            ).map(record => record.key);
        }
        const gridRect = grid.getBoundingClientRect();
        const left = gridRect.left + Math.min(start.x, current.x);
        const right = gridRect.left + Math.max(start.x, current.x);
        const top = gridRect.top + Math.min(start.y, current.y);
        const bottom = gridRect.top + Math.max(start.y, current.y);
        const hits = [];
        for (const [key, card] of this.renderedGalleryCards) {
            if (!card || !card.isConnected) continue;
            const rect = card.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;
            if (rect.left <= right && rect.right >= left && rect.top <= bottom && rect.bottom >= top) {
                hits.push(key);
            }
        }
        return hits;
    }

    mountSearchEditor(editorWrapper) {
        const controller = mountCodeMirrorSearchInput(editorWrapper, {
            favoritesPlugin: this.plugin,
            value: this.getGallerySearchQuery(),
            onChange: value => {
                this.setGallerySearchQuery(value);
                globalThis.clearTimeout(this._saveSearchTimer);
                this._saveSearchTimer = globalThis.setTimeout(() => {
                    this._saveSearchTimer = null;
                    void this.plugin.saveSettings();
                }, 300);
            },
            placeholder: "Search or write cypher queries",
            onSubmit: () => { if (this.submitQuery) this.submitQuery(this.searchEditorView); },
            app: this.plugin.app,
            getCompletionCatalog: () => gallerySearchCompletionCatalog(
                typeof this.plugin.getNamedGraphNodes === "function" ? this.plugin.getNamedGraphNodes() : [],
                this.plugin.db && this.plugin.db.data && Array.isArray(this.plugin.db.data.tags)
                    ? this.plugin.db.data.tags : []
            ),
            quickCompletionDigits: true
        });
        this.searchEditorView = controller.view;
        this.searchController = controller;
        this.startMountedGallery();
        return () => {
            if (this._saveSearchTimer != null) {
                globalThis.clearTimeout(this._saveSearchTimer);
                this._saveSearchTimer = null;
                void this.plugin.saveSettings();
            }
            this._searchRequestId++;
            controller.destroy();
            if (this.searchController === controller) this.searchController = null;
            if (this.searchEditorView === controller.view) this.searchEditorView = null;
        };
    }

    mountGallery(gridContainer) {
        this.gridContainer = gridContainer;
        this._groupLabelHover?.destroy();
        this._groupLabelHover = bindGalleryGroupLabelHover(gridContainer, () => resolveGroupLabelHoverArea(this.gallerySettings));
        this.installGalleryKeyboardHandler();
        if (!this._gallerySourceEventsInstalled && this.app.vault.on && this.registerEvent) {
            this._gallerySourceEventsInstalled = true;
            for (const name of ['create', 'modify', 'delete', 'rename']) {
                this.registerEvent(this.app.vault.on(name, (file, oldPath) => {
                    if (file?.extension === 'canvas' || this._gallerySourcePaths?.has(file?.path) || this._gallerySourcePaths?.has(oldPath)) {
                        this.plugin.scheduleGalleryRefresh();
                    }
                }));
            }
        }
        if (this.paneObserver) this.paneObserver.disconnect();
        this.paneObserver = new ResizeObserver(() => this.scheduleGalleryLayout());
        this.paneObserver.observe(this.containerEl);
        // Also catch changes to the usable width caused by vertical scrollbars.
        this.paneObserver.observe(gridContainer);
        this.startMountedGallery();
        if (this.plugin.gallerySidebarBehavior === 'always') {
            void this.plugin.activateSidebarView(import_tagstudio_panel_view.TAGSTUDIO_PANEL_VIEW_TYPE);
        }
        return () => this.teardownGalleryHost(gridContainer);
    }

    startMountedGallery() {
        const editor = this.searchEditorView, grid = this.gridContainer;
        if (!editor || !grid?.isConnected) return;
        if (this._startupEditor === editor && this._startupGrid === grid) return;
        this._startupEditor = editor;
        this._startupGrid = grid;
        if (editor.state.doc.toString().trim()) void this.submitQuery(editor);
        else void this.renderGallery();
    }

    scheduleGalleryLayout() {
        if (this._galleryResizeFrame !== null) return;
        this._galleryResizeFrame = requestAnimationFrame(() => {
            this._galleryResizeFrame = null;
            if (!this.gridContainer?.isConnected) return;
            const width = Math.floor(this.gridContainer.clientWidth);
            if (width <= 0 || width === this.paneWidthPx) return;
            this.paneWidthPx = width;
            if (this._virtualGallery) this._virtualGallery.invalidate();
            else for (const layout of this.galleryCardLayouts.values()) layout();
        });
    }

    queueGalleryChildWork(card, step) {
        this._galleryChildWork ||= new Map();
        this._galleryChildWork.set(card, step);
        card._galleryChildTimer = true;
        card._pauseGalleryChildren = () => {
            this._galleryChildWork?.delete(card);
            card._galleryChildTimer = null;
        };
        if (this._galleryChildFrame != null) return;
        this._galleryChildFrame = requestAnimationFrame(() => {
            this._galleryChildFrame = null;
            const start = performance.now();
            // One budget for every minimap, instead of one timer/budget per
            // card flooding the frame with DOM and Markdown work.
            for (const [card, step] of this._galleryChildWork) {
                if (card._galleryDisposed || !card.isConnected) {
                    card._pauseGalleryChildren();
                    continue;
                }
                do {
                    if (!step()) { card._pauseGalleryChildren(); break; }
                } while (performance.now() - start < 4);
                if (performance.now() - start >= 4) break;
            }
            if (this._galleryChildWork.size) {
                const [card, step] = this._galleryChildWork.entries().next().value;
                this.queueGalleryChildWork(card, step);
            }
        });
    }

    queueGalleryTextMeasurement(card, measure, apply) {
        this._galleryTextMeasurements ||= new Map();
        this._galleryTextMeasurements.set(card, { measure, apply });
        if (this._galleryTextMeasureFrame != null) return;
        this._galleryTextMeasureFrame = requestAnimationFrame(() => {
            this._galleryTextMeasureFrame = null;
            const pending = [...this._galleryTextMeasurements];
            this._galleryTextMeasurements.clear();
            // Finish every geometry read before any height/style writes. A
            // Markdown card must not force layout for each following card.
            const measured = pending.filter(([card]) => card.isConnected && !card._galleryDisposed)
                .map(([card, task]) => [card, task, task.measure()]);
            for (const [card, task, height] of measured) {
                if (card.isConnected && !card._galleryDisposed) task.apply(height);
            }
        });
    }

    registerGalleryCardLayout(card, layout) {
        this.galleryCardLayouts.set(card, layout);
        layout();
    }

    clearGalleryCardLayouts() {
        if (this._galleryChildFrame != null) cancelAnimationFrame(this._galleryChildFrame);
        this._galleryChildFrame = null;
        for (const card of this._galleryChildWork?.keys() || []) card._galleryChildTimer = null;
        this._galleryChildWork?.clear();
        if (this._galleryTextMeasureFrame != null) cancelAnimationFrame(this._galleryTextMeasureFrame);
        this._galleryTextMeasureFrame = null;
        this._galleryTextMeasurements?.clear();
        if (this._galleryResizeFrame !== null) cancelAnimationFrame(this._galleryResizeFrame);
        this._galleryResizeFrame = null;
        for (const card of this.galleryCardLayouts.keys()) {
            card._ro?.disconnect();
            delete card._ro;
        }
        this.galleryCardLayouts.clear();
    }

    teardownGalleryHost(gridContainer) {
        this.releaseGalleryRefreshLayout(this._galleryRefreshLayout);
        this._searchRequestId++;
        this._startupEditor = null;
        this._startupGrid = null;
        this._groupLabelHover?.destroy();
        this._groupLabelHover = null;
        this._virtualGallery?.destroy();
        this._virtualGallery = null;
        this._galleryMetadata?.destroy();
        this._galleryMetadata = null;
        this._galleryRecordData = null;
        this._gallerySourcePaths = null;
        this.renderId = (this.renderId || 0) + 1;
        if (this.paneObserver) this.paneObserver.disconnect();
        this.paneObserver = null;
        if (this.lazyObserver) this.lazyObserver.disconnect();
        this.lazyObserver = null;
        if (this._galleryGridCleanup) this._galleryGridCleanup();
        this._galleryGridCleanup = null;
        this.clearGalleryCardLayouts();
        this.renderedGalleryCards.clear();
        if (this.gridContainer === gridContainer) this.gridContainer = null;
    }

    async onOpen() {
        if (this._reactViewHost) {
            this._reactViewHost.unmount();
            this._reactViewHost = null;
        }
        const { ReactItemViewHost } = require("../components/ItemViewReactHost.tsx");
        const { CardGalleryViewUI } = require("../components/CardGalleryViewUI.tsx");
        const React = require("react");
        // Obsidian supplies the scrollable view-content as the second ItemView
        // child. The former imperative implementation mounted there as well.
        const contentEl = this.containerEl.children[1] || this.containerEl;
        this._reactViewHost = new ReactItemViewHost(contentEl);
        this._reactViewHost.render(
            React.createElement(CardGalleryViewUI, {
                mountSearchEditor: this._mountSearchEditor,
                mountGallery: this._mountGallery,
                mediaZoom: this.gallerySettings.mediaZoom !== undefined ? this.gallerySettings.mediaZoom : 3,
                textZoom: this.gallerySettings.textZoom !== undefined ? this.gallerySettings.textZoom : 3,
                groupZoom: this.gallerySettings.groupZoom !== undefined ? this.gallerySettings.groupZoom : 3,
                fileZoom: this.gallerySettings.fileZoom !== undefined ? this.gallerySettings.fileZoom : 3,
                hideHouseCards: !!this.gallerySettings.hideHouseCards,
                hideGalleryCards: !!this.gallerySettings.hideGalleryCards,
                hideOtherCards: !!this.gallerySettings.hideOtherCards,
                mediaZoomMin: this.plugin.mediaZoomMin !== undefined ? this.plugin.mediaZoomMin : 1,
                mediaZoomMax: this.plugin.mediaZoomMax !== undefined ? this.plugin.mediaZoomMax : 8,
                textZoomMin: this.plugin.textZoomMin !== undefined ? this.plugin.textZoomMin : 1,
                textZoomMax: this.plugin.textZoomMax !== undefined ? this.plugin.textZoomMax : 25,
                groupZoomMin: this.plugin.groupZoomMin !== undefined ? this.plugin.groupZoomMin : 1,
                groupZoomMax: this.plugin.groupZoomMax !== undefined ? this.plugin.groupZoomMax : 8,
                fileZoomMin: this.plugin.fileZoomMin !== undefined ? this.plugin.fileZoomMin : 1,
                fileZoomMax: this.plugin.fileZoomMax !== undefined ? this.plugin.fileZoomMax : 8,
                gallerySortMode: this.gallerySettings.gallerySortMode || 'default',
                gallerySortReverse: !!this.gallerySettings.gallerySortReverse,
                onSortCommit: (mode, reverse) => this.commitSort(mode, reverse),
                onZoomCommit: this._commitZoom,
                groupLabelHoverArea: resolveGroupLabelHoverArea(this.gallerySettings),
                onGroupLabelHoverAreaCommit: (dimension, value) => this.commitGroupLabelHoverArea(dimension, value),
                onToggleCommit: (setting, value) => this.commitToggle(setting, value),
                onSubmitSearch: this._submitSearchFromUi,
                onFocusSearchSoon: this._focusSearchSoon
            })
        );
    }

    async commitSort(mode, reverse) {
        const { normalizeGallerySortMode } = require('../gallery/gallery-sort.js');
        this.gallerySettings.gallerySortMode = normalizeGallerySortMode(mode);
        await this.commitToggle('gallerySortReverse', !!reverse);
    }

    async commitZoom(setting, value) {
        this.gallerySettings[setting] = value;
        await this.plugin.saveSettings();
        void this.renderGallery();
    }

    async commitGroupLabelHoverArea(dimension, value) {
        if (dimension !== "width" && dimension !== "height") return;
        const setting = dimension === "width" ? "groupLabelHoverAreaWidth" : "groupLabelHoverAreaHeight";
        const size = resolveGroupLabelHoverArea({ ...this.gallerySettings, [setting]: value });
        this.gallerySettings[setting] = size[dimension];
        // Recheck the pointer's rectangle without rebuilding any cards.
        for (const leaf of this.app.workspace.getLeavesOfType(TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE)) {
            if (!this.galleryState || leaf.view === this) leaf.view._groupLabelHover?.refresh();
        }
        await this.plugin.saveSettings();
    }

    async commitToggle(setting, value) {
        this.gallerySettings[setting] = value;
        await this.plugin.saveSettings();

        // Re-render the React UI to reflect the new toggle state immediately
        if (this._reactViewHost && this.containerEl) {
            const { CardGalleryViewUI } = require("../components/CardGalleryViewUI.tsx");
            const React = require("react");
            this._reactViewHost.render(
                React.createElement(CardGalleryViewUI, {
                    mountSearchEditor: this._mountSearchEditor,
                    mountGallery: this._mountGallery,
                    mediaZoom: this.gallerySettings.mediaZoom !== undefined ? this.gallerySettings.mediaZoom : 3,
                    textZoom: this.gallerySettings.textZoom !== undefined ? this.gallerySettings.textZoom : 3,
                    groupZoom: this.gallerySettings.groupZoom !== undefined ? this.gallerySettings.groupZoom : 3,
                    fileZoom: this.gallerySettings.fileZoom !== undefined ? this.gallerySettings.fileZoom : 3,
                    hideHouseCards: !!this.gallerySettings.hideHouseCards,
                    hideGalleryCards: !!this.gallerySettings.hideGalleryCards,
                    hideOtherCards: !!this.gallerySettings.hideOtherCards,
                    mediaZoomMin: this.plugin.mediaZoomMin !== undefined ? this.plugin.mediaZoomMin : 1,
                    mediaZoomMax: this.plugin.mediaZoomMax !== undefined ? this.plugin.mediaZoomMax : 8,
                    textZoomMin: this.plugin.textZoomMin !== undefined ? this.plugin.textZoomMin : 1,
                    textZoomMax: this.plugin.textZoomMax !== undefined ? this.plugin.textZoomMax : 25,
                    groupZoomMin: this.plugin.groupZoomMin !== undefined ? this.plugin.groupZoomMin : 1,
                    groupZoomMax: this.plugin.groupZoomMax !== undefined ? this.plugin.groupZoomMax : 8,
                    fileZoomMin: this.plugin.fileZoomMin !== undefined ? this.plugin.fileZoomMin : 1,
                    fileZoomMax: this.plugin.fileZoomMax !== undefined ? this.plugin.fileZoomMax : 8,
                    gallerySortMode: this.gallerySettings.gallerySortMode || 'default',
                    gallerySortReverse: !!this.gallerySettings.gallerySortReverse,
                    onSortCommit: (mode, reverse) => this.commitSort(mode, reverse),
                    onZoomCommit: this._commitZoom,
                    groupLabelHoverArea: resolveGroupLabelHoverArea(this.gallerySettings),
                    onGroupLabelHoverAreaCommit: (dimension, value) => this.commitGroupLabelHoverArea(dimension, value),
                    onToggleCommit: (s, v) => this.commitToggle(s, v),
                    onSubmitSearch: this._submitSearchFromUi,
                    onFocusSearchSoon: this._focusSearchSoon
                })
            );
        }

        void this.renderGallery();
    }

    async submitQuery(view) {
        const queryStr = view.state.doc.toString();
        const requestId = ++this._searchRequestId;
        const database = this.plugin.db;
        const data = database?.data;
        const committedJson = database?._committedDataJson;
        const isCurrentQuery = () => requestId === this._searchRequestId
            && view.state.doc.toString() === queryStr;
        if (!queryStr.trim()) {
            this.activeSearchHits = null;
            this.activeSearchHitMode = "include";
            this.activeNodeSearchClauses = [];
            this.renderGallery();
            return;
        }

        try {
            const { baseQuery, nodeClauses } = parseGalleryNodeSearch(queryStr);
            const projectionOptions = {
                housePath: this.plugin.housePath,
                iconsPath: this.plugin.iconsPath || "icons"
            };
            let mergedHits;
            let searchHitMode = "include";
            if (!baseQuery.trim()) {
                mergedHits = [];
            } else if (isRawCypherQuery(baseQuery) || isLegacyGallerySearchQuery(baseQuery)) {
                const routedQuery = isRawCypherQuery(baseQuery) ? "cypher:" + baseQuery : baseQuery;
                const rawHits = await this.plugin.searchEntries(null, routedQuery, "all") || [];
                mergedHits = projectGallerySearchHits(rawHits, this.plugin.db && this.plugin.db.data, projectionOptions);
            } else {
                const ast = parseQueryLanguage(baseQuery);
                // The query evaluator's negation universe is database Entries,
                // while the preview also renders eligible canvas and vault
                // cards without an Entry record. Invert only the matching hits
                // at render time so `-pattern` means all visible cards except
                // those matching the pattern.
                const { ast: positiveAst, mode } = splitGallerySearchPolarity(ast);
                searchHitMode = mode;
                const entries = await evaluateEntryQueryAsync(data, positiveAst, {
                    isCurrent: () => isCurrentQuery() && this.plugin.db === database
                        && database?.data === data && database?._committedDataJson === committedJson,
                    projectLabeledNodes: true,
                    entryResultKey: (entry) => {
                        const hit = connectedEntryToGalleryHit(entry, projectionOptions);
                        return hit && hit.canvas_path && hit.node_id
                            ? galleryCardKey(hit.canvas_path, hit.node_id)
                            : null;
                    },
                    underRelationTypes: this.plugin.graphPathBreadcrumbRelationTypes
                });
                if (entries === null) {
                    // A commit during a yielded query requires fresh results, not
                    // an obsolete hit map or an indefinitely blank opening.
                    if (isCurrentQuery() && (this.plugin.db !== database || database?.data !== data
                        || database?._committedDataJson !== committedJson)) void this.submitQuery(view);
                    return;
                }
                mergedHits = entries.map((entry) => connectedEntryToGalleryHit(entry, projectionOptions)).filter(Boolean);
            }

            if (!isCurrentQuery()) return;

            const hitsMap = new Map();
            if (mergedHits.length) {
                for (const hit of mergedHits) {
                    if (hit.canvas_path && hit.node_id) {
                        const searchPath = hit.canvas_path;
                        if (!hitsMap.has(searchPath)) {
                            hitsMap.set(searchPath, new Set());
                        }
                        hitsMap.get(searchPath).add(hit.node_id);
                    }
                }
            }
            this.activeSearchHits = baseQuery.trim() ? hitsMap : null;
            this.activeSearchHitMode = searchHitMode;
            this.activeNodeSearchClauses = nodeClauses;
            this.renderGallery();
        } catch (e) {
            if (!isCurrentQuery()) return;
            console.error("Query parse error:", e);
            this.activeSearchHits = new Map();
            this.activeSearchHitMode = "include";
            this.activeNodeSearchClauses = [];
            this.renderGallery();
            new import_obsidian.Notice("Query Error: " + e.message);
        }
    }

    focusSearch() {
        if (this.searchController) {
            this.searchController.focus();
            return;
        }
        if (this.searchEditorView) {
            this.searchEditorView.focus();
            const cm = getCM(this.searchEditorView);
            if (cm) {
                const vimState = cm.state && cm.state.vim;
                if (!vimState || !vimState.insertMode) {
                    Vim.handleKey(cm, 'i');
                }
            }
        }
    }

    async openGraphPathSearchPicker() {
        if (!this.plugin.db || !this.plugin.db.enabled || typeof this.plugin.db.getFullGraphState !== "function") {
            new import_obsidian.Notice("Graph storage is not ready.");
            return false;
        }
        if (!Array.isArray(this.plugin.graphPathBreadcrumbRelationTypes) || !this.plugin.graphPathBreadcrumbRelationTypes.length) {
            new import_obsidian.Notice("Configure Graph path breadcrumb relations in Canvas Tag Studio settings first.", 10000);
            return false;
        }
        if (!this.searchEditorView) {
            new import_obsidian.Notice("Gallery search is not ready.");
            return false;
        }

        const state = this.plugin.fullGraphStateSnapshot
            ? this.plugin.fullGraphStateSnapshot()
            : this.plugin.db.getFullGraphState();
        const candidates = graphPathDestinationCandidates(this.plugin, state);
        if (!candidates) {
            new import_obsidian.Notice("Configure Graph path breadcrumb relations in Canvas Tag Studio settings first.", 10000);
            return false;
        }
        if (!candidates.length) {
            new import_obsidian.Notice("No eligible graph destination paths were found.");
            return false;
        }

        const destination = await promptForGraphPathDestination(this.plugin.app, this.plugin, candidates);
        if (!destination) return false;
        const destinationId = canonicalGraphPathCandidateId(destination);
        if (!destinationId) {
            new import_obsidian.Notice("The selected destination path has no persisted graph ID.");
            return false;
        }

        const view = this.searchEditorView;
        const documentText = view.state.doc.toString();
        const insertion = gallerySearchTermInsertion(
            documentText,
            exactSubtreeQuery(destinationId),
            view.hasFocus ? view.state.selection.main : null
        );
        view.dispatch({
            changes: { from: insertion.from, to: insertion.to, insert: insertion.insert },
            selection: { anchor: insertion.cursor }
        });
        return true;
    }

    createVirtualGalleryRecord(kind, descriptor, node, filePath, file = null, children = null) {
        const previous = this._galleryRecordData?.get(descriptor.key);
        const version = file ? `${file.path}:${file.stat?.mtime || 0}:${file.stat?.size || 0}` : null;
        const sameText = kind === 'text' && previous?.node?.text === node.text
            && previous.node.width === node.width && previous.node.height === node.height;
        return {
            key: descriptor.key, descriptor, kind, node, filePath, file, children, version,
            naturalHeight: sameText ? previous.naturalHeight : node?.height || 100,
            mediaInfo: version && version === previous?.version ? previous.mediaInfo : null
        };
    }

    virtualGallerySize(record) {
        if (record.kind === 'text') {
            const width = record.node.width || 250;
            const scale = Math.min((this.gallerySettings.textZoom ?? 3) * 0.05, (this.availableCols() - 2) / width);
            return { width: this.clampCols(Math.ceil(width * scale + 2)), height: Math.max(2, Math.ceil(record.naturalHeight * scale + 2)) };
        }
        if (record.kind === 'group') {
            const scale = (this.gallerySettings.groupZoom ?? 3) * 0.05;
            return { width: this.clampCols(Math.ceil((record.node.width || 100) * scale)), height: Math.max(2, Math.ceil((record.node.height || 100) * scale)) };
        }
        const isMedia = getGalleryMediaKind(record.file) !== null;
        const ratio = record.mediaInfo?.ratio || 1;
        const zoom = this.gallerySettings[isMedia ? 'mediaZoom' : 'fileZoom'] ?? 3;
        const area = 50000 * (zoom / 3) ** 2;
        return { width: this.clampCols(Math.ceil(Math.sqrt(area * ratio))), height: Math.max(2, Math.ceil(Math.sqrt(area / ratio))) };
    }

    startVirtualGallery(grid, records) {
        const { GalleryVirtualizer, GalleryMetadataQueue } = require('../gallery/gallery-virtualizer.js');
        grid.classList.add('is-virtualized');
        this._galleryRecordData = new Map(records.map(record => [record.key, record]));
        this._gallerySourcePaths = new Set();
        for (const record of records) {
            this._gallerySourcePaths.add(record.file?.path || record.filePath);
            const nodes = record.kind === 'group' ? record.children : record.node ? [record.node] : [];
            for (const node of nodes) {
                const links = node.file ? [node.file] : [...(node.text || '').matchAll(/!\[\[(.*?)\]\]/g)].map(match => match[1].split('|')[0]);
                for (const link of links) {
                    const file = this.app.metadataCache.getFirstLinkpathDest(link, record.filePath);
                    if (file) this._gallerySourcePaths.add(file.path);
                }
            }
        }
        this._galleryMetadata = new GalleryMetadataQueue(4);
        // Obsidian's view-content owns scrolling; the React mount is inside it.
        let scrollRoot = grid.parentElement;
        for (let parent = scrollRoot; parent; parent = parent.parentElement) {
            if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) { scrollRoot = parent; break; }
        }
        this._virtualGallery = new GalleryVirtualizer({
            grid, scrollRoot, records,
            preserveOrder: !!this.gallerySettings.gallerySortMode && this.gallerySettings.gallerySortMode !== 'default',
            size: record => this.virtualGallerySize(record),
            create: record => {
                const component = new class extends import_obsidian.Component {
                    unload() {
                        this._galleryDisposed = true;
                        super.unload();
                    }
                    addChild(child) {
                        if (this._galleryDisposed) { child.unload(); return child; }
                        return super.addChild(child);
                    }
                }();
                this.addChild(component);
                this._creatingGalleryRecord = record;
                this._creatingGalleryComponent = component;
                try {
                    if (record.kind === 'text') return this.renderTextCard(grid, record.node, record.filePath, record.descriptor);
                    if (record.kind === 'group') return this.renderMinimapCard(grid, record.node, record.children, record.filePath, record.descriptor);
                    return this.renderVirtualMediaCard(grid, record);
                } catch (error) {
                    this.removeChild(component); throw error;
                } finally {
                    this._creatingGalleryRecord = null; this._creatingGalleryComponent = null;
                }
            },
            layout: card => this.galleryCardLayouts.get(card)?.(),
            attachCard: (card, record, visible) => {
                card.dataset.mounted = 'true';
                const selected = this.selectedGalleryCardKeys.has(record.key);
                card.classList.toggle('is-gallery-selected', selected);
                card.setAttribute('aria-selected', selected ? 'true' : 'false');
                this.renderedGalleryCards.set(record.key, card);
                if (!card._galleryRendered) {
                    card._galleryRendered = true;
                    this.cardRenderers.get(card)?.();
                } else {
                    card._resumeGalleryChildren?.();
                    this.galleryCardLayouts.get(card)?.();
                    if (card._galleryPreview) card._ro?.observe(card._galleryPreview);
                }
                if ((record.kind === 'media' || record.kind === 'standalone') && !record.mediaInfo && record.file) {
                    const owner = this._virtualGallery;
                    this._galleryMetadata.request(record.version, signal => this.getMediaRatio(record.file, signal), visible ? 1 : 0).then(info => {
                        if (!info || owner.destroyed || this._virtualGallery !== owner || record.mediaInfo) return;
                        const before = this.virtualGallerySize(record);
                        record.mediaInfo = info;
                        const after = this.virtualGallerySize(record);
                        if (before.width !== after.width || before.height !== after.height) owner.invalidate();
                    });
                }
            },
            detachCard: (card, record) => {
                card.dataset.mounted = '';
                card._ro?.disconnect();
                card._pauseGalleryChildren?.();
                card._galleryChildTimer = null;
                for (const media of card.querySelectorAll('video, audio')) media.pause();
                this.renderedGalleryCards.delete(record.key);
            },
            dispose: (card, record) => {
                card._galleryDisposed = true;
                card._pauseGalleryChildren?.();
                card._resumeGalleryChildren = null;
                card._ro?.disconnect();
                delete card._ro;
                this.releaseGalleryCardMedia(card);
                if (card._galleryComponent) {
                    this.removeChild(card._galleryComponent);
                }
                this.galleryCardLayouts.delete(card);
                this.renderedGalleryCards.delete(record.key);
                card.remove();
            }
        });
    }

    releaseGalleryCardMedia(root) {
        for (const source of root.querySelectorAll('source')) {
            source.removeAttribute('src'); source.removeAttribute('srcset');
        }
        for (const media of root.querySelectorAll('video, audio')) {
            media.pause(); media.removeAttribute('src'); media.load();
        }
        for (const image of root.querySelectorAll('img')) {
            image.removeAttribute('src'); image.removeAttribute('srcset');
        }
    }

    renderGalleryMarkdown(card, text, target, filePath) {
        const component = card._galleryComponent || this;
        const rendered = import_obsidian.MarkdownRenderer.renderMarkdown(text, target, filePath, component);
        const disposed = () => card._galleryDisposed || component._galleryDisposed;
        const settled = () => {
            if (!disposed()) return;
            card._galleryDisposed = true;
            this.releaseGalleryCardMedia(target);
            target.replaceChildren();
            card.replaceChildren();
        };
        void Promise.resolve(rendered).then(settled, error => {
            settled();
            if (!disposed()) console.error('Canvas Tag Studio gallery Markdown render failed:', error);
        });
    }

    renderVirtualMediaCard(grid, record) {
        const card = grid.createDiv({ cls: 'canvas-preview-card' });
        card.style.cursor = 'pointer';
        this.registerGalleryCard(card, record.descriptor, () => this.activateGalleryCardNormally(record.descriptor.target));
        this.registerGalleryCardOpeners(card, options => this.plugin.openGalleryFileTarget(record.file, { ...options, canvasTarget: record.descriptor?.target }));
        this.cardRenderers.set(card, () => {
            const body = card.createDiv({ cls: 'canvas-preview-body file-card-body' });
            this.renderMedia(body, record.file, record.node?.file || record.file?.name);
        });
        return card;
    }

    // How many 1px grid columns the pane can show. Any card allowed to span more than this
    // makes the grid generate implicit columns past the pane's right edge; grid-auto-flow:dense
    // then packs *other* cards into them and overflow:hidden makes those cards disappear instead
    // of wrapping onto the next row. Clamping every span to this keeps the layout reflowing.
    //
    // Read usable width once per layout frame, never per card. Width changes update
    // existing cards without rebuilding their content or reading canvas files.
    availableCols() {
        const width = this.paneWidthPx || 0;
        return Math.max(2, Math.floor(width));
    }
    clampCols(cols) {
        return Math.max(2, Math.min(cols, this.availableCols()));
    }

    holdGalleryRefreshLayout() {
        const host = this.gridContainer;
        const previous = this._galleryRefreshLayout;
        if (previous && previous.host !== host) this.releaseGalleryRefreshLayout(previous);
        const held = { host, minHeight: previous?.host === host ? previous.minHeight : host.style?.minHeight || "" };
        // Emptying the old grid collapses its scroll range while file reads and
        // sliced packing run. Keep that range alive without restoring a stale
        // scrollTop over navigation made during the refresh.
        const height = host.getBoundingClientRect?.().height || 0;
        if (host.style && height > 0) host.style.minHeight = `${height}px`;
        this._galleryRefreshLayout = held;
        return held;
    }

    releaseGalleryRefreshLayout(held) {
        if (!held || this._galleryRefreshLayout !== held) return;
        if (held.host.style) held.host.style.minHeight = held.minHeight;
        this._galleryRefreshLayout = null;
    }

    async renderGallery() {
        let heldLayout;
        try {
            if (!this.gridContainer || !this.gridContainer.isConnected) return;
            // renderGallery is async (it awaits vault.read) and can be re-triggered by the slider,
            // content changes, or onOpen re-running, so two calls can overlap. Without this
            // guard, an older call resumes after its await and keeps appending cards into a `grid`
            // element a newer call already ripped out with gridContainer.empty() -- those cards land
            // in a detached tree and never appear, which is exactly the "gray screen" symptom for
            // whichever call loses the race.
            const myRenderId = (this.renderId || 0) + 1;
            this.renderId = myRenderId;

            // Start with the usable width; subsequent layout frames keep it current
            // even while this render awaits canvas reads.
            this.paneWidthPx = Math.floor(this.gridContainer.clientWidth);
            heldLayout = this.holdGalleryRefreshLayout();
            this._virtualGallery?.destroy();
            this._virtualGallery = null;
            this._galleryMetadata?.destroy();
            this._galleryMetadata = null;
            if (this._galleryGridCleanup) this._galleryGridCleanup();
            this.clearGalleryCardLayouts();
            this.renderedGalleryCards.clear();
            this.gridContainer.empty();


            // Card content is mounted by the viewport manager, never by an
            // IntersectionObserver that repeatedly destroys it at the boundary.
            this.cardRenderers = new WeakMap();
            this.lazyObserver = { observe() {}, disconnect() {} };

            // Load all .canvas files
            const galleryFolder = resolveGalleryFolder(
                this.app.vault,
                this.plugin.galleryPath,
                import_obsidian.TFolder
            );
            if (galleryFolder.configured && !galleryFolder.valid) {
                this.gridContainer.createDiv({
                    cls: "tagstudio-gallery-path-warning",
                    text: `Gallery Path "${galleryFolder.path}" is not an existing folder. Standalone media and file cards from this path are hidden.`
                });
            }

            const houseFolder = resolveGalleryFolder(
                this.app.vault,
                this.plugin.iconsPath || this.plugin.housePath,
                import_obsidian.TFolder
            );
            if (houseFolder.configured && !houseFolder.valid) {
                this.gridContainer.createDiv({
                    cls: "tagstudio-gallery-path-warning",
                    text: `House Path "${houseFolder.path}" is not an existing folder. Standalone media and file cards from this path are hidden.`
                });
            }
            const grid = this.gridContainer.createDiv({ cls: "canvas-preview-gallery" });
            this.attachGalleryGridInteractions(grid);
            const galleryCardCatalog = new Map();

            // Persistent records describe every eligible card without creating DOM.
            const cardSpecs = [];

            // Canvas groups and text nodes are always sourced from every canvas in the vault.
            // Canvas file nodes are optional, media-only cards; link and non-media file nodes stay hidden.
            const canvasFiles = this.app.vault.getFiles().filter(f => f.extension === 'canvas');

            for (const file of canvasFiles) {
                const inGallery = isPathInGalleryFolder(file.path, galleryFolder.path);
                const inHouse = isPathInGalleryFolder(file.path, houseFolder.path);

                if (this.gallerySettings.hideHouseCards && inHouse) continue;
                if (this.gallerySettings.hideGalleryCards && inGallery) continue;
                if (this.gallerySettings.hideOtherCards && !inHouse && !inGallery) continue;

                const content = await (this.app.vault.cachedRead || this.app.vault.read).call(this.app.vault, file);
                if (this.renderId !== myRenderId) return; // superseded by a newer render while awaiting
                let data;
                try { data = JSON.parse(content); } catch (e) { continue; }
                if (!data.nodes) continue;

                for (const node of data.nodes) {
                    // Reuse this collection for both text matching and the full
                    // group preview. Base-query hits still belong to the group.
                    const children = node.type === 'group'
                        && !this.gallerySettings.hideOtherCards && this.gallerySettings.groupZoom !== 0
                        && isGallerySearchMatch(this.activeSearchHits, this.activeSearchHitMode,
                            file.path, node.id)
                        ? getGalleryGroupContents(node, data.nodes) : undefined;
                    const isSearchMatch = isGallerySearchMatch(
                        this.activeSearchHits,
                        this.activeSearchHitMode,
                        file.path,
                        node.id,
                        node,
                        this.activeNodeSearchClauses,
                        children
                    );

                    if (node.type === 'group') {
                        if (this.gallerySettings.hideOtherCards) continue;
                        const descriptor = this.rememberGalleryCardDescriptor(galleryCardCatalog, file.path, node.id);
                        if (!isSearchMatch || this.gallerySettings.groupZoom === 0 || !descriptor) continue;
                        cardSpecs.push(this.createVirtualGalleryRecord('group', descriptor, node, file.path, null, children));
                    } else if (node.type === 'text') {
                        if (this.gallerySettings.hideOtherCards) continue;
                        const descriptor = this.rememberGalleryCardDescriptor(galleryCardCatalog, file.path, node.id);
                        if (!isSearchMatch || this.gallerySettings.textZoom === 0 || !descriptor) continue;
                        cardSpecs.push(this.createVirtualGalleryRecord('text', descriptor, node, file.path));
                    } else if (node.type === 'file') {
                        const linkFile = node.file
                            ? this.app.metadataCache.getFirstLinkpathDest(node.file, file.path)
                            : null;

                        if (linkFile) {
                            const isGalleryLinked = isPathInGalleryFolder(linkFile.path, galleryFolder.path);
                            const isHouseLinked = isPathInGalleryFolder(linkFile.path, houseFolder.path);

                            if (this.gallerySettings.hideHouseCards && isHouseLinked) continue;
                            if (this.gallerySettings.hideGalleryCards && isGalleryLinked) continue;
                            if (this.gallerySettings.hideOtherCards && !isHouseLinked && !isGalleryLinked) continue;
                        } else if (this.gallerySettings.hideOtherCards) {
                            continue;
                        }

                        const isEligibleGalleryCard = shouldRenderCanvasMediaFileNode(node, linkFile, {
                            showCanvasMediaFileNodes: this.plugin.showCanvasMediaFileNodes,
                            // The catalog deliberately includes cards hidden only by a zero zoom
                            // setting so Cmd/Ctrl+A still means every eligible gallery card.
                            mediaZoom: 1
                        });
                        const descriptor = isEligibleGalleryCard
                            ? this.rememberGalleryCardDescriptor(galleryCardCatalog, file.path, node.id)
                            : null;
                        if (!isSearchMatch || !descriptor || !shouldRenderCanvasMediaFileNode(node, linkFile, {
                            showCanvasMediaFileNodes: this.plugin.showCanvasMediaFileNodes,
                            mediaZoom: this.gallerySettings.mediaZoom
                        })) {
                            continue;
                        }
                        cardSpecs.push(this.createVirtualGalleryRecord('media', descriptor, node, file.path, linkFile));
                    }
                }
            }

            // Process standalone media and files from the settings path. Media is controlled by
            // Media Zoom; every other file type is controlled by File Zoom.
            if ((galleryFolder.configured && galleryFolder.valid) || (houseFolder.configured && houseFolder.valid)) {
                const vaultFiles = this.app.vault.getFiles();
                let houseAvatarLookup;

                for (const file of vaultFiles) {
                    const zoom = this.isGalleryMediaFile(file)
                        ? this.gallerySettings.mediaZoom
                        : this.gallerySettings.fileZoom;
                    const inGallery = isPathInGalleryFolder(file.path, galleryFolder.path);
                    const inHouse = isPathInGalleryFolder(file.path, houseFolder.path);

                    if (this.gallerySettings.hideHouseCards && inHouse) continue;
                    if (this.gallerySettings.hideGalleryCards && inGallery) continue;
                    if (this.gallerySettings.hideOtherCards && !inHouse && !inGallery) continue;

                    if (!(inGallery || inHouse) || file.name.startsWith('.')
                        || (inHouse && file.path.startsWith(`${houseFolder.path}/_templates/`))) continue;
                    if (inHouse && this.plugin.houseFilesystemVersion >= 2) {
                        if (!this.plugin.isCurrentHouseGalleryAvatar) continue;
                        if (!houseAvatarLookup) {
                            const { createHouseFolderEntryLookup } = require('../domain/utils/house-image-avatar.js');
                            houseAvatarLookup = createHouseFolderEntryLookup(
                                this.plugin.db?.data?.entries,
                                this.plugin.housePath,
                                this.plugin.iconsPath || "icons",
                                TAGSTUDIO_VAULT_FILE_SENTINEL
                            );
                        }
                        if (!houseAvatarLookup(file.path)) continue;
                    }
                    const descriptor = this.rememberGalleryCardDescriptor(
                        galleryCardCatalog,
                        TAGSTUDIO_VAULT_FILE_SENTINEL,
                        file.path
                    );
                    const isSearchMatch = isGallerySearchMatch(
                        this.activeSearchHits,
                        this.activeSearchHitMode,
                        TAGSTUDIO_VAULT_FILE_SENTINEL,
                        file.path,
                        null,
                        this.activeNodeSearchClauses
                    );
                    if (zoom === 0 || !isSearchMatch || !descriptor) continue;
                    cardSpecs.push(this.createVirtualGalleryRecord('standalone', descriptor, null, file.path, file));
                }
            }

            if (cardSpecs.length) {
                const { sortGalleryRecords } = require('../gallery/gallery-sort.js');
                const initial = !this.plugin.galleryCardAddedAt;
                const addedAt = this.plugin.galleryCardAddedAt ||= {};
                const changed = sortGalleryRecords(cardSpecs, {
                    mode: this.gallerySettings.gallerySortMode,
                    reverse: this.gallerySettings.gallerySortReverse,
                    vault: this.app.vault, entries: this.plugin.db?.data?.entries || [], addedAt, initial
                });
                if (changed) void this.plugin.saveSettings();
            }

            if (this.renderId === myRenderId) {
                // Selection ranges follow the same order as the visible sorted cards.
                const orderedCatalog = new Map(cardSpecs.map(record => [record.key, record.descriptor]));
                for (const [key, descriptor] of galleryCardCatalog) {
                    if (!orderedCatalog.has(key)) orderedCatalog.set(key, descriptor);
                }
                this.commitGalleryCardCatalog(orderedCatalog);
            }

            // Resolve image geometry before packing. Square placeholders otherwise
            // expose more unknown images on every repack, taking seconds to settle.
            const { prepareGalleryImageDimensions } = require('../gallery/gallery-image-dimensions.js');
            await prepareGalleryImageDimensions(cardSpecs, this.app.vault.adapter,
                () => this.renderId === myRenderId && grid.isConnected);
            if (this.renderId !== myRenderId || !grid.isConnected) return;
            this.startVirtualGallery(grid, cardSpecs);
            await this._virtualGallery?.ready;
            if (this.renderId !== myRenderId || !grid.isConnected) return;

            // Correct scrollbar changes in place after layout, without rebuilding content.
            this.scheduleGalleryLayout();

        } catch (e) {
            console.error("Canvas Tag Studio gallery render failed:", e);
        } finally {
            this.releaseGalleryRefreshLayout(heldLayout);
        }
    }

    applyGroupSpans(card, gw, gh) {
        const groupZoom = this.gallerySettings.groupZoom !== undefined ? this.gallerySettings.groupZoom : 3;
        const groupScaleMultiplier = groupZoom * 0.05;
        // Groups use actual canvas physical dimensions * zoom
        const pixelWidth = Math.ceil(gw * groupScaleMultiplier);
        const pixelHeight = Math.ceil(gh * groupScaleMultiplier);

        const cols = this.clampCols(pixelWidth);
        const rows = Math.max(2, pixelHeight);

        card.style.gridColumnEnd = `span ${cols}`;
        card.style.gridRowEnd = `span ${rows}`;
    }

    applyImageSpans(card, mediaInfo) {
        // Target area is 50,000 at the standard zoom level (3).
        // Scale the target area quadratically based on linear zoom to maintain proportional scaling
        const settingName = mediaInfo.isMedia ? 'mediaZoom' : 'fileZoom';
        const activeZoom = this.gallerySettings[settingName] !== undefined ? this.gallerySettings[settingName] : 3;
        const zoomRatio = activeZoom / 3;
        const targetArea = 50000 * (zoomRatio * zoomRatio);
        const ratio = mediaInfo.ratio || 1;

        const pixelWidth = Math.ceil(Math.sqrt(targetArea * ratio));
        const pixelHeight = Math.ceil(Math.sqrt(targetArea / ratio));

        const cols = this.clampCols(pixelWidth);
        const rows = Math.max(2, pixelHeight);

        card.style.gridColumnEnd = `span ${cols}`;
        card.style.gridRowEnd = `span ${rows}`;
    }

    isGalleryMediaFile(file) {
        return isTagStudioGalleryMediaFile(file);
    }

    renderMinimapCard(grid, group, children, filePath, descriptor) {
        const card = grid.createDiv({ cls: "canvas-preview-card" });
        card.style.cursor = "pointer";
        this.registerGalleryCard(card, descriptor, () => this.activateGalleryCardNormally(descriptor.target));
        this.registerGalleryCardOpeners(card, options => this.plugin.openGalleryCanvasTarget(filePath, group.id, options));

        const gw = group.width || 100;
        const gh = group.height || 100;
        this.registerGalleryCardLayout(card, () => this.applyGroupSpans(card, gw, gh));

        this.cardRenderers.set(card, () => {
            const body = card.createDiv({ cls: "canvas-preview-body" });
            const groupLabel = normalizeCanvasGroupLabel(group.label);
            if (groupLabel) this.renderGroupLabelOverlay(body, groupLabel);

            const bg = body.createDiv({ cls: "minimap-bg" });
            const box = bg.createDiv({ cls: "minimap-group-box" });

            const renderChild = child => {
                const nodeEl = box.createDiv({ cls: `minimap-node type-${child.type}` });
                const left = ((child.x - group.x) / gw) * 100;
                const top = ((child.y - group.y) / gh) * 100;
                const width = (child.width / gw) * 100;
                const height = (child.height / gh) * 100;

                nodeEl.style.left = `${left}%`;
                nodeEl.style.top = `${top}%`;
                nodeEl.style.width = `${width}%`;
                nodeEl.style.height = `${height}%`;

                if (child.type === 'text' && child.text) {
                    let processedText = child.text.replace(/!\[\[(.*?)\]\]/g, (match, linkName) => {
                        const cleanName = linkName.split('|')[0];
                        const linkFile = this.app.metadataCache.getFirstLinkpathDest(cleanName, filePath);
                        if (linkFile) {
                            const ext = linkFile.extension.toLowerCase();
                            if (['png', 'jpg', 'jpeg', 'gif', 'bmp', 'svg', 'webp'].includes(ext)) {
                                const imgUrl = this.app.vault.getResourcePath(linkFile);
                                return `<img src="${imgUrl}" style="max-width:100%; height:auto; display:block;" />`;
                            } else if (['mp4', 'webm', 'mov', 'mkv', 'avi'].includes(ext)) {
                                return `*[Video: ${cleanName}]*`;
                            }
                        }
                        return match;
                    });

                    const groupZoom = this.gallerySettings.groupZoom !== undefined ? this.gallerySettings.groupZoom : 3;
                    const groupScaleMultiplier = groupZoom * 0.05;

                    const innerEl = nodeEl.createDiv();
                    innerEl.style.width = `${child.width}px`;
                    innerEl.style.height = `${child.height}px`;
                    innerEl.style.transform = `scale(${groupScaleMultiplier})`;
                    innerEl.style.transformOrigin = "top left";

                    this.renderGalleryMarkdown(card, processedText, innerEl, filePath);
                } else if (child.type === 'file' && child.file) {
                    const linkFile = this.app.metadataCache.getFirstLinkpathDest(child.file, filePath);
                    if (linkFile && ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'svg', 'webp'].includes(linkFile.extension)) {
                        const imgUrl = this.app.vault.getResourcePath(linkFile);
                        const imgEl = nodeEl.createEl("img");
                        imgEl.src = imgUrl;
                        imgEl.style.width = "100%";
                        imgEl.style.height = "100%";
                        imgEl.style.objectFit = "cover";
                    }
                }
            };
            let nextChild = 0;
            card._resumeGalleryChildren = () => {
                if (card._galleryDisposed || !card.isConnected || nextChild >= children.length) return;
                this.queueGalleryChildWork(card, () => {
                    renderChild(children[nextChild++]);
                    return nextChild < children.length;
                });
            };
            card._resumeGalleryChildren();
        });

        this.lazyObserver.observe(card);
        return card;
    }

    renderGroupLabelOverlay(body, label) {
        body.createDiv({
            cls: "tagstudio-group-label-trigger",
            attr: {
                tabindex: "0",
                "aria-label": `Show group label: ${label}`
            }
        });

        body.createDiv({
            cls: "tagstudio-group-label-overlay",
            text: label,
            attr: { "aria-hidden": "true" }
        });
    }

    renderTextCard(grid, node, filePath, descriptor) {
        const card = grid.createDiv({ cls: "canvas-preview-card canvas-preview-text-card" });
        card.style.cursor = "pointer";
        this.registerGalleryCard(card, descriptor, () => this.activateGalleryCardNormally(descriptor.target));
        this.registerGalleryCardOpeners(card, options => this.plugin.openGalleryCanvasTarget(filePath, node.id, options));

        const canvasWidth = node.width || 250;
        const textZoom = this.gallerySettings.textZoom !== undefined ? this.gallerySettings.textZoom : 3;
        const textScaleMultiplier = textZoom * 0.05;
        let naturalHeight = card._galleryRecord?.naturalHeight || node.height || 100;
        let body, nodeEl;
        const layout = () => {
            const scale = Math.min(textScaleMultiplier, (this.availableCols() - 2) / canvasWidth);
            const width = canvasWidth * scale;
            const height = naturalHeight * scale;
            card.style.gridColumnEnd = `span ${this.clampCols(Math.ceil(width + 2))}`;
            card.style.gridRowEnd = `span ${Math.max(2, Math.ceil(height + 2))}`;
            if (card.dataset.mounted && nodeEl) {
                nodeEl.style.transform = `scale(${scale})`;
                body.style.width = `${width}px`;
                body.style.height = `${height}px`;
            }
        };
        this.registerGalleryCardLayout(card, layout);

        this.cardRenderers.set(card, () => {
            body = card.createDiv({ cls: "canvas-preview-body" });
            body.style.padding = "0";
            body.style.overflow = "hidden";

            nodeEl = body.createDiv({ cls: "canvas-node" });
            nodeEl.style.position = "relative";
            nodeEl.style.width = `${canvasWidth}px`;
            nodeEl.style.transformOrigin = "top left";

            const containerEl = nodeEl.createDiv({ cls: "canvas-node-container" });
            containerEl.style.borderColor = "transparent";
            containerEl.style.borderRadius = "0";
            containerEl.style.boxShadow = "none";
            containerEl.style.background = "transparent";
            const contentEl = containerEl.createDiv({ cls: "canvas-node-content markdown-embed" });
            const embedContentEl = contentEl.createDiv({ cls: "markdown-embed-content" });
            const previewEl = embedContentEl.createDiv({ cls: "markdown-preview-view markdown-rendered" });

            // The gallery preview uses natural height instead of Obsidian's
            // fixed-height scroll viewport. Keep it natural between measurements
            // so late-loading images also resize the element observed below.
            card._galleryPreview = previewEl;
            const measureNaturalHeight = () => previewEl.clientHeight;

            const fit = (measured) => {
                if (card._galleryDisposed || !card.isConnected) return;
                naturalHeight = measured || naturalHeight;
                if (card._galleryRecord && naturalHeight !== card._galleryRecord.naturalHeight) {
                    card._galleryRecord.naturalHeight = naturalHeight;
                    this._virtualGallery?.invalidate();
                }
                nodeEl.style.setProperty("--canvas-node-height", `${naturalHeight}px`);
                nodeEl.style.height = `${naturalHeight}px`;
                layout();
            };

            if (node.text) {
                let processedText = node.text.replace(/!\[\[(.*?)\]\]/g, (match, linkName) => {
                    const cleanName = linkName.split('|')[0];
                    const linkFile = this.app.metadataCache.getFirstLinkpathDest(cleanName, filePath);
                    if (linkFile) {
                        const ext = linkFile.extension.toLowerCase();
                        if (['png', 'jpg', 'jpeg', 'gif', 'bmp', 'svg', 'webp'].includes(ext)) {
                            const imgUrl = this.app.vault.getResourcePath(linkFile);
                            return `<img src="${imgUrl}" style="max-width:100%; height:auto; display:block;" />`;
                        } else if (['mp4', 'webm', 'mov', 'mkv', 'avi'].includes(ext)) {
                            return `*[Video: ${cleanName}]*`;
                        }
                    }
                    return match;
                });
                this.renderGalleryMarkdown(card, processedText, previewEl, filePath);
            }

            fit(naturalHeight);
            const queueMeasurement = () => this.queueGalleryTextMeasurement(card, measureNaturalHeight,
                measured => { if (Math.abs(measured - naturalHeight) > 0.5) fit(measured); });
            queueMeasurement();
            const ro = new ResizeObserver(queueMeasurement);
            ro.observe(previewEl);
            card._ro = ro;
        });

        this.lazyObserver.observe(card);
        return card;
    }

    async renderFileCard(grid, node, filePath, resolvedFile = null, descriptor) {
        const card = grid.createDiv({ cls: "canvas-preview-card" });
        card.style.cursor = "pointer";
        this.registerGalleryCard(card, descriptor, () => this.activateGalleryCardNormally(descriptor.target));

        let mediaInfo = { ratio: 1, width: 300, height: 300 };
        let linkFile = resolvedFile;
        if (node.file) {
            linkFile = linkFile || this.app.metadataCache.getFirstLinkpathDest(node.file, filePath);
            if (linkFile) {
                mediaInfo = await this.getMediaRatio(linkFile);
            }
        }
        this.registerGalleryCardOpeners(card, options => this.plugin.openGalleryFileTarget(linkFile, { ...options, canvasTarget: descriptor?.target }));

        if (this._galleryGridEl !== grid || !card.isConnected) return;
        this.registerGalleryCardLayout(card, () => this.applyImageSpans(card, mediaInfo));

        this.cardRenderers.set(card, () => {
            const body = card.createDiv({ cls: "canvas-preview-body file-card-body" });
            if (linkFile) {
                this.renderMedia(body, linkFile, node.file);
            }
        });

        this.lazyObserver.observe(card);
        return card;
    }

    async getMediaRatio(file, signal) {
        const mediaKind = getGalleryMediaKind(file);
        const result = { ratio: 1, width: 300, height: 300, isMedia: mediaKind !== null };
        if (signal?.aborted || (mediaKind !== 'image' && mediaKind !== 'video')) return result;
        const element = mediaKind === 'image' ? new Image() : document.createElement('video');
        if (mediaKind === 'video') element.preload = 'metadata';
        await new Promise(resolve => {
            let timer;
            const done = () => {
                window.clearTimeout(timer);
                element.onload = element.onerror = element.onloadedmetadata = null;
                signal?.removeEventListener('abort', done);
                resolve();
            };
            element.onload = element.onloadedmetadata = element.onerror = done;
            signal?.addEventListener('abort', done, { once: true });
            timer = window.setTimeout(done, 5000);
            element.src = this.app.vault.getResourcePath(file);
        });
        const width = element.naturalWidth || element.videoWidth;
        const height = element.naturalHeight || element.videoHeight;
        if (width > 0 && height > 0 && !signal?.aborted) Object.assign(result, { ratio: width / height, width, height });
        element.removeAttribute('src');
        if (mediaKind === 'video') element.load();
        return signal?.aborted ? null : result;
    }

    async renderStandaloneFileCard(grid, file, descriptor) {
        const card = grid.createDiv({ cls: "canvas-preview-card" });
        card.style.cursor = "pointer";
        this.registerGalleryCard(card, descriptor, () => this.activateGalleryCardNormally(descriptor.target));
        this.registerGalleryCardOpeners(card, options => this.plugin.openGalleryFileTarget(file, options));

        const mediaInfo = await this.getMediaRatio(file);
        if (this._galleryGridEl !== grid || !card.isConnected) return;
        this.registerGalleryCardLayout(card, () => this.applyImageSpans(card, mediaInfo));

        this.cardRenderers.set(card, () => {
            const body = card.createDiv({ cls: "canvas-preview-body file-card-body" });
            this.renderMedia(body, file, file.name);
        });

        this.lazyObserver.observe(card);
        return card;
    }

    renderMedia(container, file, fallbackText) {
        if (!file) {
            container.innerText = `[[${fallbackText}]]`;
            return;
        }

        const ext = file.extension.toLowerCase();
        const url = this.app.vault.getResourcePath(file);
        const mediaKind = getGalleryMediaKind(file);

        if (mediaKind === 'image') {
            const el = container.createEl("img");
            el.src = url;
            el.style.width = "100%";
            el.style.height = "100%";
            el.style.objectFit = "cover";
        } else if (mediaKind === 'video') {
            const el = container.createEl("video", { cls: "tagstudio-gallery-video" });
            el.src = url;
            el.controls = true;
            el.preload = "metadata";
            el.style.width = "100%";
            el.style.height = "100%";
            el.style.objectFit = "contain";
            // Video controls must not select the containing gallery card.
            el.addEventListener('pointerdown', (event) => event.stopPropagation());
            el.addEventListener('click', (event) => event.stopPropagation());
        } else if (['mp3', 'wav'].includes(ext)) {
            const el = container.createEl("audio");
            el.src = url;
            el.controls = true;
            el.style.width = "100%";
        } else {
            container.style.position = "relative";
            container.style.display = "flex";
            container.style.alignItems = "center";
            container.style.justifyContent = "center";
            container.style.padding = "10px";
            container.style.textAlign = "center";
            container.style.wordBreak = "break-word";
            container.style.color = "var(--text-normal)";

            const bgIcon = container.createDiv();
            bgIcon.style.position = "absolute";
            bgIcon.style.top = "50%";
            bgIcon.style.left = "50%";
            bgIcon.style.transform = "translate(-50%, -50%)";
            bgIcon.style.opacity = "0.08";
            bgIcon.style.width = "60%";
            bgIcon.style.height = "60%";
            bgIcon.style.pointerEvents = "none";
            bgIcon.style.display = "flex";
            bgIcon.style.alignItems = "center";
            bgIcon.style.justifyContent = "center";

            const getOnlineIconForExt = (e) => {
                if (e === "pdf") return "https://upload.wikimedia.org/wikipedia/commons/8/87/PDF_file_icon.svg";
                if (e === "md" || e === "markdown") return "https://obsidian.md/favicon.ico";
                const base = "https://raw.githubusercontent.com/PKief/vscode-material-icon-theme/main/icons";
                if (['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'ico'].includes(e)) return `${base}/image.svg`;
                if (e === "svg") return `${base}/svg.svg`;
                if (['ttf', 'otf', 'woff', 'woff2'].includes(e)) return `${base}/font.svg`;
                if (['zip', 'rar', '7z', 'tar', 'gz'].includes(e)) return `${base}/zip.svg`;
                if (['json'].includes(e)) return `${base}/json.svg`;
                if (['csv', 'xls', 'xlsx'].includes(e)) return `${base}/table.svg`;
                if (['doc', 'docx'].includes(e)) return `${base}/word.svg`;
                if (['mp4', 'webm', 'mov', 'avi', 'mkv'].includes(e)) return `${base}/video.svg`;
                if (['mp3', 'wav', 'ogg', 'flac'].includes(e)) return `${base}/audio.svg`;
                if (['txt', 'rtf'].includes(e)) return `${base}/document.svg`;
                if (['js', 'jsx'].includes(e)) return `${base}/javascript.svg`;
                if (['ts', 'tsx'].includes(e)) return `${base}/typescript.svg`;
                if (['css'].includes(e)) return `${base}/css.svg`;
                if (['html', 'htm'].includes(e)) return `${base}/html.svg`;
                return `${base}/file.svg`;
            };

            const imgEl = bgIcon.createEl("img", { attr: { src: getOnlineIconForExt(ext) } });
            imgEl.style.width = "100%";
            imgEl.style.height = "100%";
            imgEl.style.objectFit = "contain";

            const textEl = container.createSpan();
            textEl.innerText = file.name;
            textEl.style.zIndex = "1";
        }
    }

    async onClose() {
        await this.flushGallerySearchSave();
        if (this._reactViewHost) {
            this._reactViewHost.unmount();
            this._reactViewHost = null;
        } else {
            this.teardownGalleryHost(this.gridContainer);
        }
        this.selectedGalleryCardKeys.clear();
        if (this.plugin && typeof this.plugin.clearFocusedGalleryCard === "function") {
            this.plugin.clearFocusedGalleryCard(this);
        }
        if (this.plugin.gallerySelectionOwner === this) {
            this.plugin.gallerySelectionOwner = null;
        }
    }
}

module.exports = {
    TAGSTUDIO_PREVIEW_GALLERY_VIEW_TYPE,
    CardGalleryView
};
