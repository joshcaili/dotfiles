import React, { useEffect, useMemo, useRef, useState } from "react";

export interface IgnoredPathsEditModalUIProps {
  currentIgnoredPaths: string[];
  suggestions: string[];
  onSubmit: (paths: string[]) => void | Promise<void>;
  onCancel: () => void;
}

const normalizePath = (value: string) => String(value || "").trim().replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");

export const IgnoredPathsEditModalUI: React.FC<IgnoredPathsEditModalUIProps> = ({
  currentIgnoredPaths,
  suggestions,
  onSubmit,
  onCancel
}) => {
  const [inputValue, setInputValue] = useState("");
  const [ignoredPaths, setIgnoredPaths] = useState(() => Array.from(new Set(currentIgnoredPaths.map(normalizePath).filter(Boolean))));
  const inputRef = useRef<HTMLInputElement>(null);
  const datalistId = useRef(`tagstudio-ignore-dirs-${Date.now()}`);
  const folderSuggestions = useMemo(
    () => Array.from(new Set(suggestions.map(normalizePath).filter(Boolean))).sort((a, b) => a.localeCompare(b)),
    [suggestions]
  );

  useEffect(() => { inputRef.current?.focus(); }, []);

  const addPath = () => {
    const normalized = normalizePath(inputValue);
    if (!normalized) return;
    setIgnoredPaths((paths) => paths.includes(normalized)
      ? paths
      : [...paths, normalized].sort((a, b) => a.localeCompare(b)));
    setInputValue("");
  };

  return (
    <>
      <h3>Manage ignored paths</h3>
      <p>Add vault-relative folder paths. Press Enter to add. Remove with x. Ignored folders are hidden and skipped by tagging.</p>
      {suggestions.length > 0 && <p>{`Examples: ${suggestions.slice(0, 8).join(", ")}`}</p>}
      <div className="tagstudio-inline-row">
        <input
          ref={inputRef}
          type="text"
          list={datalistId.current}
          placeholder="Type folder path and press Enter"
          className="tagstudio-text-input"
          value={inputValue}
          onChange={(event) => setInputValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              addPath();
            }
          }}
        />
        <button className="mod-cta" onClick={addPath}>Add</button>
      </div>
      <datalist id={datalistId.current}>
        {folderSuggestions.map((suggestion) => <option key={suggestion} value={suggestion} />)}
      </datalist>
      <div className="tagstudio-fields-list">
        {ignoredPaths.length === 0
          ? <div className="tagstudio-empty">No ignored folders yet.</div>
          : ignoredPaths.map((path) => (
            <div key={path} className="tagstudio-field-row tagstudio-inline-row">
              <span>{path}</span>
              <button
                className="tagstudio-pill-remove"
                onClick={() => setIgnoredPaths((paths) => paths.filter((ignoredPath) => ignoredPath !== path))}
              >
                x
              </button>
            </div>
          ))}
      </div>
      <div className="tagstudio-inline-row">
        <button className="mod-cta" onClick={() => void onSubmit(ignoredPaths)}>Save</button>
        <button onClick={() => setIgnoredPaths([])}>Clear all</button>
        <button onClick={onCancel}>Cancel</button>
      </div>
    </>
  );
};
