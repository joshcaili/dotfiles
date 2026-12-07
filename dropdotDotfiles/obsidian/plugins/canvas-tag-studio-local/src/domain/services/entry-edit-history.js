const { coercePropertyValue } = require("../../typed-properties.js");

const EDIT_HISTORY_KEYS = ["editHistory", "lastModified"];
const inspectors = new WeakMap();
const activations = new WeakMap();
let editTimeFormatter;

function entryEditTime(value) {
  if (typeof value !== "string") return NaN;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (coercePropertyValue(value.slice(0, 10), "Date").error
    || (!dateOnly && coercePropertyValue(value, "DateTime").error)) return NaN;
  // Legacy dates were recorded in local time. Use the start of that day only
  // for ordering; preserve the stored date because its actual time is unknown.
  return Date.parse(dateOnly ? `${value}T00:00:00` : value);
}

function formatEntryEditTime(value) {
  const time = entryEditTime(value);
  if (!Number.isFinite(time)) return String(value || "—");
  if (value.length === 10) return `${value} (time not recorded)`;
  editTimeFormatter ||= new Intl.DateTimeFormat(undefined, {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    fractionalSecondDigits: 3, timeZoneName: "short"
  });
  return editTimeFormatter.format(new Date(time));
}

function trackEntryInspector(plugin, context) {
  if (!plugin) return;
  inspectors.set(plugin, context);
  // Interacting with an older, still-open inspector makes it the target.
  const activate = () => inspectors.set(plugin, context);
  const container = context.marker.parentElement;
  if (container) {
    const previous = activations.get(container);
    if (previous) {
      container.removeEventListener("pointerdown", previous);
      container.removeEventListener("focusin", previous);
    }
    container.addEventListener("pointerdown", activate);
    container.addEventListener("focusin", activate);
    activations.set(container, activate);
  }
}

function appendEntryEdit(db, entryId, now = new Date()) {
  const entry = (db?.data?.entries || []).find(item => String(item.id) === String(entryId));
  if (!entry) throw new Error("The inspected entry no longer exists.");
  const properties = { ...entry.properties };
  const history = properties.editHistory === undefined ? [] : properties.editHistory;
  if (!Array.isArray(history) || history.some(value => !Number.isFinite(entryEditTime(value)))) {
    throw new Error("editHistory must be a list of valid dates or ISO timestamps with a timezone; existing data was left unchanged.");
  }
  if (!Number.isFinite(now.getTime())) throw new Error("Could not determine the current date and time.");
  const timestamp = now.toISOString();
  properties.editHistory = [...history, timestamp];
  // Compare instants rather than strings: imported timestamps may use a
  // different UTC offset, and older records may still contain only a date.
  properties.lastModified = history.reduce((latest, value) => entryEditTime(value) > entryEditTime(latest) ? value : latest, timestamp);
  if (!db.updateEntryById(entry.id, { properties })) throw new Error("Could not save edit history.");
  return { ...entry, properties };
}

function changeEntryEdit(db, entryId, index, expectedHistory, replacement) {
  const entry = (db?.data?.entries || []).find(item => String(item.id) === String(entryId));
  if (!entry) throw new Error("The inspected entry no longer exists.");
  const history = entry.properties?.editHistory;
  if (!Array.isArray(history) || !Array.isArray(expectedHistory)
    || history.length !== expectedHistory.length
    || history.some((value, position) => value !== expectedHistory[position])) {
    throw new Error("Edit history changed. Reopen the entry inspector and try again.");
  }
  if (!Number.isInteger(index) || index < 0 || index >= history.length) {
    throw new Error("This history record no longer exists.");
  }
  if (replacement !== undefined && !Number.isFinite(entryEditTime(replacement))) {
    throw new Error("Enter a valid YYYY-MM-DD date or ISO timestamp with a timezone.");
  }
  const nextHistory = history.slice();
  if (replacement === undefined) nextHistory.splice(index, 1);
  else nextHistory[index] = replacement;
  if (nextHistory.some(value => !Number.isFinite(entryEditTime(value)))) {
    throw new Error("History contains an invalid date. Correct or delete that record first.");
  }
  const properties = { ...entry.properties, editHistory: nextHistory };
  if (nextHistory.length) {
    properties.lastModified = nextHistory.reduce((latest, value) => entryEditTime(value) > entryEditTime(latest) ? value : latest);
  } else delete properties.lastModified;
  if (!db.updateEntryById(entry.id, { properties })) throw new Error("Could not save edit history.");
  return { ...entry, properties };
}

function updateEntryEdit(db, entryId, index, value, expectedHistory) {
  if (typeof value !== "string") throw new Error("Enter a valid date or timestamp.");
  return changeEntryEdit(db, entryId, index, expectedHistory, value.trim());
}

function deleteEntryEdit(db, entryId, index, expectedHistory) {
  return changeEntryEdit(db, entryId, index, expectedHistory);
}

function registerEntryEditHistoryCommand(plugin, Notice) {
  plugin.addCommand({
    id: "tagstudio-record-entry-edit",
    name: "Record edit for inspected entry",
    callback: () => {
      const context = inspectors.get(plugin);
      if (!context?.marker?.isConnected || !context.marker.getClientRects().length) {
        new Notice("Open an entry in the inspector first.");
        return;
      }
      let entry;
      try {
        entry = context.record ? context.record() : appendEntryEdit(plugin.db, context.entryId);
        if (!entry) throw new Error("The inspected Canvas card is no longer available.");
      } catch (error) {
        new Notice(error.message);
        return;
      }
      context.refresh(entry);
      new Notice(`Edit recorded: ${entry.properties.editHistory.length} total.`);
    }
  });
}

module.exports = { EDIT_HISTORY_KEYS, formatEntryEditTime, trackEntryInspector, appendEntryEdit, updateEntryEdit, deleteEntryEdit, registerEntryEditHistoryCommand };
