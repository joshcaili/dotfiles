import React, { useEffect, useRef, useState } from "react";

export interface SimpleTextInputModalUIProps {
  title?: string;
  initialValue?: string;
  placeholder?: string;
  onSubmit: (value: string) => void | Promise<void>;
}

export const SimpleTextInputModalUI: React.FC<SimpleTextInputModalUIProps> = ({
  title,
  initialValue,
  placeholder,
  onSubmit
}) => {
  const [value, setValue] = useState(initialValue == null ? "" : String(initialValue));
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 30);
    if (initialValue != null) inputRef.current?.select();
    return () => window.clearTimeout(focusTimer);
  }, []);

  return (
    <form onSubmit={(event) => { event.preventDefault(); void onSubmit(value); }}>
      {title && <h3>{title}</h3>}
      <input
        ref={inputRef}
        type="text"
        className="tagstudio-text-input"
        style={{ width: "100%", marginBottom: "8px" }}
        placeholder={placeholder || ""}
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
      <div className="tagstudio-empty" style={{ marginBottom: "8px", fontSize: "0.85em" }}>
        Press Enter to save, Escape to cancel.
      </div>
      <div className="tagstudio-inline-row" style={{ justifyContent: "flex-end" }}>
        <button type="submit" className="mod-cta">Save</button>
      </div>
    </form>
  );
};
