// SPDX-License-Identifier: GPL-3.0-or-later
import path from "node:path";
import {readFile, realpath} from "node:fs/promises";
import {createHash, randomUUID} from "node:crypto";
import * as Patch from "./vendor/patch.js";
import {normalizeForMatch, findOccurrences, findLineOccurrences} from "./vendor/edit-match.js";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const splitBom = text => ({bom: text.startsWith("\uFEFF"), text: text.replace(/^\uFEFF/, "")});
const joinBom = (text, bom) => bom && !text.startsWith("\uFEFF") ? "\uFEFF" + text : text;

export async function snapshot(file) {
  try {
    const bytes = await readFile(file);
    const content = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(bytes);
    if (content.includes("\0")) throw new Error(`Binary file cannot be reviewed: ${file}`);
    return {path: file, exists: true, content, hash: hash(bytes), real: await realpath(file)};
  } catch (error) {
    if (error.code === "ENOENT") return {path: file, exists: false, content: "", hash: null};
    throw error;
  }
}

export async function assertUnchanged(snapshots) {
  for (const before of snapshots.values()) {
    const now = await snapshot(before.path);
    if (before.hash !== now.hash || before.exists !== now.exists || before.real !== now.real)
      throw new Error(`File changed during Emacs review: ${before.path}. Retry against the latest contents.`);
  }
}

export function editPreview(original, input) {
  const {text: source, bom} = splitBom(original);
  if (input.oldString === input.newString) throw new Error("No changes to apply");
  if (!input.oldString) throw new Error("oldString must not be empty; use write");
  const ending = source.includes("\r\n") ? "\r\n" : "\n";
  const oldString = input.oldString.replaceAll("\r\n", "\n").replaceAll("\n", ending);
  const newString = input.newString.replaceAll("\r\n", "\n").replaceAll("\n", ending);
  const exact = findOccurrences(source, oldString);
  const unicode = exact.length ? [] : findOccurrences(normalizeForMatch(source), normalizeForMatch(oldString));
  const trailing = exact.length || unicode.length ? [] : findLineOccurrences(source, oldString);
  const matches = exact.length ? exact : unicode.length ? unicode : trailing;
  if (!matches.length) throw new Error(`Could not find oldString in ${input.path}`);
  if (matches.length > 1 && input.replaceAll !== true) throw new Error("oldString is not unique");
  const after = [...(input.replaceAll ? matches : matches.slice(0, 1))].reverse()
    .reduce((content, match) => content.slice(0, match.start) + newString + content.slice(match.end), source);
  return {after: joinBom(after, bom), replacements: matches.length};
}

export async function prepare(tool, input, directory) {
  const snapshots = new Map();
  const absolute = name => path.resolve(directory, name);
  const remember = async name => {
    const file = absolute(name);
    if (!snapshots.has(file)) snapshots.set(file, await snapshot(file));
    return snapshots.get(file);
  };
  if (tool === "write" || tool === "edit") {
    const before = await remember(input.path);
    if (tool === "edit" && !before.exists) throw new Error(`File not found: ${input.path}`);
    const after = tool === "write" ? input.content : editPreview(before.content, input).after;
    return {snapshots, changes: [{path: before.path, before: before.content, after, kind: before.exists ? "update" : "add"}]};
  }
  const parsed = Patch.parse(input.patchText);
  if (parsed.error) throw parsed.error;
  if (!parsed.success.length) throw new Error("Empty patch");
  const changes = [], updates = new Map();
  for (const hunk of parsed.success) {
    const before = await remember(hunk.path);
    if (hunk.type !== "add" && !before.exists) throw new Error(`File not found: ${hunk.path}`);
    const original = updates.get(before.path) ?? before.content;
    let after;
    if (hunk.type === "add") after = hunk.contents === "" || hunk.contents.endsWith("\n") ? hunk.contents : hunk.contents + "\n";
    else if (hunk.type === "delete") after = "";
    else {
      const update = Patch.derive(hunk.path, hunk.chunks, original);
      after = Patch.joinBom(update.content, update.bom);
    }
    const destination = hunk.movePath ? (await remember(hunk.movePath)).path : undefined;
    changes.push({path: before.path, destination, before: original, after, kind: hunk.type});
    if (hunk.type === "update" && !destination) updates.set(before.path, after);
  }
  return {snapshots, changes};
}

function fullUpdate(file, before, after, destination) {
  // Native Patch.derive owns newline/BOM handling. Keep its matching semantics.
  const lines = value => splitBom(value).text.replace(/\n$/, "").split("\n");
  const oldLines = before === "" ? [] : lines(before);
  const newLines = after === "" ? [] : lines(after);
  const body = [...oldLines.map(line => "-" + line), ...newLines.map(line => "+" + line)];
  if (!body.length) body.push("+");
  return [`*** Update File: ${file}`, ...(destination ? [`*** Move to: ${destination}`] : []), "@@", ...body].join("\n");
}

export function reviewedInput(tool, input, plan, contents, decisions = []) {
  if (tool === "write") return {...input, content: contents[0]};
  if (tool === "edit") {
    if (contents[0] === plan.changes[0].after) return input;
    const {text: original} = splitBom(plan.changes[0].before);
    return {...input, oldString: original, newString: splitBom(contents[0]).text, replaceAll: false};
  }
  if (contents.every((text, i) => text === plan.changes[i].after && decisions[i] !== "declined")) return input;
  const pieces = plan.changes.map((change, i) => {
    if (decisions[i] === "declined") return null;
    const after = contents[i];
    if (change.kind === "update" && !change.destination && after === change.before) return null;
    if (change.kind === "delete" && after === "") return `*** Delete File: ${change.path}`;
    if (change.kind === "add") {
      return [`*** Add File: ${change.path}`, ...after.replace(/\n$/, "").split("\n").map(line => "+" + line)].join("\n");
    }
    // Earlier hunk review may change the source for this subsequent hunk.
    const earlier = plan.changes.findLastIndex((item, j) => j < i && item.path === change.path && !item.destination && decisions[j] !== "declined");
    const before = earlier < 0 ? change.before : contents[earlier];
    return fullUpdate(change.path, before, after, change.destination);
  });
  return {patchText: ["*** Begin Patch", ...pieces.filter(piece => piece !== null), "*** End Patch"].join("\n")};
}

export function createReviewer(bridge, directory) {
  // Serialize mutation review and application across this private server.
  let tail = Promise.resolve();
  const run = (tool, input, context, execute, saved) => {
    let changes, record, applying = false;
    const progress = async (status, extra = {}) => {
      if (!record) return;
      Object.assign(record, extra, {status});
      await bridge.call("recovery-progress", "POST", {
        operationID: record.id, status, accepted: record.accepted, ...extra,
      });
    };
    const notify = (status, reason) => bridge.call("review-status", "POST", {
      id: context.id ?? "mutation", operationID: record?.id, sessionID: context.sessionID,
      messageID: context.messageID, toolID: context.id, status, reason,
      path: changes?.map(change => change.path).join(", "),
      // Metadata only; never send file contents to the sidebar.
      files: changes?.map(({path, destination, kind}) => ({path, destination, kind})),
      // The bridge consumes these privately before publishing sidebar metadata.
      // Send the whole plan before the first sequential review can block us.
      ...(status === "proposed" ? {
        previews: changes?.map(({path, destination, before, after, kind}, index) => ({path, destination, before, kind,
          operationID: record?.id, fileIndex: index,
          after: record?.accepted?.[index] ?? record?.drafts?.[index]?.text ?? after})),
      } : {}),
    }).catch(() => {});
    const operation = tail.then(async () => {
      context.signal?.throwIfAborted();
      const state = await bridge.call("state", "GET", undefined, context.signal);
      const plan = saved ? {changes: saved.changes,
        snapshots: new Map(saved.snapshots.map(item => [item.path, item]))}
        : await prepare(tool, input, directory);
      changes = plan.changes;
      if (saved || state.useDiff) {
        record = saved ? structuredClone(saved) : {
          version: 1, id: randomUUID(), directory: path.resolve(directory),
          sessionID: context.sessionID, messageID: context.messageID,
          toolID: context.id, agent: context.agent ?? "build", tool, input,
          changes, snapshots: [...plan.snapshots.values()], accepted: [],
          status: "pending", createdAt: Date.now(),
        };
        record.accepted ??= [];
        if (saved && (saved.status !== "pending" || path.resolve(saved.directory) !== path.resolve(directory)))
          throw new Error("Recovery is not pending in this project; inspect the saved operation before retrying");
        await bridge.call("recovery", "POST", record, context.signal);
        await assertUnchanged(plan.snapshots);
      }
      await notify("proposed");
      const files = [...plan.snapshots.values()].map(item => ({path: item.path}));
      await bridge.call("check", "POST", files, context.signal);
      if (!state.useDiff && !saved) {
        const result = await execute(input, context);
        await notify("applied");
        await bridge.call("applied", "POST", files).catch(() => {});
        return result;
      }
      const accepted = record.accepted;
      for (let index = accepted.length; index < plan.changes.length; index++) {
        await assertUnchanged(plan.snapshots);
        await bridge.call("check", "POST", files, context.signal);
        const change = plan.changes[index], draft = record.drafts?.[index];
        accepted.push(await bridge.review({...change, after: draft?.text ?? change.after,
          operationID: record.id, fileIndex: index, view: draft?.view, reviewState: draft?.reviewState,
          sessionID: context.sessionID, messageID: context.messageID, toolID: context.id}, context.signal));
        await progress("pending", {accepted});
      }
      // Editing an earlier approval while later files are reviewed reopens it.
      // The editor locks all resolved drafts in one synchronous finalization step.
      let decisions = [];
      for (;;) {
        const final = await bridge.call("review-finalize", "POST", {operationID: record.id}, context.signal);
        if (!final || typeof final.ready !== "boolean") {
          // Only bridges advertising hunk review require draft reconciliation.
          // Retain compatibility with older whole-file review bridges.
          if (state.hunkReview) throw new Error("Emacs draft finalization is unavailable");
          break;
        }
        if (final.ready) {
          accepted.splice(0, accepted.length, ...final.contents);
          decisions = final.decisions;
          break;
        }
        for (const index of final.pending) {
          const change = plan.changes[index];
          accepted[index] = await bridge.review({...change, after: final.contents[index],
            operationID: record.id, fileIndex: index,
            sessionID: context.sessionID, messageID: context.messageID, toolID: context.id}, context.signal);
          await progress("pending", {accepted});
        }
      }
      await assertUnchanged(plan.snapshots);
      await bridge.call("check", "POST", files, context.signal);
      context.signal?.throwIfAborted();
      if ((tool !== "patch" && (decisions[0] === "declined" ||
            (plan.changes[0].kind !== "add" && accepted[0] === plan.changes[0].before))) ||
          (tool === "patch" && plan.changes.every((change, index) =>
            decisions[index] === "declined" || (change.kind === "update" && !change.destination && accepted[index] === change.before)))) {
        await progress("unchanged");
        await notify("unchanged");
        return {content: "No changes after Emacs review.", output: {files: [], replacements: 0}};
      }
      // A later update must not resurrect text declined in an earlier update
      // of the same path. Require a fresh proposal if those bases diverged.
      for (let index = 0; index < plan.changes.length; index++) {
        const change = plan.changes[index];
        if (change.kind !== "update" || decisions[index] === "declined") continue;
        const earlier = plan.changes.findLastIndex((item, j) => j < index && item.path === change.path && !item.destination);
        if (earlier >= 0 && accepted[earlier] !== change.before)
          throw new Error(`Review conflict: an earlier decision changed the base for ${change.path}. Retry against the reviewed contents.`);
      }
      await progress("applying");
      applying = true;
      const result = await execute(reviewedInput(tool, input, plan, accepted, decisions), context);
      // Once native execution has begun, any failure is uncertain and must not replay.
      await progress("applied");
      await notify("applied");
      await bridge.call("applied", "POST", files).catch(error => console.error("Emacs buffer refresh:", String(error)));
      return result;
    });
    tail = operation.catch(() => {});
    return operation.catch(async error => {
      const reason = String(error.message ?? error);
      const status = context.signal?.aborted ? "cancelled"
        : /changed during|Unsaved Emacs|conflict/i.test(reason) ? "conflicting"
        : /reject|cancel/i.test(reason) ? "rejected" : "failed";
      await progress(applying ? "uncertain" : status, {reason}).catch(() => {});
      await notify(status, reason);
      throw error;
    });
  };
  run.resume = (record, context, execute) => run(record.tool, record.input, context, execute, record);
  return run;
}
