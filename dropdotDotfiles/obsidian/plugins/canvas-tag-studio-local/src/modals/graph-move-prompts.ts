const { Modal, Setting } = require("obsidian");

type GraphMovePromptOptions = { title: string; description: string; placeholder: string };

class GraphMoveIdPrompt extends Modal {
  options: GraphMovePromptOptions;
  resolve: (value: string | null) => void;
  submitted = false;

  constructor(app: any, options: GraphMovePromptOptions, resolve: (value: string | null) => void) {
    super(app);
    this.options = options;
    this.resolve = resolve;
  }

  onOpen() {
    this.contentEl.empty();
    this.contentEl.createEl("h3", { text: this.options.title });
    this.contentEl.createEl("p", { text: this.options.description });
    const setting = new Setting(this.contentEl).addText((text: any) => {
      text.setPlaceholder(this.options.placeholder);
      text.inputEl.addEventListener("keydown", (event: KeyboardEvent) => {
        if (event.key === "Enter") {
          event.preventDefault();
          this.submit(text.getValue());
        }
      });
      window.setTimeout(() => text.inputEl.focus(), 0);
    });
    setting.addButton((button: any) => button.setButtonText("Move").setCta().onClick(() => this.submit(setting.controlEl.querySelector("input")?.value || "")));
  }

  submit(value: string) {
    if (this.submitted) return;
    this.submitted = true;
    this.resolve(String(value == null ? "" : value));
    this.close();
  }

  onClose() {
    this.contentEl.empty();
    if (!this.submitted) this.resolve(null);
  }
}

export function promptForGraphMoveId(app: any, options: GraphMovePromptOptions): Promise<string | null> {
  return new Promise((resolve) => new GraphMoveIdPrompt(app, options, resolve).open());
}

export type GraphMoveRelationPromptOptions = {
  title: string;
  description: string;
  knownTypes: string[];
  defaultType?: string;
};

class GraphMoveRelationTypePrompt extends Modal {
  options: GraphMoveRelationPromptOptions;
  resolve: (value: string | null) => void;
  submitted = false;

  constructor(app: any, options: GraphMoveRelationPromptOptions, resolve: (value: string | null) => void) {
    super(app);
    this.options = options;
    this.resolve = resolve;
  }

  onOpen() {
    this.contentEl.empty();
    this.contentEl.createEl("h3", { text: this.options.title });
    this.contentEl.createEl("p", { text: this.options.description });

    if (this.options.knownTypes && this.options.knownTypes.length > 0) {
      const btnContainer = this.contentEl.createDiv({
        attr: { style: "display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px;" }
      });
      for (const type of this.options.knownTypes) {
        const btn = btnContainer.createEl("button", { text: type, cls: "tagstudio-inspector-btn" });
        btn.addEventListener("click", () => this.submit(type));
      }
    }

    const setting = new Setting(this.contentEl).addText((text: any) => {
      text.setPlaceholder(this.options.defaultType || "e.g. is_a, contains, related_to");
      if (this.options.defaultType) text.setValue(this.options.defaultType);
      text.inputEl.addEventListener("keydown", (event: KeyboardEvent) => {
        if (event.key === "Enter") {
          event.preventDefault();
          this.submit(text.getValue());
        }
      });
      window.setTimeout(() => {
        text.inputEl.focus();
        if (this.options.defaultType) text.inputEl.select();
      }, 0);
    });
    setting.addButton((button: any) =>
      button.setButtonText("Confirm").setCta().onClick(() => {
        const val = setting.controlEl.querySelector("input")?.value || this.options.defaultType || "";
        this.submit(val);
      })
    );
  }

  submit(value: string) {
    if (this.submitted) return;
    const trimmed = String(value == null ? "" : value).trim();
    if (!trimmed) return;
    this.submitted = true;
    this.resolve(trimmed);
    this.close();
  }

  onClose() {
    this.contentEl.empty();
    if (!this.submitted) this.resolve(null);
  }
}

export function promptForGraphMoveRelationType(app: any, options: GraphMoveRelationPromptOptions): Promise<string | null> {
  return new Promise((resolve) => new GraphMoveRelationTypePrompt(app, options, resolve).open());
}
