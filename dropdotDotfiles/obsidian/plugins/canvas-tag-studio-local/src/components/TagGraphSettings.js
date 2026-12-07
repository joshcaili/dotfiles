const { getGlobalRelations } = require("../domain/services/global-relation-rename-service.js");
const { Notice } = require("obsidian");
const { formatFamilyIdentityRules, parseFamilyIdentityRules } = require("../domain/services/family-rules-service.js");

function mountTagGraphSettings(container, plugin) {
  const commits = [];
  let pending = Promise.resolve();
  const enqueue = (save) => {
    pending = pending.then(save).catch((error) => {
      console.error("Could not save Tag graph settings", error);
      new Notice("Could not save Tag graph settings.");
    });
    return pending;
  };
  const field = (name, description) => {
    const row = container.createDiv({ cls: "tagstudio-tag-graph-setting" });
    const label = row.createEl("label", { text: name });
    row.createDiv({ text: description, cls: "setting-item-description" });
    return { row, label };
  };
  const bind = (input, save) => {
    let saved = input.value;
    const commit = () => {
      const value = input.value;
      if (value === saved) return pending;
      saved = value;
      return enqueue(() => save(value));
    };
    // Keep the raw draft (including a trailing comma) until editing finishes.
    input.addEventListener("change", commit);
    commits.push(commit);
    return input;
  };
  const text = (name, description, value, placeholder, save, multiline = false) => {
    const { row, label } = field(name, description);
    const input = label.createEl(multiline ? "textarea" : "input", {
      attr: { ...(multiline ? { rows: "5" } : { type: "text" }), "aria-label": name, placeholder }
    });
    input.value = value;
    bind(input, save);
    return row;
  };
  const saveProperty = async (key, value) => { plugin[key] = value; await plugin.saveSettings(); };
  const split = (value) => Array.from(new Set(value.split(",").map((item) => item.trim()).filter(Boolean)));

  const hover = field("Hover connection depth", "Degrees of connections whose labels appear on hover. Set to 5 for unlimited.");
  const slider = hover.label.createEl("input", { attr: { type: "range", min: "0", max: "5", step: "1", "aria-label": "Hover connection depth" } });
  slider.value = String(plugin.tagGraphHoverDepth ?? 1);
  const output = hover.row.createEl("output", { text: slider.value });
  slider.addEventListener("input", () => { output.textContent = slider.value === "5" ? "Unlimited" : slider.value; });
  bind(slider, (value) => saveProperty("tagGraphHoverDepth", Number(value)));

  text("New-tag preset values", "Comma-separated preset values offered when creating a tag.",
    (plugin.tagPresetValues || []).join(", "), "person, place, project",
    (value) => saveProperty("tagPresetValues", split(value)));

  const picker = field("Tag-add edge picker return", "Return to the tag menu automatically after choosing an edge, or press Tab manually.");
  const select = picker.label.createEl("select", { attr: { "aria-label": "Tag-add edge picker return" } });
  select.createEl("option", { text: "Manual Tab return", attr: { value: "manual" } });
  select.createEl("option", { text: "Return automatically", attr: { value: "automatic" } });
  select.value = plugin.globalTagAddEdgePickerReturnMode === "automatic" ? "automatic" : "manual";
  bind(select, (value) => saveProperty("globalTagAddEdgePickerReturnMode", value));

  text("Relations in “Configured relations” view", "Comma-separated labels. Other relations shows the complement. Use () for unlabeled edges.",
    plugin.getTagGraphIsARelationLabels().join(", "), "hasInstance, contains, ()",
    (value) => plugin.setTagGraphIsARelationLabels(value));

  const breadcrumb = field("Graph path breadcrumb relations", "Directed parent→child relations used to construct paths. Leave all unchecked to disable the command.");
  const data = plugin.db?.data || {};
  const relations = new Set([
    ...getGlobalRelations(data).map((group) => group.name),
    ...(plugin.graphPathBreadcrumbRelationTypes || [])
  ]);
  const selected = new Set(plugin.graphPathBreadcrumbRelationTypes || []);
  for (const relation of [...relations].sort((a, b) => a.localeCompare(b))) {
    const label = breadcrumb.row.createEl("label", { cls: "tagstudio-graph-filter-item" });
    const input = label.createEl("input", { attr: { type: "checkbox" } });
    input.checked = selected.has(relation);
    label.appendText(` ${relation}`);
    input.addEventListener("change", () => {
      input.checked ? selected.add(relation) : selected.delete(relation);
      const values = [...selected];
      enqueue(() => saveProperty("graphPathBreadcrumbRelationTypes", values));
    });
  }

  text("Shared family relation labels", "Comma-separated Tag→Tag labels shared by tag instances in the same family. Clear to disable sharing.",
    plugin.getSharedTagRelationLabels().join(", "), "is_a, related_to",
    (value) => plugin.setFamilyRelationPolicy(split(value), plugin.familyIdentityRules));
  text("Family identity rules", "One label per line: label: property1, property2. Property names are case-sensitive.",
    formatFamilyIdentityRules(plugin.familyIdentityRules), "person: name\nplace: name, country",
    (value) => plugin.setFamilyRelationPolicy(plugin.sharedTagRelationLabels, parseFamilyIdentityRules(value)), true);

  // The panel can close on pointerdown, before the browser dispatches blur.
  return () => { for (const commit of commits) commit(); return pending; };
}

module.exports = { mountTagGraphSettings };
