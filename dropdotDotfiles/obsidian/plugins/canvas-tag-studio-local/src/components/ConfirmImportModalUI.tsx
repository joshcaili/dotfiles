import React from "react";

export interface ConfirmImportModalUIProps {
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
}

export const ConfirmImportModalUI: React.FC<ConfirmImportModalUIProps> = ({
  onCancel,
  onConfirm
}) => (
  <>
    <h3>Overwrite embedded graph from Neo4j?</h3>
    <p style={{ marginBottom: "16px", color: "var(--text-muted)" }}>
      {"This will erase ALL data in this vault’s LadybugDB database and replace it with the contents of your Neo4j database. This action cannot be undone."}
    </p>
    <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
      <button onClick={onCancel}>Cancel</button>
      <button className="mod-warning" onClick={() => void onConfirm()}>Yes, overwrite</button>
    </div>
  </>
);
