const { FuzzySuggestModal } = require("obsidian");
const { resolveGraphNodeImageUrl } = require("../domain/utils/graph-node-image.js");
const { normalizeEntryAvatar, entryAvatarFromProperties } = require("../domain/utils/entry-avatar.js");
const { scoreGraphPathQuery } = require("../domain/services/graph/graph-path-picker.ts");

const AVATAR_SIZES = ["medium", "large", "xlarge", "small"] as const;
type AvatarSize = typeof AVATAR_SIZES[number];

function resolveCandidateAvatarUrl(item: any, plugin: any): string | null {
  const vault = (plugin && plugin.app && plugin.app.vault) || (item && item.app && item.app.vault);
  const metadataCache = (plugin && plugin.app && plugin.app.metadataCache) || (item && item.app && item.app.metadataCache);

  // 1. Try normalized entry avatar from avatar prop or properties
  const normalizedAvatar = normalizeEntryAvatar(item.avatar) 
    || entryAvatarFromProperties(item.properties)
    || (item.properties && normalizeEntryAvatar(item.properties.avatar));

  if (normalizedAvatar && normalizedAvatar.imagePath) {
    const url = resolveGraphNodeImageUrl(normalizedAvatar.imagePath, vault, metadataCache);
    if (url) return url;
  }

  // 2. Try raw avatar if string or object
  if (item.avatar) {
    const rawPath = typeof item.avatar === "object" ? (item.avatar.imagePath || item.avatar.path || item.avatar.source) : item.avatar;
    if (rawPath) {
      const url = resolveGraphNodeImageUrl(rawPath, vault, metadataCache);
      if (url) return url;
    }
  }

  // 3. Try imageReference
  if (item.imageReference != null) {
    const url = resolveGraphNodeImageUrl(item.imageReference, vault, metadataCache);
    if (url) return url;
  }

  // 4. Try properties.avatar or properties.image
  if (item.properties) {
    const propAvatar = item.properties.avatar || item.properties.image || item.properties.cover;
    if (propAvatar) {
      const rawPath = typeof propAvatar === "object" ? (propAvatar.imagePath || propAvatar.path) : propAvatar;
      if (rawPath) {
        const url = resolveGraphNodeImageUrl(rawPath, vault, metadataCache);
        if (url) return url;
      }
    }
  }

  return null;
}

export type GraphPathPickerResult = { kind: "existing"; candidate: any } | { kind: "force-create"; query: string };

export function promptForGraphPathCandidate(app: any, plugin: any, candidates: any[], options: {
  placeholder?: string;
  allowForceCreate?: boolean;
} = {}): Promise<GraphPathPickerResult | null> {
  return new Promise((resolve) => {
    class GraphPathDestinationModal extends FuzzySuggestModal<any> {
      resolved = false;
      currentSizeIndex = 0;

      getItems() { return candidates; }
      getItemText(item: any) { return `${item.pathText} ${item.id}`; }
      getSuggestions(query: string) {
        return candidates
          .map((item) => ({
            item,
            score: scoreGraphPathQuery(query, Array.isArray(item.path) ? item.path : [])
          }))
          .filter((suggestion) => suggestion.score != null)
          .sort((a, b) =>
            (b.score as number) - (a.score as number) ||
            String(a.item.pathText || "").localeCompare(String(b.item.pathText || "")) ||
            String(a.item.id || "").localeCompare(String(b.item.id || ""))
          )
          .map((suggestion) => ({
            item: suggestion.item,
            match: { score: suggestion.score as number, matches: [] }
          }));
      }

      get currentSize(): AvatarSize {
        return AVATAR_SIZES[this.currentSizeIndex % AVATAR_SIZES.length];
      }

      cycleAvatarSize() {
        this.currentSizeIndex = (this.currentSizeIndex + 1) % AVATAR_SIZES.length;
        this.applyAvatarSizeClass();
      }

      applyAvatarSizeClass() {
        if (!this.modalEl) return;
        for (const s of AVATAR_SIZES) {
          this.modalEl.removeClass(`tagstudio-size-${s}`);
        }
        this.modalEl.addClass(`tagstudio-size-${this.currentSize}`);
      }

      renderSuggestion(match: any, el: HTMLElement) {
        const item = match.item;
        el.addClass("tagstudio-graph-path-suggestion");

        const imageUrl = resolveCandidateAvatarUrl(item, plugin);
        if (imageUrl) {
          const img = el.createEl("img", { cls: "tagstudio-graph-path-thumbnail", attr: { src: imageUrl, alt: "" } });
          img.addEventListener("error", () => {
            img.remove();
          }, { once: true });
        }

        const body = el.createDiv({ cls: "tagstudio-graph-path-suggestion-body" });
        body.createDiv({ cls: "tagstudio-graph-path-name", text: item.pathText || item.path?.join("/") || item.name || "(unnamed)" });
      }

      finish(item: any) {
        if (this.resolved || !item) return;
        this.resolved = true;
        resolve({ kind: "existing", candidate: item });
      }

      forceCreate() {
        const query = String((this as any).inputEl && (this as any).inputEl.value || "").trim();
        if (this.resolved || !query) return;
        this.resolved = true;
        resolve({ kind: "force-create", query });
        this.close();
      }

      onChooseSuggestion(match: any, event: MouseEvent | KeyboardEvent) {
        this.finish(match && match.item ? match.item : match);
      }

      onChooseItem(item: any) {
        this.finish(item);
      }

      onOpen() {
        super.onOpen();
        this.setPlaceholder(options.placeholder || "Move under path… (Tab to cycle avatar size)");
        this.applyAvatarSizeClass();

        // Register Tab key to cycle avatar size
        if (this.scope && typeof this.scope.register === "function") {
          this.scope.register([], "Tab", (evt: KeyboardEvent) => {
            evt.preventDefault();
            evt.stopPropagation();
            this.cycleAvatarSize();
            return false;
          });
          if (options.allowForceCreate) {
            this.scope.register(["Shift"], "Enter", (evt: KeyboardEvent) => {
              evt.preventDefault();
              evt.stopPropagation();
              this.forceCreate();
              return false;
            });
          }
        }
      }

      onClose() {
        super.onClose();
        window.setTimeout(() => {
          if (!this.resolved) resolve(null);
        }, 0);
      }
    }
    new GraphPathDestinationModal(app).open();
  });
}

/** Backwards-compatible Graph Move wrapper. */
export async function promptForGraphPathDestination(app: any, plugin: any, candidates: any[]): Promise<any | null> {
  const result = await promptForGraphPathCandidate(app, plugin, candidates, {
    placeholder: "Move under path… (Tab to cycle avatar size)"
  });
  return result && result.kind === "existing" ? result.candidate : null;
}
