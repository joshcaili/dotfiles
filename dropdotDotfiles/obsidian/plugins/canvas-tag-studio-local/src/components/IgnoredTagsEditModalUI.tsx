import React, { useEffect, useMemo, useRef, useState } from "react";

export interface IgnoredTagsEditModalUIProps {
  currentIgnoredTags: string[];
  suggestions: string[];
  onSubmit: (tags: string[]) => void | Promise<void>;
  onCancel: () => void;
}

const normalizeTag = (value: string) => String(value || "").trim().toLowerCase();

export const IgnoredTagsEditModalUI: React.FC<IgnoredTagsEditModalUIProps> = ({
  currentIgnoredTags,
  suggestions,
  onSubmit,
  onCancel
}) => {
  const [inputValue, setInputValue] = useState("");
  const [ignoredTags, setIgnoredTags] = useState(() => Array.from(new Set(currentIgnoredTags.map(normalizeTag).filter(Boolean))));
  const inputRef = useRef<HTMLInputElement>(null);
  const datalistId = useRef(`tagstudio-ignore-tags-${Date.now()}`);
  const tagSuggestions = useMemo(
    () => Array.from(new Set(suggestions.map(normalizeTag).filter(Boolean))).sort((a, b) => a.localeCompare(b)),
    [suggestions]
  );

  useEffect(() => { inputRef.current?.focus(); }, []);

  const addTag = () => {
    const normalized = normalizeTag(inputValue);
    if (!normalized) return;
    setIgnoredTags((tags) => tags.includes(normalized)
      ? tags
      : [...tags, normalized].sort((a, b) => a.localeCompare(b)));
    setInputValue("");
  };

  return (
    <>
      <h3>Manage ignored tags</h3>
      <p>Add tag names to hide cards that contain those tags in Canvas Node Browser search results.</p>
      <div className="tagstudio-inline-row">
        <input
          ref={inputRef}
          type="text"
          list={datalistId.current}
          placeholder="Type tag and press Enter"
          className="tagstudio-text-input"
          value={inputValue}
          onChange={(event) => setInputValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              addTag();
            }
          }}
        />
        <button className="mod-cta" onClick={addTag}>Add</button>
      </div>
      <datalist id={datalistId.current}>
        {tagSuggestions.map((suggestion) => <option key={suggestion} value={suggestion} />)}
      </datalist>
      <div className="tagstudio-fields-list">
        {ignoredTags.length === 0
          ? <div className="tagstudio-empty">No ignored tags yet.</div>
          : ignoredTags.map((tag) => (
            <div key={tag} className="tagstudio-field-row tagstudio-inline-row">
              <span>{tag}</span>
              <button
                className="tagstudio-pill-remove"
                onClick={() => setIgnoredTags((tags) => tags.filter((ignoredTag) => ignoredTag !== tag))}
              >
                x
              </button>
            </div>
          ))}
      </div>
      <div className="tagstudio-inline-row">
        <button className="mod-cta" onClick={() => void onSubmit(ignoredTags)}>Save</button>
        <button onClick={() => setIgnoredTags([])}>Clear all</button>
        <button onClick={onCancel}>Cancel</button>
      </div>
    </>
  );
};
