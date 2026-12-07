# OpenCode IDE for Emacs

Local port of [claude-code-ide.el](https://github.com/manzaltu/claude-code-ide.el),
revision `50a3d55262805d7207889ed429ff30da96fbf68b`. See `UPSTREAM`, the original
file headers, and `LICENSE` for attribution. The OpenCode edit-matching and
patch helpers retain their MIT license in `plugin/vendor/LICENSE-OpenCode`.

Requires Emacs 28.1+, Transient 0.9+, and OpenCode **v2.0.27**. The native
frontend uses built-in Emacs HTTP/networking and does not require a terminal.
Evil is optional. vterm, eat, and Ghostel remain supported for TUI fallback.
The plugin runs inside OpenCode; Node is needed only for tests.

## Diagnosing context timeouts

Bridge timing diagnostics are always recorded, independently of the general
debug setting. Ordinary bridge calls retain their five-second deadline and
error propagation. While a proposal is open, a timed-out read of its review
status is retried using the same review ID; creation and application are never
replayed. After updating, restart
Emacs and the managed OpenCode instance before reproducing so both sides use
the instrumentation. Existing running instances are not automatically changed.

Inspect `*opencode-ide-timing*` for Emacs JSON records. Plugin records prefixed
`[opencode-ide-timing]` go to server stderr, captured in the hidden
` *opencode-ide-server*` buffer (additional instances have numbered buffers;
enable hidden buffers in your buffer picker). Keep both logs before restarting
the managed server, since its process buffer may be replaced.

Match `request_id` across bridge and Emacs records, and `hook_id` across the
pre-model hook, bridge call, and OpenCode ancestry lookups. Timestamps are Unix
milliseconds on the same machine; JS elapsed durations use a monotonic clock.
The Emacs log is bounded to approximately 256 KiB. Bodies, context contents,
credentials, and arbitrary error messages are not logged.

| Records | What the interval measures |
|---|---|
| `hook.start` → `hook.state` | Fetching editor state, including bridge transport |
| `hook.ancestry.start` → `.end` | OpenCode's session-parent lookup, separate from Emacs |
| `bridge.send` → `.headers` → `.body` | Request, response headers, then decoded JSON |
| `bridge.abort` / `.failed` | Exact request, phase, abort source, error/cause code, elapsed time |
| `emacs.accept` → `.first-byte` → `.request` | Connection accepted by Emacs, input received, request parsed |
| `emacs.context.start` → `.encode.start` | Reading the cached context response fields |
| `emacs.encode.start` → `.send.start` → `.send.end` | JSON encoding and handing the response to the socket |
| `emacs.loop-lag` / `bridge.loop-lag` | Delayed Emacs / JS event-loop heartbeat |

Emacs connection records preceding header parsing have a `connection` name;
the `emacs.request` record links that name to `request_id`. A missing receipt
alone does not prove Emacs was blocked: it can also indicate a transport issue.
A matching `emacs.loop-lag` interval provides evidence of scheduling starvation;
it includes the current command symbol, recursion/minibuffer state, and GC
count/time deltas. It is recorded **after responsiveness returns**, and does not
identify the blocked Lisp stack or distinguish system suspension on its own.
`send.end` means Emacs handed off bytes, not that the client consumed them.
Fast Emacs handling followed by late bridge headers/body points beyond context
construction; fast hook completion followed by a turn failure points beyond
this hook. None of these observations automatically resubmits a prompt.

## Use

The existing `init.el` declaration and `C-c C-'` menu binding work with either
frontend. The Codex integration and its `C-c C-;` binding remain independent.
The installed fallback backend is Ghostel; its setting has not been changed.

The agent sidebar follows tab switches by default. The same selected session
and draft appear in each tab without taking editor focus or changing the
session's project. Hiding the agent through its window toggle hides it across
tabs; showing it again restores following. To return to independent tab layouts,
disable `M-x opencode-ide-persistent-sidebar-mode`.
`opencode-ide-toggle` hides the visible followed agent even from another project,
and can close a restored conversation placeholder before a session is started.
With no instance in the current project, toggling again shows the followed agent.
The prefix selector still chooses an instance from the current project.

- `M-x opencode-ide` starts a new native instance in the current project/directory.
- `opencode-ide-continue` selects the newest root conversation in that directory.
- Continue automatically reconnects a disconnected attached instance, preserving
  its buffer and draft. Recovery reads saved history without resending prompts.
- `opencode-ide-resume` opens the asynchronous saved-conversation browser.
- Continue/resume reuse a conversation already attached to an Emacs instance.
- Multiple instances retain project/MRU targeting, prefix selectors, side-window
  slots, tab behavior, local instance names, and window toggles.
- `opencode-ide-rename-session` changes the local instance name;
  `opencode-ide-rename-conversation` changes the saved OpenCode title.

The native `*opencode[project:instance]*` buffer contains a read-only transcript
and an editable inline prompt. Its presentation follows Emacs Codex IDE:
subtly shaded `> ` prompt bands, assistant prose with Markdown styling, muted
context rows, and readable tool summaries such as `Read hello.cpp` and
`Edited hello.cpp`. File previews show source text and source line counts;
short applied diffs appear inline with colored additions and removals. Longer
previews can be expanded. **Raw details** separately exposes the original input,
metadata and result. If an applied diff is unavailable, a fallback is explicitly
labelled **Requested changes**. Failures remain visible when previews are collapsed.
Permissions and questions have native buttons. Reasoning and long tool results
can be expanded. **Session actions** contains model/agent, command/shell and
recovery controls; **Context & attachments** contains the draft context controls.
Prompt editing, Evil bindings and TUI fallback retain their existing behavior.

| Action | Command or binding |
|---|---|
| Edit a prompt from a file | `opencode-ide-send-prompt` / menu `p` |
| Submit, steering active execution | `C-c C-c` or `C-c RET` |
| Queue behind current execution | Prefix submit, or `opencode-ide-queue-prompt` |
| Multiline editing | Insert-state `RET`, or `M-RET` |
| Interrupt execution | `C-c C-k` / `opencode-ide-interrupt` |
| Replace the previous submitted prompt | `C-c C-e` / `/undo` / `opencode-ide-edit-previous-prompt` |
| Cancel a staged prompt replacement | `C-c C-r` / `/redo` / `opencode-ide-cancel-prompt-edit` |
| Evil Escape | Enter normal state without submitting or interrupting |
| Dismiss a question/permission, otherwise interrupt | `C-<escape>` / menu `e` |
| Prompt history | `M-p` / `M-n` |
| Read/yank transcript | `C-c C-t` |
| Return to prompt | `C-c C-i` / `opencode-ide-focus-prompt` |
| Fold the transcript section at point | Heading `RET`/`TAB`/click, or `C-c C-f` |
| Next / previous visible section | `C-c C-n` / `C-c C-p` |
| Session changes | `C-c C-d` / menu `D` |
| Changed-files sidebar | `opencode-ide-files` / menu `F` |
| Explicit whole-file attachment | `C-c C-a` / `opencode-ide-attach-file` |
| TUI fallback / native view | Menu `T` / `N` |

### Edit and replace a submitted prompt

In the native session buffer, press `C-c C-e` (or submit `/undo`). The plugin
interrupts active execution, waits for it to stop, and stages a conversation
rewind before the most recent user prompt. That prompt returns to the composer
with its original context, attachments, agent and skill inputs. Edit it, then
press `C-c C-c` to commit the replacement and continue from that point. The old
prompt and subsequent replies leave the active conversation; the correction is
not appended after the mistaken turn. OpenCode retains its durable event history.
Repeat `C-c C-e` before submitting to move back to an earlier user prompt.

Before submitting, `C-c C-r`, `/redo`, or **Cancel edit / redo** restores the
conversation and the draft you had before starting the edit. A queued prompt
that has not been delivered is cancelled and returned to the composer instead;
there is no conversation rewind to redo for that case. Errors retain your draft,
and requests from an older connection or conversation cannot overwrite it.

This native edit operation preserves current files (`files: false` in the
[OpenCode v2 revert API](https://github.com/anomalyco/opencode/blob/v2.0.29/packages/protocol/src/groups/session.ts)).
It does not undo completed file edits or shell side effects. A rewind started in
another frontend that includes file restoration must be finished or cancelled
there first. `M-p` / `M-n` remain ordinary prompt recall: submitting recalled text
without a staged rewind adds a new message. Escape retains its existing Evil
behavior; the replacement command is explicitly bound to `C-c C-e`.

Evil motions, operators, visual selections, text objects, registers, repeat,
macros, and Ex substitutions operate within the prompt while editing.
Streaming preserves the draft, point, mark, and prompt undo/redo. Transcript
navigation permits yanking but protects output from modification. The tested
Evil undo backend is `undo-redo`, matching this Emacs configuration.

The optional Evil adapter inherits ordinary operators and text objects: word,
line and paragraph motions, `f`/`t`, counts, `gg`/`G`, `d`/`c`/`y`, `p`/`P`,
`i`/`a`/`o`/`O`, replacement, indentation, registers, dot repeat and macros.
Character, line and block visual selections retain their type and direction
when output streams or when returning from transcript navigation. Searches
(`/`, `?`, `n`, `N`) and Ex editing ranges stay inside the active input.
Window and scroll commands retain access to the full view.

Inside the composer, normal/visual `RET` uses Evil movement and `TAB` uses
Evil jump-forward. Insert/replace `RET` uses composer completion/newline;
`TAB` invokes completion. `j`/`k` move by logical lines; `gj`/`gk` and arrows
move by wrapped screen lines. These bindings do not change global Evil maps.

The header shows effective file focus, the selected model/variant, last-step
token usage against that model's context capacity, and execution status. A
pinned prompt origin takes precedence over ambient focus; unrelated project
files never become automatic context. Click focus to visit its file, model to
choose a model, or context to inspect cached usage details. “Last step” is a
provider usage measurement, not exact current context occupancy. It becomes
unknown after compaction or model changes until a matching step completes.

Queued prompts and pending steering appear separately above the input, in
server inbox order, with previews, full-text expansion, origin/attachment
summaries, and cancellation. Scheduling remains owned by OpenCode. Completed
turns start collapsed; running or resumable turns start expanded. Explicit fold
choices survive streaming, reconnect, and history pagination. Reasoning and tool
details fold independently. Permissions, questions, and editable Ediff reviews
remain visible outside collapsed history. Child conversations have their own
timelines and Changes actions.

A programmatic `(opencode-ide-send-prompt TEXT SESSION)` still submits directly
through the active frontend. Submission confirms durable admission, not model
completion. If a network failure leaves admission uncertain, the draft stays
visible and further submission is blocked until **Reconcile submission** checks
the supplied message ID against native history/inbox. Prompts are never replayed
automatically on reconnect.

## Editor context and routing

File focus is tracked globally, even before an instance exists. All instances
follow eligible files within their own project; unrelated and nested projects
are excluded from automatic context. **Focus never changes a
session's cwd or which instance a file-buffer command targets.**

Opening or typing in the composer does not pin a file. The composer follows
that session's latest project file, including while a draft is being edited.
**Replace context** explicitly pins the latest global file/selection, including
an explicitly selected cross-project file. Visiting a different eligible project
file releases that pin. Each admitted
prompt stores an immutable origin snapshot in metadata and model-visible text;
the transcript displays the original prompt and a context badge. Killed pinned
buffers retain their frozen snapshot and show an unavailable-source indicator.

Automatic context contains file identity/cursor and active selected text, not
whole-file contents. An explicit attachment sends file bytes. Menu `x` / **Clear context** dismisses context for one
instance until another file or region is selected. `opencode-ide-share-opened-file`
continues to support selection-only sharing. Explicit `@file#Lx-y` mentions work
in the native prompt and TUI.

## Daily workflow controls

### Native prompt composer

The inline composer uses a shaded input band with protected top/bottom padding.
Its multiline draft wraps and grows naturally. Clicking the prefix or placeholder
focuses input; clicking bottom padding goes to draft end. Returning with
`opencode-ide-focus-prompt` restores the saved caret and Evil editing state.
Fresh drafts start in insert state when Evil is enabled. Ordinary Emacs editing
does not narrow the transcript; Evil operators remain confined to the draft.

History keys `M-p`/`M-n` apply only inside the prompt. `C-c C-c` and `C-c RET`
continue to submit; `C-c C-k` interrupts. Empty-input help reflects connection,
running/steering, approvals, questions, and admission state. Busy help animates
only while visible; `opencode-ide-composer-animation-interval` can disable it.

Slash and mention suggestions appear automatically from cached catalogs. Corfu
is used when enabled, otherwise stock completion displays candidates. Showing
suggestions never expands a sole match, changes the draft, or submits. Insert-state `RET`
accepts/executes a complete recognized slash command; `$`/`@` mentions complete
or insert a newline. Unknown slash text remains ordinary multiline input.
`M-RET` always inserts a newline. Explicit slash completion acceptance may execute
the exact command once. Other local control commands reject unsupported arguments;
failed/cancelled controls retain the draft.

`/model`, `/variant`, and `/agent` are token-local composer actions anywhere
in the draft. For example, `Explain this function /model` opens the selector
and becomes `Explain this function` only after success. Accepting a completion
or pressing insert-state RET on the token invokes the selector; nothing is
submitted. Surrounding words are prompt text, not selector arguments. Only the
selected token and, when redundant, one adjoining space/tab are removed.
Context, attachments, mentions, caret/selection, editing state and undo history
are preserved. Cancellation or failure leaves the draft unchanged. Paths,
URLs, escaped tokens and unknown slash text remain literal. Other slash
commands retain their leading-command behavior.

Composing windows keep their caret visible during streaming. Scrolling into the
transcript suspends following independently for each window; focusing or typing
in the prompt resumes it. Admission clears only an unchanged submitted draft,
using a draft revision as well as its text. Later edits, failed/uncertain
admissions, selections, and windows reading older output remain intact. Successful
submission returns focus only when the submitting window still owns it.

The main menu exposes **m: Manage sessions**, **l: Live session buffers**,
**c: Continue most recent**, and **r: Browse saved conversations**.
`opencode-ide-manage-sessions` (also `opencode-ide-status`) and
`opencode-ide-session-buffer-list` show project-grouped live sessions.
In the manager, `H` opens the selected project's saved history, `c` continues
its most recently updated root conversation, `+` starts new, and `k` stops only
the selected live instance after confirmation, preserving saved history.
`d` permanently deletes the selected conversation and its saved history after
an explicit confirmation; successful deletion also closes its live instance.
Visiting an attached conversation keeps its current native or terminal view
and draft. Continue reuses its owner and never submits or replays a prompt;
empty history reports that no saved conversation exists instead of creating one.
`opencode-ide-history` browses saved conversations asynchronously:
`/` searches, `g` refreshes, `n` loads another page, `P` previews, `r` renames,
`d` permanently deletes after confirmation, and `RET` visits/resumes. Previewing never binds or interrupts the conversation.
A browser with no live backend leases a bufferless query server; closing it
releases that server, while resuming promotes it to an interactive instance.
Query servers are excluded from ordinary prompt routing. Startup and native
recovery display immediately while plugin readiness is checked asynchronously.

Pending questions also support a keyboard-first composer workflow. When the
composer is empty, typing while a question is pending freezes that question as
the answer target; `C-c C-c` submits the answer, and insert-state `RET` remains a
newline. `C-c C-q` opens a keyboard picker for questions and choices, including
Other when custom answers are permitted. Multiselect choices accept comma-separated
values. Clickable choices and Submit/Cancel buttons remain available; the Other
button opens the main composer instead of a second custom-choice input field.

An ordinary draft already present when a question arrives remains an ordinary
prompt. Use `C-c C-q` to answer instead: its draft is saved and restored after
successful acknowledgement. `C-c C-b` leaves answer mode and restores that draft
without cancelling the server question. Failed replies and edits made while a
reply is pending remain visible. A resolved or rebound question never turns its
remaining answer text into a new prompt automatically. Questions advance through
remaining required fields before sending the final reply; server validation
still applies. Escape retains ordinary Evil state switching.

The model selector identifies provider and model separately, then offers the
advertised variants plus the default variant. `opencode-ide-select-variant`
changes only the current model's variant. Agent selection offers primary/all
agents. All changes apply to the bound conversation and refresh its canonical
information; they never alter global configuration or permission rules.

Use `M-TAB` or prompt `TAB` to complete cached `/commands`, `$skills`, `@agents`,
and `@project/file` references. `opencode-ide-completion-refresh` refreshes catalogs
and project paths. Selected mentions retain their native attachment identities
and are reconstructed from the edited prompt. File completions freeze attached
bytes. `/model`, `/variant`, `/agent`, `/diff`, `/sessions`, `/buffers`, and `/progress` invoke
Emacs controls; colliding native commands remain in the **Command** picker.
Unknown slash text is an ordinary prompt. Automatic completion never submits;
ordinary text `RET` remains newline. Native command failures retain the draft and are never
automatically retried. Their API does not accept prompt admission IDs/metadata.

In the native composer, `/progress` (no arguments) opens the activity visibility
picker. You can also run `M-x opencode-ide-select-progress`. The current selection
is shown in the picker prompt and marked `[current]` in the options; cancelling
preserves the draft and setting.

| Mode | Native activity visibility and narration |
| --- | --- |
| Off | Show the final response only after the task completes. Hide narration, reasoning, plans, tools, results, terminal output, diffs, and activity indicators, including in completed turns. Permissions, questions, and pending edit approvals remain usable. |
| Minimal | Keep the previous Off behavior: suppress routine narration, retain intermediate activity in the UI, and request a concise final summary. |
| Detailed | Keep all intermediate activity visible and request explanations before and during significant actions, including relevant decisions, modifications, and verification. |

The default is **Minimal**, marked `(default)` in the options. Visibility changes
immediately in all open native conversations; narration instructions apply to
subsequent model calls. Changing modes never submits a prompt or interrupts
an active generation. The chosen mode applies across all
conversations, including new and child conversations, and is saved in
`opencode-ide/preferences.json` across backend stops and Emacs restarts.
The active mode is marked `[current]`. Older Off, Minimal, and Normal preferences
migrate to Minimal; older Detailed remains Detailed. New selections use a
versioned preference so the new Off survives restarts unambiguously.

Off is enforced by presentation rules, independently of model narration. All
underlying activity remains available for execution and for switching modes.
The final answer is withheld until the execution completes; intermediate activity
is never appended afterward. Automatically opened change panels and historical
diff previews follow the same rule; editable approval Ediffs remain available.
Model compliance with narration requests may vary in Minimal and Detailed.

Transcript file references resolve against their conversation's location,
including children. Bounded code blocks use built-in syntax highlighting and
copy actions; Markdown tables align visually while retaining source text.
Tool results have copy actions. Unchanged message renderings are cached and
only changed prefix text is replaced. Outside the prompt, `TAB`/backtab navigate
visible controls; heading `TAB` folds the section. Completed turns still collapse
by default, and explicit fold choices survive refresh.

In the diff buffer, `l` follows the bound conversation, `t` follows the transcript
turn at point, and `p` pins its current range. `TAB` folds a file/hunk; `E` expands
all and `C` collapses all. Fold identities survive refresh. `RET` visits the new
file, including renames; removed contents remain in the diff when their source
file no longer exists. The legacy `selected` source remains compatible.

Questions now display inline answer fields and choice buttons with explicit
**Submit answers** and **Cancel question**. Text fields use ordinary Emacs/Evil
editing with their own undo history. Draft answers survive streaming and
reconnect, including hidden defaults and dependency visibility. Numeric/size
constraints are checked locally; OpenCode performs final pattern/format and
permission validation. External actions open only through their explicit button.

Additional read-only MCP tools expose project file buffers, unsaved text and
bounded slices/searches, active regions, symbols/documentation, Lisp syntax,
messages, windows, and minibuffer status. Results include buffer revisions.
Bulk searches default to the requesting project; explicit targets remain
explicit. Existing file-opening/diagnostic tools remain available. Optional
evaluation is available only when IDE diff review is disabled (see below).
Image/clipboard workflows, recurring loops, presets,
deletion/export, and custom TUI widgets remain outside this slice. Native prompt
replacement supports conversation rewind as described above.

## Native session changes

`opencode-ide-session-diff` displays read-only native per-file patches alongside
the session. User-message ranges come from OpenCode's turn boundaries, including
steering prompts within the same turn. `[Changes]` selects a message's turn;
`l` follows the newest turn, `p` pins it, `g` refreshes, `TAB` folds file sections,
and `RET` jumps to source. Editable approval remains in Ediff.

## Comparison colors

OpenCode's editable Ediff reviews, sidebar previews, and session Changes view
use green for added blocks, red for deleted blocks, and blue for modified
blocks (existing text replaced by new text). Modified blocks are blue on both
sides, with stronger blue for changed words. The selected Ediff block is bold.
These faces can be customized as `opencode-ide-diff-added`,
`opencode-ide-diff-deleted`, and `opencode-ide-diff-modified`, including their
`-current` and `-refined` variants. Sidebar names, icons, and Git badges share
the foreground palette through `opencode-ide-change-added-face`,
`opencode-ide-change-deleted-face`, and `opencode-ide-change-modified-face`.
Ordinary Ediff sessions retain their own colors.

## Changed-files sidebar

Use menu **F** (`opencode-ide-files`) to toggle a left-hand directory tree of
files proposed or changed in the bound conversation. It also opens automatically
when an agent's edit/write/patch proposes files or requests Ediff review, without
taking focus. Set `opencode-ide-files-auto-show` to nil for manual opening only.
The project root is always
visible, with expandable folders sorted before files and unique changed-file
counts. Child-conversation changes join the same tree; shared paths appear once.
Files outside the project get an explicit separate root. This is a changes-only explorer; unrelated Git
changes are not added. It does not replace Dirvish or introduce a Review button.

File and folder names use green for additions, red for deletions, and blue for
modifications and renames. Folders summarize their displayed descendants;
mixed changes are blue. File-type icons follow the same colors. Pending
proposals determine the filename color before edits reach disk; other files
use cached Git status, falling back to their recorded OpenCode operation.
Git badges independently describe current source control state:
`M`, `A`, `D`, `R`, `U` (untracked), and `!` (conflicted).
Two-letter badges retain simultaneous staged/unstaged changes; tooltips give
the full index/working-tree distinction. Clean files have no badge. No icon font
is required. Git failures appear once below the tree with their reason and a
Retry action, rather than repeating beside every file.

An independent `⊡` badge beside the Git column marks AI changes awaiting Ediff
acceptance. Accepting or rejecting clears it without changing Git decorations.
It also works for clean files and outside Git repositories. When conversations
share a file, it remains marked while any displayed conversation has a pending
review. Approval still happens before the native tool writes the reviewed
changes.

OpenCode operation/review details appear in the selected file's mode line and
tooltip, including original rename paths and conversation provenance. **Applied**
is separate from approved: a later rejected proposal does not erase an earlier
applied change. File/proposal tracking still works outside a Git repository.

`TAB` folds directories. Left/right (Evil `h`/`l`) collapse, move to parents,
expand, and enter directories. `RET` or click visits a source file or focuses its
already active proposal Ediff. Queued proposals retain the existing review
order; selecting one never approves it or starts another Ediff. Deleted and
not-yet-created files remain visible. `D` opens the existing session diff;
`g` refreshes and `q` closes the sidebar. Cursor-following comparisons retain editable After drafts; keyboard hunk
review is available from either pane and the control panel. Refresh also follows tool/session activity and relevant saves.

The sidebar restores itself beside OpenCode-owned Ediffs without changing their
comparison contents or quit restoration. Drafts and hunk choices survive
closing the sidebar or switching files.
Other Ediff sessions are untouched. Closing the sidebar releases its requests,
timers and Git processes without stopping OpenCode.

After resume, recorded changed paths are reconstructed asynchronously from
paginated history and per-turn diffs. Recovery depends on OpenCode's recorded
snapshots; files absent from those snapshots cannot be recovered this way.
The server's diff records describe changes within a turn's snapshot interval,
not proof that every change was made by an AI tool. Live proposal tracking also
works when snapshot support is unavailable.

## Ediff

The plugin wraps native `edit`, `write`, and `patch` tools. It computes the
proposal with OpenCode v2 matching and patch semantics before writing.
Before is an immutable, read-only snapshot; After is editable, including in
cursor-following sidebar comparisons. The original file buffer stays editable.
Edits and hunk choices are retained when switching files or closing a comparison.
Browsing queued proposals does not reorder their reviews.

| Action | Either pane | Control panel |
| --- | --- | --- |
| Accept current hunk | `C-c C-a` | `a` |
| Decline current hunk | `C-c C-d` | `d` |
| Next/previous unresolved hunk | `C-c C-n` / `C-c C-p` | `n` / `p` |
| Accept/decline all remaining hunks | `M-x opencode-ide-review-accept-all` / `opencode-ide-review-decline-all` | `A` / `D` |
| Accept/decline file creation, deletion or rename | `C-c a` / `C-c d` | `F` / `X` |
| Finish | `C-c C-f` | `f` / `q` |
| Cancel whole pending operation | `C-c C-k` in its active review | `C-c C-k` |

Accept keeps the current After text. Decline restores that hunk's Before text;
ordinary undo brings it back as unresolved. Editing an accepted hunk reopens it.
Resolved hunks lose their diff highlighting immediately; reopened hunks regain it.
Hover over changed text or empty-side filler for its status and actual shortcuts.
Pane commands use the hunk at point; control commands use the selected hunk.
Plain letters in After remain editable text; use the pane shortcuts above.
There are no inline buttons.

Active proposal reviews finish automatically after the last hunk and any file
operation are resolved, closing Ediff and its Changes explorer. Accepting the
only hunk with `a`, or all remaining hunks with `A`, completes an ordinary text
review immediately. Queued previews and historical comparisons retain the
explicit Finish step.
On return, stale restored windows (including closed Minifiles buffers) are
replaced with the reviewed file, reusing its unsaved buffer when available.

Finish requires every hunk and any file operation to be resolved. Resolving a
queued preview retains its draft until that file reaches the active review.
Declining a whole file preserves its original existence and path. Accepted
contents return to the native tool only through the review workflow; decisions
do not write files immediately. A final reconciliation reopens earlier approvals
that were edited while later files were being reviewed. Native permissions,
formatting and conflict checks still apply.

For applied or recorded changes, Finish saves After to the current destination
through normal Emacs saving. Stale snapshots, external file changes and unsaved
edits in another file buffer block saving and retain the draft. A deleted file
can be recreated by editing its empty After and finishing the comparison.

After upgrading, finish existing reviews before restarting Emacs and the OpenCode
backend so both sides load the hunk-review workflow.

OpenCode-owned two-pane reviews keep soft wrapping and synchronize vertical
scrolling in either pane. Diagonal hatch filler on graphical Emacs (shaded rows
in a terminal) aligns insertions, deletions, unequal replacements and wrapped
lines. Filler is display-only: proposal contents, copy operations, line numbers
and undo history retain the real file text. Alignment recalculates after edits,
resizing, font changes and Ediff recomputation. Keyboard, Evil, wheel and pixel
scrolling use the same aligned coordinates, including inside gaps taller than
the viewport. Visible carets and marks are preserved; scrolling moves an
offscreen caret only as needed to keep the viewport stable.

Mouse clicks in the inactive echo area do not open the message log while an
aligned comparison is visible. `C-h e` still opens `*Messages*` explicitly.

Use `C-c C-l` in the review control buffer, or
`M-x opencode-ide-review-display-toggle` from either comparison pane, to restore
ordinary Ediff presentation for that review. Set
`opencode-ide-review-display-enabled` to nil to disable it for new reviews.
Other Ediff sessions and the unified session-change browser are unaffected.

Every file in a multi-file patch is reviewed before execution. Rejection,
cancellation, closing the control buffer, disconnection, changed files, or
unsaved Emacs buffers stops the operation. Unmodified visiting buffers refresh
after successful writes. Accepting an unchanged edit reports a no-op.

While IDE diff review is enabled, unrestricted `executeCode` is omitted from
the MCP catalog and cached/direct calls are rejected. Arbitrary Lisp could
otherwise edit and save buffers without proposing a diff. Read-only buffer,
search, symbol and diagnostic tools remain available. `opencode-ide-enable-execute-code`
permits evaluation only when `opencode-ide-use-ide-diff` is nil.

Model instructions require edit/write/patch for requested file changes and
prohibit fallback writes through evaluation or shell scripts, including after
a rejected or interrupted review. This instruction is not a filesystem sandbox:
shell and third-party tools retain OpenCode's own permissions. Their arbitrary
writes are not intercepted by the native mutation-tool review wrapper.

Pending review cards include **Open review** to restore the existing editable
comparison after its windows have been hidden. This preserves Buffer B and the
review queue. Ediff startup failures show their reason in the transcript.

### Restart recovery

Unfinished proposals get a private journal before Ediff opens and are updated
on normal Emacs exit. Resume the same chat with Continue or Resume to rebuild
its Ediff control panel, including your edited
Buffer B, caret, selected difference, and alignment setting. Visiting a file
with a pending proposal also reopens its original OpenCode conversation and
review automatically, including rename destinations and already-open files
selected in another editor window. Background file reads do not open reviews.
The pending files and their edited previews also
reappear in the Changes explorer, including files in a child conversation.
Already accepted files in a multi-file patch stay
accepted; the remaining files retain their review order. The operation is
applied only after all its file reviews are accepted.

Desktop and tab restoration remove stale OpenCode review, conversation, and
Changes placeholders, including nested “Old buffer” placeholders saved by older
versions. A live view with the same identity is reused. If a dead pane had focus,
its surviving source editor is selected so file recovery can rebuild a pending
proposal from its journal. A placeholder alone cannot restore proposal contents.

Recovered proposals execute through the native tools without another model
request. Their result is recorded in the chat without restarting the interrupted
agent turn. Original source and destination snapshots are checked before review
and application. Changed files, retargeted symlinks, or unsaved visiting buffers
block application and leave the saved proposal available for inspection. Failed
or potentially partial native applications are retained and never automatically
replayed. The recovery notice identifies the journal to inspect.

`opencode-ide-review-recovery-enabled` defaults to t. Set it to nil to disable
persistence. `opencode-ide-review-recovery-on-file-open` defaults to t; set it
to nil to recover only through Continue or Resume. Load `opencode-ide` after
its dependencies activate at startup (for example, on `elpaca-after-init-hook`)
to enable recovery before the first chat is opened. Keep command autoloads
available while dependencies are loading. Customize
`opencode-ide-review-recovery-directory` to relocate
the journals. Journals contain file
contents and original tool inputs; the directory and files are owner-only.
The default location follows `user-emacs-directory` (often `~/.emacs.d/`);
evaluate `opencode-ide-review-recovery-directory` to see the active path.
Normal exit is cancelled if a checkpoint cannot be saved or a pending review
was opened by an older backend without a recovery record. Such a review shows
a warning when it opens; finish or reject it before quitting, then restart the
OpenCode backend. Explicit review rejection, cancellation, and session Stop keep their existing behavior and
discard the relevant pending operation. Crash recovery is not guaranteed.

Recovery requires a proposal created by the updated editor bridge and server
plugin. Finish reviews opened by an older running backend before restarting.
Then start a fresh backend to activate operation registration.

Patch proposals retain OpenCode's newline/BOM normalization and formatters.
Shell commands and third-party mutation tools use normal OpenCode handling.
Native multi-file patch execution retains its own partial-failure behavior.

## Configuration and lifecycle

`opencode-ide-frontend` defaults to `native`. Set it to `tui` for terminal-first
launches. `opencode-ide-terminal-backend` still selects `vterm`, `eat`, or
`ghostel`; it is used only when a terminal frontend is opened. Terminal sizing,
Evil escape handling, and optimization settings remain terminal-specific.
Native and TUI views share the exact managed server and conversation. Switching
frontends preserves native drafts. Only the active TUI owner may update the
conversation binding, preventing background footer polling from stealing it.

The server and plugins load through process-local configuration, preserving
existing OpenCode settings/plugins. The authenticated Emacs bridge and MCP tool
implementations are shared by both frontends. `opencode-ide-emacs-tools-setup`
provides xref, imenu, project, tree-sitter, and diagnostic tools. Elisp execution
remains governed by the existing optional setting.

Each editor instance owns one private loopback OpenCode server. Its native
frontend uses async REST and a volatile `/api/event` SSE stream. Reconnect
restores authoritative message, inbox, permission, form, and execution state;
message hydration that overlaps live output cannot duplicate deltas. Older
history is loaded on demand. There is no public event replay assumption.

Hiding windows leaves execution running. Closing the primary native buffer stops
its instance. Explicit **Stop instance** releases resources and closes the
native chat buffer; **Stop all instances** closes each targeted chat. Closing an
auxiliary TUI leaves the native server running. Server death preserves the failed
native view; **Restart/reconnect**
restarts explicitly with the same conversation ID and unsent draft. It does not
resume inference or replay prompts automatically. Stop cancels connections,
requests, timers, review queues, owned Ediffs, and terminal/server processes;
the shared bridge is released after its last instance. Native database history
is retained for continue/resume.

Restart Emacs after updating this package: the session structure and module
boundaries changed, so existing live instances from an older loaded version
should be stopped before reloading. `init.el` has not been modified.

## Feature correspondence

| Upstream feature | OpenCode equivalent |
| --- | --- |
| Start, continue, resume, stop, stop-all | Managed v2 servers and native conversation IDs |
| Naming, switching, session lists, MRU | Existing routing plus asynchronous native session/history browsers |
| Panels, window toggles, per-tab layouts | Original Emacs implementation |
| Active file and selection | Model-context hooks and TUI footer |
| Dismissal, mentions, prompt entry | Project-safe context, native completion/inline editing, terminal fallback |
| Editable Ediff proposals | Native tool wrappers and queued editor reviews |
| Xref, project, imenu, tree-sitter, custom tools | Original implementations over HTTP MCP |
| Flycheck/Flymake diagnostics | Original diagnostics implementation |
| Terminal backends and vterm batching | Original backend implementations |
| Debug/status/config menus | Original menus with OpenCode labels |
| Claude WebSocket discovery and lockfiles | Replaced by scoped plugins and HTTP |
| Claude renderer flags and scrolling workaround | Omitted; native OpenCode renderer applies |
| Claude allowed-tools CLI flag | Omitted; native OpenCode permissions apply |

vterm and Ghostel were exercised against the real TUI, with Ghostel also
checked in the running graphical Emacs. eat retains upstream code but has not
been tested live. OpenCode v1 is unsupported. The
archival upstream README and tests describe the original transport.

## Verification

From `~/.config/emacs`:

```sh
node --test lisp/opencode-ide/plugin/tests/*.test.js
emacs -Q --batch \
  -L elpaca/sources/compat -L elpaca/sources/cond-let \
  -L elpaca/sources/llama -L elpaca/sources/transient/lisp \
  -L elpaca/sources/evil -L elpaca/sources/goto-chg -l compat \
  -L lisp/opencode-ide -L lisp/opencode-ide/tests \
  --eval '(setq load-prefer-newer t)' \
  -l opencode-ide-tests.el -l opencode-ide-native-tests.el \
  -l opencode-ide-tool-view-tests \
  -l opencode-ide-header-tests -l opencode-ide-section-tests \
  -l opencode-ide-model-selection-tests \
  -l opencode-ide-workflow-tests \
  -l opencode-ide-composer-tests \
  -l opencode-ide-rewind-tests \
  -l opencode-ide-progress-tests \
  -l opencode-ide-progress-view-tests \
  -l opencode-ide-evil-tests \
  -l opencode-ide-files-tests \
  -l opencode-ide-inline-action-tests \
  -l opencode-ide-review-display-tests \
  -l opencode-ide-layout-tests \
  -l opencode-ide-review-recovery-tests \
  -l opencode-ide-review-auto-open-tests \
  -l opencode-ide-diff-colors-tests \
  -l opencode-ide-shared-tests \
  -l opencode-ide-timing-tests \
  -l opencode-ide-review-actions-integration-tests \
  -f ert-run-tests-batch-and-exit
```

The HTTP fixture needs permission to listen on loopback. Evil tests use the
installed Evil source. The native suite includes the existing adapter tests.
Byte compilation is checked with warnings treated as errors.

`tests/review-recovery-smoke.el` verifies two successive restarts in three real
Emacs processes against installed OpenCode without contacting a model. Run the
phases `save`, `restore-save`, then `restore-accept` with the same temporary
`OPENCODE_RECOVERY_SMOKE_ROOT` and isolated XDG directories. It accepts the first
file of a three-file patch, saves the next file's edited proposal, restores and
edits it again, then restores and accepts the remaining files. Both restarts use
the public Continue command with the native owner sidebar and focus enabled.
Before each Continue it restores the saved readable window layout with the
previous process's sidebar replaced by a focused Desktop/tab placeholder.
It checks review order, accepted-file progress, Buffer B, caret, selected
difference, alignment, Changes previews, one native application, and journal
removal. Assertions append to `checks.log` inside the temporary root.

From the Emacs configuration directory, run:

```sh
recovery_root=$(mktemp -d /tmp/opencode-recovery.XXXXXX)
for phase in save restore-save restore-accept; do
  OPENCODE_RECOVERY_SMOKE_ROOT="$recovery_root" \
  OPENCODE_RECOVERY_SMOKE_PHASE="$phase" \
  XDG_DATA_HOME="$recovery_root/xdg/data" \
  XDG_STATE_HOME="$recovery_root/xdg/state" \
  XDG_CACHE_HOME="$recovery_root/xdg/cache" \
  XDG_CONFIG_HOME="$recovery_root/xdg/config" \
  emacs -Q --batch \
    -L elpaca/sources/compat -L elpaca/sources/cond-let \
    -L elpaca/sources/llama -L elpaca/sources/transient/lisp -l compat \
    -L lisp/opencode-ide --eval '(setq load-prefer-newer t)' \
    -l lisp/opencode-ide/tests/review-recovery-smoke.el || break
done
```

It also runs in graphical Emacs when each phase is loaded after startup.

Graphical review acceptance runs in a separate, configuration-free Emacs:

```sh
/Applications/Emacs.app/Contents/MacOS/Emacs -Q \
  -l /Users/jesh/.config/emacs/lisp/opencode-ide/tests/review-display-gui.el
```

It checks unequal pane widths, wrapping, font heights, tabs, empty sides,
sub-line scrolling, tall gaps, resizing, edited proposals, and caret/mark
preservation. Results are written to `/private/tmp/opencode-review-gui.log`;
the test Emacs exits afterward.
It also checks cursor-following previews for multi-file proposals and renames
in Evil normal and insert states, including restoring an edited active review.

`native-smoke.el` exercises real native mutation tools, edited Buffer B,
rejection, multi-file patches/rename/deletion, MCP, prompt admission, continue,
sibling cleanup, and vterm. `frontend-smoke.el` adds a deterministic test-only
local model: real assistant streaming, native input/context, questions,
permissions after Ediff, reviewed writes, reconnect, diff, frontend switching,
continue/resume reuse, rename, shell output, restart, and stop. Neither uses paid
provider inference. Test plugins are never loaded by normal instances.

`reconnect-smoke.el` checks continue with healthy, disconnected, and dead-server
owners using real native buffers. It rejects mutation requests during recovery
and verifies that drafts and uncertain submissions are retained. Run it with
the same isolated XDG paths and load paths as the smoke command below.

Run each with fresh isolated XDG paths, replacing `frontend-smoke.el` with
`native-smoke.el` for the mutation suite:

```sh
XDG_DATA_HOME=/tmp/opencode-ide-test/data \
XDG_STATE_HOME=/tmp/opencode-ide-test/state \
XDG_CACHE_HOME=/tmp/opencode-ide-test/cache \
XDG_CONFIG_HOME=/tmp/opencode-ide-test/config \
emacs -Q --batch \
  -L elpaca/builds/vterm -L elpaca/sources/compat \
  -L elpaca/sources/cond-let -L elpaca/sources/llama \
  -L elpaca/sources/transient/lisp -l compat \
  -L lisp/opencode-ide -l frontend-smoke.el
```

## Frontend correspondence and exceptions

| Existing capability | Native frontend |
|---|---|
| Server/plugins/MCP/editor diagnostics | Same backend and implementations |
| File/selection context and explicit mentions | Native badge and immutable prompt-origin metadata |
| Project instances, MRU, windows, tabs | Existing routing and window controls |
| Prompt/newline/escape/interrupt | Native inline editor and REST actions |
| Continue/resume and local instance rename | Native history binding and existing local names |
| Editable edit/write/patch approval | Existing Ediff and native mutation executor |
| Conflict, unsaved-buffer, multi-file protections | Existing snapshot/review pipeline |
| OpenCode permissions and questions | Native permission buttons and persistent inline form controls |
| Model/variant/agent/command/shell actions | Provider-aware catalog selectors and native endpoints |
| Tool activity, errors, reasoning | Native transcript cards and expandable content |
| Session changes | Native read-only diff pane with source navigation |
| Stop/history/recovery | Native cleanup, reconnect, and explicit restart |
| Terminal keymaps, geometry, optimization | Available in TUI fallback |
| Custom TUI plugin widgets, interactive PTYs, rich media | TUI fallback; native tools show textual results/metadata |

Forms are validated by OpenCode; Emacs also checks required text, counts, and
numeric constraints. Arbitrary plugin-specific forms/widgets continue to have
TUI fallback. Native text/code blocks and URLs render in Emacs; this frontend
does not embed custom TUI widgets or media viewers. Shells retain OpenCode's
native execution and permission behavior. Native patch execution retains its
upstream partial-failure behavior, rather than promising transactional writes.

## Shared session and event layer

`opencode-ide-core` owns the existing instance registry and normalized records.
`opencode-ide-protocol` handles cancellable HTTP and the volatile `/api/event`
feed. SSE reconnect has its own generation and does not cancel prompt admission.
`opencode-ide-client` supplies asynchronous typed REST operations;
`opencode-ide-event` normalizes the pinned v2 contract; `opencode-ide-state`
reduces events without HTTP, timers, windows, or buffer changes.

`opencode-ide-session` coordinates binding, family routing, hydration, admission
reconciliation, and subscriptions. `opencode-ide-transcript` is the compatibility
projection for the existing renderer. Legacy blocking launch/readiness and
terminal command construction live in `opencode-ide-backend`; the synchronous
resume chooser remains a frontend compatibility function. Neither the new
client nor the session controller invokes a minibuffer or waits synchronously.

Automatic editor context uses project-scoped focus, including tracking before
any instance exists. An explicitly captured prompt origin can refer to another
project and survives its source buffer being killed. Ordinary composer typing
does not freeze context; visiting another eligible project file releases an
explicit pin. Editor focus never moves a native conversation or changes its cwd.
Family identity is separate from the currently selected child conversation.

Recovery hydrates unfiltered history, inbox, status, permissions and forms.
Text segments use message/kind/ordinal identities; final text and tool results
replace streamed values. Idle history markers define completed turns, and a
shutdown interruption leaves the turn resumable. Overlapping snapshots cannot
resurrect resolved interactions or overwrite newer live output. Public event
sequence gaps are not treated as replay cursors.

The shared-layer tests use synthetic pinned-version fixtures and a scripted
local HTTP/SSE server. They do not start OpenCode. The installed-version smoke
suites remain a separate validation step. Pending interaction persistence across
server restart, active partial snapshots, and execution owned by another
OpenCode process still require runtime validation.

Slash-command dropdowns use the same completion interaction as the local Codex
IDE reference: typing `/` opens the configured completion frontend, command
names appear without the slash alongside descriptive hints, and a sole match
does not replace the typed prefix until accepted. TAB/Shift-TAB use your Corfu
navigation bindings; RET accepts a highlighted command, while RET on a complete
command runs it. Automatic popup display never executes a command. The composer
inherits your Corfu preview and automatic-completion preferences. OpenCode's
`/model`, `/variant`, and `/agent` select conversation-scoped OpenCode settings.

Model, variant, and agent selectors defer while another minibuffer is active.
Cancelling a selector preserves its draft without adding a transcript error;
unavailable catalog choices report a short local message. Persistent operation
notices are deduplicated and can be cleared with **Dismiss notices** or
`M-x opencode-ide-dismiss-notices`, without removing tool/review history.
Successful turns that encountered an earlier tool failure show **recovered tool
error**; the failed operation keeps its full error in the turn body. Model and
agent switch records use concise readable activity rows.

Composer editing preserves each window's scroll anchor across temporary Evil
restrictions, including Escape and linewise deletes. Waiting for the second key
of an operator keeps the transcript visible. `dd` deletes the editable logical
line (the entire draft for a single-line prompt), including at the first line;
counts, registers and undo retain normal Evil behavior. The protected prompt
prefix and transcript are never part of the deleted text.

### Editing agent proposals

The Before pane retains the original file text. Edits outside agent proposals
remain ordinary edits and do not enter the unresolved review list. Live diff
highlighting updates in both panes for those edits too. Proposal diffs update
as you edit After, without moving the caret.

`C-c C-t` in either pane (or `t` in the review control) switches globally between
**Keep updating** and **Accept when edited**. The default is Keep updating;
customize `opencode-ide-review-keep-updating` to change the startup preference.
The header shows the current mode. Switching affects future edits only.
