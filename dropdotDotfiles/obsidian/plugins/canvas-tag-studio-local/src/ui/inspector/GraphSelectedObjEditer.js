const { renderNodeCreatedAt } = require("./node-created-at.js");
const { CREATED_AT_KEY } = require("../../domain/node-created-at.js");
const { EDIT_HISTORY_KEYS, trackEntryInspector } = require("../../domain/services/entry-edit-history.js");
const { renderEntryEditHistory } = require("./entry-edit-history.js");
const { Notice } = require("obsidian");
const { renameNamedNodeFromEditor, refreshRenamedNodes } = require("../named-node-rename.js");
const { HouseImageAvatarModal } = require("../../modals/HouseImageAvatarModal.js");
const { focusedImageEntryEligibility, focusedImageMatchesExpected } = require("../../domain/utils/house-image-avatar.js");
const {
  CANVAS_DEFAULT_AVATAR_KEY,
  ENTRY_SYSTEM_PROPERTY_KEYS,
  ENTRY_SYSTEM_METADATA_KEYS,
  entrySystemMetadataRows,
  normalizeEntryAvatar
} = require("../../domain/utils/entry-avatar.js");
const { ENTRY_NAME_OVERRIDE_KEY } = require("../../domain/utils/entry-name.js");
const {
  PROPERTY_TYPES: TAGSTUDIO_PROPERTY_TYPES,
  LABEL_PROPERTY_TEMPLATES_KEY: TAGSTUDIO_LABEL_PROPERTY_TEMPLATES_KEY,
  LABEL_PROPERTY_TEMPLATE_ORDER_KEY: TAGSTUDIO_LABEL_PROPERTY_TEMPLATE_ORDER_KEY,
  normalizePropertyType: _tsNormalizePropertyType,
  supportsListPropertyType: _tsSupportsListPropertyType,
  coercePropertyValue: _tsCoercePropertyValue,
  coerceListPropertyValues: _tsCoerceListPropertyValues,
  typedPropertyRows: _tsTypedPropertyRowsFromData,
  buildTypedProperties: _tsBuildTypedPropertiesFromRows,
  collectPropertySuggestions: _tsCollectPropertySuggestions,
  normalizeTemplateLabel: _tsNormalizeTemplateLabel,
  normalizeLabelPropertyTemplates: _tsNormalizeLabelPropertyTemplates
} = require("../../typed-properties.js");
const { createSharedPropertySchemaController } = require("../../domain/services/shared-property-schema.js");
const { getGlobalRelations, relationName } = require("../../domain/services/global-relation-rename-service.js");
const {
  reverseFullGraphEdge,
  updateFullGraphEdge,
  removeFullGraphEdge
} = require("../../domain/full-graph-mutations.js");

/**
 * Builds the inspector that edits whichever graph object is currently selected.
 * The spelling is retained intentionally as requested by the module name.
 */
function createGraphSelectedObjEditer(dependencies) {
  const {
    TagAutocompleteController,
    TAGSTUDIO_DEFAULT_REL_TYPE,
    TAGSTUDIO_DEFAULT_ISA_LABEL,
    tagStudioNormalizeRelType,
    tagStudioNormalizeIsaLabel,
    tagStudioNormalizeTagEntryLabel,
    tagStudioSameEntryId
  } = dependencies;

  function renderGraphSelectedObjEditer(containerEl, plugin, state) {
    if (!containerEl || !state) return;
    containerEl.empty();
    if (state.type === "node") _tsRenderNodeInspector(containerEl, plugin, state.tagDef, state);
    else if (state.type === "entry") _tsRenderEntryInspector(containerEl, plugin, state);
    else if (state.type === "edge") _tsRenderEdgeInspector(containerEl, plugin, state);
  }
  
  function _tsRenderEntryInspector(containerEl, plugin, state) {
    const selectedEntry = (state && state.entry) || {};
    const selectedId = selectedEntry.entryId != null ? selectedEntry.entryId : selectedEntry.id;
    const storedEntry = (plugin && plugin.db && plugin.db.data && plugin.db.data.entries || [])
      .find((candidate) => tagStudioSameEntryId(candidate.id, selectedId));
    // Graph selection can carry a filename or ID display fallback. Only the
    // authoritative Entry may populate the editable name/property fields.
    const entry = Object.assign({}, selectedEntry, storedEntry || {});
    const header = containerEl.createDiv({ cls: "tagstudio-inspector-header tagstudio-node-inspector-header" });
    const titleEl = header.createEl("span", { cls: "tagstudio-inspector-title" });
    titleEl.appendText("Entry Details");
    const entryIdVal = entry.entryId != null ? entry.entryId : (entry.id != null ? entry.id : "");
    if (entryIdVal) {
      const entryIdEl = titleEl.createEl("span", {
        text: "Entry ID: " + entryIdVal,
        cls: "tagstudio-empty",
        attr: {
          title: "Copy Entry ID",
          style: "font-size:11px;margin-left:8px;font-weight:400;white-space:nowrap;cursor:pointer;"
        }
      });
      entryIdEl.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(String(entryIdVal));
          new Notice("Entry ID copied.");
        } catch (error) {
          new Notice("Could not copy Entry ID.");
        }
      });
    }

    if (entryIdVal || entry.temporaryCanvasRoot) trackEntryInspector(plugin, {
      entryId: entryIdVal,
      marker: header,
      record: entry.temporaryCanvasRoot ? () => require("../../graph/views/canvas-sidebar-root.js")
        .editTemporaryCanvasRoot(state.editorView, "Record Canvas Entry edit", require("../../domain/services/entry-edit-history.js").appendEntryEdit) : null,
      refresh: (updatedEntry) => renderGraphSelectedObjEditer(containerEl, plugin, { ...state, entry: updatedEntry })
    });
    if (entryIdVal) renderEntryEditHistory(containerEl, plugin.db, entry, entryIdVal);
    const actions = header.createDiv({ cls: "tagstudio-inspector-actions" });
    const temporaryCard = entry.temporaryCanvasRoot && state.editorView?.renderer?.config?.temporaryCanvasRoot;
    const imageEligibility = focused => temporaryCard && focused?.target?.canvasPath === temporaryCard.canvasPath
      && String(focused.target.nodeId) === String(temporaryCard.node.id) ? { ok: true } : focusedImageEntryEligibility(entryIdVal, focused);
    if ((entryIdVal || temporaryCard) && plugin && typeof plugin.getFocusedHouseGalleryImage === "function" && typeof plugin.assignFocusedImageAvatarToEntry === "function") {
      const avatarBtn = actions.createEl("button", {
        text: "Set House Image", cls: "tagstudio-inspector-btn",
        attr: { type: "button", disabled: "true", title: "Select a House image card in the gallery first" }
      });
      void plugin.getFocusedHouseGalleryImage().then((focused) => {
        if (!avatarBtn.isConnected) return;
        const eligibility = imageEligibility(focused);
        if (!eligibility.ok) {
          avatarBtn.title = eligibility.reason === "no_entry"
            ? "The focused House image does not have an Entry"
            : eligibility.reason === "entry_mismatch"
              ? "Select this Entry's own image card in the gallery"
              : "Select exactly one House image card in the gallery";
          return;
        }
        avatarBtn.removeAttribute("disabled");
        avatarBtn.title = "Crop and use this Entry's own House image";
      }).catch(() => {});
      avatarBtn.addEventListener("click", async () => {
        const focused = await plugin.getFocusedHouseGalleryImage();
        const eligibility = imageEligibility(focused);
        if (!eligibility.ok) {
          const message = eligibility.reason === "no_entry"
            ? "The focused House image does not have an Entry."
            : eligibility.reason === "entry_mismatch"
              ? "The focused gallery image is not this Entry's own image."
              : "Select exactly one House image card first.";
          new Notice(message);
          return;
        }
        new HouseImageAvatarModal(plugin.app, focused.imageUrl, async (avatar) => {
          const expected = {
            selectionKey: focused.selectionKey,
            imagePath: focused.imagePath
          };
          let result;
          if (temporaryCard) {
            const current = await plugin.getFocusedHouseGalleryImage();
            if (!imageEligibility(current).ok || !focusedImageMatchesExpected(current, expected)) result = { ok: false, reason: "focus_changed" };
            else {
              const record = normalizeEntryAvatar({ ...avatar, imagePath: current.imagePath });
              const ok = record && require("../../graph/views/canvas-sidebar-root.js")
                .editTemporaryCanvasRoot(state.editorView, "Set Canvas Entry avatar", (db, id) => db.updateEntryAvatar(id, record));
              result = { ok };
            }
          } else result = await plugin.assignFocusedImageAvatarToEntry(entryIdVal, avatar, expected);
          if (!result || !result.ok) {
            const message = result && result.reason === "focus_changed"
              ? "Gallery focus changed. Select this Entry's image and try again."
              : result && result.reason === "entry_mismatch"
                ? "The focused gallery image is not this Entry's own image."
                : "Could not verify the saved House image.";
            new Notice(message);
            return;
          }
          const view = _tsGetGraphEditorView(plugin, state && state.editorView);
          if (view && typeof view.clearInspector === "function") view.clearInspector();
          if (view && view.renderer && typeof view.renderer.invalidateNodeImage === "function") {
            view.renderer.invalidateNodeImage(focused.imagePath);
          }
          if (view && typeof view.refresh === "function") view.refresh(true);
          new Notice("House image set.");
        }).open();
      });
    }
    if (entryIdVal) {
      const removeBtn = actions.createEl("button", { text: "Remove", cls: "tagstudio-inspector-btn tagstudio-inspector-btn-danger" });
      removeBtn.setAttribute("data-graph-remove-action", "node");
      removeBtn.addEventListener("click", () => {
        const view = _tsGetGraphEditorView(plugin, state && state.editorView);
        if (view && view.session && typeof view.deleteNode === "function") {
          view.deleteNode(entryIdVal);
          return;
        }
        if (!plugin.db || typeof plugin.db.deleteEntryById !== "function") {
          new Notice("Could not remove this Entry: database is unavailable.");
          return;
        }

        const dbData = plugin.db.data;
        const idStr = String(entryIdVal);
        let isConnected = false;
        if (dbData) {
          if (dbData.fields && dbData.fields.some(row => String(row.entry_id) === idStr || String(row.value_entry_id) === idStr)) {
            isConnected = true;
          }
          if (!isConnected && dbData.full_graph && Array.isArray(dbData.full_graph.edges)) {
            isConnected = dbData.full_graph.edges.some(edge => String(edge.source_id) === idStr || String(edge.target_id) === idStr);
          }
        }
        if (isConnected) {
          if (view && typeof view._entryId !== "undefined" && String(view._entryId) !== idStr) {
            console.log("GraphSelectedObjEditer Remove: Check connection from", String(view._entryId), "to", idStr);
            const { removeFullGraphEdge } = require("../../domain/full-graph-mutations.js");
            let fullGraphState = null;
            if (typeof view._graphState === "function") fullGraphState = view._graphState();
            else if (typeof view.graphState === "function") fullGraphState = view.graphState();
            else if (plugin.db && typeof plugin.db.getFullGraphState === "function") fullGraphState = plugin.db.getFullGraphState();
            
            if (fullGraphState && Array.isArray(fullGraphState.edges)) {
              const cleanId = (id) => String(id).replace(/^(entry|tag|graph):/, '');
              const vEntryId = cleanId(view._entryId);
              const iStr = cleanId(idStr);

              const edge = fullGraphState.edges.find(e => {
                const sourceId = cleanId(e.source_id);
                const targetId = cleanId(e.target_id);
                return (sourceId === vEntryId && targetId === iStr) || (targetId === vEntryId && sourceId === iStr);
              });
              console.log("GraphSelectedObjEditer Remove: Found edge:", edge);
              if (edge) {
                const clonedState = JSON.parse(JSON.stringify(fullGraphState));
                const removed = removeFullGraphEdge(clonedState, edge.id);
                console.log("GraphSelectedObjEditer Remove: Edge removed from cloned state:", removed);
                if (removed && removed.ok) {
                  let saved = false;
                  if (typeof view.saveGraphState === "function") saved = !!view.saveGraphState(clonedState);
                  else if (plugin.db && typeof plugin.db.setFullGraphState === "function") saved = !!plugin.db.setFullGraphState(clonedState);
                  console.log("GraphSelectedObjEditer Remove: Saved full graph state:", saved);
                  if (saved) {
                    new Notice("Removed connection to this entry.");
                    if (typeof view.clearInspector === "function") view.clearInspector();
                    if (typeof plugin.refreshSidebarViews === "function") plugin.refreshSidebarViews();
                    if (typeof view._refreshGraph === "function") view._refreshGraph();
                    return;
                  }
                }
              }
            } else {
              console.log("GraphSelectedObjEditer Remove: No fullGraphState edges found.");
            }
          }

          let removedFromGraph = false;
          if (plugin.db && typeof plugin.db.getFullGraphState === "function" && typeof plugin.db.setFullGraphState === "function") {
            const gState = plugin.db.getFullGraphState();
            if (gState) {
              const originalNodeCount = (gState.nodes || []).length;
              const originalEdgeCount = (gState.edges || []).length;
              gState.nodes = (gState.nodes || []).filter(n => String(n.id) !== idStr && String(n.rawId) !== idStr);
              gState.edges = (gState.edges || []).filter(e => String(e.source_id) !== idStr && String(e.target_id) !== idStr);
              if (gState.nodes.length < originalNodeCount || gState.edges.length < originalEdgeCount) {
                plugin.db.setFullGraphState(gState);
                removedFromGraph = true;
              }
            }
          }
          if (view && view.canvas && typeof view.canvas.removeNode === "function" && state && state.nodeKey) {
             const canvasNode = view.canvas.nodes.get(state.nodeKey);
             if (canvasNode) {
                 view.canvas.removeNode(canvasNode);
                 view.canvas.requestSave();
                 removedFromGraph = true;
             }
          }
          if (view && view.renderer && Array.isArray(view.renderer.nodes)) {
             view.renderer.nodes = view.renderer.nodes.filter(n => String(n.id) !== idStr && String(n.rawId) !== idStr);
             view.renderer.edges = (view.renderer.edges || []).filter(e => String(e.source) !== idStr && String(e.target) !== idStr && String(e.source.id) !== idStr && String(e.target.id) !== idStr);
             if (typeof view.renderer.simulationRestart === "function") view.renderer.simulationRestart();
             removedFromGraph = true;
          }
          
          new Notice("Removed from graph (kept in database because it has connections).");
          if (view && typeof view.clearInspector === "function") view.clearInspector();
          // We intentionally skip refresh() here so dynamically generated nodes don't immediately reappear.
          return;
        }

        let removed = false;
        try {
          removed = !!plugin.db.deleteEntryById(entryIdVal);
        } catch (error) {
          console.error("Canvas Tag Studio failed to remove Entry:", error);
        }
        if (!removed) {
          new Notice("Could not remove this Entry.");
          return;
        }
        if (view && typeof view.clearInspector === "function") view.clearInspector();
        if (view && typeof view._refreshGraph === "function") view._refreshGraph();
        else if (view && typeof view.refresh === "function") view.refresh();
        if (typeof plugin.refreshFullGraphPages === "function") plugin.refreshFullGraphPages();
        if (typeof plugin.refreshSidebarViews === "function") plugin.refreshSidebarViews();
      });
    }

    const wrap = containerEl.createDiv({ cls: "tagstudio-props-wrap" });
    const entryPropertyColumns = _tsCreateLinkedPropertyDivider(plugin);

    _tsRenderInspectorLabelField(wrap, plugin, {
      fieldLabel: "Label",
      value: "Entry",
      placeholder: "Entry",
      onChange: () => {},
      onBlur: () => {},
      onAccept: () => {}
    });

    _tsRenderEntrySystemMetadata(wrap, plugin, entry, entryPropertyColumns);

    const customProps = Object.assign({}, entry.properties || {});
    delete customProps.id;
    delete customProps["<id>"];
    delete customProps["_id"];
    for (const key of [...ENTRY_SYSTEM_METADATA_KEYS, ...EDIT_HISTORY_KEYS]) delete customProps[key];
    delete customProps.__tagstudio_avatar;
    delete customProps[ENTRY_NAME_OVERRIDE_KEY];
    delete customProps[CANVAS_DEFAULT_AVATAR_KEY];

    const sharedTemplates = _tsLabelPropertyTemplates(plugin);
    const templateLabel = "Entry";
    const rawOrder = plugin && plugin.db && plugin.db.data && plugin.db.data._metaProperties
      ? plugin.db.data._metaProperties[TAGSTUDIO_LABEL_PROPERTY_TEMPLATE_ORDER_KEY] || {}
      : {};
    const schemaController = createSharedPropertySchemaController({
      label: templateLabel,
      templates: sharedTemplates,
      rawOrder,
      metadataKey: TAGSTUDIO_PROPERTY_TYPES_KEY,
      reservedKeys: [
        "label", "name", "id", "<id>", "_id", "entryId", "entry_id",
        "__tagstudio_avatar", ENTRY_NAME_OVERRIDE_KEY, CANVAS_DEFAULT_AVATAR_KEY, ...ENTRY_SYSTEM_METADATA_KEYS, ...EDIT_HISTORY_KEYS
      ],
      listPeers: () => plugin && plugin.db && plugin.db.data && Array.isArray(plugin.db.data.entries) ? plugin.db.data.entries : [],
      peerLabel: () => templateLabel,
      peerProperties: (peer) => peer && peer.properties || {},
      savePeerProperties: (peer, properties) => plugin && plugin.db && typeof plugin.db.updateEntryById === "function"
        ? plugin.db.updateEntryById(peer.id, { properties })
        : false,
      // Persisted templates are authoritative. Otherwise deleting a shared
      // row would immediately rediscover it from another Entry's value.
      discoverPeerFields: false,
      persistTemplates: (templates, order) => _tsSaveLabelPropertyTemplates(plugin, templates, order),
      notify: (message) => new Notice(message)
    });

    // Entry names are canonical top-level fields, not custom properties.
    // Keep this fixed row separate so the typed-property serializer does not
    // persist a duplicate `properties.name` value.
    const rows = [
      { key: "name", value: entry.name || "", fixed: true, placeholder: "entry name" },
      ..._tsTypedPropertyRows(customProps, [
        "label", "name", "id", "<id>", "_id", "entryId", "entry_id",
        "__tagstudio_avatar", ENTRY_NAME_OVERRIDE_KEY, CANVAS_DEFAULT_AVATAR_KEY, ...ENTRY_SYSTEM_METADATA_KEYS, ...EDIT_HISTORY_KEYS
      ], schemaController.fields)
    ];
    let lastInspectorName = String(entry.name || "").trim();

    const onSave = (updatedRows) => {
      const currentRows = updatedRows || rows;
      const nameRow = currentRows.find((row) => row.fixed && row.key === "name");
      let updatedName = String(nameRow && nameRow.value != null ? nameRow.value : "").trim();
      const nameEdited = updatedName !== lastInspectorName;
      const typedProperties = _tsBuildTypedProperties(currentRows);
      if (typedProperties.error) {
        new Notice(`Could not save property: ${typedProperties.error}`);
        return false;
      }
      for (const k of Object.keys(customProps)) delete customProps[k];
      Object.assign(customProps, typedProperties.properties);
      // Normal property saves replace the complete property object. Restore
      // managed values so the read-only System metadata rows are never lost.
      const currentEntry = plugin && plugin.db && plugin.db.data && Array.isArray(plugin.db.data.entries)
        ? plugin.db.data.entries.find((candidate) => tagStudioSameEntryId(candidate && candidate.id, entryIdVal))
        : entry;
      for (const key of [...ENTRY_SYSTEM_PROPERTY_KEYS, ...EDIT_HISTORY_KEYS]) {
        if (Object.prototype.hasOwnProperty.call(currentEntry && currentEntry.properties || {}, key)) {
          customProps[key] = currentEntry.properties[key];
        }
      }
      if (currentEntry && currentEntry.properties && currentEntry.properties[ENTRY_NAME_OVERRIDE_KEY] === true) {
        customProps[ENTRY_NAME_OVERRIDE_KEY] = true;
      }
      const persistedName = String(currentEntry && currentEntry.name != null ? currentEntry.name : entry.name || "").trim();
      // Another inspector may have renamed the group while this one stayed
      // open. A property-only save must retain that committed name.
      if (!nameEdited) updatedName = persistedName;
      if (updatedName !== persistedName) customProps[ENTRY_NAME_OVERRIDE_KEY] = true;
      delete customProps.id;
      delete customProps["<id>"];
      delete customProps["_id"];
      delete customProps.entryId;
      delete customProps.entry_id;

      // Entry names are stored on the Entry record itself. Persist the complete
      // Entry update here instead of delegating to a graph surface: both
      // sidebar widgets historically reported success even when their save
      // adapter did not commit the name change.
      if (!plugin || !plugin.db || typeof plugin.db.updateEntryById !== "function") {
        new Notice("Could not save Entry: database is unavailable.");
        return false;
      }
      let saved = false;
      try {
        if (entry.temporaryCanvasRoot) {
          const properties = { ...customProps };
          delete properties[ENTRY_NAME_OVERRIDE_KEY];
          saved = require("../../graph/views/canvas-sidebar-root.js")
            .saveTemporaryCanvasRoot(state.editorView, updatedName, properties);
        } else if (updatedName !== persistedName) {
          const result = renameNamedNodeFromEditor(plugin, { entityType: "entry", rawId: entryIdVal }, updatedName,
            { properties: Object.assign({}, customProps) });
          if (!result.ok) return false;
          saved = true;
        } else {
          saved = !!plugin.db.updateEntryById(entryIdVal, {
            name: updatedName,
            properties: Object.assign({}, customProps)
          });
        }
      } catch (error) {
        console.error("Canvas Tag Studio failed to save Entry:", error);
      }
      if (!saved) {
        new Notice("Could not save Entry name.");
        return false;
      }

      entry.name = updatedName;
      lastInspectorName = updatedName;
      if (nameRow) nameRow.value = updatedName;
      if (updatedName !== persistedName) refreshRenamedNodes(plugin);
      const view = _tsGetGraphEditorView(plugin, state && state.editorView);
      if (view && typeof view._refreshGraph === "function") view._refreshGraph();
      else if (view && typeof view.refresh === "function") view.refresh(true);
      return true;
    };

    _tsMakePropsTable(wrap, plugin, rows, onSave, {
      typed: true,
      allowLists: true,
      onSchemaChange: schemaController.update,
      linkedPropertyDivider: entryPropertyColumns
    });
  }

  function _tsRenderEntrySystemMetadata(containerEl, plugin, entry, linkedPropertyDivider) {
    renderNodeCreatedAt(containerEl, entry.properties);
    const section = containerEl.createEl("details", { cls: "tagstudio-entry-system-metadata" });
    section.createEl("summary", { text: "System metadata" });
    const table = section.createEl("table", { cls: "tagstudio-props-table is-typed tagstudio-entry-system-metadata-table" });
    const propertyRatio = _tsPropertyColumnRatios(plugin).property;
    const colgroup = table.createEl("colgroup");
    colgroup.createEl("col", { cls: "tagstudio-props-drag-col" });
    const propertyCol = colgroup.createEl("col");
    const valueCol = colgroup.createEl("col");
    propertyCol.style.width = `${propertyRatio * 100}%`;

    const header = table.createEl("tr", { cls: "tagstudio-props-header" });
    header.createEl("th", { text: "", cls: "tagstudio-props-drag-th" });
    const propertyHeader = header.createEl("th", { text: "Property", cls: "tagstudio-props-resizable-header" });
    header.createEl("th", { text: "Value" });

    const resizeBy = (delta, startProperty, startValue) => {
      const minWidth = 64;
      const nextProperty = Math.max(minWidth, Math.min(startProperty + startValue - minWidth, startProperty + delta));
      propertyCol.style.width = `${nextProperty}px`;
      valueCol.style.width = `${startProperty + startValue - nextProperty}px`;
      if (linkedPropertyDivider) linkedPropertyDivider.setWidth(metadataColumns, nextProperty);
    };
    const metadataColumns = {
      isMain: false,
      isConnected: () => propertyHeader.isConnected,
      getWidth: () => propertyHeader.getBoundingClientRect().width,
      applyWidth: (nextProperty) => {
        const currentProperty = propertyHeader.getBoundingClientRect().width;
        const currentValue = header.children[2].getBoundingClientRect().width;
        if (currentProperty <= 0 || currentValue <= 0) {
          propertyCol.style.width = `${nextProperty}px`;
          valueCol.style.width = "";
          return;
        }
        const minWidth = 64;
        const boundedProperty = Math.max(minWidth, Math.min(currentProperty + currentValue - minWidth, nextProperty));
        propertyCol.style.width = `${boundedProperty}px`;
        valueCol.style.width = `${Math.max(minWidth, currentValue - (boundedProperty - currentProperty))}px`;
      }
    };
    if (linkedPropertyDivider) linkedPropertyDivider.register(metadataColumns);
    const resizer = propertyHeader.createEl("span", {
      cls: "tagstudio-props-column-resizer",
      attr: {
        role: "separator",
        tabindex: "0",
        title: "Drag to resize Property and Value columns",
        "aria-label": "Resize Property and Value columns"
      }
    });
    resizer.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      const startX = event.clientX;
      const startProperty = propertyHeader.getBoundingClientRect().width;
      const valueHeader = header.children[2];
      const startValue = valueHeader.getBoundingClientRect().width;
      const doc = table.ownerDocument;
      table.addClass("is-resizing-columns");
      const move = (moveEvent) => resizeBy(moveEvent.clientX - startX, startProperty, startValue);
      const finish = () => {
        doc.removeEventListener("pointermove", move);
        doc.removeEventListener("pointerup", finish);
        doc.removeEventListener("pointercancel", finish);
        table.removeClass("is-resizing-columns");
        if (linkedPropertyDivider) linkedPropertyDivider.save();
        else _tsSaveSharedPropertyRatio(plugin, propertyHeader, valueHeader);
      };
      doc.addEventListener("pointermove", move);
      doc.addEventListener("pointerup", finish);
      doc.addEventListener("pointercancel", finish);
    });
    resizer.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const step = event.shiftKey ? 32 : 8;
      const valueHeader = header.children[2];
      resizeBy(event.key === "ArrowLeft" ? -step : step, propertyHeader.getBoundingClientRect().width, valueHeader.getBoundingClientRect().width);
      if (linkedPropertyDivider) linkedPropertyDivider.save();
      else _tsSaveSharedPropertyRatio(plugin, propertyHeader, valueHeader);
    });

    for (const metadata of entrySystemMetadataRows(entry)) {
      const row = table.createEl("tr");
      row.createEl("td", { cls: "tagstudio-property-drag-handle", text: "" });
      const keyCell = row.createEl("td", { cls: "tagstudio-props-key" });
      keyCell.createEl("span", {
        text: metadata.key,
        attr: { style: "color:var(--text-muted);font-size:12px;display:block;padding:4px 0;" }
      });
      const valueCell = row.createEl("td", { cls: "tagstudio-props-val" });
      valueCell.createEl("input", {
        type: "text",
        value: metadata.value,
        cls: "tagstudio-props-input",
        attr: { readonly: "readonly", style: "color:var(--text-muted);cursor:not-allowed;" }
      });
    }
  }
  
  function _tsGetGraphEditorView(plugin, preferredView) {
    if (preferredView) return preferredView;
    if (plugin.hierarchyWidgetEditorView) return plugin.hierarchyWidgetEditorView;
    return null;
  }
  
  const TAGSTUDIO_PROPERTY_TYPES_KEY = "__tagstudio_property_types";
  
  function _tsTypedPropertyRows(properties, excludedKeys, templateFields) {
    return _tsTypedPropertyRowsFromData(properties, excludedKeys, TAGSTUDIO_PROPERTY_TYPES_KEY, templateFields);
  }
  
  function _tsBuildTypedProperties(rows) {
    return _tsBuildTypedPropertiesFromRows(rows, TAGSTUDIO_PROPERTY_TYPES_KEY);
  }
  
  function _tsAllKnownLabels(plugin) {
    const labels = new Set(["Tag"]);
    if (plugin && plugin.db && plugin.db.data) {
      if (Array.isArray(plugin.db.data.tags)) {
        for (const tag of plugin.db.data.tags) {
          const lbl = tag && tag.label ? String(tag.label).trim() : "";
          if (lbl) labels.add(lbl);
        }
      }
      const meta = plugin.db.data._metaProperties;
      const rawTemplates = meta && meta[TAGSTUDIO_LABEL_PROPERTY_TEMPLATES_KEY];
      if (rawTemplates && typeof rawTemplates === "object") {
        for (const lbl of Object.keys(rawTemplates)) {
          const clean = String(lbl || "").trim();
          if (clean) labels.add(clean);
        }
      }
    }
    return Array.from(labels).filter(Boolean).sort((a, b) => a.localeCompare(b));
  }
  
  function _tsPropertyValueSuggestions(plugin, row) {
    if (row && typeof row.getSuggestions === "function") {
      return row.getSuggestions();
    }
    if (!row || !row.key) return [];
    const cleanKey = String(row.key).trim();
    if (!cleanKey) return [];
    
    // Only use global label/name suggestions for the fixed core properties.
    // If a user creates a custom property named "label" or "name", treat it like a normal custom property.
    if (row.fixed) {
      if (cleanKey === "label") {
        return _tsAllKnownLabels(plugin);
      }
      if (cleanKey === "name") {
        const tags = plugin && plugin.db && plugin.db.data && Array.isArray(plugin.db.data.tags)
          ? plugin.db.data.tags
          : [];
        return Array.from(new Set(tags.map(t => String(t.name || "").trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b));
      }
    }
  
    const tags = plugin && plugin.db && plugin.db.data && Array.isArray(plugin.db.data.tags)
      ? plugin.db.data.tags
      : [];
    const suggestions = _tsCollectPropertySuggestions(
      tags,
      cleanKey,
      row.propertyType || "String",
      [],
      TAGSTUDIO_PROPERTY_TYPES_KEY
    ).map((value) => String(value));
    if (row.propertyType === "Boolean") {
      for (const boolVal of ["true", "false"]) {
        if (!suggestions.includes(boolVal)) suggestions.push(boolVal);
      }
    }
    return Array.from(new Set(suggestions));
  }
  
  function _tsLabelPropertyTemplates(plugin) {
    const meta = plugin && plugin.db && plugin.db.data && plugin.db.data._metaProperties;
    const rawTemplates = meta && meta[TAGSTUDIO_LABEL_PROPERTY_TEMPLATES_KEY];
    return _tsNormalizeLabelPropertyTemplates(rawTemplates);
  }
  
  function _tsTemplateFieldsForLabel(plugin, label) {
    const templates = _tsLabelPropertyTemplates(plugin);
    return templates[_tsNormalizeTemplateLabel(label)] || {};
  }
  
  function _tsSaveLabelPropertyTemplates(plugin, templates, order) {
    if (!plugin || !plugin.db || typeof plugin.db.updateLabelPropertyTemplates !== "function") return false;
    return plugin.db.updateLabelPropertyTemplates(_tsNormalizeLabelPropertyTemplates(templates), order || {});
  }

  function _tsRenderInspectorLabelField(containerEl, plugin, options = {}) {
    const section = containerEl.createDiv({ cls: "tagstudio-inspector-label-field" });
    const labelText = options.fieldLabel || "Label";
    section.createEl("label", {
      text: labelText.endsWith(":") ? labelText : `${labelText}:`,
      cls: "tagstudio-inspector-label-title"
    });
    const input = section.createEl("input", {
      type: "text",
      value: String(options.value == null ? "" : options.value),
      cls: "tagstudio-props-input tagstudio-inspector-label-input"
    });
    input.placeholder = options.placeholder || "label";

    const notifyChange = () => {
      if (typeof options.onChange === "function") options.onChange(input.value);
    };
    input.addEventListener("input", notifyChange);
    input.addEventListener("blur", () => {
      notifyChange();
      if (typeof options.onBlur === "function") options.onBlur(input.value);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const controller = input._tagAutocompleteController;
        const menuIsOpen = !!(controller && controller.menuEl && controller.menuEl.style.display !== "none" && controller.items && controller.items.length);
        if (!menuIsOpen) {
          e.preventDefault();
          input.blur();
        }
      }
    });
    new TagAutocompleteController(input, () => (
      typeof options.getSuggestions === "function" ? options.getSuggestions() : []
    ), {
      persist: false,
      onAccept: (selected) => {
        input.value = String(selected == null ? "" : selected);
        notifyChange();
        if (typeof options.onAccept === "function") options.onAccept(input.value);
      }
    });
    containerEl.createEl("hr", { cls: "tagstudio-inspector-properties-divider" });
    return input;
  }
  
  function _tsPropertyColumnRatios(plugin) {
    const fallback = { property: 0.3, value: 0.43, type: 0.27 };
    const saved = plugin && plugin.graphPropertyColumnRatios;
    const values = saved && [saved.property, saved.value, saved.type].map(Number);
    if (!values || values.some((value) => !Number.isFinite(value) || value <= 0)) return fallback;
    const total = values.reduce((sum, value) => sum + value, 0);
    return { property: values[0] / total, value: values[1] / total, type: values[2] / total };
  }

  function _tsSaveSharedPropertyRatio(plugin, propertyHeader, valueHeader) {
    const propertyWidth = propertyHeader.getBoundingClientRect().width;
    const valueWidth = valueHeader.getBoundingClientRect().width;
    const total = propertyWidth + valueWidth;
    if (!plugin || !Number.isFinite(total) || total <= 0) return;
    const property = propertyWidth / total;
    const current = _tsPropertyColumnRatios(plugin);
    const priorRemaining = current.value + current.type;
    const valueShare = priorRemaining > 0 ? current.value / priorRemaining : 0.5;
    plugin.graphPropertyColumnRatios = {
      property,
      value: (1 - property) * valueShare,
      type: (1 - property) * (1 - valueShare)
    };
    if (typeof plugin.saveSettings === "function") void plugin.saveSettings();
  }

  function _tsSavePropertyColumnRatios(plugin, headers) {
    const widths = headers.map((header) => header.getBoundingClientRect().width);
    const total = widths.reduce((sum, width) => sum + width, 0);
    if (!plugin || !Number.isFinite(total) || total <= 0 || widths.some((width) => width <= 0)) return;
    plugin.graphPropertyColumnRatios = {
      property: widths[0] / total,
      value: widths[1] / total,
      type: widths[2] / total
    };
    if (typeof plugin.saveSettings === "function") void plugin.saveSettings();
  }

  // Entry custom properties and System metadata use different trailing
  // columns, but their Property → Value divider is one shared control.
  // Keep it in pixels while this inspector is open so both tables update on
  // every drag; persist the main table's three-column ratio on release.
  function _tsCreateLinkedPropertyDivider(plugin) {
    const participants = new Set();
    let sharedWidth = null;
    const connectedParticipants = () => {
      for (const participant of participants) {
        if (!participant.isConnected()) participants.delete(participant);
      }
      return [...participants];
    };
    return {
      register(participant) {
        participants.add(participant);
        const width = participant.getWidth();
        if (sharedWidth == null && Number.isFinite(width) && width > 0) {
          sharedWidth = width;
          for (const other of connectedParticipants()) {
            if (other !== participant) other.applyWidth(sharedWidth);
          }
        }
        if (sharedWidth != null) participant.applyWidth(sharedWidth);
      },
      setWidth(source, width) {
        if (!Number.isFinite(width) || width <= 0) return;
        sharedWidth = width;
        for (const participant of connectedParticipants()) {
          if (participant !== source) participant.applyWidth(sharedWidth);
        }
      },
      save() {
        const main = connectedParticipants().find((participant) => participant.isMain);
        if (main) main.save();
      }
    };
  }

  function _tsMakePropsTable(containerEl, plugin, rows, onSave, options = {}) {
    const typed = !!options.typed;
    const allowLists = typed && !!options.allowLists;
    const onSchemaChange = typed && typeof options.onSchemaChange === "function" ? options.onSchemaChange : null;
    const linkedPropertyDivider = options.linkedPropertyDivider || null;
    const table = containerEl.createEl("table", { cls: `tagstudio-props-table${typed ? " is-typed" : ""}` });
    const afterPaint = (callback) => {
      const view = table.ownerDocument && table.ownerDocument.defaultView;
      if (view && typeof view.requestAnimationFrame === "function") {
        view.requestAnimationFrame(() => view.setTimeout(callback, 0));
      } else {
        globalThis.setTimeout(callback, 0);
      }
    };
    const syncSchema = (row, previous = {}) => {
      if (!onSchemaChange || row.fixed) return true;
      return onSchemaChange(row, previous) !== false;
    };
    const renderTable = () => {
      for (const input of table.querySelectorAll("input")) {
        if (input._tagAutocompleteController) input._tagAutocompleteController.destroy();
      }
      table.empty();
      if (typed) {
        const ratios = _tsPropertyColumnRatios(plugin);
        const colgroup = table.createEl("colgroup");
        if (onSchemaChange) colgroup.createEl("col", { cls: "tagstudio-props-drag-col" });
        const propertyCol = colgroup.createEl("col");
        const valueCol = colgroup.createEl("col");
        const typeCol = colgroup.createEl("col");
        colgroup.createEl("col", { cls: "tagstudio-props-delete-col" });
        propertyCol.style.width = `${ratios.property * 100}%`;
        valueCol.style.width = `${ratios.value * 100}%`;
        typeCol.style.width = `${ratios.type * 100}%`;

        const header = table.createEl("tr", { cls: "tagstudio-props-header" });
        if (onSchemaChange) header.createEl("th", { text: "", cls: "tagstudio-props-drag-th" });
        const propertyHeader = header.createEl("th", { text: "Property", cls: "tagstudio-props-resizable-header" });
        const valueHeader = header.createEl("th", { text: "Value", cls: "tagstudio-props-resizable-header" });
        const typeHeader = header.createEl("th", { text: "Type" });
        header.createEl("th", { text: "" });

        const headers = [propertyHeader, valueHeader, typeHeader];
        const columns = [propertyCol, valueCol, typeCol];
        const mainColumns = {
          isMain: true,
          isConnected: () => propertyHeader.isConnected,
          getWidth: () => propertyHeader.getBoundingClientRect().width,
          applyWidth: (nextProperty) => {
            const currentProperty = propertyHeader.getBoundingClientRect().width;
            const currentValue = valueHeader.getBoundingClientRect().width;
            const minWidth = 64;
            const boundedProperty = Math.max(minWidth, Math.min(currentProperty + currentValue - minWidth, nextProperty));
            propertyCol.style.width = `${boundedProperty}px`;
            valueCol.style.width = `${Math.max(minWidth, currentValue - (boundedProperty - currentProperty))}px`;
          },
          save: () => _tsSavePropertyColumnRatios(plugin, headers)
        };
        const addResizer = (leftIndex) => {
          const leftHeader = headers[leftIndex];
          const rightHeader = headers[leftIndex + 1];
          const handle = leftHeader.createEl("span", {
            cls: "tagstudio-props-column-resizer",
            attr: {
              role: "separator",
              tabindex: "0",
              title: `Drag to resize ${leftHeader.textContent} and ${rightHeader.textContent} columns`,
              "aria-label": `Resize ${leftHeader.textContent} and ${rightHeader.textContent} columns`
            }
          });
          const resizeBy = (delta, startLeft, startRight) => {
            const minWidth = 64;
            const nextLeft = Math.max(minWidth, Math.min(startLeft + startRight - minWidth, startLeft + delta));
            columns[leftIndex].style.width = `${nextLeft}px`;
            columns[leftIndex + 1].style.width = `${startLeft + startRight - nextLeft}px`;
            if (leftIndex === 0 && linkedPropertyDivider) linkedPropertyDivider.setWidth(mainColumns, nextLeft);
          };
          handle.addEventListener("pointerdown", (event) => {
            event.preventDefault();
            const startX = event.clientX;
            const startLeft = leftHeader.getBoundingClientRect().width;
            const startRight = rightHeader.getBoundingClientRect().width;
            const doc = table.ownerDocument;
            table.addClass("is-resizing-columns");
            const move = (moveEvent) => resizeBy(moveEvent.clientX - startX, startLeft, startRight);
            const finish = () => {
              doc.removeEventListener("pointermove", move);
              doc.removeEventListener("pointerup", finish);
              doc.removeEventListener("pointercancel", finish);
              table.removeClass("is-resizing-columns");
              if (leftIndex === 0 && linkedPropertyDivider) linkedPropertyDivider.save();
              else _tsSavePropertyColumnRatios(plugin, headers);
            };
            doc.addEventListener("pointermove", move);
            doc.addEventListener("pointerup", finish);
            doc.addEventListener("pointercancel", finish);
          });
          handle.addEventListener("keydown", (event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            const step = event.shiftKey ? 32 : 8;
            resizeBy(event.key === "ArrowLeft" ? -step : step, leftHeader.getBoundingClientRect().width, rightHeader.getBoundingClientRect().width);
            if (leftIndex === 0 && linkedPropertyDivider) linkedPropertyDivider.save();
            else _tsSavePropertyColumnRatios(plugin, headers);
          });
        };
        addResizer(0);
        addResizer(1);
        if (linkedPropertyDivider) linkedPropertyDivider.register(mainColumns);
      }
      for (const row of rows) {
        const tr = table.createEl("tr");
        tr._tagStudioPropertyRow = row;
        if (typed && onSchemaChange) {
          if (!row.fixed) {
            const dragHandle = tr.createEl("td", {
              text: "⠿",
              cls: "tagstudio-property-drag-handle",
              attr: { title: "Drag to reorder shared properties" }
            });
            dragHandle.addEventListener("pointerdown", (event) => {
              if (event.button !== 0) return;
              event.preventDefault();
              event.stopPropagation();
              const doc = table.ownerDocument;
              let targetRow = row;
              let targetEl = tr;
              dragHandle.addClass("is-dragging");
              const move = (moveEvent) => {
                moveEvent.preventDefault();
                moveEvent.stopPropagation();
                const hit = doc.elementFromPoint(moveEvent.clientX, moveEvent.clientY);
                const candidateEl = hit && hit.closest ? hit.closest("tr") : null;
                const candidate = candidateEl && table.contains(candidateEl) ? candidateEl._tagStudioPropertyRow : null;
                if (!candidate || candidate.fixed || candidate === targetRow) return;
                if (targetEl) targetEl.removeClass("is-reorder-target");
                targetRow = candidate;
                targetEl = candidateEl;
                targetEl.addClass("is-reorder-target");
              };
              const finish = (upEvent) => {
                if (upEvent) {
                  upEvent.preventDefault();
                  upEvent.stopPropagation();
                }
                doc.removeEventListener("pointermove", move, true);
                doc.removeEventListener("pointerup", finish, true);
                doc.removeEventListener("pointercancel", finish, true);
                dragHandle.removeClass("is-dragging");
                if (targetEl) targetEl.removeClass("is-reorder-target");
                if (targetRow === row) return;
                const from = rows.indexOf(row), to = rows.indexOf(targetRow);
                if (from < 0 || to < 0) return;
                const previousOrder = rows.slice();
                rows.splice(from, 1);
                rows.splice(to, 0, row);
                renderTable();
                afterPaint(() => {
                  if (onSchemaChange(row, { order: rows.filter((item) => !item.fixed).map((item) => item.key) }) !== false) return;
                  rows.splice(0, rows.length, ...previousOrder);
                  renderTable();
                });
              };
              doc.addEventListener("pointermove", move, true);
              doc.addEventListener("pointerup", finish, true);
              doc.addEventListener("pointercancel", finish, true);
            });
          } else {
            tr.createEl("td", { cls: "tagstudio-property-drag-handle", text: "" });
          }
        }
        const keyTd = tr.createEl("td", { cls: "tagstudio-props-key" });
        if (row.fixed) {
          keyTd.createEl("span", { text: row.key, attr: { style: "color:var(--text-muted);font-size:12px;display:block;padding:4px 0;" } });
        } else {
          const ki = keyTd.createEl("input", { type: "text", value: row.key, cls: "tagstudio-props-input tagstudio-props-key-input" });
          ki.placeholder = "key";
          ki.addEventListener("blur", () => {
            const nk = ki.value.trim();
            if (nk && nk !== row.key) {
              const previousKey = row.key;
              row.key = nk;
              if (!syncSchema(row, { previousKey })) {
                row.key = previousKey;
                ki.value = previousKey;
                return;
              }
              onSave(rows);
            }
          });
          ki.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              const nextInput = tr.querySelector('.tagstudio-props-val input');
              if (nextInput) nextInput.focus();
              else ki.blur();
            }
          });
        }
        const valTd = tr.createEl("td", { cls: "tagstudio-props-val" });
        if (row.locked) {
          const vi = valTd.createEl("input", { type: "text", value: String(row.value || ""), cls: "tagstudio-props-input", attr: { readonly: "readonly", style: "color:var(--text-muted);cursor:not-allowed;" } });
        } else {
          const vi = valTd.createEl("input", { type: "text", value: String(row.value || ""), cls: "tagstudio-props-input" });
          vi.placeholder = row.placeholder || (typed ? "value, value" : "value");
          vi.addEventListener("blur", () => {
            const previousIsList = row.isList;
            const previousListValues = [...(row.listValues || [])];
            const previousValue = row.value;
            const previousHasStoredValue = row.hasStoredValue;
            const values = vi.value.split(",").map((value) => value.trim()).filter(Boolean);
            if (typed && values.length > 1) {
              const coerced = _tsCoerceListPropertyValues(values, row.propertyType);
              if (coerced.error) {
                new Notice(`Could not save list: ${coerced.error}`);
                return;
              }
              row.isList = true;
              row.listValues = coerced.value;
              row.value = values.join(", ");
            } else {
              row.isList = false;
              row.listValues = [];
              row.listValidationError = "";
              row.value = vi.value.trim();
            }
            if (row.isTemplate) row.hasStoredValue = row.value !== "";
            if (!syncSchema(row, { previousIsList })) {
              row.isList = previousIsList;
              row.listValues = previousListValues;
              row.value = previousValue;
              row.hasStoredValue = previousHasStoredValue;
              vi.value = previousValue;
              return;
            }
            if (onSave(rows) === false && row.fixed && row.key === "name") {
              row.isList = previousIsList;
              row.listValues = previousListValues;
              row.value = previousValue;
              row.hasStoredValue = previousHasStoredValue;
              vi.value = previousValue;
            }
          });
          vi.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
              const controller = vi._tagAutocompleteController;
              const menuIsOpen = !!(controller && controller.menuEl && controller.menuEl.style.display !== "none" && controller.items.length);
              if (!menuIsOpen) {
                e.preventDefault();
                vi.blur();
              }
            }
          });
          new TagAutocompleteController(vi, () => _tsPropertyValueSuggestions(plugin, row), {
            persist: false,
            onAccept: (selected) => {
              // Reuse the blur path so accepted suggestions follow the same
              // scalar/list parsing and auto-add schema updates as typed text.
              vi.value = String(selected == null ? "" : selected).trim();
              vi.blur();
            }
          });
        }
        if (typed) {
          const typeTd = tr.createEl("td", { cls: "tagstudio-props-type" });
          if (!row.fixed) {
            const typeControls = typeTd.createDiv({ cls: "tagstudio-property-type-controls" });
            const select = typeControls.createEl("select", { cls: "tagstudio-props-input" });
            for (const propertyType of TAGSTUDIO_PROPERTY_TYPES) select.createEl("option", { text: propertyType, value: propertyType });
            select.value = _tsNormalizePropertyType(row.propertyType);
            select.addEventListener("change", () => {
              const previousType = _tsNormalizePropertyType(row.propertyType);
              const previousListValues = row.isList ? [...(row.listValues || [])] : null;
              const previousListValidationError = row.listValidationError;
              const nextType = _tsNormalizePropertyType(select.value);
              if (row.isList) {
                if (!row.listValues.length && row.isTemplate) {
                  if (!_tsSupportsListPropertyType(nextType)) {
                    select.value = previousType;
                    new Notice("Date and DateTime properties cannot be lists.");
                    return;
                  }
                } else {
                  const coerced = _tsCoerceListPropertyValues(row.listValues, nextType);
                  if (coerced.error) {
                    select.value = previousType;
                    new Notice(`Could not change list type: ${coerced.error}`);
                    return;
                  }
                  row.listValues = coerced.value;
                  row.listValidationError = "";
                }
              }
              row.propertyType = nextType;
              if (!syncSchema(row, { previousType })) {
                row.propertyType = previousType;
                if (previousListValues) row.listValues = previousListValues;
                row.listValidationError = previousListValidationError;
                select.value = previousType;
                return;
              }
              onSave(rows);
              if (allowLists) renderTable();
            });
          }
        }
        if (typed) {
          if (!row.fixed) {
            const dt = tr.createEl("td", { cls: "tagstudio-props-del" });
            const db2 = dt.createEl("button", {
              text: "×",
              cls: "tagstudio-remove-row-btn",
              attr: { type: "button", title: `Delete ${row.key || "property"}` }
            });
            // Prevent the currently focused input from blurring first. Its blur
            // save can synchronously rebuild the inspector and detach this
            // button before the subsequent click event is dispatched.
            db2.addEventListener("pointerdown", (event) => {
              event.preventDefault();
              event.stopPropagation();
            });
            const deleteRow = (event) => {
              if (event) {
                event.preventDefault();
                event.stopPropagation();
              }
              const rowIndex = rows.indexOf(row);
              if (rowIndex < 0) return;
              rows.splice(rowIndex, 1);
              // Update the UI during the click handler. LadybugDB/schema writes
              // are synchronous, so defer them until after this removal paints.
              renderTable();
              afterPaint(() => {
                let schemaRemoved = false;
                if (row.isTemplate && onSchemaChange) {
                  if (onSchemaChange(row, { remove: true, deleteValues: false }) === false) {
                    rows.splice(Math.min(rowIndex, rows.length), 0, row);
                    renderTable();
                    return;
                  }
                  schemaRemoved = true;
                }
                if (onSave(rows) !== false) return;
                rows.splice(Math.min(rowIndex, rows.length), 0, row);
                if (schemaRemoved) onSchemaChange(row, {});
                renderTable();
              });
            };
            db2.addEventListener("click", deleteRow);
          } else {
            tr.createEl("td", { cls: "tagstudio-props-del" });
          }
        } else if (!row.fixed) {
          const dt = tr.createEl("td", { cls: "tagstudio-props-del" });
          const db2 = dt.createEl("button", {
            text: "×",
            cls: "tagstudio-remove-row-btn",
            attr: { type: "button", title: `Delete ${row.key || "property"}` }
          });
          db2.addEventListener("pointerdown", (event) => {
            event.preventDefault();
            event.stopPropagation();
          });
          const deleteRow = (event) => {
            if (event) {
              event.preventDefault();
              event.stopPropagation();
            }
            const rowIndex = rows.indexOf(row);
            if (rowIndex < 0) return;
            rows.splice(rowIndex, 1);
            renderTable();
            afterPaint(() => {
              if (onSave(rows) !== false) return;
              rows.splice(Math.min(rowIndex, rows.length), 0, row);
              renderTable();
            });
          };
          db2.addEventListener("click", deleteRow);
        }
      }
      const addTr = table.createEl("tr");
      const addTd = addTr.createEl("td", { attr: { colspan: typed ? (onSchemaChange ? "5" : "4") : "3" } });
      const addBtn = addTd.createEl("button", { text: "+ Add row", cls: "tagstudio-add-row-btn" });
      addBtn.addEventListener("click", () => {
        rows.push({ key: "prop_" + (rows.length + 1), value: "", listValues: [], propertyType: "String", isList: false, isTemplate: true, hasStoredValue: false, fixed: false });
        renderTable();
        const ins = table.querySelectorAll(".tagstudio-props-key-input");
        const last = ins[ins.length - 1]; if (last) { last.focus(); last.select(); }
      });
    };
    renderTable();
    return table;
  }
  
  function _tsRenderNodeInspector(containerEl, plugin, tagDef, isaContext) {
    if (!tagDef) { containerEl.createDiv({ text: "Tag not found.", cls: "tagstudio-empty" }); return; }
    const preferredView = isaContext && isaContext.editorView ? isaContext.editorView : null;
  
    const header = containerEl.createDiv({ cls: "tagstudio-inspector-header tagstudio-node-inspector-header" });
    const titleEl = header.createEl("span", { cls: "tagstudio-inspector-title" });
    titleEl.appendText("Node Details");
    const graphDbIdEl = titleEl.createEl("span", {
      text: "GraphDB ID: " + (tagDef.id != null ? tagDef.id : "Not yet assigned"),
      cls: "tagstudio-empty",
      attr: {
        title: "Copy GraphDB ID",
        style: "font-size:11px;margin-left:8px;font-weight:400;white-space:nowrap;cursor:pointer;"
      }
    });
    graphDbIdEl.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(String(tagDef.id));
        new Notice("GraphDB ID copied.");
      } catch (error) {
        new Notice("Could not copy GraphDB ID.");
      }
    });
  
    const actions = header.createDiv({ cls: "tagstudio-inspector-actions" });
    const removeBtn = actions.createEl("button", { text: "Remove", cls: "tagstudio-inspector-btn tagstudio-inspector-btn-danger" });
    removeBtn.setAttribute("data-graph-remove-action", "node");
    removeBtn.addEventListener("click", () => {
      const view = _tsGetGraphEditorView(plugin, preferredView);
      if (view && typeof view.deleteNode === "function") view.deleteNode(tagDef.id);
    });
  
    const isaAncestorsPath = isaContext && Array.isArray(isaContext.isaAncestorsPath) ? isaContext.isaAncestorsPath : null;
    if (isaAncestorsPath && isaAncestorsPath.length > 1) {
      containerEl.createDiv({
        text: "is_a: " + isaAncestorsPath.join(" → "),
        cls: "tagstudio-empty",
        attr: { style: "font-size:11px;margin:8px 0;padding:6px 10px;" }
      });
    }
  
    const wrap = containerEl.createDiv({ cls: "tagstudio-props-wrap" });
    const customProps = Object.assign({}, tagDef.properties || {});
    renderNodeCreatedAt(wrap, customProps);
    if (tagDef.preset != null && tagDef.preset !== "" && customProps.preset === undefined) {
      customProps.preset = tagDef.preset;
    }
    let currentLabel = tagDef.label || "Tag";
    const saveLabel = (rawValue) => {
      const updatedLabel = String(rawValue == null ? "" : rawValue).trim();
      if (updatedLabel === (tagDef.label || "")) return;
      tagDef.label = updatedLabel;
      const view = _tsGetGraphEditorView(plugin, preferredView);
      if (view) view.saveNodeField(tagDef.id, "label", updatedLabel);
    };

    _tsRenderInspectorLabelField(wrap, plugin, {
      value: currentLabel,
      placeholder: "category type (e.g. Person)",
      getSuggestions: () => _tsAllKnownLabels(plugin),
      onChange: (value) => { currentLabel = String(value == null ? "" : value).trim(); },
      onBlur: saveLabel,
      onAccept: saveLabel
    });
  
    const sharedTemplates = _tsLabelPropertyTemplates(plugin);
    const rawOrder = plugin && plugin.db && plugin.db.data && plugin.db.data._metaProperties
      ? plugin.db.data._metaProperties[TAGSTUDIO_LABEL_PROPERTY_TEMPLATE_ORDER_KEY] || {}
      : {};
    const templateLabel = _tsNormalizeTemplateLabel(currentLabel);
    const schemaController = createSharedPropertySchemaController({
      label: templateLabel,
      templates: sharedTemplates,
      rawOrder,
      metadataKey: TAGSTUDIO_PROPERTY_TYPES_KEY,
      reservedKeys: ["label", "name", "id", "<id>", "_id", CREATED_AT_KEY],
      listPeers: () => plugin && plugin.db && plugin.db.data && Array.isArray(plugin.db.data.tags) ? plugin.db.data.tags : [],
      peerLabel: (peer) => peer && peer.label,
      peerProperties: (peer) => peer && peer.properties || {},
      savePeerProperties: (peer, properties) => plugin && typeof plugin.updateTagDefinitionById === "function"
        ? plugin.updateTagDefinitionById(peer.id, { properties })
        : false,
      discoverPeerFields: false,
      persistTemplates: (templates, order) => _tsSaveLabelPropertyTemplates(plugin, templates, order),
      notify: (message) => new Notice(message)
    });
    const rows = [
      { key: "name", value: tagDef.name || "", fixed: true, placeholder: "tag name" },
      ..._tsTypedPropertyRows(customProps, ["label", "name", "id", "<id>", "_id", CREATED_AT_KEY], schemaController.fields)
    ];
  
    const onSave = (rows) => {
      const view = _tsGetGraphEditorView(plugin, preferredView);
      const typedProperties = _tsBuildTypedProperties(rows);
      if (typedProperties.error) {
        new Notice(`Could not save property: ${typedProperties.error}`);
        return false;
      }
      const nameRow = rows.find((r) => r.key === "name");
      let updatedName = nameRow ? nameRow.value : "";
      if (updatedName !== tagDef.name) {
        if (!view || view.saveNodeField(tagDef.id, "name", updatedName) === false) return false;
        tagDef.name = String(updatedName || "").trim();
        if (nameRow) nameRow.value = updatedName;
      }
      for (const k of Object.keys(customProps)) delete customProps[k];
      Object.assign(customProps, typedProperties.properties);
      delete customProps.id;
      delete customProps["<id>"];
      delete customProps["_id"];
      if (view && view.saveNodeProperties(tagDef.id, Object.assign({}, customProps)) === false) return false;
      return true;
    };
  
    _tsMakePropsTable(wrap, plugin, rows, onSave, {
      typed: true,
      allowLists: true,
      onSchemaChange: schemaController.update
    });
  }
  
  function _tsRenderEdgeInspector(containerEl, plugin, state) {
    const { parentId, childId, edgeRecord, sourceName, targetName } = state;
    const preferredView = state && state.editorView ? state.editorView : null;
    const view = _tsGetGraphEditorView(plugin, preferredView);
    const fixedRelationType = view && view.fixedRelationType ? edgeRecord?.relationType || view.fixedRelationType : null;
    const edgeKind = edgeRecord && edgeRecord.edgeKind ? edgeRecord.edgeKind : "is_a";
    const isTypedRelation = edgeKind === "instance_attr" || edgeKind === "permanent_attr";
    const isFullGraphEdge = edgeKind === "full_graph"
      || (edgeRecord && edgeRecord.storageKind === "full_graph")
      || (edgeKind === "global" && !["legacy", "native"].includes(edgeRecord && edgeRecord.storageKind));
    const isTaggedEntry = edgeKind === "tagged" || edgeKind === "entry";
    const getFullGraphState = () => {
      let fullGraphState = null;
      if (view && typeof view._graphState === "function") fullGraphState = view._graphState();
      else if (view && typeof view.graphState === "function") fullGraphState = view.graphState();
      else if (plugin && plugin.db && typeof plugin.db.getFullGraphState === "function") fullGraphState = plugin.db.getFullGraphState();
      return fullGraphState ? JSON.parse(JSON.stringify(fullGraphState)) : null;
    };
    const saveFullGraphState = (fullGraphState) => {
      if (view && typeof view.saveGraphState === "function") return !!view.saveGraphState(fullGraphState);
      return !!(plugin && plugin.db && typeof plugin.db.setFullGraphState === "function" && plugin.db.setFullGraphState(fullGraphState));
    };
    const refreshAfterFullGraphMutation = (clearInspector) => {
      if (clearInspector && view && typeof view.clearInspector === "function") view.clearInspector();
      if (view && typeof view._refreshGraph === "function") view._refreshGraph();
      else if (view && typeof view.refresh === "function") view.refresh();
      if (plugin && typeof plugin.refreshSidebarViews === "function") plugin.refreshSidebarViews();
    };
  
    const header = containerEl.createDiv({ cls: "tagstudio-inspector-header" });
    const titleEl = header.createEl("span", { cls: "tagstudio-inspector-title" });
    titleEl.createEl("span", {
      text: isTypedRelation ? "Typed Attribute Edge" : isFullGraphEdge ? "Relation Edge" : isTaggedEntry ? "Tag Edge" : "Is-a Edge",
      attr: { style: "display:block;font-weight:600;" }
    });
  
    const saveBtn = header.createEl("button", { text: "Save Edge", cls: "tagstudio-inspector-btn" });
    saveBtn.title = "Save this relation type and properties";
  
    const removeBtn = header.createEl("button", { text: "Remove Edge", cls: "tagstudio-inspector-btn tagstudio-inspector-btn-danger" });
    removeBtn.setAttribute("data-graph-remove-action", "edge");
    removeBtn.addEventListener("click", () => {
      if (fixedRelationType && typeof view.deleteEdge === "function") {
        if (!view.deleteEdge(edgeRecord)) new Notice("Could not remove this connection.");
        return;
      }
      if (isFullGraphEdge && plugin && plugin.db) {
        const fullGraphState = getFullGraphState();
        const removed = removeFullGraphEdge(fullGraphState, edgeRecord && edgeRecord.id);
        if (!removed.ok || !saveFullGraphState(fullGraphState)) {
          new Notice("Could not remove this relation. It may have already been removed.");
          return;
        }
        refreshAfterFullGraphMutation(true);
        return;
      }
      if (view && view.session && typeof view.session.deleteEdge === "function") {
        const removed = view.session.deleteEdge(edgeRecord || { parent_id: parentId, child_id: childId, edgeKind });
        if (!removed) new Notice("Could not remove this relation. Nothing was deleted.");
        return;
      }
      if (view && typeof view.deleteEdge === "function" && !view.isFullGraph) {
        const removed = view.deleteEdge(edgeRecord || { parent_id: parentId, child_id: childId, edgeKind });
        if (!removed) new Notice("Could not remove this relation. Nothing was deleted.");
        return;
      }
      if (isTypedRelation && plugin && plugin.db) {
        let removed = false;
        try {
          if (edgeRecord.edgeKind === "instance_attr") {
            removed = !!plugin.db.removeInstanceAttribute(edgeRecord.entry_id, edgeRecord.parent_id, edgeRecord.child_id);
          } else if (edgeRecord.edgeKind === "permanent_attr") {
            removed = !!plugin.db.removePermanentAttribute(edgeRecord.parent_id, edgeRecord.child_id);
          }
        } catch (error) {
          console.error("Canvas Tag Studio failed to remove typed relation:", error);
        }
        if (!removed) {
          new Notice("Could not remove this typed relation.");
        } else {
          if (view && typeof view.clearInspector === "function") view.clearInspector();
          if (view && typeof view._refreshGraph === "function") view._refreshGraph();
          else if (view && typeof view.refresh === "function") view.refresh();
          if (plugin && typeof plugin.refreshSidebarViews === "function") plugin.refreshSidebarViews();
        }
        return;
      }
      if (!view) return;
      
      let pId = String(parentId).replace(/^tag:/, "");
      let cId = String(childId).replace(/^tag:/, "");

      if (isTaggedEntry && plugin && plugin.db) {
        const entryId = edgeRecord && edgeRecord.entry_id;
        const tagId = String(pId) === String(entryId) ? cId : pId;
        if (entryId == null) return;
        if (typeof plugin.removeTagFromEntry === "function") {
          plugin.removeTagFromEntry(entryId, tagId);
        } else if (typeof plugin.db.removeTagFromEntry === "function") {
          plugin.db.removeTagFromEntry(entryId, tagId);
        }
      } else if (plugin && plugin.db) {
        plugin.db.removeTagParent(pId, cId);
      }
      
      if (view && typeof view.clearInspector === "function") view.clearInspector();
      if (view && typeof view._refreshGraph === "function") view._refreshGraph();
      else if (view && typeof view.refresh === "function") view.refresh();
      if (plugin && typeof plugin.refreshSidebarViews === "function") plugin.refreshSidebarViews();
    });
  
    const swapBtn = header.createEl("button", { text: "⇄ Swap", cls: "tagstudio-inspector-btn" });
    swapBtn.title = "Swap broader ↔ narrower direction";
    swapBtn.addEventListener("click", () => {
      if (!view) return;
      if (fixedRelationType && typeof view.swapEdge === "function") { view.swapEdge(parentId, childId); return; }
      if (isFullGraphEdge && plugin && plugin.db) {
        const fullGraphState = getFullGraphState();
        const swapped = reverseFullGraphEdge(fullGraphState, edgeRecord && edgeRecord.id);
        if (!swapped.ok) {
          new Notice(swapped.reason === "duplicate" ? "Cannot swap — the reversed edge already exists." : "Could not swap this relation. It may have already been removed.");
          return;
        }
        if (!saveFullGraphState(fullGraphState)) return;
        refreshAfterFullGraphMutation(true);
      } else if (plugin && plugin.db) {
        const entryId = isTaggedEntry && edgeRecord ? edgeRecord.entry_id : null;
        const tagId = entryId != null ? (String(parentId) === String(entryId) ? childId : parentId) : null;
        const swapped = entryId != null && typeof plugin.db.swapEntryTagDirection === "function"
          ? plugin.db.swapEntryTagDirection(entryId, tagId)
          : plugin.db.swapTagParent(String(parentId).replace(/^tag:/, ""), String(childId).replace(/^tag:/, ""));
        if (!swapped) {
          new Notice("Cannot swap — a reversed edge already exists.");
          return;
        }

        if (typeof view.clearInspector === "function") view.clearInspector();
        if (typeof view._refreshGraph === "function") view._refreshGraph();
        else if (typeof view.refresh === "function") view.refresh();
        if (typeof plugin.refreshSidebarViews === "function") plugin.refreshSidebarViews();
      }
    });
  
    const wrap = containerEl.createDiv({ cls: "tagstudio-props-wrap" });
    const customProps = Object.assign({}, (edgeRecord && edgeRecord.properties) || {});

    // Relation type is edge metadata, never a custom property or a node label.
    const normalizeRelationType = (raw) => {
      const s = String(raw == null ? "" : raw).trim();
      if (fixedRelationType) return fixedRelationType;
      if (isTaggedEntry) return tagStudioNormalizeTagEntryLabel(s);
      if (isFullGraphEdge) return s || "()";
      return tagStudioNormalizeRelType(s);
    };
    let relationType = normalizeRelationType((edgeRecord && (edgeRecord.relationType != null ? edgeRecord.relationType : (edgeRecord.relation_type != null ? edgeRecord.relation_type : edgeRecord.label))) || "()");

    const rows = _tsTypedPropertyRows(customProps, ["id", "<id>", "_id", "label", "relationType"]);
    let lastSavedSignature = JSON.stringify({ relationType, properties: customProps });
  
    const onSave = (updatedRows) => {
      const currentRows = updatedRows || rows;
      const typedProperties = _tsBuildTypedProperties(currentRows);
      if (typedProperties.error) {
        new Notice(`Could not save property: ${typedProperties.error}`);
        return false;
      }
      const nextRelationType = normalizeRelationType(relationType);
      relationType = nextRelationType;
      for (const k of Object.keys(customProps)) delete customProps[k];
      Object.assign(customProps, typedProperties.properties);
      delete customProps.id;
      delete customProps["<id>"];
      delete customProps["_id"];
      const nextSignature = JSON.stringify({ relationType: nextRelationType, properties: customProps });
      if (nextSignature === lastSavedSignature) return true;
      let saved = false;
      if (fixedRelationType && typeof view.saveEdgeRecord === "function") {
        saved = view.saveEdgeRecord(parentId, childId, fixedRelationType, Object.assign({}, customProps));
      } else if (isTypedRelation && plugin && plugin.db) {
        let updated = false;
        try {
          if (edgeRecord.edgeKind === "instance_attr") {
            updated = plugin.db.setInstanceAttributeRelType(edgeRecord.entry_id, edgeRecord.parent_id, edgeRecord.child_id, nextRelationType);
          } else if (edgeRecord.edgeKind === "permanent_attr") {
            updated = plugin.db.setPermanentAttributeRelType(edgeRecord.parent_id, edgeRecord.child_id, nextRelationType);
          }
        } catch (error) {
          console.error("Canvas Tag Studio failed to save typed relation:", error);
        }
        if (!updated) {
          new Notice("Could not save this typed relation.");
        } else {
          if (view && typeof view._refreshGraph === "function") view._refreshGraph();
          else if (view && typeof view.refresh === "function") view.refresh();
        }
        saved = !!updated;
      } else if (isFullGraphEdge && plugin && plugin.db) {
        const fullGraphState = getFullGraphState();
        const updated = updateFullGraphEdge(fullGraphState, edgeRecord && edgeRecord.id, nextRelationType, customProps);
        if (!updated.ok) {
          new Notice("Could not save this relation. It may have already been removed.");
          return false;
        }
        saved = saveFullGraphState(fullGraphState);
        if (saved) {
          // The sidebar can render this same selection again during refresh.
          // Publish the committed metadata before it reads the inspector state.
          state.edgeRecord = Object.assign({}, edgeRecord, {
            relationType: nextRelationType,
            relation_type: nextRelationType,
            properties: Object.assign({}, customProps)
          });
          refreshAfterFullGraphMutation(false);
        }
      } else if (isTaggedEntry && plugin && plugin.db && edgeRecord && edgeRecord.entry_id != null) {
        const entryId = edgeRecord.entry_id;
        const tagId = String(parentId) === String(entryId) ? childId : parentId;
        if (typeof plugin.db.updateEntryTagRecord === "function") {
          saved = plugin.db.updateEntryTagRecord(entryId, tagId, {
            relationType: nextRelationType,
            properties: Object.assign({}, customProps)
          });
          if (saved) {
            if (view && typeof view._refreshGraph === "function") view._refreshGraph();
            else if (view && typeof view.refresh === "function") view.refresh();
            if (typeof plugin.refreshSidebarViews === "function") plugin.refreshSidebarViews();
          }
        }
      } else if (view && typeof view.saveEdgeRecord === "function") {
        saved = view.saveEdgeRecord(parentId, childId, nextRelationType, Object.assign({}, customProps));
      } else if (view) {
        // Compatibility for an already-open editor view from an older plugin
        // instance. A newly loaded Canvas Filter always takes the atomic path.
        if (typeof view.saveEdgeField === "function") view.saveEdgeField(parentId, childId, "relationType", nextRelationType);
        if (typeof view.saveEdgeProperties === "function") view.saveEdgeProperties(parentId, childId, Object.assign({}, customProps));
        saved = true;
      }
      if (saved) lastSavedSignature = nextSignature;
      return saved;
    };

    const saveRelationType = (rawValue) => {
      const updated = String(rawValue == null ? "" : rawValue).trim();
      relationType = updated;
      onSave(rows);
    };

    if (fixedRelationType) {
      wrap.createDiv({ text: `Relation type: ${fixedRelationType}`, cls: "tagstudio-empty" });
    } else _tsRenderInspectorLabelField(wrap, plugin, {
      fieldLabel: "Relation type",
      value: relationType,
      placeholder: "()",
      getSuggestions: () => {
        // Match Global: edit edge. View registries retain intentionally unused
        // and historical definitions, which are not existing connections.
        const groups = plugin && typeof plugin.getGlobalRelations === "function"
          ? plugin.getGlobalRelations() : getGlobalRelations(plugin?.db?.data || {});
        const names = groups.map((group) => group.name);
        const seen = new Set(["()"]);
        return ["()", ...names.map((name) => relationName(name)).filter((name) => {
          const key = name.toLowerCase();
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        }).sort((a, b) => a.localeCompare(b))];
      },
      onChange: (value) => { relationType = value; },
      onBlur: saveRelationType,
      onAccept: saveRelationType
    });
  
    saveBtn.addEventListener("click", () => { onSave(rows); });
    _tsMakePropsTable(wrap, plugin, rows, onSave, { typed: true, allowLists: true });
  }

  return { renderGraphSelectedObjEditer };
}

module.exports = { createGraphSelectedObjEditer };
