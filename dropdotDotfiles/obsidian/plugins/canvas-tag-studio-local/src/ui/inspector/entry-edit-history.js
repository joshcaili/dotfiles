const { formatEntryEditTime, updateEntryEdit, deleteEntryEdit } = require("../../domain/services/entry-edit-history.js");

function renderEntryEditHistory(container, db, entry, entryId) {
  if (!Array.isArray(entry.properties?.editHistory)) return;
  const document = container.ownerDocument;
  const section = document.createElement("details");
  section.className = "tagstudio-entry-edit-history";
  container.appendChild(section);

  function draw() {
    section.replaceChildren();
    const history = entry.properties.editHistory.slice();
    const summary = document.createElement("summary");
    summary.textContent = `Edit history: ${history.length} recorded edits · latest ${formatEntryEditTime(entry.properties.lastModified)}`;
    section.appendChild(summary);
    if (!history.length) {
      const empty = document.createElement("div");
      empty.textContent = "No recorded edits.";
      section.appendChild(empty);
    }
    history.forEach((value, index) => {
      const row = document.createElement("div");
      row.className = "tagstudio-entry-edit-history-row";
      section.appendChild(row);
      const error = document.createElement("div");
      error.setAttribute("role", "alert");
      error.className = "tagstudio-entry-edit-history-error";
      const button = (text, action) => {
        const element = document.createElement("button");
        element.type = "button";
        element.textContent = text;
        element.addEventListener("click", action);
        row.appendChild(element);
        return element;
      };
      const save = (action) => {
        try {
          const updated = action();
          entry.properties = updated.properties;
          section.open = true;
          draw();
        } catch (failure) {
          error.textContent = failure.message;
        }
      };
      const show = () => {
        row.replaceChildren();
        error.textContent = "";
        const label = document.createElement("span");
        label.textContent = formatEntryEditTime(value);
        label.title = value;
        row.appendChild(label);
        button("Edit", () => {
          row.replaceChildren();
          const input = document.createElement("input");
          input.type = "text";
          input.value = value;
          input.setAttribute("aria-label", `Date or timestamp for history record ${index + 1}`);
          input.placeholder = "YYYY-MM-DD or ISO timestamp with timezone";
          row.appendChild(input);
          const commit = () => save(() => updateEntryEdit(db, entryId, index, input.value, history));
          button("Save", commit);
          button("Cancel", show);
          row.appendChild(error);
          input.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              if (event.key === "Enter") commit();
              else show();
            }
          });
          input.focus();
          input.select();
        });
        button("Delete", () => save(() => deleteEntryEdit(db, entryId, index, history)));
        row.appendChild(error);
      };
      show();
    });
  }
  draw();
  return section;
}

module.exports = { renderEntryEditHistory };
