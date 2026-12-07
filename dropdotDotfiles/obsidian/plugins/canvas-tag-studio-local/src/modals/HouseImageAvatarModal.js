const { Modal } = require("obsidian");

class HouseImageAvatarModal extends Modal {
  constructor(app, imageUrl, onSubmit) {
    super(app);
    this.imageUrl = imageUrl;
    this.onSubmit = onSubmit;
    this.crop = { x: 0, y: 0, width: 1, height: 1 };
    this.shape = "circle";
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("tagstudio-avatar-crop-modal");
    contentEl.createEl("h2", { text: "Set House Image" });
    const controls = contentEl.createDiv({ cls: "tagstudio-avatar-crop-controls" });
    const shape = controls.createEl("select", { cls: "dropdown" });
    shape.createEl("option", { text: "Circular crop", attr: { value: "circle" } });
    shape.createEl("option", { text: "Rectangular crop", attr: { value: "rect" } });
    const stage = contentEl.createDiv({ cls: "tagstudio-avatar-crop-stage" });
    const image = stage.createEl("img", { attr: { src: this.imageUrl, alt: "Selected House image" } });
    const frame = stage.createDiv({ cls: "tagstudio-avatar-crop-frame is-circle" });
    const handle = frame.createDiv({ cls: "tagstudio-avatar-crop-handle" });
    let drag = null;
    const sync = () => {
      frame.classList.toggle("is-circle", this.shape === "circle");
      frame.style.left = `${this.crop.x * 100}%`;
      frame.style.top = `${this.crop.y * 100}%`;
      frame.style.width = `${this.crop.width * 100}%`;
      frame.style.height = `${this.crop.height * 100}%`;
    };
    const rectFor = () => stage.getBoundingClientRect();
    const onMove = (event) => {
      if (!drag) return;
      const bounds = rectFor();
      const dx = (event.clientX - drag.x) / bounds.width;
      const dy = (event.clientY - drag.y) / bounds.height;
      if (drag.kind === "move") {
        this.crop.x = Math.max(0, Math.min(1 - this.crop.width, drag.crop.x + dx));
        this.crop.y = Math.max(0, Math.min(1 - this.crop.height, drag.crop.y + dy));
      } else {
        let width = Math.max(.05, Math.min(1 - this.crop.x, drag.crop.width + dx));
        let height = Math.max(.05, Math.min(1 - this.crop.y, drag.crop.height + dy));
        if (this.shape === "circle") {
          const side = Math.min(width, height);
          width = side; height = side;
        }
        this.crop.width = width; this.crop.height = height;
      }
      sync();
    };
    const end = () => { drag = null; window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerup", end); };
    const begin = (kind, event) => {
      event.preventDefault(); event.stopPropagation();
      drag = { kind, x: event.clientX, y: event.clientY, crop: Object.assign({}, this.crop) };
      window.addEventListener("pointermove", onMove); window.addEventListener("pointerup", end);
    };
    frame.addEventListener("pointerdown", (event) => begin("move", event));
    handle.addEventListener("pointerdown", (event) => begin("resize", event));
    shape.addEventListener("change", () => { this.shape = shape.value; if (this.shape === "circle") this.crop.height = this.crop.width = Math.min(this.crop.width, this.crop.height); sync(); });
    sync();
    const actions = contentEl.createDiv({ cls: "modal-button-container" });
    const cancel = actions.createEl("button", { text: "Cancel" });
    const save = actions.createEl("button", { text: "Use image", cls: "mod-cta" });
    cancel.addEventListener("click", () => this.close());
    save.addEventListener("click", () => { this.onSubmit({ crop: Object.assign({}, this.crop), shape: this.shape }); this.close(); });
  }
  onClose() { this.contentEl.empty(); }
}

module.exports = { HouseImageAvatarModal };
