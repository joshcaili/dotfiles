const { nodeDates, normalizeModifiedDate } = require("../domain/canvas-node-dates.js");

function renderCanvasNodeDates(container, plugin, canvasPath, node) {
  const service = plugin.canvasNodeDates;
  if (!service || !node) return;
  for (const listener of service.listeners) {
    if (!listener.section.isConnected) service.listeners.delete(listener);
  }
  const doc = container.ownerDocument;
  const section = doc.createElement("div");
  section.className = "tagstudio-card-dates";
  section.dataset.nodeId = String(node.id);
  container.appendChild(section);
  let current = node;
  const edit = (field, value, label) => {
    const { openCanvasNodeDateEditor } = require("./CanvasNodeDateEditor.js");
    let original = value;
    let addAsNew = false;
    return openCanvasNodeDateEditor(plugin, {
      path: canvasPath, value, label,
      save: async text => {
        const updated = field === "modifiedDates"
          ? addAsNew ? await service.changeModifiedDate(canvasPath, node.id, text)
            : await service.replaceModifiedDate(canvasPath, node.id, original, text)
          : await service.setTimestamp(canvasPath, node.id, field, original, text);
        original = field === "modifiedDates"
          ? normalizeModifiedDate(text) : nodeDates(updated)[field];
        addAsNew = false;
        current = updated;
        draw();
      },
      conflictLabel: field === "modifiedDates" ? "Save as new date" : "Replace latest value",
      resolveConflict: failure => {
        if (field === "modifiedDates") addAsNew = true;
        else original = failure.latestValue;
      },
      onClose: () => {
        const label = field === "modifiedDates" ? `Edit modified date ${original}`
          : field === "createdAt" ? "Edit date created" : "Edit date last opened";
        if (section.isConnected) [...section.querySelectorAll("button")]
          .find(button => button.getAttribute("aria-label") === label)?.focus();
      }
    });
  };

  function draw() {
    section.replaceChildren();
    const dates = nodeDates(current);
    const heading = doc.createElement("h5");
    heading.textContent = "Dates";
    section.appendChild(heading);
    const automatic = (label, value, field) => {
      const row = doc.createElement("div");
      const title = doc.createElement("span");
      title.textContent = `${label} `;
      const time = doc.createElement("time");
      time.textContent = value == null ? "Not recorded" : new Date(value).toLocaleString();
      if (value != null) time.dateTime = new Date(value).toISOString();
      const editButton = doc.createElement("button");
      editButton.type = "button";
      editButton.className = "tagstudio-date-value";
      editButton.setAttribute("aria-label", `Edit ${label.toLowerCase()}`);
      editButton.disabled = !service.canWrite(canvasPath);
      editButton.appendChild(time);
      editButton.addEventListener("click", () => { void edit(field, value, label.toLowerCase()); });
      row.append(title, editButton);
      section.appendChild(row);
    };
    automatic("Date created", dates.createdAt, "createdAt");
    automatic("Date last opened", dates.lastOpenedAt, "lastOpenedAt");
    const label = doc.createElement("div");
    label.textContent = "Date modified";
    section.appendChild(label);
    const error = doc.createElement("div");
    error.className = "tagstudio-card-dates-error";
    error.setAttribute("role", "alert");
    const controls = [];
    const button = (parent, text, action) => {
      const element = doc.createElement("button");
      element.type = "button";
      element.textContent = text;
      element.addEventListener("click", action);
      parent.appendChild(element);
      controls.push(element);
      return element;
    };
    const save = async (date, remove) => {
      error.textContent = "";
      controls.forEach(control => { control.disabled = true; });
      try {
        current = await service.changeModifiedDate(canvasPath, node.id, date, remove);
        draw();
      } catch (failure) {
        error.textContent = failure.message;
        controls.forEach(control => { control.disabled = !service.canWrite(canvasPath); });
      }
    };
    for (const date of dates.modifiedDates) {
      const row = doc.createElement("div");
      row.className = "tagstudio-card-date-row";
      const value = doc.createElement("time");
      value.dateTime = date;
      value.textContent = date;
      const editButton = button(row, "", () => { void edit("modifiedDates", date, "modified date"); });
      editButton.className = "tagstudio-date-value";
      editButton.setAttribute("aria-label", `Edit modified date ${date}`);
      editButton.appendChild(value);
      const remove = button(row, "Remove", () => { void save(date, true); });
      remove.setAttribute("aria-label", `Remove modified date ${date}`);
      section.appendChild(row);
    }
    if (!dates.modifiedDates.length) {
      const empty = doc.createElement("div");
      empty.textContent = "No dates added.";
      section.appendChild(empty);
    }
    const form = doc.createElement("form");
    form.className = "tagstudio-card-date-row";
    const input = doc.createElement("input");
    input.type = "text";
    input.placeholder = "2026-11-10_00-59-38 or 11/10/2026";
    input.title = "Year-first, month/day/year, or unambiguous day/month/year. Optional time uses colons or hyphens. Ambiguous dates use month/day/year.";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.required = true;
    input.setAttribute("aria-label", "Modified date or date and time to add");
    form.appendChild(input);
    controls.push(input);
    const add = button(form, "Add date", () => {
      if (input.reportValidity()) void save(input.value, false);
    });
    add.dataset.dateAction = "add";
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (!add.disabled && input.reportValidity()) void save(input.value, false);
    });
    section.append(form, error);
    controls.forEach(control => { control.disabled = !service.canWrite(canvasPath); });
    if (!service.enabled) error.textContent = "Card dates require Obsidian 1.7.4 or newer.";
  }
  draw();
  const changed = (path, id, updated) => {
    if (!section.isConnected) { service.listeners.delete(changed); return; }
    if (path !== canvasPath || id !== String(node.id)) return;
    current = updated;
    // A manual edit redraws after its own save. Keep a partially entered date
    // when an automatic access update arrives from a different view.
    const input = section.querySelector('input');
    const value = input?.value;
    const focused = doc.activeElement === input;
    draw();
    const replacement = section.querySelector('input');
    if (value) replacement.value = value;
    if (focused) replacement.focus();
  };
  changed.section = section;
  service.listeners.add(changed);
  return section;
}

module.exports = { renderCanvasNodeDates };
