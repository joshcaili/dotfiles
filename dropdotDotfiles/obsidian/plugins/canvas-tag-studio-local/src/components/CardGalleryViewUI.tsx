import React, { useEffect, useRef, useState } from "react";
import { ImperativeHost, type ImperativeHostMount } from "./ItemViewReactHost";
const { GROUP_LABEL_HOVER_AREA_MIN, GROUP_LABEL_HOVER_AREA_MAX, normalizeGroupLabelHoverAreaDimension } = require("../gallery/gallery-group-labels.js");

export type CardGalleryZoomSetting = "mediaZoom" | "textZoom" | "groupZoom" | "fileZoom";

interface ZoomControlProps {
  label: string;
  min?: number;
  max: number;
  value: number;
  setting: CardGalleryZoomSetting;
  onCommit: (setting: CardGalleryZoomSetting, value: number) => void | Promise<void>;
}

function ZoomControl({ label, min = 1, max, value, setting, onCommit }: ZoomControlProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const minVal = Math.max(1, min ?? 1);
  const maxVal = Math.max(minVal, max);
  const totalSteps = maxVal - minVal + 1;

  const valueFromStep = (step: number) => {
    if (step <= 0) return 0;
    return Math.min(maxVal, minVal + (step - 1));
  };

  const stepFromValue = (v: number) => {
    if (!v || v <= 0) return 0;
    if (v < minVal) return 1;
    return Math.min(totalSteps, Math.max(1, (v - minVal) + 1));
  };

  const [displayValue, setDisplayValue] = useState(value);
  const [numberValue, setNumberValue] = useState(String(value));

  useEffect(() => {
    setDisplayValue(value);
    setNumberValue(String(value));
  }, [value]);

  const commitNumber = () => {
    const numeric = Number(numberValue);
    if (!numberValue.trim() || !Number.isFinite(numeric)) {
      setNumberValue(String(displayValue));
      return;
    }
    const rounded = Math.round(numeric);
    const actualVal = rounded <= 0 ? 0 : Math.min(maxVal, Math.max(minVal, rounded));
    setNumberValue(String(actualVal));
    setDisplayValue(actualVal);
    if (actualVal !== displayValue) void onCommit(setting, actualVal);
  };

  // React normalizes range onChange to the high-frequency input event. Retain
  // the original commit-on-release behavior with the native change event.
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const commit = () => {
      const step = Number(input.value);
      const actualVal = valueFromStep(step);
      void onCommit(setting, actualVal);
    };
    input.addEventListener("change", commit);
    return () => input.removeEventListener("change", commit);
  }, [onCommit, setting, minVal, maxVal, totalSteps]);

  return (
    <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px" }}>
      <span style={{ width: "90px" }}>{label}:</span>
      <input
        ref={inputRef}
        type="range"
        min={0}
        max={totalSteps}
        value={stepFromValue(displayValue)}
        style={{ width: "100px" }}
        onChange={(event) => {
          const step = Number(event.currentTarget.value);
          const actualVal = valueFromStep(step);
          setDisplayValue(actualVal);
          setNumberValue(String(actualVal));
        }}
      />
      <input
        type="number"
        aria-label={`${label} value`}
        min={0}
        max={maxVal}
        step={1}
        value={numberValue}
        title={`0 hides cards; visible sizes range from ${minVal} to ${maxVal}`}
        style={{ width: "64px" }}
        onChange={(event) => setNumberValue(event.currentTarget.value)}
        onBlur={commitNumber}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.blur();
          }
        }}
      />
    </div>
  );
}

interface ToggleControlProps {
  label: string;
  value: boolean;
  setting: string;
  onCommit: (setting: string, value: boolean) => void | Promise<void>;
}

function ToggleControl({ label, value, setting, onCommit }: ToggleControlProps) {
  return (
    <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", cursor: "pointer" }}>
      <input 
        type="checkbox" 
        checked={value} 
        onChange={(e) => void onCommit(setting, e.target.checked)} 
      />
      {label}
    </label>
  );
}

export interface CardGalleryViewUIProps {
  mountSearchEditor: ImperativeHostMount;
  mountGallery: ImperativeHostMount;
  mediaZoom: number;
  textZoom: number;
  groupZoom: number;
  fileZoom: number;
  hideHouseCards: boolean;
  hideGalleryCards: boolean;
  hideOtherCards: boolean;
  mediaZoomMin?: number;
  mediaZoomMax?: number;
  textZoomMin?: number;
  textZoomMax?: number;
  groupZoomMin?: number;
  groupZoomMax?: number;
  fileZoomMin?: number;
  fileZoomMax?: number;
  gallerySortMode: string;
  gallerySortReverse: boolean;
  onSortCommit: (mode: string, reverse: boolean) => void | Promise<void>;
  onZoomCommit: (setting: CardGalleryZoomSetting, value: number) => void | Promise<void>;
  onToggleCommit: (setting: string, value: boolean) => void | Promise<void>;
  groupLabelHoverArea: { width: number; height: number };
  onGroupLabelHoverAreaCommit: (dimension: "width" | "height", value: number) => void | Promise<void>;
  onSubmitSearch: () => void;
  onFocusSearchSoon: () => void;
}

function HoverAreaControl({ dimension, value, onCommit }: {
  dimension: "width" | "height";
  value: number;
  onCommit: CardGalleryViewUIProps["onGroupLabelHoverAreaCommit"];
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const next = normalizeGroupLabelHoverAreaDimension(draft, value);
    setDraft(String(next));
    void onCommit(dimension, next);
  };
  return (
    <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px" }}>
      <span style={{ width: "90px" }}>Hover box {dimension}</span>
      <input type="number" min={GROUP_LABEL_HOVER_AREA_MIN} max={GROUP_LABEL_HOVER_AREA_MAX}
        step={1} value={draft} style={{ width: "80px" }}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); commit(); }
        }} />
      <span>px</span>
    </label>
  );
}

const GearIcon = () => (
  <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/>
    <circle cx="12" cy="12" r="3"/>
  </svg>
);

const SearchIcon = () => (
  <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--text-muted)", flexShrink: 0 }}>
    <circle cx="11" cy="11" r="8"/>
    <line x1="21" y1="21" x2="16.65" y2="16.65"/>
  </svg>
);

/** React-owned shell for the canvas and media preview ItemView. */
export function CardGalleryViewUI({
  mountSearchEditor,
  mountGallery,
  mediaZoom,
  textZoom,
  groupZoom,
  fileZoom,
  hideHouseCards,
  hideGalleryCards,
  hideOtherCards,
  mediaZoomMin,
  mediaZoomMax,
  textZoomMin,
  textZoomMax,
  groupZoomMin,
  groupZoomMax,
  fileZoomMin,
  fileZoomMax,
  onZoomCommit,
  gallerySortMode,
  gallerySortReverse,
  onSortCommit,
  onToggleCommit,
  groupLabelHoverArea,
  onGroupLabelHoverAreaCommit,
  onSubmitSearch,
  onFocusSearchSoon
}: CardGalleryViewUIProps) {
  const submitButtonRef = useRef<HTMLButtonElement>(null);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  return (
    <div className="tagstudio-canvas-preview-view">
      <div
        onMouseDown={(event) => {
          if (
            !submitButtonRef.current?.contains(event.target as Node) &&
            !settingsButtonRef.current?.contains(event.target as Node)
          ) {
            onFocusSearchSoon();
          }
        }}
        style={{
          background: "rgba(43, 43, 54, 0.6)", backdropFilter: "blur(12px)", border: "1px solid var(--background-modifier-border)",
          borderRadius: "12px", boxShadow: "0 8px 32px rgba(0, 0, 0, 0.4)", overflow: "hidden", display: "flex",
          flexDirection: "row", alignItems: "center", margin: "4px 20px 0 20px", paddingLeft: "12px", paddingRight: "130px", minHeight: "36px",
          position: "relative", cursor: "text"
        }}
      >
        <SearchIcon />
        <ImperativeHost
          className="tagstudio-search-cm"
          mount={mountSearchEditor}
          style={{ flexGrow: 1, minWidth: 0, overflow: "hidden", display: "flex", alignItems: "center" }}
        />
        <button
          ref={settingsButtonRef}
          className={`clickable-icon ${isSettingsOpen ? "is-active" : ""}`}
          title="Card Gallery Settings"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setIsSettingsOpen(!isSettingsOpen);
          }}
          style={{
            background: isSettingsOpen ? "var(--background-modifier-hover)" : "transparent",
            color: isSettingsOpen ? "var(--text-normal)" : "var(--text-muted)",
            boxShadow: "none", border: "none", cursor: "pointer",
            padding: "6px 8px", display: "flex", alignItems: "center", justifyContent: "center", position: "absolute", right: "90px",
            borderRadius: "6px", zIndex: 10
          }}
        >
          <GearIcon />
        </button>
        <button
          ref={submitButtonRef}
          className="mod-cta tagstudio-search-submit"
          title="Submit Query (Enter)"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onSubmitSearch();
          }}
          style={{
            background: "var(--interactive-accent)", color: "var(--text-on-accent)", boxShadow: "none", border: "none", cursor: "pointer",
            padding: "6px 16px", display: "flex", alignItems: "center", justifyContent: "center", position: "absolute", right: "8px",
            borderRadius: "8px", fontWeight: 600, fontSize: "13px", zIndex: 10
          }}
        >
          Search
        </button>
      </div>

      <div style={{ margin: "8px 20px 0", display: "flex", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
        <label style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          Sort by
          <select aria-label="Sort gallery cards" value={gallerySortMode}
            title="Canvas cards use their creation date for Last added and Last created, and their newest recorded modification date for Last modified. Standalone files use file dates and when Gallery first saw them."
            onChange={event => void onSortCommit(event.target.value, false)}>
            <option value="default">Default order</option>
            <option value="name">Name</option>
            <option value="added">Last added</option>
            <option value="modified">Last modified</option>
            <option value="created">Last created</option>
          </select>
        </label>
        {gallerySortMode !== "default" && (
          <button type="button" aria-label="Reverse gallery sort order"
            onClick={() => void onSortCommit(gallerySortMode, !gallerySortReverse)}>
            {gallerySortMode === "name" ? (gallerySortReverse ? "Z–A" : "A–Z") : (gallerySortReverse ? "Oldest first" : "Newest first")}
          </button>
        )}
      </div>

      {isSettingsOpen && (
        <div style={{
          margin: "8px 20px 0 20px", padding: "16px",
          background: "rgba(33, 33, 44, 0.8)", border: "1px solid var(--background-modifier-border)",
          borderRadius: "12px", display: "flex", flexWrap: "wrap", gap: "24px"
        }}>
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <div style={{ fontWeight: 600, fontSize: "13px", color: "var(--text-muted)", textTransform: "uppercase" }}>Card Sizes</div>
            <ZoomControl label="Media Zoom" min={mediaZoomMin ?? 1} max={mediaZoomMax ?? 8} value={mediaZoom} setting="mediaZoom" onCommit={onZoomCommit} />
            <ZoomControl label="Text Zoom" min={textZoomMin ?? 1} max={textZoomMax ?? 25} value={textZoom} setting="textZoom" onCommit={onZoomCommit} />
            <ZoomControl label="Group Zoom" min={groupZoomMin ?? 1} max={groupZoomMax ?? 8} value={groupZoom} setting="groupZoom" onCommit={onZoomCommit} />
            <ZoomControl label="File Zoom" min={fileZoomMin ?? 1} max={fileZoomMax ?? 8} value={fileZoom} setting="fileZoom" onCommit={onZoomCommit} />
          </div>
          <div style={{ width: "1px", background: "var(--background-modifier-border)" }} />
          <div style={{ display: "flex", flexDirection: "column", gap: "12px", maxWidth: "280px" }}>
            <div style={{ fontWeight: 600, fontSize: "13px", color: "var(--text-muted)", textTransform: "uppercase" }}>Group-label hover box</div>
            <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>Labels are visible by default. An invisible rectangle follows your pointer and hides every group label it overlaps. Width and height are centered on the pointer.</div>
            <HoverAreaControl dimension="width" value={groupLabelHoverArea.width} onCommit={onGroupLabelHoverAreaCommit} />
            <HoverAreaControl dimension="height" value={groupLabelHoverArea.height} onCommit={onGroupLabelHoverAreaCommit} />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <div style={{ fontWeight: 600, fontSize: "13px", color: "var(--text-muted)", textTransform: "uppercase" }}>Visibility</div>
            <ToggleControl label="Hide House cards" value={hideHouseCards} setting="hideHouseCards" onCommit={onToggleCommit} />
            <ToggleControl label="Hide Gallery cards" value={hideGalleryCards} setting="hideGalleryCards" onCommit={onToggleCommit} />
            <ToggleControl label="Hide Other cards" value={hideOtherCards} setting="hideOtherCards" onCommit={onToggleCommit} />
          </div>
        </div>
      )}

      <ImperativeHost mount={mountGallery} />
    </div>
  );
}
