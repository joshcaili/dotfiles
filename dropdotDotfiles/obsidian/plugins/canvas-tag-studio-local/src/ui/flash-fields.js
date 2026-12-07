const { Compartment } = require("@codemirror/state");
const { Vim, getCM } = require("@replit/codemirror-vim");

const flashExtensions = new Compartment();
const registries = new WeakMap();

function registerFlashField(app, view, closeCompletion) {
  const registry = app && registries.get(app);
  return registry?.add(view, closeCompletion) || (() => {});
}

function routeFlashKey(app, event) {
  if (event.defaultPrevented) return false;
  const editor = event.target?.closest?.(".cm-editor");
  const attachment = editor && app && registries.get(app)?.fields.get(editor)?.attachment;
  if (!attachment?.handleKeyDown(event)) return false;
  event.preventDefault();
  event.stopImmediatePropagation();
  return true;
}

function createFlashFields(app) {
  const fields = new Map();
  let connection = null;
  let disposed = false;

  function detach(field) {
    const attachment = field.attachment;
    field.attachment = null;
    attachment?.dispose();
  }

  function connect(attach, onDisconnect) {
    if (disposed) return () => {};
    connection?.disconnect();
    const disconnect = () => {
      if (connection?.disconnect !== disconnect) return;
      connection = null;
      for (const field of fields.values()) detach(field);
      onDisconnect?.();
    };
    connection = { attach, disconnect };
    for (const field of fields.values()) field.attachment = attach(field.editor);
    return disconnect;
  }

  const registry = {
    fields,
    connect,
    add(view, closeCompletion) {
      const editor = {
        view,
        Vim,
        getAdapter: () => getCM(view),
        closeCompletion,
        setExtensions: extensions => view.dispatch({ effects: flashExtensions.reconfigure(extensions) })
      };
      const field = { editor, attachment: null };
      fields.set(view.dom, field);
      if (connection) field.attachment = connection.attach(editor);
      return () => {
        if (fields.get(view.dom) !== field) return;
        fields.delete(view.dom);
        detach(field);
      };
    },
    dispose() {
      disposed = true;
      if (registries.get(app) === registry) registries.delete(app);
      connection?.disconnect();
      fields.clear();
    }
  };
  registries.set(app, registry);
  return registry;
}

module.exports = {
  createFlashFields,
  flashFieldExtension: flashExtensions.of([]),
  registerFlashField,
  routeFlashKey
};
