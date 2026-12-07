;;; opencode-ide-core.el --- Frontend-neutral instance and data types -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'cl-lib)
(require 'subr-x)
(defvar opencode-ide-mcp--sessions (make-hash-table :test 'equal)
  "Hash table mapping session IDs to MCP sessions.
A project directory may own any number of sessions; use
`opencode-ide-mcp--sessions-for-project' to enumerate them.")

(defvar-local opencode-ide--session nil
  "The editor instance associated with this frontend buffer.
Set in native and terminal buffers; this backpointer is the
authoritative way to recognize a OpenCode buffer and identify its
instance.")

(cl-defstruct opencode-ide-mcp-session
  "Structure to hold all state for a single OpenCode instance."
  session-id       ; Unique session ID string (registry key, immutable)
  instance-name    ; Instance name string, or nil for the unnamed instance
  buffer           ; Terminal buffer running the CLI
  process          ; Terminal process running the CLI
  window-slot      ; Side-window slot assigned to this instance
  last-used        ; Float-time of last user interaction (per-project MRU)
  cleanup-done     ; Non-nil once this session has been cleaned up
  server           ; Reserved upstream transport slot
  client           ; Non-nil while the managed instance is connected
  port             ; Emacs bridge port
  project-dir      ; Project directory
  deferred         ; Hash table of deferred responses
  ping-timer       ; Reserved upstream timer slot
  last-selection   ; Last selection state
  dismissed-file   ; File dismissed with `opencode-ide-mcp-clear-selection'
  last-buffer      ; Last active buffer
  active-diffs     ; Hash table of active diffs
  original-tab     ; Original tab-bar tab where OpenCode was opened
  v2-url v2-process v2-id token context runtime-dir
  cli-pid          ; PID of the connected CLI process
  frontend native-buffer terminal-buffer terminal-process
  connection execution generation requests stream reconnect-timer watchdog
  render-timer hydration-timer messages cursor pending permissions forms children
  uncertain seen-events draft-origin history history-index diff-buffer diff-from diff-to
  reviews notices submitting settled input-files input-agents input-skills execution-revision message-revisions projection-counter
  model subscribers stream-generation binding-generation hydration-generation
  family-cache family-queue controller-timers reconcile-pending tui-target model-catalog)


(defvar opencode-ide-session-event-hook nil
  "Compatibility hook called with KIND, INSTANCE and DATA.")
(defvar opencode-ide-session-lifecycle-hook nil
  "Called with INSTANCE and lifecycle KIND; frontend adapters own views.")
(cl-defstruct opencode-ide-state connection syncing root-id bound-id
  conversations global-questions seen seen-order diagnostics)
(cl-defstruct opencode-ide-conversation-state id parent-id children location title
  messages order turns execution inbox permissions questions revisions settled
  cursor hydration-generation uncertain revision inbox-order model agent tokens cost
  revert discarded)
(cl-defstruct opencode-ide-message id conversation-id kind text segments time origin
  metadata agent model finish error retry snapshot details)
(cl-defstruct opencode-ide-segment id kind ordinal tool-id name text input metadata
  content status executed error time provider-state result-state)
(cl-defstruct opencode-ide-event kind instance-id conversation-id message-id segment-id
  tool-id interaction-id source-id sequence created source generation data)
(cl-defstruct opencode-ide-request buffer timer done method path generation callback
  finish structured sent error)
(cl-defstruct opencode-ide-origin buffer project path cursor selection revision captured
  context unavailable)
(cl-defstruct opencode-ide-error category status code message retryable may-have-committed)
(defun opencode-ide-error-text (error)
  "Return a display string for structured or legacy ERROR."
  (cond ((opencode-ide-error-p error) (or (opencode-ide-error-message error) "OpenCode operation failed"))
        ((and (consp error) (symbolp (car error)) (get (car error) 'error-conditions))
         (error-message-string error))
        (t (format "%s" error))))
(defun opencode-ide-core-live-p (instance)
  "Whether INSTANCE is registered and has not finished cleanup; no view required."
  (and instance (not (opencode-ide-mcp-session-cleanup-done instance))
       (eq instance (gethash (opencode-ide-mcp-session-session-id instance)
                            opencode-ide-mcp--sessions))))
(provide 'opencode-ide-core)
;;; opencode-ide-core.el ends here
