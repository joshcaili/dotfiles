const test = require("node:test");
const assert = require("node:assert/strict");
const { appendEntryEdit, formatEntryEditTime, updateEntryEdit, deleteEntryEdit } = require("../src/domain/services/entry-edit-history.js");

process.env.TZ = "America/New_York";

function fixture(properties = {}) {
  const entry = { id: "entry", properties };
  const db = {
    data: { entries: [entry] },
    saves: 0,
    updateEntryById(id, updates) {
      assert.equal(id, entry.id);
      this.saves++;
      Object.assign(entry, updates);
      return true;
    }
  };
  return { db, entry };
}

test("manual edits retain separate times, milliseconds, and unrelated properties", () => {
  const original = { topic: "canvas" };
  const { db, entry } = fixture(original);
  appendEntryEdit(db, "entry", new Date("2026-10-23T02:14:05.123Z"));
  appendEntryEdit(db, "entry", new Date("2026-10-23T02:14:05.456Z"));
  assert.deepEqual(entry.properties, {
    topic: "canvas",
    editHistory: ["2026-10-23T02:14:05.123Z", "2026-10-23T02:14:05.456Z"],
    lastModified: "2026-10-23T02:14:05.456Z"
  });
  assert.deepEqual(original, { topic: "canvas" });
  assert.equal(db.saves, 2);
});

test("legacy date-only records and repetitions survive subsequent timestamp edits", () => {
  const dates = ["2026-10-21", "2026-10-22", "2026-10-22"];
  const { db, entry } = fixture({ editHistory: dates, lastModified: "2026-10-22" });
  // This instant is still October 22 in the timezone of the legacy dates.
  appendEntryEdit(db, "entry", new Date("2026-10-23T02:14:05.123Z"));
  appendEntryEdit(db, "entry", new Date("2026-10-23T02:14:05.123Z"));
  assert.deepEqual(entry.properties.editHistory, [...dates, "2026-10-23T02:14:05.123Z", "2026-10-23T02:14:05.123Z"]);
  assert.equal(entry.properties.lastModified, "2026-10-23T02:14:05.123Z");
  assert.equal(dates.length, 3);
});

test("lastModified compares actual times across UTC offsets rather than string order", () => {
  for (const [previous, current, latest] of [
    ["2026-10-22T23:30:00-04:00", "2026-10-23T02:00:00.000Z", "2026-10-22T23:30:00-04:00"],
    ["2026-10-22T21:00:00+03:00", "2026-10-22T19:00:00.000Z", "2026-10-22T19:00:00.000Z"],
    ["2026-10-24", "2026-10-23T02:00:00.000Z", "2026-10-24"]
  ]) {
    const { db, entry } = fixture({ editHistory: [previous] });
    appendEntryEdit(db, "entry", new Date(current));
    assert.equal(entry.properties.lastModified, latest);
    assert.deepEqual(entry.properties.editHistory, [previous, current]);
  }
});

test("invalid history or clocks cannot replace existing history", () => {
  for (const history of ["2026-10-22", [null], ["2026-02-30"], ["2026-02-30T10:00:00Z"], ["2026-10-22T10:00:00"]]) {
    const original = { editHistory: history };
    const { db, entry } = fixture(original);
    assert.throws(() => appendEntryEdit(db, "entry"), /existing data was left unchanged/);
    assert.equal(entry.properties, original);
    assert.equal(db.saves, 0);
  }
  const { db } = fixture();
  assert.throws(() => appendEntryEdit(db, "entry", new Date(NaN)), /current date and time/);
  assert.equal(db.saves, 0);
});

test("history display shows local time while legacy dates keep their unknown time", () => {
  assert.equal(formatEntryEditTime("2026-10-22"), "2026-10-22 (time not recorded)");
  const display = formatEntryEditTime("2026-10-23T02:14:05.123Z");
  assert.match(display, /(?:10|22):14:05[.,]123/);
  assert.match(display, /EDT|GMT-4/);
  assert.equal(formatEntryEditTime(undefined), "—");
});

test("editing preserves exact other records and updates latest using timezone-aware order", () => {
  const dates = ["2026-10-22", "2026-10-22T23:30:00.123456-04:00", "2026-10-23T02:00:00Z"];
  const { db, entry } = fixture({ editHistory: dates, topic: "canvas" });
  updateEntryEdit(db, "entry", 0, "2026-10-21", dates);
  assert.deepEqual(entry.properties.editHistory, ["2026-10-21", ...dates.slice(1)]);
  assert.equal(entry.properties.lastModified, dates[1]);
  assert.equal(entry.properties.topic, "canvas");
  assert.equal(db.saves, 1);
  assert.equal(dates[0], "2026-10-22");
});

test("deleting by position retains duplicates and recalculates latest and empty state", () => {
  const { db, entry } = fixture({ editHistory: ["2026-10-22", "2026-10-21", "2026-10-22"], lastModified: "2026-10-22", topic: "canvas" });
  deleteEntryEdit(db, "entry", 2, entry.properties.editHistory.slice());
  assert.deepEqual(entry.properties.editHistory, ["2026-10-22", "2026-10-21"]);
  deleteEntryEdit(db, "entry", 0, entry.properties.editHistory.slice());
  assert.equal(entry.properties.lastModified, "2026-10-21");
  deleteEntryEdit(db, "entry", 0, entry.properties.editHistory.slice());
  assert.deepEqual(entry.properties, { editHistory: [], topic: "canvas" });
  assert.equal(db.saves, 3);
});

test("invalid input, stale history, missing records and failed saves do not overwrite history", () => {
  const { db, entry } = fixture({ editHistory: ["2026-10-22"] });
  const original = entry.properties;
  for (const invalid of ["", "2026-02-30", "2026-10-22T10:00:00", "2026-02-30T10:00:00Z"]) {
    assert.throws(() => updateEntryEdit(db, "entry", 0, invalid, original.editHistory), /valid/);
  }
  assert.throws(() => deleteEntryEdit(db, "entry", 0, ["2026-10-21"]), /changed/);
  assert.throws(() => updateEntryEdit(db, "entry", 0, "2026-10-21", []), /changed/);
  assert.throws(() => deleteEntryEdit(db, "entry", 1, original.editHistory), /no longer exists/);
  assert.throws(() => deleteEntryEdit(db, "missing", 0, original.editHistory), /no longer exists/);
  assert.equal(db.saves, 0);
  db.updateEntryById = () => false;
  assert.throws(() => deleteEntryEdit(db, "entry", 0, original.editHistory), /Could not save/);
  assert.throws(() => updateEntryEdit(db, "entry", 0, "2026-10-21", original.editHistory), /Could not save/);
  assert.equal(entry.properties, original);
});

test("inline history controls support cancel, validation, save, and deletion without closing", () => {
  const { JSDOM } = require("jsdom");
  const { renderEntryEditHistory } = require("../src/ui/inspector/entry-edit-history.js");
  const dom = new JSDOM("<main></main>");
  const container = dom.window.document.querySelector("main");
  const { db, entry } = fixture({ editHistory: ["2026-10-22", "2026-10-22"] });
  const section = renderEntryEditHistory(container, db, { ...entry }, "entry");
  section.open = true;
  const rows = () => [...section.querySelectorAll(".tagstudio-entry-edit-history-row")];
  const click = (row, text) => [...row.querySelectorAll("button")].find(button => button.textContent === text).click();
  click(rows()[0], "Edit");
  rows()[0].querySelector("input").value = "2026-10-20";
  click(rows()[0], "Cancel");
  assert.equal(db.saves, 0);
  assert.equal(rows()[0].querySelector("input"), null);
  click(rows()[0], "Edit");
  rows()[0].querySelector("input").value = "2026-02-30";
  click(rows()[0], "Save");
  assert.match(rows()[0].querySelector('[role="alert"]').textContent, /valid/);
  assert.equal(db.saves, 0);
  rows()[0].querySelector("input").value = "2026-10-20";
  click(rows()[0], "Save");
  assert.deepEqual(entry.properties.editHistory, ["2026-10-20", "2026-10-22"]);
  assert.equal(section.open, true);
  click(rows()[1], "Delete");
  assert.equal(entry.properties.lastModified, "2026-10-20");
  assert.match(section.querySelector("summary").textContent, /1 recorded edits/);
  click(rows()[0], "Delete");
  assert.deepEqual(entry.properties.editHistory, []);
  assert.equal("lastModified" in entry.properties, false);
  assert.match(section.textContent, /No recorded edits/);
  assert.equal(section.open, true);
  assert.equal(db.saves, 3);
  dom.window.close();
});

test("inline edits reject concurrent changes and retain the user's draft on save failure", () => {
  const { JSDOM } = require("jsdom");
  const { renderEntryEditHistory } = require("../src/ui/inspector/entry-edit-history.js");
  const dom = new JSDOM("<main></main>");
  const { db, entry } = fixture({ editHistory: ["2026-10-22"] });
  const section = renderEntryEditHistory(dom.window.document.querySelector("main"), db, { ...entry }, "entry");
  section.querySelector("button").click();
  const input = section.querySelector("input");
  input.value = "2026-10-20";
  const save = [...section.querySelectorAll("button")].find(button => button.textContent === "Save");
  db.updateEntryById = () => false;
  save.click();
  assert.match(section.querySelector('[role="alert"]').textContent, /Could not save/);
  assert.equal(input.value, "2026-10-20");
  entry.properties.editHistory.push("2026-10-23");
  save.click();
  assert.match(section.querySelector('[role="alert"]').textContent, /changed/);
  assert.deepEqual(entry.properties.editHistory, ["2026-10-22", "2026-10-23"]);
  assert.equal(db.saves, 0);
  dom.window.close();
});
