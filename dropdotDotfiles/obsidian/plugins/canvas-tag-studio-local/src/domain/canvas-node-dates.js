const META_KEY = "canvasFilterMeta";
const object = value => value && typeof value === "object" && !Array.isArray(value);
const timestamp = value => Number.isFinite(value) && value >= 0 && value <= 8640000000000000;

function validCalendarDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function normalizeModifiedDate(value) {
  if (typeof value !== "string") return null;
  const input = value.trim();
  const parts = /^(\d{4}([-/.])\d{1,2}\2\d{1,2}|\d{1,2}([-/.])\d{1,2}\3\d{4})(?:[T _](.+))?$/i.exec(input);
  if (!parts) return null;
  const fields = parts[1].split(/[-/.]/);
  const calendar = (year, month, day) => `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  let day;
  if (fields[0].length === 4) {
    day = calendar(...fields);
  } else {
    // Prefer month/day/year when both year-last interpretations are valid.
    day = calendar(fields[2], fields[0], fields[1]);
    if (!validCalendarDate(day)) day = calendar(fields[2], fields[1], fields[0]);
  }
  if (!validCalendarDate(day)) return null;
  if (parts[4] === undefined) return day;
  const time = /^(\d{2})([:-])(\d{2})(?:\2(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(parts[4]);
  if (!time) return null;
  const [, hour, , minute, second = "00", fraction = "0", zone = ""] = time;
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
  const date = new Date(`${day}T${hour}:${minute}:${second}.${fraction.padEnd(3, "0")}${zone.toUpperCase()}`);
  if (!Number.isFinite(date.getTime())) return null;
  // A local time in a daylight-saving gap must not silently become a later time.
  if (!zone && (date.getFullYear() !== Number(day.slice(0, 4)) || date.getMonth() + 1 !== Number(day.slice(5, 7))
    || date.getDate() !== Number(day.slice(8, 10)) || date.getHours() !== Number(hour) || date.getMinutes() !== Number(minute))) return null;
  const normalized = date.toISOString();
  return normalized.length === 24 ? normalized : null;
}

function modifiedDateTimestamp(value) {
  return Date.parse(value.length === 10 ? `${value}T00:00:00` : value);
}

function sortedModifiedDates(values) {
  const dates = (Array.isArray(values) ? values : []).map(normalizeModifiedDate).filter(value => value !== null);
  return [...new Set(dates)].sort((left, right) => modifiedDateTimestamp(right) - modifiedDateTimestamp(left) || right.localeCompare(left));
}

function nodeDates(node) {
  const meta = object(node?.[META_KEY]) ? node[META_KEY] : {};
  return {
    createdAt: timestamp(meta.createdAt) ? meta.createdAt : null,
    lastOpenedAt: timestamp(meta.lastOpenedAt) ? meta.lastOpenedAt : null,
    modifiedDates: sortedModifiedDates(meta.modifiedDates)
  };
}

function withNodeDates(node, dates) {
  return { ...node, [META_KEY]: { ...(object(node[META_KEY]) ? node[META_KEY] : {}), ...dates } };
}

function newCardDates(node, now = Date.now()) {
  const next = withNodeDates(node, { createdAt: now, modifiedDates: [] });
  delete next[META_KEY].lastOpenedAt;
  return next;
}

// Access time is outside edit history. Canvas clipboard patches must match
// records even when the user has opened a card since the patch was captured.
function withoutLastOpened(data) {
  return { ...data, nodes: (data.nodes || []).map(node => {
    if (!Object.hasOwn(node[META_KEY] || {}, "lastOpenedAt")) return node;
    const next = withNodeDates(node, {});
    delete next[META_KEY].lastOpenedAt;
    if (!Object.keys(next[META_KEY]).length) delete next[META_KEY];
    return next;
  }) };
}

function preserveLastOpened(data, current) {
  const dates = new Map((current.nodes || []).map(node => [String(node.id), nodeDates(node).lastOpenedAt]));
  return { ...data, nodes: (data.nodes || []).map(node => {
    const openedAt = dates.get(String(node.id));
    if (openedAt == null) return node;
    return withNodeDates(node, { lastOpenedAt: Math.max(openedAt, nodeDates(node).lastOpenedAt || 0) });
  }) };
}

module.exports = { META_KEY, nodeDates, withNodeDates, newCardDates, validCalendarDate, normalizeModifiedDate, modifiedDateTimestamp, sortedModifiedDates, withoutLastOpened, preserveLastOpened };
