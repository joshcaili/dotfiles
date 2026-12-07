import React, { useEffect, useRef } from "react";
import { ImperativeHost, type ImperativeHostMount } from "./ItemViewReactHost";

export interface GraphWorkspaceElements {
  bodyEl: HTMLDivElement;
  inspectorPanelEl: HTMLDivElement;
  inspectorEl: HTMLDivElement;
  resizerEl: HTMLDivElement;
}

export interface GraphPageUIProps {
  toolbar?: React.ReactNode;
  emptyMessage?: string;
  mountSearch: ImperativeHostMount;
  mountGraph: ImperativeHostMount;
  mountAppearance?: ImperativeHostMount;
  onWorkspaceMount?: (elements: GraphWorkspaceElements) => void | (() => void);
  nodeLabels: string[];
  edgeRelations: string[];
  hiddenNodeLabels: string[];
  hiddenEdgeRelations: string[];
  imageProperties: string[];
  useNodeImages: boolean;
  imageProperty: string;
  activeLabel?: string;
  activeEdge?: string;
  onToggleNodeLabel: (label: string) => void;
  onToggleEdgeRelation: (label: string) => void;
  onNodeImagesChange: (enabled: boolean, property: string) => void;
  onSubmitSearch: () => void;
}

export function GraphPageUI(props: GraphPageUIProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const inspectorPanelRef = useRef<HTMLDivElement>(null);
  const inspectorRef = useRef<HTMLDivElement>(null);
  const resizerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!props.onWorkspaceMount || !bodyRef.current || !inspectorPanelRef.current || !inspectorRef.current || !resizerRef.current) {
      return;
    }
    return props.onWorkspaceMount({
      bodyEl: bodyRef.current,
      inspectorPanelEl: inspectorPanelRef.current,
      inspectorEl: inspectorRef.current,
      resizerEl: resizerRef.current
    });
  }, [props.onWorkspaceMount]);

  return (
    <div className="tagstudio-full-graph-page">
      <div className="tagstudio-full-graph-toolbar">{props.toolbar || <>
        <ImperativeHost className="tagstudio-search-cm" mount={props.mountSearch} style={{ flex: 1, minWidth: 0 }} />
        <button className="mod-cta" onClick={props.onSubmitSearch}>Search</button>
        <span className="tagstudio-full-graph-active-types" title="Right-click empty graph space to change these">:{props.activeLabel || "Tag"}  →  {props.activeEdge || "()"}</span>
        {props.mountAppearance && <ImperativeHost className="tagstudio-appearance-mount" mount={props.mountAppearance} />}
      </>}</div>
      <div ref={bodyRef} className="tagstudio-graph-workspace-body">
        <ImperativeHost className="tagstudio-graph-workspace-graph" mount={props.mountGraph} />
        {props.emptyMessage && <div className="tagstudio-superset-empty" role="status">{props.emptyMessage}</div>}
        <div ref={resizerRef} className="tagstudio-graph-workspace-resizer" />
        <div ref={inspectorPanelRef} className="tagstudio-graph-workspace-inspector" style={{ display: "none" }}>
          <div className="tagstudio-graph-inspector-drag-header">
            <span className="tagstudio-widget-title">Properties</span>
          </div>
          <div ref={inspectorRef} className="tagstudio-graph-workspace-inspector-content" />
        </div>
      </div>
    </div>
  );
}
