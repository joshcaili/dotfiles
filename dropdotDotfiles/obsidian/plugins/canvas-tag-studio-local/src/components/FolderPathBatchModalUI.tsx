import React, { useEffect, useMemo, useRef, useState } from "react";

export interface FolderPathBatchModalUIProps {
  availableFolders: string[];
  onInvalidFolder: () => void;
  onSubmit: (folders: string[]) => void | Promise<void>;
  onCancel: () => void;
}

const normalizePath = (value: string) => String(value || "").trim().replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");

export const FolderPathBatchModalUI: React.FC<FolderPathBatchModalUIProps> = ({
  availableFolders,
  onInvalidFolder,
  onSubmit,
  onCancel
}) => {
  const [inputValue, setInputValue] = useState("");
  const [selectedFolders, setSelectedFolders] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const datalistId = useRef(`tagstudio-batch-folders-${Date.now()}`);
  const folderSuggestions = useMemo(
    () => Array.from(new Set(availableFolders.map(normalizePath).filter(Boolean))).sort((a, b) => a.localeCompare(b)),
    [availableFolders]
  );

  useEffect(() => { inputRef.current?.focus(); }, []);

  const addFolder = () => {
    const normalized = normalizePath(inputValue);
    if (!normalized) return;
    if (!folderSuggestions.includes(normalized)) {
      onInvalidFolder();
      return;
    }
    setSelectedFolders((folders) => folders.includes(normalized)
      ? folders
      : [...folders, normalized].sort((a, b) => a.localeCompare(b)));
    setInputValue("");
  };

  return (
    <>
      <h3>Batch folders</h3>
      <p>Add vault-relative folder paths. Press Enter to add.</p>
      {availableFolders.length > 0 && <p>{`Available examples: ${availableFolders.slice(0, 8).join(", ")}`}</p>}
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
              addFolder();
            }
          }}
        />
        <button className="mod-cta" onClick={addFolder}>Add</button>
      </div>
      <datalist id={datalistId.current}>
        {folderSuggestions.map((suggestion) => <option key={suggestion} value={suggestion} />)}
      </datalist>
      <div className="tagstudio-fields-list">
        {selectedFolders.length === 0
          ? <div className="tagstudio-empty">No folders selected.</div>
          : selectedFolders.map((folderPath) => (
            <div key={folderPath} className="tagstudio-field-row tagstudio-inline-row">
              <span>{folderPath}</span>
              <button
                className="tagstudio-pill-remove"
                onClick={() => setSelectedFolders((folders) => folders.filter((folder) => folder !== folderPath))}
              >
                x
              </button>
            </div>
          ))}
      </div>
      <div className="tagstudio-inline-row">
        <button className="mod-cta" onClick={() => void onSubmit(selectedFolders)}>Continue</button>
        <button onClick={onCancel}>Cancel</button>
      </div>
    </>
  );
};
