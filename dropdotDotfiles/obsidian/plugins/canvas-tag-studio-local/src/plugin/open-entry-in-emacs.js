const path = require("path");
const { execFile } = require("child_process");
const pendingStarts = new WeakMap();

function execute(run, command, args, timeout) {
  return new Promise(resolve => {
    run(command, args, { timeout, maxBuffer: 65536, encoding: "utf8" },
      (error, stdout, stderr) => resolve({ error, stdout, detail: String(stderr || error?.message || "").trim() }));
  });
}

function connectionFailed(result) {
  return !!result.error && !result.error.killed && !/\*ERROR\*/.test(result.detail)
    && /can't find socket|can't connect to|could not connect|connection refused|no socket or alternate editor/i.test(result.detail);
}

function clientError(result) {
  if (result.error.killed) return new Error("Emacs did not respond within 15 seconds.");
  if (result.error.code === "ENOENT") return new Error("Emacs client was not found at /opt/homebrew/bin/emacsclient.");
  return new Error(`Could not open Minifiles in Emacs: ${result.detail}`);
}

async function startEmacs(run, {
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now = Date.now, startupTimeoutMs = 60000
} = {}) {
  const launched = await execute(run, "/usr/bin/open", ["-a", "/Applications/Emacs.app"], 10000);
  if (launched.error) throw new Error(`Could not launch Emacs: ${launched.detail}`);
  const deadline = now() + startupTimeoutMs;
  while (now() < deadline) {
    // Probe only: never repeat the tab-opening expression while starting up.
    const probe = await execute(run, "/opt/homebrew/bin/emacsclient",
      ["--alternate-editor=/usr/bin/false", "--eval", "t"], Math.min(2000, deadline - now()));
    if (!probe.error) return;
    if (!connectionFailed(probe) && !probe.error.killed) throw clientError(probe);
    await wait(Math.min(500, Math.max(0, deadline - now())));
  }
  throw new Error("Emacs opened, but its server was not ready within 60 seconds. Check Emacs for a startup error or run M-x server-start, then retry.");
}

async function ensureEmacsStarted(run, options) {
  if (!pendingStarts.has(run)) {
    const pending = startEmacs(run, options).finally(() => pendingStarts.delete(run));
    pendingStarts.set(run, pending);
  }
  await pendingStarts.get(run);
}

function focusedEntryFile(view, entryId, primaryNode, context) {
  const entry = view.plugin.db?.data?.entries?.find(item => String(item.id) === String(entryId));
  const node = context?.nodeIndex?.get(primaryNode?.id) || primaryNode;
  const canonical = String(entry?.properties?.node_file || "");
  const target = canonical || (node?.type === "file" ? String(node.file || "") : "");
  return target ? view.app.vault.getAbstractFileByPath(target) : null;
}

async function openEntryInEmacs(vault, file, run = execFile, startupOptions) {
  if (!file) return Promise.reject(new Error("This entry no longer has an existing file or folder."));
  const base = vault.adapter?.getBasePath?.();
  if (!base) return Promise.reject(new Error("Opening Emacs requires a local vault."));
  const absolute = path.resolve(base, file.path);
  const relative = path.relative(base, absolute);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return Promise.reject(new Error("The entry path is outside the vault."));
  }
  const expression = `(progn (require 'minifiles) (minifiles-buffer-visit-tab ${JSON.stringify(absolute)}) t)`;
  const args = ["--alternate-editor=/usr/bin/false", "--eval", expression];
  let result = await execute(run, "/opt/homebrew/bin/emacsclient", args, 15000);
  if (connectionFailed(result)) {
    await ensureEmacsStarted(run, startupOptions);
    result = await execute(run, "/opt/homebrew/bin/emacsclient", args, 15000);
  }
  if (result.error) throw clientError(result);
}

function addOpenInEmacsButton(actions, view, entryId, primaryNode, context, report, open = openEntryInEmacs) {
  const button = actions.createEl("button", {
    text: "Open in Emacs",
    attr: { style: "font-size: 0.7em; padding: 2px 6px; height: auto; cursor: pointer;" }
  });
  const update = () => {
    const file = focusedEntryFile(view, entryId, primaryNode, context);
    button.disabled = !file;
    button.title = file ? `Open ${file.path} in a new Emacs tab` : "This entry has no existing file or folder.";
  };
  update();
  button.addEventListener("click", async () => {
    if (button.disabled) return;
    button.disabled = true;
    try {
      await open(view.app.vault, focusedEntryFile(view, entryId, primaryNode, context));
      await view.plugin.canvasNodeDates?.markOpened(context?.file?.path, primaryNode?.id);
    }
    catch (error) { report(error.message); }
    finally { update(); }
  });
  return button;
}

module.exports = { focusedEntryFile, openEntryInEmacs, addOpenInEmacsButton };
