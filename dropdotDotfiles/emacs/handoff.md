# Handoff — repeated OpenCode proposal recovery

Updated 2026-10-25, America/New_York.

## Completion and authorization

The previous agent stopped at the user's requested safe point. The user then explicitly resumed with “continue what handoff.md was doing”. The remaining verification is now complete; no implementation or recovery work remains for this fix. Acceptance of the recovered proposal remains the user's decision.

This is a side conversation. Inherited main-thread tasks are reference only. No subagents are permitted. The user explicitly approved finishing this particular fix, rebuilding affected bytecode, running temporary localhost restart tests, and backing up/repairing the failed proposal. Earlier automatic approval rejections cited the side-chat boundary; subsequent explicit approval resolved that and the relevant actions succeeded.

Workspace: `/Users/jesh/.config/emacs`. `/Users/jesh/.emacs.d` is a symlink to this directory. Many tracked modifications and untracked files predate this work; preserve them. No commits or branches were created.

## Current safe state

The source fix is implemented and its affected bytecode rebuilt and loaded in the running Emacs. The user's actual proposal is recovered and remains **pending**, awaiting explicit acceptance. Both Ediff panes and all three Changes explorer entries were verified visible. Buffer B is editable and exactly matches the saved draft, with point 35 and difference 0 restored. No user project files were applied or changed.

Operation: `ba8240d8-aaa2-4cac-97e0-bbd4ae70ef2a`

Project: `/Users/jesh/dev/Project2 - Animelist`

Original native conversation: `ses_e8e9eb7e0ffe4Cw8d3AHCG8nAt`

Live local instance at inspection: `opencode-3647d4da5f77-1`.

Journal:
`/Users/jesh/.config/emacs/opencode-ide/reviews/d1c12038b6db2418cb424ad60481285b54809a3de4f83233926916a38b6930f6.json`

Exact original backup, mode 0600:
`/Users/jesh/.config/emacs/opencode-ide/reviews/d1c12038b6db2418cb424ad60481285b54809a3de4f83233926916a38b6930f6.json.before-window-repair-7ZPwrf`

Last read-only validation confirmed:
- Journal status `pending`, reason null, accepted count 0, draft key `0` retained.
- Only `status`, `reason`, and `reportDone` differ from the backup.
- All five native snapshots still match real paths, existence and byte hashes. Both rename destinations remain absent.
- The stale generated failure report was cancelled successfully; the authoritative inbox no longer contains it. Only this generated report and its matching local notices were removed. User prompts were untouched.
- Agent generation was never restarted. The original transcript's interrupted-turn status may remain; the proposal review itself is pending.

Do not accept/reject the user's proposal or quit/restart their real Emacs to test this.

## Root cause reproduced

The new error was `Attempt to delete minibuffer or sole ordinary window`.

Desktop/tab restoration can select an OpenCode sidebar placeholder whose old buffer/session died at restart. `opencode-ide-sidebar--editor-window` recognized only live conversations. Consequently `window-state-put STATE nil` started from the placeholder sidebar, removed its ordinary siblings, and failed while splitting a side window. That left the sole root window tagged `window-side=right`.

Ediff startup then blindly deleted all windows tagged as side windows, including that sole root. The error rejected the review; the backend marked the operation failed, and later Continue deliberately skipped it. Reproduced the placeholder restoration failure and sole-side Ediff failure before the fix. This is different from the previously fixed saved-difference/sidebar-focus error.

## Changes made

1. `lisp/opencode-ide/opencode-ide-sidebar.el`
   - `opencode-ide-sidebar--editor-window` now recognizes the persisted ownership parameter and old OpenCode placeholder buffers as well as live conversations.
   - This makes nil-target readable restoration select a regular editor before deleting/rebuilding the layout.

2. `lisp/opencode-ide/opencode-ide-mcp-handlers.el`
   - Ediff's pre-startup side-window cleanup checks window liveness.
   - A parentless sole side window is converted into a usable ordinary editor by clearing dedication and side/slot/ownership parameters, instead of deleting it.

3. `lisp/opencode-ide/opencode-ide-review-recovery.el`
   - Generated outcome message IDs now include the outcome status.
   - Repeated reporting of the same outcome stays idempotent; a repaired failure's eventual applied report cannot reuse its old failed report ID.
   - Existing generated legacy failure ID `msg_recovery_ba8240d8aaa24cac97e0bbd4ae70ef2a` was cancelled in the user's original conversation after checking its exact text.

4. `lisp/opencode-ide/tests/opencode-ide-review-recovery-tests.el`
   - Real Ediff regression after focused Desktop placeholders, testing legacy naming and persisted ownership.
   - Real Ediff regression for an already corrupted sole-side layout.
   - Regression for failure → verified repair → applied outcome reporting through an idempotent inbox.

5. `lisp/opencode-ide/tests/review-recovery-smoke.el`
   - The existing three-process save → Continue/edit/save → Continue/accept test now saves the readable window layout with sidebar focus.
   - Each restart recreates saved buffers, restores the layout, substitutes the real tab-bar placeholder, selects it, and performs nil-target restoration before Continue.
   - File buffers must exist before `window-state-put`; otherwise Emacs silently drops their saved windows. The fixture now recreates them correctly.

6. `lisp/opencode-ide/README.md`
   - Documents the strengthened desktop-placeholder smoke sequence.

Rebuilt `.elc` files for mcp-handlers, sidebar, and review-recovery with warnings treated as errors. All three were loaded into the user's running Emacs without restarting it. No public API or journal-format changes.

## Verification completed

- New placeholder and sole-side regressions failed before the source fix, then passed.
- Source-focused recovery/sidebar/review-display run: 59 tests, 49 passed, 10 skipped (GUI-only checks / unavailable Codex integration), no failures. Log `/tmp/opencode-recovery-window-focused.log`.
- Default bytecode recovery/sidebar run after the reporting fix: 34 tests, 33 passed, one unavailable Codex integration skipped, no failures. Log `/tmp/opencode-window-final-tests.log`.
- Three real Emacs processes + installed OpenCode, source-loading run: all 58 assertions passed. Root `/tmp/opencode-recovery-window.K6eaOg`.
- Same three-process test with normal bytecode loading: all 58 assertions passed. Root `/tmp/opencode-recovery-bytecode.Mwdpww`.
- Both native runs verified drafts, caret, selected difference, alignment, accepted-file progress, Changes entries/previews, one application and journal removal after final acceptance. Their applications.log files contain exactly `applying` then `applied`.
- On the resumed run, the final bytecode (including the status-suffixed outcome ID) passed all 58 assertions across three new Emacs processes. Root `/tmp/opencode-recovery-final.kSoEmy`; `applications.log` contains exactly `applying` then `applied`, and the completed temporary journal was removed. Fresh isolated XDG paths were used. The sandbox initially blocked localhost sockets in `/tmp/opencode-recovery-final.WUTuPT`; the authorized rerun with socket access succeeded.
- Broader initial test discovery accidentally included unrelated native tests: localhost socket restrictions and a missing Evil setup produced two failures. The scoped suites above pass. Native smoke tests ran with explicitly approved localhost access.
- Byte compilation logs: `/tmp/opencode-window-bytecompile.log`, `/tmp/opencode-window-recovery-bytecompile.log` (successful).
- `git diff --check` passed for the tracked changed files.

Do not rerun broad suites without a new reason; the main bug and actual user recovery are already verified. No JS/backend implementation changed in this task.

## Runtime repair evidence and tools

Emacs is running, but `emacsclient` could not find a server socket. Approved live inspection/recovery used CUA's Emacs app, M-x eval-expression, and targeted temporary Lisp scripts. Do not start an agent backend turn or approve its edits.

Temporary scripts/output:
- `/tmp/opencode-approved-recovery-state.el` and `.out`: original live failed-record inspection.
- `/tmp/opencode-approved-recovery-repair.el` and `.out`: snapshot-guarded backup, disk/in-memory status repair, code reload, and recovery resume. **Do not rerun**: it deliberately requires the old failed state.
- `/tmp/opencode-approved-recovery-verify.el` and `.out`: last successful live Ediff/draft/explorer verification.
- `/tmp/opencode-approved-recovery-inbox.el` and `.out`: authoritative generated-report inspection. This script was updated to print normalized plist inbox items and local pending data.
- `/tmp/opencode-approved-recovery-clear-notice.el` and `.out`: exact generated-failure cancellation. Output is `(:failure nil :stale-report-present nil)`. **Do not rerun**: the target was removed.

The live verification output, confirmed again after resuming and after notice cleanup, was:
`(:status "pending" :reason nil :accepted 0 :reviews ((:index 0 :status "pending" :control-live t :a-visible t :b-visible t :editable t :draft-matches t :point 35 :difference 0)) :changes 3 :explorer-visible t)`

The subsequent journal/snapshot check confirmed the same pending state, only the three intended journal fields changed, and all snapshots unchanged. The cleanup callback completed before stopping.

Resumed live inspection used `/tmp/opencode-resumed-recovery-verify.el` and wrote `/tmp/opencode-resumed-recovery-verify.out`. It only inspected the existing review and wrote the diagnostic output. All five snapshots were also rechecked against current paths, existence, and byte hashes; both rename destinations remain absent.

## Remaining work

None for this fix. The fix is loaded, the proposal and draft are recovered, and final isolated restart verification passed. The real proposal remains pending with zero accepted files. Do not accept/reject it, restart the real Emacs, or restart agent generation as a follow-up verification step.

## Other context to preserve

Earlier in this same side chat, the user's browser-style tab request was implemented in untracked `init.el`: tab-bar enabled, Super/Command+T new tab, Command+W close tab, `tab-bar-select-tab-modifiers '(super)` for digits (1–8 positional, 9 last). Preserve it.

Inherited main-thread history included other fixes (OpenCode saved-view restoration, my-file-flow marked moves). Do not restart or modify those tasks based on inherited history alone.
