// SPDX-License-Identifier: GPL-3.0-or-later
import path from "node:path";
import {readFile, realpath} from "node:fs/promises";
import {createHash} from "node:crypto";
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

export function reviewedInput(tool, input, plan, contents) {
  if (tool === "write") return {...input, content: contents[0]};
  if (tool === "edit") {
    if (contents[0] === plan.changes[0].after) return input;
    const {text: original} = splitBom(plan.changes[0].before);
    return {...input, oldString: original, newString: splitBom(contents[0]).text, replaceAll: false};
  }
  if (contents.every((text, i) => text === plan.changes[i].after)) return input;
  const pieces = plan.changes.map((change, i) => {
    const after = contents[i];
    if (change.kind === "delete" && after === "") return `*** Delete File: ${change.path}`;
    if (change.kind === "add") {
      return [`*** Add File: ${change.path}`, ...after.replace(/\n$/, "").split("\n").map(line => "+" + line)].join("\n");
    }
    // Earlier hunk review may change the source for this subsequent hunk.
    const earlier = plan.changes.findLastIndex((item, j) => j < i && item.path === change.path && !item.destination);
    const before = earlier < 0 ? change.before : contents[earlier];
    return fullUpdate(change.path, before, after, change.destination);
  });
  return {patchText: ["*** Begin Patch", ...pieces, "*** End Patch"].join("\n")};
}

export function createReviewer(bridge, directory) {
  // Serialize mutation review and application across this private server.
  let tail = Promise.resolve();
  return (tool, input, context, execute) => {
    const operation = tail.then(async () => {
      context.signal?.throwIfAborted();
      const state = await bridge.call("state", "GET", undefined, context.signal);
      const plan = await prepare(tool, input, directory);
      const files = [...plan.snapshots.values()].map(item => ({path: item.path}));
      await bridge.call("check", "POST", files, context.signal);
      if (!state.useDiff) {
        const result = await execute(input, context);
        await bridge.call("applied", "POST", files).catch(() => {});
        return result;
      }
      const accepted = [];
      for (const change of plan.changes) {
        accepted.push(await bridge.review(change, context.signal));
      }
      await assertUnchanged(plan.snapshots);
      await bridge.call("check", "POST", files, context.signal);
      context.signal?.throwIfAborted();
      if (tool === "edit" && accepted[0] === plan.changes[0].before)
        return {content: "No changes after Emacs review.", output: {files: [], replacements: 0}};
      const result = await execute(reviewedInput(tool, input, plan, accepted), context);
      await bridge.call("applied", "POST", files).catch(error => console.error("Emacs buffer refresh:", String(error)));
      return result;
    });
    tail = operation.catch(() => {});
    return operation;
  };
}
