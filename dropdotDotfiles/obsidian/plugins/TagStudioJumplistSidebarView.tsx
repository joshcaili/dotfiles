import React, { useEffect, useRef, useState } from "react";
import { ItemView, MarkdownRenderer, type WorkspaceLeaf } from "obsidian";
import { createRoot, type Root } from "react-dom/client";

export const TAGSTUDIO_JUMPLIST_SIDEBAR_VIEW_TYPE = "tagstudio-jumplist-sidebar-view";

interface JumplistItem {
  canvasPath: string;
  nodeId: string;
}

interface CanvasNode {
  type?: string;
  text?: string;
  file?: string;
  label?: string;
}

interface JumplistPlugin {
  canvasJumplist: JumplistItem[];
  canvasJumplistIndex: number;
  installEscapeScopeOnView?: (view: ItemView) => void;
  canvasJumpBack: () => void | Promise<void>;
  canvasJumpForward: () => void | Promise<void>;
  jumpToCanvasNode: (canvasPath: string, nodeId: string) => void | Promise<void>;
  getNodeByCanvasPathNodeId: (canvasPath: string, nodeId: string) => Promise<CanvasNode | null | undefined>;
}

const isImageExtension = (path: string) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(path || "");
const isPdfExtension = (path: string) => /\.pdf$/i.test(path || "");

interface JumplistItemUIProps {
  item: JumplistItem;
  index: number;
  isCurrent: boolean;
  plugin: JumplistPlugin;
  view: ItemView;
}

const JumplistItemUI: React.FC<JumplistItemUIProps> = ({ item, index, isCurrent, plugin, view }) => {
  const [node, setNode] = useState<CanvasNode | null | undefined>(undefined);
  const pdfRef = useRef<HTMLDivElement>(null);
  const file = node?.type === "file" && node.file ? view.app.vault.getAbstractFileByPath(node.file) : null;
  const resourceUrl = file && node?.file && view.app.vault.getResourcePath
    ? view.app.vault.getResourcePath(file)
    : "";

  useEffect(() => {
    let disposed = false;
    void plugin.getNodeByCanvasPathNodeId(item.canvasPath, item.nodeId).then((nextNode) => {
      if (!disposed) setNode(nextNode);
    });
    return () => { disposed = true; };
  }, [item.canvasPath, item.nodeId, plugin]);

  useEffect(() => {
    if (!node || node.type !== "file" || !node.file || !isPdfExtension(node.file) || !file || !pdfRef.current) return;
    void MarkdownRenderer.renderMarkdown(`![[${file.path}]]`, pdfRef.current, file.path, view);
  }, [file, node, view]);

  const jumpToItem = () => { void plugin.jumpToCanvasNode(item.canvasPath, item.nodeId); };
  const basename = item.canvasPath.split("/").pop();
  const cardClassName = `tagstudio-jumplist-item${isCurrent ? " tagstudio-jumplist-item-current" : ""}`;
  const cardStyle = {
    marginBottom: "12px",
    border: "1px solid var(--background-modifier-border)",
    padding: "8px",
    borderRadius: "4px",
    ...(isCurrent ? { borderColor: "var(--interactive-accent)" } : {})
  };

  let nodeTitle = "Node";
  if (node?.type === "text") nodeTitle = node.text ? `${node.text.substring(0, 50)}...` : "Text node";
  else if (node?.type === "file") nodeTitle = node.file ? node.file.split("/").pop() ?? "" : "File node";
  else if (node?.type === "group") nodeTitle = node.label || "Group";

  return (
    <div className={cardClassName} style={cardStyle}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
        <div className="tagstudio-preview-title" style={{ fontWeight: "bold", cursor: "pointer" }} onClick={jumpToItem}>
          {`[${index + 1}] ${basename}`}
        </div>
      </div>
      <div className="tagstudio-preview-card">
        {node === undefined ? null : !node ? <div className="tagstudio-preview-fallback">Node not found or ignored</div> : <>
          <div className="tagstudio-preview-title" onClick={jumpToItem}>{nodeTitle}</div>
          {node.type === "file" && node.file && isImageExtension(node.file)
            ? resourceUrl && <img className="tagstudio-preview-image" src={resourceUrl} alt={node.file || "preview"} style={{ maxWidth: "100%", borderRadius: "4px" }} />
            : node.type === "file" && node.file && isPdfExtension(node.file)
              ? file && <div ref={pdfRef} className="tagstudio-preview-pdf tagstudio-nodecard-pdf-embed" style={{ width: "100%", border: "none", borderRadius: "4px", pointerEvents: "none", minHeight: "150px", overflow: "hidden" }} />
              : node.type === "file"
                ? <div className="tagstudio-preview-fallback">{node.file || "File node"}</div>
                : node.type === "text"
                  ? <div className="tagstudio-preview-fallback">{node.text ? `${node.text.substring(0, 100)}${node.text.length > 100 ? "..." : ""}` : "Text node"}</div>
                  : <div className="tagstudio-preview-fallback">{node.type || "node"}</div>}
        </>}
      </div>
    </div>
  );
};

export const TagStudioJumplistSidebarUI: React.FC<{ plugin: JumplistPlugin; view: ItemView }> = ({ plugin, view }) => {
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const eventRef = view.app.workspace.on("tagstudio:jumplist-changed", () => setRevision((revision) => revision + 1));
    return () => view.app.workspace.offref(eventRef);
  }, [view]);

  const jumplist = plugin.canvasJumplist || [];
  return (
    <div className="tagstudio-sidebar-root tagstudio-jumplist-sidebar-root">
      <h4 className="tagstudio-section-title">Canvas Jumplist</h4>
      <div className="tagstudio-jumplist-actions" style={{ display: "flex", gap: "8px", marginBottom: "12px" }}>
        <button onClick={() => void plugin.canvasJumpBack()}>Back</button>
        <button onClick={() => void plugin.canvasJumpForward()}>Forward</button>
      </div>
      <div className="tagstudio-preview-list">
        {jumplist.length === 0
          ? <div className="tagstudio-empty">Jumplist is empty.</div>
          : jumplist.map((item, index) => ({ item, index })).reverse().map(({ item, index }) => (
            <JumplistItemUI key={`${item.canvasPath}:${item.nodeId}:${index}:${revision}`} item={item} index={index} isCurrent={index === plugin.canvasJumplistIndex} plugin={plugin} view={view} />
          ))}
      </div>
    </div>
  );
};

/**
 * Standalone, intentionally inactive React implementation. It is stored outside
 * the canvas-filter plugin and is not registered or bundled by that plugin.
 */
export class TagStudioJumplistSidebarView extends ItemView {
  private readonly plugin: JumplistPlugin;
  private reactRoot: Root | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: JumplistPlugin) {
    super(leaf);
    this.plugin = plugin;
    this.plugin.installEscapeScopeOnView?.(this);
  }

  getViewType() { return TAGSTUDIO_JUMPLIST_SIDEBAR_VIEW_TYPE; }
  getDisplayText() { return "Tag Studio Jumplist"; }
  getIcon() { return "history"; }

  async onOpen() {
    this.containerEl.empty();
    this.reactRoot = createRoot(this.containerEl);
    this.reactRoot.render(<TagStudioJumplistSidebarUI plugin={this.plugin} view={this} />);
  }

  async onClose() {
    this.reactRoot?.unmount();
    this.reactRoot = null;
    this.containerEl.empty();
  }
}
