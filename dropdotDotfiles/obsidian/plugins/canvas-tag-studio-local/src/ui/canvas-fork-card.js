function createCanvasForkControl(doc, onFork) {
  const { setIcon } = require("obsidian");
  const element = doc.createElement("div");
  element.className = "canvas-control-group mod-raised";
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "clickable-icon canvas-control-item";
  button.setAttribute("aria-label", "Fork card");
  setIcon(button, "git-fork");
  element.appendChild(button);

  const handleClick = event => {
    event.stopPropagation();
    if (!button.disabled) onFork();
  };
  // Let the browser activate the button without invoking Canvas shortcuts.
  button.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") event.stopPropagation();
  });
  button.addEventListener("click", handleClick);
  return {
    element,
    setEnabled(enabled) {
      button.disabled = !enabled;
      button.classList.toggle("is-disabled", !enabled);
      element.title = enabled ? "Fork card with the same creation date" : "Select one dated card on an editable Canvas to fork it";
    },
    dispose() {
      button.removeEventListener("click", handleClick);
      element.remove();
    }
  };
}

module.exports = { createCanvasForkControl };
