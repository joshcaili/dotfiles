;;; opencode-ide.el --- OpenCode integration for Emacs  -*- lexical-binding: t; -*-

;; Copyright (C) 2025

;; Author: Yoav Orot
;; Version: 0.3.0
;; Package-Requires: ((emacs "28.1") (transient "0.9.0"))
;; Keywords: ai, opencode, code, assistant, mcp, websocket
;; URL: https://github.com/manzaltu/claude-code-ide.el

;; This file is not part of GNU Emacs.

;; This program is free software; you can redistribute it and/or modify
;; it under the terms of the GNU General Public License as published by
;; the Free Software Foundation, either version 3 of the License, or
;; (at your option) any later version.

;; This program is distributed in the hope that it will be useful,
;; but WITHOUT ANY WARRANTY; without even the implied warranty of
;; MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
;; GNU General Public License for more details.

;; You should have received a copy of the GNU General Public License
;; along with this program.  If not, see <https://www.gnu.org/licenses/>.

;;; Commentary:

;; OpenCode IDE integration for Emacs provides seamless integration
;; with OpenCode CLI through the Model Context Protocol (MCP).
;; It supports file operations, diagnostics, and editor state management.
;;
;; This package starts a local HTTP bridge that OpenCode plugins connect to,
;; enabling real-time communication between Emacs and OpenCode.  It supports
;; multiple concurrent sessions per project.
;;
;; Features:
;; - Automatic IDE mode activation when starting OpenCode
;; - MCP HTTP server and editor bridge
;; - Project-aware sessions with automatic working directory detection
;; - Clean session management with automatic cleanup on exit
;; - Selection and buffer state tracking
;; - Tool support for file operations, diagnostics, and more
;; - Emacs MCP tools for xref and project navigation
;;
;; Usage:
;; M-x opencode-ide - Start OpenCode for current project
;; M-x opencode-ide-continue - Continue most recent conversation in directory
;; M-x opencode-ide-resume - Resume OpenCode with previous conversation
;; M-x opencode-ide-stop - Stop OpenCode for current project
;; M-x opencode-ide-switch-to-buffer - Switch to project's OpenCode buffer
;; M-x opencode-ide-list-sessions - List and switch between all sessions
;; M-x opencode-ide-check-status - Check CLI availability and version
;; M-x opencode-ide-insert-at-mentioned - Send selected text to OpenCode
;;
;; Emacs MCP Tools:
;; To enable Emacs tools for OpenCode, add to your config:
;;   (opencode-ide-emacs-tools-setup)

;;; Code:
(declare-function opencode-ide-review-recovery-stop "opencode-ide-review-recovery" (session))
(declare-function opencode-ide--detect-cli "opencode-ide-v2")
(declare-function opencode-ide--terminal-send-string "opencode-ide-v2")
(declare-function opencode-ide-context-capture-origin "opencode-ide-context")
(declare-function opencode-ide-context-snapshot "opencode-ide-context")
(declare-function opencode-ide-emacs-tools-setup "opencode-ide-emacs-tools")
(declare-function opencode-ide-focus-prompt "opencode-ide-prompt")
(declare-function opencode-ide-form-cancel "opencode-ide-interactions")
(declare-function opencode-ide-interrupt "opencode-ide-interactions")
(declare-function opencode-ide-log "opencode-ide-debug")
(declare-function opencode-ide-mcp--active-sessions "opencode-ide-mcp")
(declare-function opencode-ide-mcp--cleanup-diff "opencode-ide-mcp-handlers")
(declare-function opencode-ide-mcp--get-buffer-project "opencode-ide-mcp")
(declare-function opencode-ide-mcp--mru-session "opencode-ide-mcp")
(declare-function opencode-ide-mcp--sessions-for-project "opencode-ide-mcp")
(declare-function opencode-ide-mcp-clear-selection "opencode-ide-mcp")
(declare-function opencode-ide-mcp-server-session-ended "opencode-ide-mcp-server")
(declare-function opencode-ide-mcp-server-session-started "opencode-ide-mcp-server")
(declare-function opencode-ide-mcp-server-update-session-buffer "opencode-ide-mcp-server")
(declare-function opencode-ide-native-start "opencode-ide-native")
(declare-function opencode-ide-native-stop "opencode-ide-native")
(declare-function opencode-ide-native-close "opencode-ide-native")
(declare-function opencode-ide-native-terminal-closed "opencode-ide-native")
(declare-function opencode-ide-open-tui "opencode-ide-native")
(declare-function opencode-ide-permission-reply "opencode-ide-interactions")
(declare-function opencode-ide-prompt-submit "opencode-ide-prompt")
(declare-function opencode-ide-prompt-text "opencode-ide-prompt")
(declare-function opencode-ide-protocol-connect "opencode-ide-protocol")
(declare-function opencode-ide-session-ensure-backend "opencode-ide-backend")
(declare-function opencode-ide-session-init "opencode-ide-session")
(declare-function opencode-ide-session-owner "opencode-ide-session")
(declare-function opencode-ide-session-resolve "opencode-ide-session")
(declare-function opencode-ide-v2--request "opencode-ide-v2")
(defvar opencode-ide-use-ide-diff)
(defvar opencode-ide-system-prompt)
(defvar opencode-ide-cli-path)
(defvar opencode-ide-cli-debug)
(defvar opencode-ide-cli-extra-flags)
(defvar opencode-ide-frontend)
(defvar opencode-ide-native--stopping)
(defvar opencode-ide-show-opencode-window-in-ediff)
(defvar opencode-ide-focus-opencode-after-ediff)
(defvar opencode-ide-switch-tab-on-ediff)
(defvar opencode-ide-mcp--sessions)
(defvar opencode-ide-debug)
(defvar opencode-ide-window-side)
(defvar opencode-ide-window-width)
(defvar opencode-ide-window-height)
(defvar opencode-ide-focus-on-open)
(defvar opencode-ide-use-side-window)

(require 'cl-lib)
(require 'project)
(require 'opencode-ide-debug)
(require 'opencode-ide-mcp)
(require 'opencode-ide-transient)
(require 'opencode-ide-mcp-server)
(require 'opencode-ide-emacs-tools)
(declare-function opencode-ide-mcp-send-at-mentioned "opencode-ide-v2" (session))
(declare-function opencode-ide--build-opencode-command "opencode-ide-v2" (&optional continue resume session-id))
(declare-function opencode-ide-v2--terminal-environment "opencode-ide-v2" (session-id))
(declare-function opencode-ide-mcp-create-session "opencode-ide-v2" (project-dir session-id &optional instance-name))
(declare-function opencode-ide-mcp--stop-session "opencode-ide-v2" (session))

;; External variable declarations
(defvar eat-terminal)
(defvar eat--synchronize-scroll-function)
(defvar vterm-shell)
(defvar vterm-environment)
(defvar eat-term-name)
(defvar vterm--process)
(defvar vterm-copy-mode)
(defvar ghostel-set-title-function)
(defvar ghostel-enable-title-tracking)
(defvar ghostel-kill-buffer-on-exit)
(defvar ghostel-mode-hook)
(defvar evil-ghostel-mode)
(defvar evil-ghostel--escape-mode)

;; External function declarations for vterm
(declare-function vterm "vterm" (&optional arg))
(declare-function vterm-send-string "vterm" (string))
(declare-function vterm-send-escape "vterm" ())
(declare-function vterm-send-return "vterm" ())
(declare-function vterm--window-adjust-process-window-size "vterm" (&optional frame))

;; External function declarations for eat
(declare-function eat-mode "eat" ())
(declare-function eat-exec "eat" (buffer name command startfile &rest switches))
(declare-function eat-term-send-string "eat" (terminal string))
(declare-function eat-term-display-cursor "eat" (terminal))
(declare-function eat--adjust-process-window-size "eat" (process windows))

;; External function declarations for ghostel
(declare-function ghostel-exec "ghostel" (buffer program &optional args))
(declare-function ghostel-send-string "ghostel" (string))
(declare-function ghostel--window-adjust-process-window-size "ghostel" (process windows))
(declare-function ghostel--adjust-size "ghostel" (window &optional force))

;;; Customization

(defgroup opencode-ide nil
  "OpenCode integration for Emacs."
  :group 'tools
  :prefix "opencode-ide-")

(defcustom opencode-ide-cli-path "opencode"
  "Path to the OpenCode CLI executable."
  :type 'string
  :group 'opencode-ide)

(defcustom opencode-ide-buffer-name-function #'opencode-ide--default-buffer-name
  "Function to generate buffer names for OpenCode sessions.
The function is called with the working directory and should return a
string to use as the buffer name.  It may accept a second optional
argument, the instance name (nil for a project's first, unnamed
instance), to control how additional instances are named.
Single-argument functions keep working: the instance name is then
spliced into (or appended to) their result."
  :type 'function
  :group 'opencode-ide)

(defcustom opencode-ide-cli-debug nil
  "When non-nil, launch OpenCode with --log-level debug and --print-logs."
  :type 'boolean
  :group 'opencode-ide)

(defcustom opencode-ide-cli-extra-flags ""
  "Additional flags to pass to the OpenCode CLI.
This should be a string of space-separated flags, e.g. \"--model opus\"."
  :type 'string
  :group 'opencode-ide)

(defcustom opencode-ide-system-prompt nil
  "System prompt to append to OpenCode's default system prompt.
When non-nil, the server plugin appends this text before model requests.
Set to nil to disable (default)."
  :type '(choice (const :tag "Disabled" nil)
                 (string :tag "System prompt text"))
  :group 'opencode-ide)

(defcustom opencode-ide-window-side 'right
  "Side of the frame where the OpenCode window should appear.
Can be `'left', `'right', `'top', or `'bottom'."
  :type '(choice (const :tag "Left" left)
                 (const :tag "Right" right)
                 (const :tag "Top" top)
                 (const :tag "Bottom" bottom))
  :group 'opencode-ide)

(defcustom opencode-ide-window-width 100
  "Body width of the OpenCode side window when opened on left or right.
This sets the usable text area width, excluding fringes and margins."
  :type 'integer
  :group 'opencode-ide)

(defcustom opencode-ide-window-height 20
  "Height of the OpenCode side window when opened on top or bottom."
  :type 'integer
  :group 'opencode-ide)

(defcustom opencode-ide-focus-on-open t
  "Whether to focus the OpenCode window when it opens."
  :type 'boolean
  :group 'opencode-ide)

(defcustom opencode-ide-focus-opencode-after-ediff t
  "Whether to focus the OpenCode window after opening ediff.
When non-nil (default), focus returns to the OpenCode window
after opening ediff.  When nil, focus remains on the ediff control
window, allowing direct interaction with the diff controls."
  :type 'boolean
  :group 'opencode-ide)

(defcustom opencode-ide-show-opencode-window-in-ediff t
  "Whether to show the OpenCode side window when viewing diffs.
When non-nil (default), the OpenCode side window is restored
after opening ediff.  When nil, the OpenCode window remains
hidden during diff viewing, giving you more screen space for the
diff comparison."
  :type 'boolean
  :group 'opencode-ide)

(defcustom opencode-ide-enable-execute-code t
  "Whether to expose the executeCode tool to the model.
When non-nil and IDE diff review is disabled, OpenCode can evaluate Elisp
expressions in Emacs via executeCode.  While `opencode-ide-use-ide-diff'
is non-nil, executeCode is hidden and rejected because unrestricted Lisp
could change files without Ediff approval.  Set to nil to disable evaluation
even when IDE diff review is off."
  :type 'boolean
  :group 'opencode-ide)

(defcustom opencode-ide-use-ide-diff t
  "Whether to use IDE diff viewer for file differences.
When non-nil (default), OpenCode will open an IDE diff viewer
(ediff) when showing file changes.  When nil, OpenCode will
display diffs in the terminal instead."
  :type 'boolean
  :group 'opencode-ide)

(defcustom opencode-ide-switch-tab-on-ediff t
  "Whether to switch back to OpenCode's original tab when opening ediff.
When non-nil (default), OpenCode will switch back to the tab
where OpenCode was started when opening an ediff session.
When nil, the current tab remains active when ediff is opened."
  :type 'boolean
  :group 'opencode-ide)

(defcustom opencode-ide-use-side-window t
  "Whether to display OpenCode in a side window.
When non-nil (default), OpenCode opens in a dedicated side window
controlled by `opencode-ide-window-side' and related settings.
When nil, OpenCode opens in a regular buffer that follows standard
display-buffer behavior."
  :type 'boolean
  :group 'opencode-ide)

(defcustom opencode-ide-terminal-backend 'vterm
  "Terminal backend to use for OpenCode sessions.
Can be `vterm', `eat', or `ghostel'.  The vterm backend is the default
and provides a fully-featured terminal emulator.  The eat backend
is an alternative terminal emulator that may work better in some
environments.  The ghostel backend is the recommended one: it renders
OpenCode's TUI with the fewest artifacts (see the README)."
  :type '(choice (const :tag "vterm" vterm)
                 (const :tag "eat" eat)
                 (const :tag "ghostel" ghostel))
  :group 'opencode-ide)

(defcustom opencode-ide-show-backend-recommendation t
  "When non-nil, recommend the ghostel backend once per Emacs session.
Starting an instance on the vterm or eat backend echoes a one-time
suggestion to try ghostel, which renders OpenCode's TUI with the
fewest artifacts.  Set to nil to silence the suggestion."
  :type 'boolean
  :group 'opencode-ide)

(defcustom opencode-ide-ghostel-evil-escape 'evil
  "How insert-state ESC is routed in the ghostel backend's OpenCode buffers.
Applied per buffer via `evil-ghostel--escape-mode', so it overrides the
global `evil-ghostel-escape' default for OpenCode sessions only.

OpenCode runs as a full-screen TUI (alt-screen / DECSET 1049), so
`evil-ghostel-escape's default `auto' routes ESC to the terminal and
never enters evil normal state.  The default here is `evil' so ESC
switches to normal state for editing the prompt; note that OpenCode then
no longer receives ESC as its interrupt key.

Valid values match `evil-ghostel-escape': `auto', `terminal', `evil'.
Set to nil to leave the buffer at the global `evil-ghostel-escape'
default.  Has no effect unless the `evil-ghostel' package is loaded and
the terminal backend is `ghostel'."
  :type '(choice (const :tag "Evil (ESC enters normal state)" evil)
                 (const :tag "Terminal (ESC sent to OpenCode)" terminal)
                 (const :tag "Auto (alt-screen heuristic)" auto)
                 (const :tag "Leave global default" nil))
  :group 'opencode-ide)

(defcustom opencode-ide-vterm-anti-flicker t
  "Enable intelligent flicker reduction for vterm display.
When enabled, this feature optimizes terminal rendering by detecting
and batching rapid update sequences.  This provides smoother visual
output during complex terminal operations such as expanding text areas
and rapid screen updates.

This optimization applies only to vterm and uses advanced pattern
matching to maintain responsiveness while improving visual quality."
  :type 'boolean
  :group 'opencode-ide)

(defcustom opencode-ide-vterm-render-delay 0.005
  "Rendering optimization delay for batched terminal updates.
This parameter defines the collection window for related terminal
update sequences when anti-flicker mode is active.  The timing
balances visual smoothness with interaction responsiveness.

The 0.005 second (5ms) default delivers optimal rendering quality
with imperceptible latency."
  :type 'number
  :group 'opencode-ide)

(define-obsolete-variable-alias
  'opencode-ide-eat-initialization-delay
  'opencode-ide-terminal-initialization-delay
  "0.2.6")

(defcustom opencode-ide-terminal-initialization-delay 0.1
  "Initialization delay for terminal stability.
Provides a brief stabilization period when launching terminals
to ensure proper layout calculation and rendering.

The delay allows terminals to complete initial dimension calculations,
preventing display artifacts like prompt misalignment and cursor
positioning errors.  The 100ms default ensures reliable initialization
without noticeable latency."
  :type 'number
  :group 'opencode-ide)

(defcustom opencode-ide-eat-preserve-position t
  "Maintain terminal scroll position when switching windows.
When enabled, prevents the eat terminal from jumping to the top
when you switch focus to other windows and return.  This provides
a more stable viewing experience when working with multiple windows."
  :type 'boolean
  :group 'opencode-ide)

;;; Constants

(defconst opencode-ide--active-editor-notification-delay 0.1
  "Delay in seconds before sending active editor notification after connection.")

;;; Variables

(defvar opencode-ide--cli-available nil
  "Whether OpenCode CLI is available and detected.")

(defvar opencode-ide--session-counter 0
  "Monotonic counter making session IDs unique within this Emacs process.")

(defvar opencode-ide--backend-recommendation-shown nil
  "Non-nil once the ghostel recommendation was echoed this Emacs session.")

(defvar opencode-ide--last-accessed-buffer nil
  "The most recently accessed OpenCode buffer.")


;;; Vterm Rendering Optimization

(defvar-local opencode-ide--vterm-render-queue nil
  "List of pending terminal output strings awaiting batched rendering.
Stored in reverse order for O(1) push, joined at flush time.")

(defvar-local opencode-ide--vterm-render-timer nil
  "Timer for executing queued rendering operations.")

(defun opencode-ide--count-escape-sequence (sequence input)
  "Count occurrences of escape SEQUENCE in INPUT.
More efficient than split-string + cl-count-if for simple counting."
  (let ((count 0) (start 0))
    (while (setq start (string-search sequence input start))
      (cl-incf count)
      (cl-incf start (length sequence)))
    count))

(defun opencode-ide--vterm-smart-renderer (orig-fun process input)
  "Smart rendering filter for optimized vterm display updates.
This advanced filter analyzes terminal output patterns to identify
rapid update sequences that benefit from batched processing.
It significantly improves visual quality during complex operations.

ORIG-FUN is the underlying filter to enhance.
PROCESS is the terminal process being optimized.
INPUT contains the terminal output stream."
  (if (or (not opencode-ide-vterm-anti-flicker)
          (not (opencode-ide--session-buffer-p (process-buffer process))))
      ;; Feature disabled or not a OpenCode buffer, pass through normally
      (funcall orig-fun process input)
    (with-current-buffer (process-buffer process)
      ;; Fast path: plain text with no active queue skips all pattern detection
      ;; This optimizes the common case of typing in the prompt
      (if (and (not opencode-ide--vterm-render-queue)
               (not (string-search "\033" input)))
          (funcall orig-fun process input)
        ;; Detect rapid terminal redraw sequences
        ;; Pattern analysis for complex terminal updates:
        ;; - Vertical cursor movements (ESC[<n>A)
        ;; - Line clearing operations (ESC[K)
        ;; - High escape sequence density
        (let* ((complex-redraw-detected
                ;; Pattern: vertical movement + clear, repeated
                (string-match-p "\033\\[[0-9]*A.*\033\\[K.*\033\\[[0-9]*A.*\033\\[K" input))
               (clear-count (opencode-ide--count-escape-sequence "\033[K" input))
               (escape-count (cl-count ?\033 input))
               (input-length (length input))
               ;; High escape density indicates redrawing, not normal output
               (escape-density (if (> input-length 0)
                                   (/ (float escape-count) input-length)
                                 0)))
          ;; Optimize rendering for detected patterns:
          ;; 1. Complex redraw sequence detected, OR
          ;; 2. Escape sequence density exceeds threshold with line operations
          ;; 3. OR already queuing (to complete the sequence)
          (if (or complex-redraw-detected
                  (and (> escape-density 0.3)
                       (>= clear-count 2))
                  opencode-ide--vterm-render-queue)
              (progn
                ;; Add to queue (list for O(1) push, joined at flush time)
                (push input opencode-ide--vterm-render-queue)
                ;; Reset existing render timer
                (when opencode-ide--vterm-render-timer
                  (cancel-timer opencode-ide--vterm-render-timer))
                ;; Schedule optimized rendering
                ;; Timing calibrated for visual quality
                (setq opencode-ide--vterm-render-timer
                      (run-at-time opencode-ide-vterm-render-delay nil
                                   (lambda (buf)
                                     (when (buffer-live-p buf)
                                       (with-current-buffer buf
                                         (when opencode-ide--vterm-render-queue
                                           (let* ((inhibit-redisplay t)
                                                  (queue opencode-ide--vterm-render-queue)
                                                  ;; Join list in correct order
                                                  (data (apply #'concat (nreverse queue))))
                                             ;; Clear queue first to prevent recursion
                                             (setq opencode-ide--vterm-render-queue nil
                                                   opencode-ide--vterm-render-timer nil)
                                             ;; Execute queued rendering
                                             (funcall orig-fun
                                                      (get-buffer-process buf)
                                                      data))))))
                                   (current-buffer))))
            ;; Standard processing for regular output
            (funcall orig-fun process input)))))))

(defvar-local opencode-ide--saved-cursor-type nil
  "Saved cursor-type before entering vterm-copy-mode.")

(defun opencode-ide--vterm-copy-mode-hook ()
  "Make sure cursor is visible in `vterm-copy-mode'.
Saves the current cursor-type when entering copy mode and restores it
when exiting, ensuring compatibility with evil-mode and other packages
that manage cursor appearance."
  (if vterm-copy-mode
      ;; Entering copy mode: save current cursor-type and make cursor visible
      (progn
        (setq opencode-ide--saved-cursor-type cursor-type)
        (when (null cursor-type)
          (setq cursor-type t)))
    ;; Exiting copy mode: restore previous cursor-type
    (setq cursor-type opencode-ide--saved-cursor-type)))

(defun opencode-ide--configure-terminal-display ()
  "Keep editor decorations from changing the terminal's cell grid.
Apply after the backend's major mode initializes, before sizing its PTY."
  (when (bound-and-true-p display-line-numbers-mode)
    (display-line-numbers-mode -1))
  (setq-local display-line-numbers nil)
  (setq-local global-hl-line-mode nil)
  (when (bound-and-true-p hl-line-mode)
    (hl-line-mode -1))
  (when (bound-and-true-p visual-line-mode)
    (visual-line-mode -1))
  (setq-local line-spacing 0
              truncate-lines t
              word-wrap nil
              nobreak-char-display nil
              default-text-properties nil
              left-margin-width 0
              right-margin-width 0))

(defun opencode-ide--configure-vterm-buffer ()
  "Configure vterm for enhanced performance and visual quality.
Establishes optimal terminal settings including rendering optimizations,
cursor management, and process buffering for superior user experience."
  ;; Disable automatic scrolling to bottom on output to prevent flickering
  (setq-local vterm-scroll-to-bottom-on-output nil)
  ;; Disable immediate redraw to batch updates and reduce flickering
  (when (boundp 'vterm--redraw-immididately)
    (setq-local vterm--redraw-immididately nil))
  ;; Try to prevent cursor flickering by disabling Emacs' own cursor management
  (setq-local cursor-in-non-selected-windows nil)
  (setq-local blink-cursor-mode nil)
  (setq-local cursor-type nil)  ; Let vterm handle the cursor entirely
  ;; disable hl-line-mode, eliminates another source of flicker
  (setq-local global-hl-line-mode nil)
  (when (featurep 'hl-line)
    (hl-line-mode -1))
  ;; make sure the non-breaking space in the prompt isn't themed
  (face-remap-add-relative 'nobreak-space :inherit 'default)
  ;; Register hook for copy-mode cursor visibility
  (add-hook 'vterm-copy-mode-hook #'opencode-ide--vterm-copy-mode-hook nil t)
  ;; Increase process read buffering to batch more updates together
  (when-let* ((proc (get-buffer-process (current-buffer))))
    (set-process-query-on-exit-flag proc nil)
    ;; Try to make vterm read larger chunks at once
    (when (fboundp 'process-put)
      (process-put proc 'read-output-max 4096)))
  ;; Set up rendering optimization
  (when opencode-ide-vterm-anti-flicker
    (advice-add 'vterm--filter :around #'opencode-ide--vterm-smart-renderer)))


;;; Terminal Backend Abstraction

(defun opencode-ide--terminal-ensure-backend ()
  "Ensure the selected terminal backend is available."
  (cond
   ((eq opencode-ide-terminal-backend 'vterm)
    (unless (featurep 'vterm)
      (require 'vterm nil t))
    (unless (featurep 'vterm)
      (user-error "The package vterm is not installed.  Please install the vterm package or change `opencode-ide-terminal-backend' to 'eat")))
   ((eq opencode-ide-terminal-backend 'eat)
    (unless (featurep 'eat)
      (require 'eat nil t))
    (unless (featurep 'eat)
      (user-error "The package eat is not installed.  Please install the eat package or change `opencode-ide-terminal-backend' to 'vterm")))
   ((eq opencode-ide-terminal-backend 'ghostel)
    (unless (featurep 'ghostel)
      (require 'ghostel nil t))
    (unless (featurep 'ghostel)
      (user-error "The package ghostel is not installed.  Please install the ghostel package or change `opencode-ide-terminal-backend' to `vterm' or `eat'"))
    (unless (fboundp 'ghostel-exec)
      (user-error "The installed ghostel package does not provide `ghostel-exec'.  Please update ghostel or change `opencode-ide-terminal-backend' to `vterm' or `eat'")))
   (t
    (user-error "Invalid terminal backend: %s.  Valid options are 'vterm, 'eat, or 'ghostel" opencode-ide-terminal-backend))))

(defun opencode-ide--disable-ghostel-title-tracking ()
  "Disable Ghostel OSC title tracking in the current buffer."
  (cond
   ((boundp 'ghostel-set-title-function)
    (setq-local ghostel-set-title-function nil))
   ((boundp 'ghostel-enable-title-tracking)
    (setq-local ghostel-enable-title-tracking nil))))

(defun opencode-ide--apply-ghostel-evil-escape ()
  "Set the buffer-local ESC routing for the current ghostel buffer.
Overrides `evil-ghostel--escape-mode' with
`opencode-ide-ghostel-evil-escape' so ESC behaves as configured in
OpenCode sessions only, without touching the global
`evil-ghostel-escape' default.  A nil setting leaves the value that
`evil-ghostel-mode' derived from the global default in place.  No-op
unless `evil-ghostel-mode' is active in this buffer."
  (when (and opencode-ide-ghostel-evil-escape
             (bound-and-true-p evil-ghostel-mode))
    (setq-local evil-ghostel--escape-mode opencode-ide-ghostel-evil-escape)))

(defun opencode-ide--terminal-send-escape ()
  "Send escape key to the terminal in the current buffer."
  (cond
   ((eq opencode-ide-terminal-backend 'vterm)
    (vterm-send-escape))
   ((eq opencode-ide-terminal-backend 'eat)
    (when eat-terminal
      (eat-term-send-string eat-terminal "\e")))
   ((eq opencode-ide-terminal-backend 'ghostel)
    (opencode-ide--terminal-send-string "\e"))
   (t
    (error "Unknown terminal backend: %s" opencode-ide-terminal-backend))))

(defun opencode-ide--terminal-send-return ()
  "Send return key to the terminal in the current buffer."
  (cond
   ((eq opencode-ide-terminal-backend 'vterm)
    (vterm-send-return))
   ((eq opencode-ide-terminal-backend 'eat)
    (when eat-terminal
      (eat-term-send-string eat-terminal "\r")))
   ((eq opencode-ide-terminal-backend 'ghostel)
    (opencode-ide--terminal-send-string "\r"))
   (t
    (error "Unknown terminal backend: %s" opencode-ide-terminal-backend))))

(defun opencode-ide--sync-terminal-dimensions (buffer window)
  "Sync terminal dimensions in BUFFER to match WINDOW size.
This ensures the terminal process has the correct dimensions after
the buffer has been displayed in its final window, which may differ
from the window where it was initially created."
  (when (and buffer window (buffer-live-p buffer) (window-live-p window))
    (with-current-buffer buffer
      (when-let* ((proc (get-buffer-process buffer)))
        (if (derived-mode-p 'ghostel-mode)
            ;; Ghostel owns both the native PTY and renderer dimensions.
            ;; Its lifecycle process is only an event pipe. Resizing that
            ;; pipe cannot resize the child and can leave two grids disagreeing.
            (when (fboundp 'ghostel--adjust-size)
              (ghostel--adjust-size window t))
          (set-process-window-size
           proc
           (max 1 (with-selected-window window (floor (window-screen-lines))))
           (max 1 (window-max-chars-per-line window))))))))

(defun opencode-ide--setup-terminal-keybindings ()
  "Set up keybindings for the OpenCode terminal buffer.
This function binds:
- M-RET (Alt-Return) to insert a newline
- C-<escape> to send escape
- C-c C-x to drop the file or selection shown in the prompt"
  (cond
   ((eq opencode-ide-terminal-backend 'vterm)
    ;; For vterm, we set up local keybindings in vterm-mode-map
    (local-set-key (kbd "S-<return>") #'opencode-ide-insert-newline)
    (local-set-key (kbd "C-<escape>") #'opencode-ide-send-escape)
    (local-set-key (kbd "C-c C-x") #'opencode-ide-clear-selection))
   ((eq opencode-ide-terminal-backend 'eat)
    ;; For eat, we need to modify the semi-char mode map which is the default
    ;; We use local-set-key to make it buffer-local
    (local-set-key (kbd "S-<return>") #'opencode-ide-insert-newline)
    (local-set-key (kbd "C-<escape>") #'opencode-ide-send-escape)
    (local-set-key (kbd "C-c C-x") #'opencode-ide-clear-selection))
   ((eq opencode-ide-terminal-backend 'ghostel)
    (local-set-key (kbd "S-<return>") #'opencode-ide-insert-newline)
    (local-set-key (kbd "C-<escape>") #'opencode-ide-send-escape)
    (local-set-key (kbd "C-c C-x") #'opencode-ide-clear-selection))
   (t
    (error "Unknown terminal backend: %s" opencode-ide-terminal-backend))))

;;; Terminal Reflow Glitch Prevention
;;
;; This section implements a workaround for OpenCode bug #1422
;; where terminal reflows during height-only changes can cause
;; uncontrollable scrolling. This code should be removed once
;; the upstream bug is fixed.
;; See: https://github.com/anthropics/opencode-code/issues/1422

(defun opencode-ide--terminal-resize-handler ()
  "Retrieve the terminal's resize handling function based on backend."
  (pcase opencode-ide-terminal-backend
    ('vterm #'vterm--window-adjust-process-window-size)
    ('eat #'eat--adjust-process-window-size)
    ;; Ghostel manages resizing differently enough that the vterm/eat
    ;; reflow workaround should stay disabled for it.
    ('ghostel nil)
    (_ (error "Unsupported terminal backend: %s" opencode-ide-terminal-backend))))

(defun opencode-ide--terminal-scroll-mode-active-p ()
  "Determine if terminal is currently in scroll/copy mode."
  (pcase opencode-ide-terminal-backend
    ('vterm (bound-and-true-p vterm-copy-mode))
    ('eat (not (bound-and-true-p eat--semi-char-mode)))
    (_ nil)))

(defun opencode-ide--session-buffer-p (buffer)
  "Check if BUFFER belongs to a OpenCode session.
Recognition goes through the buffer's session backpointer rather than
its name, so custom naming schemes are recognized as well."
  (and (bufferp buffer)
       (buffer-live-p buffer)
       (buffer-local-value 'opencode-ide--session buffer)))

(defun opencode-ide--terminal-reflow-filter (original-fn &rest args)
  "Filter terminal reflows to prevent height-only resize triggers.
This wraps ORIGINAL-FN to suppress reflow signals unless the terminal
width has actually changed, working around the scrolling glitch."
  (let* ((base-result (apply original-fn args))
         (dimensions-stable t))
    ;; Examine each window showing a OpenCode session
    (dolist (win (window-list))
      (when-let* ((buf (window-buffer win))
                  ((opencode-ide--session-buffer-p buf)))
        (let* ((new-width (window-width win))
               (cached-width (window-parameter win 'opencode-ide-cached-width)))
          ;; Width change detected
          (unless (eql new-width cached-width)
            (setq dimensions-stable nil)
            (set-window-parameter win 'opencode-ide-cached-width new-width)))))
    ;; Decide whether to allow reflow
    (cond
     ;; Not in a OpenCode buffer - pass through
     ((not (opencode-ide--session-buffer-p (current-buffer)))
      base-result)
     ;; In scroll mode - suppress reflow
     ((opencode-ide--terminal-scroll-mode-active-p)
      nil)
     ;; Dimensions changed - allow reflow
     ((not dimensions-stable)
      base-result)
     ;; No width change - suppress reflow
     (t nil))))


;;; Helper Functions

(defun opencode-ide--default-buffer-name (directory)
  "Generate default buffer name for DIRECTORY."
  (format "*opencode[%s]*"
          (file-name-nondirectory (directory-file-name directory))))

(defun opencode-ide--get-working-directory ()
  "Return the project or containing directory session for this buffer."
  (or (when opencode-ide--session
        (opencode-ide-mcp-session-project-dir opencode-ide--session))
      (opencode-ide-mcp--get-buffer-project)
      (expand-file-name default-directory)))

(defun opencode-ide--get-buffer-name (&optional directory)
  "Get the base buffer name for a OpenCode session in DIRECTORY.
If DIRECTORY is not provided, use the current working directory."
  (funcall opencode-ide-buffer-name-function
           (or directory (opencode-ide--get-working-directory))))

(defun opencode-ide--instance-buffer-name (directory instance-name)
  "Compute the terminal buffer name for INSTANCE-NAME in DIRECTORY.
`opencode-ide-buffer-name-function' is called with both arguments
when it accepts two; the documented single-argument form keeps working
and gets INSTANCE-NAME spliced into (or appended to) its result.  A nil
INSTANCE-NAME always yields the plain single-instance name."
  (let* ((fn opencode-ide-buffer-name-function)
         (max-arity (cdr (func-arity fn))))
    (if (or (eq max-arity 'many)
            (and (numberp max-arity) (>= max-arity 2)))
        (funcall fn directory instance-name)
      (let ((base (funcall fn directory)))
        (cond
         ((null instance-name) base)
         ((string-suffix-p "]*" base)
          (concat (substring base 0 -2) ":" instance-name "]*"))
         (t (format "%s<%s>" base instance-name)))))))

(defun opencode-ide--generate-session-id (working-dir)
  "Generate a unique session ID for a new instance in WORKING-DIR."
  (format "opencode-%s-%s-%d"
          (file-name-nondirectory (directory-file-name working-dir))
          (format-time-string "%Y%m%d-%H%M%S")
          (cl-incf opencode-ide--session-counter)))

(defun opencode-ide--buffer-session (&optional buffer)
  "Return the session owning BUFFER (default: the current buffer), or nil."
  (buffer-local-value 'opencode-ide--session (or buffer (current-buffer))))

(defun opencode-ide--session-display-name (session)
  "Return SESSION's user-facing name, e.g. \"proj\" or \"proj:refactor\"."
  (let ((project (file-name-nondirectory
                  (directory-file-name
                   (opencode-ide-mcp-session-project-dir session))))
        (name (opencode-ide-mcp-session-instance-name session)))
    (if name (format "%s:%s" project name) project)))

(defun opencode-ide--touch-session (session)
  "Record SESSION as the most recently used instance."
  (setf (opencode-ide-mcp-session-last-used session) (float-time))
  (when-let* ((buffer (opencode-ide-mcp-session-buffer session)))
    (when (buffer-live-p buffer)
      (setq opencode-ide--last-accessed-buffer buffer))))

(defun opencode-ide--session-visible-p (session)
  "Return non-nil when SESSION's terminal has a window in the selected frame."
  (when-let* ((buffer (opencode-ide-mcp-session-buffer session)))
    (and (buffer-live-p buffer)
         (get-buffer-window buffer))))

(defun opencode-ide--visible-project-sessions (project-dir)
  "Return the PROJECT-DIR sessions visible in the selected frame."
  (cl-remove-if-not #'opencode-ide--session-visible-p
                    (opencode-ide-mcp--sessions-for-project project-dir)))

(defun opencode-ide--read-project-session (prompt project-dir)
  "Pick one of PROJECT-DIR's sessions with PROMPT via `completing-read'."
  (let* ((sessions (opencode-ide-mcp--sessions-for-project project-dir))
         (candidates (mapcar (lambda (session)
                               (cons (opencode-ide--session-display-name session)
                                     session))
                             sessions)))
    (cond
     ((null sessions) nil)
     ((null (cdr sessions)) (car sessions))
     (t (cdr (assoc (completing-read prompt candidates nil t) candidates))))))

(defun opencode-ide--resolve-session (intent &optional prompt)
  "Resolve a target using shared routing and the existing frontend chooser."
  (car (opencode-ide-session-resolve
        :source (list :instance opencode-ide--session :project (opencode-ide--get-working-directory))
        :intent intent :force current-prefix-arg :visible #'opencode-ide--session-visible-p
        :chooser (lambda (candidates)
                   (if (not (cdr candidates)) (car candidates)
                     (let* ((choices (mapcar (lambda (s) (cons (opencode-ide--session-display-name s) s)) candidates))
                            (answer (completing-read (or prompt "OpenCode instance: ") choices nil t)))
                       (cdr (assoc answer choices))))))))

(defun opencode-ide--auto-instance-name (project-dir &optional exclude-session)
  "Return the lowest free auto name in PROJECT-DIR: nil (plain) or \"2\", \"3\"...
EXCLUDE-SESSION's own name is treated as free (used while renaming)."
  (let ((taken (mapcar #'opencode-ide-mcp-session-instance-name
                       (cl-remove exclude-session
                                  (opencode-ide-mcp--sessions-for-project project-dir))))
        (n 1))
    (while (if (= n 1)
               (memq nil taken)
             (member (number-to-string n) taken))
      (cl-incf n))
    (if (= n 1) nil (number-to-string n))))

(defun opencode-ide--read-instance-name (project-dir &optional prompt exclude-session)
  "Read and validate an instance name for PROJECT-DIR.
Empty input auto-numbers (nil = the plain unnamed slot).  PROMPT
overrides the default prompt; EXCLUDE-SESSION is ignored in collision
checks (used while renaming).  Returns the name string or nil."
  (let (name done)
    (while (not done)
      (setq name (string-trim
                  (read-string (or prompt "Instance name (empty for auto): "))))
      (cond
       ((string-empty-p name)
        (setq name (opencode-ide--auto-instance-name project-dir exclude-session)
              done t))
       ((string-match-p "\\`[0-9]+\\'" name)
        (message "Numeric names are reserved for auto-numbering")
        (sit-for 1))
       ((string-match-p "[][*[:cntrl:]]" name)
        (message "Name cannot contain [, ], or *")
        (sit-for 1))
       ((cl-some (lambda (session)
                   (and (not (eq session exclude-session))
                        (equal name (opencode-ide-mcp-session-instance-name session))))
                 (opencode-ide-mcp--sessions-for-project project-dir))
        (message "Name already used in this project: %s" name)
        (sit-for 1))
       (t (setq done t))))
    name))

(defconst opencode-ide--window-slot-block 16
  "Side-window slots reserved per project.
Slots order windows along a frame side; reserving a contiguous block
per project keeps one project's instances grouped together instead of
interleaved by global creation order.")

(defun opencode-ide--assign-window-slot (project-dir)
  "Return a side-window slot for a new instance of PROJECT-DIR.
Each project owns a block of `opencode-ide--window-slot-block'
slots, so windows sort as emacs, emacs, src, src rather than by
creation order.  Within the block the smallest slot not used by any
live session is picked (the global check also keeps legacy
out-of-block slots collision-free)."
  (let* ((block opencode-ide--window-slot-block)
         (siblings (cl-remove-if-not #'opencode-ide-mcp-session-window-slot
                                     (opencode-ide-mcp--sessions-for-project project-dir)))
         (all-slots (cl-remove nil
                               (mapcar #'opencode-ide-mcp-session-window-slot
                                       (opencode-ide-mcp--active-sessions)))))
    (cl-flet ((free-block-base ()
                (let ((used-bases (mapcar (lambda (slot) (floor slot block))
                                          all-slots))
                      (b 0))
                  (while (memq b used-bases)
                    (cl-incf b))
                  (* block b))))
      (let* ((base (if siblings
                       ;; Join the project's existing block
                       (* block (floor (opencode-ide-mcp-session-window-slot
                                        (car siblings))
                                       block))
                     ;; New project: smallest block no live session occupies
                     (free-block-base)))
             (slot base))
        (while (and (< slot (+ base block))
                    (memq slot all-slots))
          (cl-incf slot))
        ;; Block exhausted: overflow into a fresh block rather than
        ;; spilling into a neighboring project's block
        (when (>= slot (+ base block))
          (setq slot (free-block-base)))
        slot))))

(defun opencode-ide--strip-new-tab-opencode-windows (&rest _)
  "Remove cloned OpenCode side windows from a freshly created tab.
With `tab-bar-new-tab-choice' t a new tab clones the previous tab's
layout, duplicating instance windows across tabs; each duplicate then
toggles independently, which reads as broken toggling.  New tabs start
OpenCode-free instead — summon instances there explicitly."
  (unless (bound-and-true-p opencode-ide-persistent-sidebar-mode)
    (dolist (window (window-list))
      (when (and (window-live-p window)
                 (opencode-ide--buffer-session (window-buffer window)))
        (unless (ignore-errors (delete-window window) t)
          ;; The sole window of the tab cannot be deleted — show another
          ;; buffer in it instead
          (when (window-live-p window)
            (switch-to-prev-buffer window 'bury)
            (when (opencode-ide--buffer-session (window-buffer window))
              (set-window-buffer window (get-buffer-create "*scratch*")))))))))

(defun opencode-ide--note-window-selection (frame)
  "Stamp MRU state when a OpenCode terminal window gets selected in FRAME.
Without this, typing into a visible instance would not make it the
most recently used one — only displaying or hiding windows would."
  (when-let* ((window (frame-selected-window frame))
              (session (opencode-ide--buffer-session (window-buffer window))))
    (unless (opencode-ide-mcp-session-cleanup-done session)
      (setf (opencode-ide-mcp-session-last-used session) (float-time))
      (setq opencode-ide--last-accessed-buffer (window-buffer window)))))

(defun opencode-ide--maybe-recommend-ghostel ()
  "Suggest the ghostel backend once when running on vterm or eat."
  (when (and opencode-ide-show-backend-recommendation
             (not opencode-ide--backend-recommendation-shown)
             (memq opencode-ide-terminal-backend '(vterm eat)))
    (setq opencode-ide--backend-recommendation-shown t)
    (message "OpenCode IDE: ghostel is the recommended terminal backend (currently using %s) — see the README; set opencode-ide-show-backend-recommendation to nil to hide this"
             opencode-ide-terminal-backend)))

(defun opencode-ide--maybe-install-global-advice ()
  "Install the global terminal advice when the first instance starts."
  (when (= (hash-table-count opencode-ide-mcp--sessions) 1)
    (add-hook 'window-selection-change-functions
              #'opencode-ide--note-window-selection)
    (when (boundp 'tab-bar-tab-post-open-functions)
      (add-hook 'tab-bar-tab-post-open-functions
                #'opencode-ide--strip-new-tab-opencode-windows))
))

(defun opencode-ide--cleanup-dead-sessions ()
  "Fully clean up sessions whose terminal process has died."
  (dolist (session (opencode-ide-mcp--active-sessions))
    (let ((process (opencode-ide-mcp-session-process session)))
      (when (and process (not (process-live-p process)))
        (opencode-ide--cleanup-session session)))))

(defun opencode-ide--cleanup-all-sessions ()
  "Clean up all active OpenCode sessions."
  (dolist (session (opencode-ide-mcp--active-sessions))
    (opencode-ide--cleanup-session session)))

;; Ensure cleanup on Emacs exit
(add-hook 'kill-emacs-hook #'opencode-ide--cleanup-all-sessions)

(defun opencode-ide--display-buffer-in-side-window (buffer)
  "Display BUFFER in a side window according to customization.
The window is displayed on the side specified by
`opencode-ide-window-side' with dimensions from
`opencode-ide-window-width' or `opencode-ide-window-height'.
If `opencode-ide-focus-on-open' is non-nil, the window is selected."
  (let ((window
         (if opencode-ide-use-side-window
             ;; Use side window
             (let* ((side opencode-ide-window-side)
                    ;; Each instance owns a slot, so several instances can
                    ;; be visible side by side instead of evicting each other
                    (slot (or (when-let* ((session (opencode-ide--buffer-session buffer)))
                                (opencode-ide-mcp-session-window-slot session))
                              0))
                    (window-parameters '((no-delete-other-windows . t)))
                    (display-buffer-alist
                     `((,(regexp-quote (buffer-name buffer))
                        (display-buffer-in-side-window)
                        (side . ,side)
                        (slot . ,slot)
                        ,@(when (memq side '(left right))
                            `((window-width
                               . ,(lambda (win)
                                    (let ((delta (- opencode-ide-window-width
                                                    (window-body-width win))))
                                      (unless (zerop delta)
                                        (window-resize win delta t)))))))
                        ,@(when (memq side '(top bottom))
                            `((window-height . ,opencode-ide-window-height)))
                        (window-parameters . ,window-parameters)))))
               (display-buffer buffer))
           ;; Use regular buffer
           (display-buffer buffer))))
    ;; Update last accessed buffer whenever we display a OpenCode buffer
    (setq opencode-ide--last-accessed-buffer buffer)
    (when-let* ((session (opencode-ide--buffer-session buffer)))
      (setf (opencode-ide-mcp-session-last-used session) (float-time)))
    ;; Select the window to give it focus if configured to do so
    (when (and window opencode-ide-focus-on-open)
      (select-window window))
    ;; For bottom/top windows, explicitly set and preserve the height
    (when (and window
               opencode-ide-use-side-window
               (memq opencode-ide-window-side '(top bottom)))
      (set-window-text-height window opencode-ide-window-height))
    ;; Dedicate every OpenCode side window so unrelated display-buffer calls
    ;; don't reuse a visible instance's window
    (when (and window opencode-ide-use-side-window)
      (set-window-dedicated-p window t))
    ;; Sync terminal dimensions with the actual window size
    ;; This is necessary because vterm/eat may have been created with
    ;; different dimensions before being displayed in this window
    (when (and window (not (eq (buffer-local-value 'major-mode buffer) 'opencode-ide-session-mode)))
      (opencode-ide--sync-terminal-dimensions buffer window))
    window))

(defun opencode-ide--cleanup-tui-session (session &optional buffer-dying)
  "Clean up all state of SESSION when its OpenCode instance exits.
Idempotent per session: the sentinel, the terminal's kill-buffer hook
and the kill-emacs sweep can all arrive here, and overlapping teardowns
of SIBLING sessions must still proceed — a global in-progress flag
would silently skip them.

BUFFER-DYING non-nil means we were called from the terminal buffer's
own `kill-buffer-hook', so the buffer must NOT be killed again: a
nested kill would destroy it before the backend's remaining kill hooks
run, leaving them to fire on a dead buffer (ghostel's native-process
hook signals wrong-type-argument that way)."
  (when (and session
             (not (opencode-ide-mcp-session-cleanup-done session)))
    (opencode-ide-review-recovery-stop session)
    (setf (opencode-ide-mcp-session-cleanup-done session) t)
    ;; Close this session's open diffs first; their deferred verdicts can
    ;; never be delivered once the instance is gone, and the ediff
    ;; buffers/window configs would otherwise be orphaned
    (when-let* ((active-diffs (opencode-ide-mcp-session-active-diffs session)))
      (let (tab-names)
        (maphash (lambda (tab-name _diff-info) (push tab-name tab-names))
                 active-diffs)
        (dolist (tab-name tab-names)
          (condition-case err
              (opencode-ide-mcp--cleanup-diff tab-name session)
            (error
             (opencode-ide-debug "Error cleaning up diff %s: %s" tab-name err))))))
    ;; Stop this instance's MCP server (stops the private v2 server
    ;; and deregisters the editor bridge).  Best effort: a failure
    ;; here must not wedge the session half-cleaned.
    (condition-case err
        (opencode-ide-mcp--stop-session session)
      (error
       (opencode-ide-debug "Error stopping MCP session during cleanup: %s" err)))
    ;; Remove global advice and hooks when the last instance is gone.
    ;; Advice removal ignores the current customization values — they may
    ;; have changed since installation, and removing uninstalled advice is
    ;; a harmless no-op.
    (when (= (hash-table-count opencode-ide-mcp--sessions) 0)
      (remove-hook 'window-selection-change-functions
                   #'opencode-ide--note-window-selection)
      (when (boundp 'tab-bar-tab-post-open-functions)
        (remove-hook 'tab-bar-tab-post-open-functions
                     #'opencode-ide--strip-new-tab-opencode-windows))
      (dolist (fn '(vterm--window-adjust-process-window-size
                    eat--adjust-process-window-size))
        (when (fboundp fn)
          (advice-remove fn #'opencode-ide--terminal-reflow-filter)))
      (when (fboundp 'vterm--filter)
        (advice-remove 'vterm--filter #'opencode-ide--vterm-smart-renderer)))
    ;; Notify MCP tools server about session end
    (opencode-ide-mcp-server-session-ended
     (opencode-ide-mcp-session-session-id session))
    ;; Kill this session's own terminal buffer.  Never a name lookup: the
    ;; canonical name could resolve to a sibling instance's buffer.
    (let ((buffer (opencode-ide-mcp-session-buffer session)))
      (when (and buffer (buffer-live-p buffer) (not buffer-dying))
        (let ((kill-buffer-hook nil) ; Disable hooks to prevent recursion
              (kill-buffer-query-functions nil)) ; Don't ask for confirmation
          (kill-buffer buffer))
        ;; The kill above ran with hooks disabled, so the backend never got
        ;; a chance to terminate the CLI process — do it explicitly.  When
        ;; BUFFER-DYING, the backend's own kill hooks handle the process.
        (let ((process (opencode-ide-mcp-session-process session)))
          (when (and process (process-live-p process))
            (ignore-errors (delete-process process)))))
      ;; Repoint the global MRU when it pointed at the killed buffer
      (when (eq opencode-ide--last-accessed-buffer buffer)
        (setq opencode-ide--last-accessed-buffer
              (cl-loop for s in (opencode-ide-mcp--active-sessions)
                       for b = (opencode-ide-mcp-session-buffer s)
                       when (and b (buffer-live-p b)) return b))))
    (opencode-ide-debug "Cleaned up OpenCode session %s"
                           (opencode-ide--session-display-name session))))

;;; CLI Detection

(defun opencode-ide--ensure-cli ()
  "Ensure OpenCode CLI is available, detect if needed."
  (unless opencode-ide--cli-available
    (opencode-ide--detect-cli))
  opencode-ide--cli-available)

;;; Commands

(defun opencode-ide--toggle-existing-window (session)
  "Toggle visibility of SESSION's terminal window.
If the window is visible, it will be hidden.
If the window is not visible, it will be shown in a side window."
  (let* ((buffer (opencode-ide-mcp-session-buffer session))
         (window (and buffer (get-buffer-window buffer))))
    (if window
        ;; Window is visible, hide it
        (progn
          ;; Track this instance as last accessed when closing
          (opencode-ide--touch-session session)
          (delete-window window)
          (opencode-ide-debug "OpenCode window hidden"))
      ;; Window is not visible, show it
      (progn
        (opencode-ide--display-buffer-in-side-window buffer)
        ;; Update the original tab when showing the window
        (when (fboundp 'tab-bar--current-tab)
          (setf (opencode-ide-mcp-session-original-tab session) (tab-bar--current-tab)))
        (opencode-ide-debug "OpenCode window shown")))))

(defun opencode-ide--terminal-position-keeper (window-list)
  "Maintain stable terminal view position across window switches.
WINDOW-LIST contains windows requiring position synchronization.
Implements intelligent scroll management to preserve user context
when navigating between terminal and other buffers."
  (dolist (win window-list)
    (if (eq win 'buffer)
        ;; Direct buffer point update
        (goto-char (eat-term-display-cursor eat-terminal))
      ;; Window-specific position management
      (unless buffer-read-only  ; Skip when terminal is in navigation mode
        (let ((terminal-point (eat-term-display-cursor eat-terminal)))
          ;; Update window point to match terminal state
          (set-window-point win terminal-point)
          ;; Apply smart positioning strategy
          (cond
           ;; Terminal at bottom: maintain bottom alignment for active prompts
           ((>= terminal-point (- (point-max) 2))
            (with-selected-window win
              (goto-char terminal-point)
              (recenter -1)))  ; Pin to bottom
           ;; Terminal out of view: restore visibility
           ((not (pos-visible-in-window-p terminal-point win))
            (with-selected-window win
              (goto-char terminal-point)
              (recenter)))))))))

(defun opencode-ide--parse-command-string (command-string)
  "Parse a command string into (program . args) for terminal exec APIs.
COMMAND-STRING is a shell command line to parse.
Returns a cons cell (program . args) where program is the executable
and args is a list of arguments."
  (let ((parts (split-string-shell-command command-string)))
    (cons (car parts) (cdr parts))))

(defun opencode-ide--resolve-program (program)
  "Return an absolute path for PROGRAM when it resolves locally.
A bare name is looked up via `exec-path'; a name with a directory
component is expanded relative to `default-directory'.  Returns
PROGRAM unchanged when the lookup fails, leaving the missing
executable for the terminal backend to report.

Ghostel's native PTY path (ghostel 0.35.x) execs PROGRAM against the
raw process environment, whose PATH can be missing `exec-path'
entries that the rest of the package resolves against; passing an
absolute path sidesteps that lookup."
  (or (if (file-name-directory program)
          (expand-file-name program)
        (executable-find program))
      program))


(defun opencode-ide--create-terminal-session (buffer-name working-dir port continue resume session-id)
  "Create a new terminal session for OpenCode.
BUFFER-NAME is the name for the terminal buffer.
WORKING-DIR is the working directory.
PORT is retained for the upstream terminal constructor interface.
CONTINUE is whether to continue the most recent conversation.
RESUME is whether to resume a previous conversation.
SESSION-ID is the unique identifier for this session.

Returns a cons cell of (buffer . process) on success.
Signals an error if terminal fails to initialize."
  (ignore port)
  ;; Ensure terminal backend is available before proceeding
  (opencode-ide--terminal-ensure-backend)
  (let* ((opencode-cmd (opencode-ide--build-opencode-command continue resume session-id))
         (default-directory working-dir)
         (env-vars (opencode-ide-v2--terminal-environment session-id)))
    ;; A buffer created here is unowned until this function returns: the
    ;; session's buffer slot is still nil, so the caller's error path could
    ;; never reap it.  Track it and destroy it if construction fails.
    (let ((created-buffer nil))
      (condition-case err
          (cond
           ;; vterm backend
           ((eq opencode-ide-terminal-backend 'vterm)
            (let* ((vterm-buffer-name buffer-name)
                   ;; Set vterm-shell to run OpenCode directly
                   (vterm-shell opencode-cmd)
                   ;; vterm uses vterm-environment for passing env vars
                   (vterm-environment (append env-vars vterm-environment)))
              ;; Create vterm buffer without switching to it
              (let ((buffer (save-window-excursion
                              (vterm vterm-buffer-name))))
                (setq created-buffer buffer)
                ;; Check if vterm successfully created a buffer
                (unless buffer
                  (error "Failed to create vterm buffer.  Please ensure vterm is properly installed and compiled"))
                ;; Configure vterm buffer for optimal performance
                (with-current-buffer buffer
                  (opencode-ide--configure-terminal-display)
                  (opencode-ide--configure-vterm-buffer))
                ;; Get the process that vterm created
                (let ((process (get-buffer-process buffer)))
                  (unless process
                    (error "Failed to get vterm process.  The vterm module may not be compiled correctly"))
                  ;; Check if buffer is still alive
                  (unless (buffer-live-p buffer)
                    (error "Vterm buffer was killed during initialization"))
                  (cons buffer process)))))

           ;; eat backend
           ((eq opencode-ide-terminal-backend 'eat)
            (let* ((buffer (get-buffer-create buffer-name))
                   (eat-term-name "xterm-256color")
                   ;; Parse command string into program and args
                   (cmd-parts (opencode-ide--parse-command-string opencode-cmd))
                   (program (car cmd-parts))
                   (args (cdr cmd-parts)))
              (setq created-buffer buffer)
              (with-current-buffer buffer
                ;; Set up eat mode
                (unless (eq major-mode 'eat-mode)
                  (eat-mode))
                (opencode-ide--configure-terminal-display)
                ;; Configure position preservation if enabled
                (when opencode-ide-eat-preserve-position
                  (setq-local eat--synchronize-scroll-function
                              #'opencode-ide--terminal-position-keeper))
                ;; Prepend our env vars to the buffer-local process-environment
                (setq-local process-environment
                            (append env-vars process-environment))
                (eat-exec buffer buffer-name program nil args)
                ;; Get the process
                (let ((process (get-buffer-process buffer)))
                  (unless process
                    (error "Failed to create eat process.  Please ensure eat is properly installed"))
                  (cons buffer process)))))

           ;; ghostel backend
           ((eq opencode-ide-terminal-backend 'ghostel)
            (let* ((cmd-parts (opencode-ide--parse-command-string opencode-cmd))
                   (program (opencode-ide--resolve-program (car cmd-parts)))
                   (args (cdr cmd-parts))
                   (buffer nil))
              (when-let* ((stale-buffer (get-buffer buffer-name)))
                ;; A buffer with a live session backpointer is a running sibling
                ;; instance, not a stale leftover — never kill it.
                (when (opencode-ide--buffer-session stale-buffer)
                  (error "Buffer %s already belongs to a running OpenCode instance"
                         buffer-name))
                (kill-buffer stale-buffer))
              (setq buffer (get-buffer-create buffer-name))
              (setq created-buffer buffer)
              (unless (buffer-live-p buffer)
                (error "Failed to create ghostel buffer.  Please ensure ghostel is properly installed"))
              (with-current-buffer buffer
                (setq default-directory working-dir)
                (opencode-ide--disable-ghostel-title-tracking)
                ;; Let `opencode-ide--cleanup-session' be the single place that
                ;; kills the buffer.  Otherwise ghostel's sentinel kills the buffer
                ;; first, firing `kill-buffer-hook' → cleanup-session, and then our
                ;; wrapping sentinel runs cleanup-session a second time.
                (setq-local ghostel-kill-buffer-on-exit nil)
                (let* ((process-environment (append env-vars process-environment))
                       ;; Run before Ghostel creates its native terminal, so
                       ;; editor line numbers never enter its sizing calculation.
                       (ghostel-mode-hook (append ghostel-mode-hook
                                                  '(opencode-ide--configure-terminal-display)))
                       (process (ghostel-exec buffer program args)))
                  ;; `ghostel-exec' switches the buffer into `ghostel-mode', which
                  ;; resets buffer-local variables.
                  (opencode-ide--disable-ghostel-title-tracking)
                  (opencode-ide--configure-terminal-display)
                  (setq-local ghostel-kill-buffer-on-exit nil)
                  ;; `ghostel-mode-hook' has run by now, so if `evil-ghostel-mode'
                  ;; is enabled it has already seeded `evil-ghostel--escape-mode'
                  ;; from the global default; override it for this buffer only.
                  (opencode-ide--apply-ghostel-evil-escape)
                  (unless process
                    (error "Failed to create ghostel process.  Please ensure ghostel is properly installed"))
                  ;; Chain ghostel's own sentinel so its buffer-local timers,
                  ;; focus-change hook, and `ghostel-exit-functions' still run
                  ;; when `opencode-ide--start-session' installs its own
                  ;; sentinel on top.  Without this, ghostel teardown is skipped.
                  (process-put process 'opencode-ide--ghostel-sentinel
                               (process-sentinel process))
                  (cons buffer process)))))

           (t
            (error "Unknown terminal backend: %s" opencode-ide-terminal-backend)))
        ((error quit)
         (when (and created-buffer (buffer-live-p created-buffer))
           (when-let* ((process (get-buffer-process created-buffer)))
             (ignore-errors (delete-process process)))
           (let ((kill-buffer-hook nil)
                 (kill-buffer-query-functions nil))
             (ignore-errors (kill-buffer created-buffer))))
         (signal (car err) (cdr err)))))))

(defun opencode-ide--start-tui-session (&optional continue resume)
  "Start a new OpenCode instance for the current project.
If CONTINUE is non-nil, start OpenCode with the -c (continue) flag.
If RESUME is non-nil, start OpenCode with the -r (resume) flag.

Always creates a new instance; a project may run any number of them
concurrently.  When the project already has instances (or with a
prefix argument), prompts for an optional instance name.

This function handles:
- CLI availability checking
- Dead session cleanup
- New session creation with a per-instance MCP server
- Process and buffer lifecycle management"
  (unless (opencode-ide--ensure-cli)
    (user-error "OpenCode CLI not available.  Please install it and ensure it's in PATH"))

  ;; Clean up any dead sessions first
  (opencode-ide--cleanup-dead-sessions)

  ;; Ensure the selected terminal backend is available before starting MCP
  (opencode-ide--terminal-ensure-backend)

  (let* ((working-dir (opencode-ide--get-working-directory))
         ;; Additional instances get an optional name; a prefix argument
         ;; offers the prompt for the first instance too
         (instance-name (when (or (opencode-ide-mcp--sessions-for-project working-dir)
                                  current-prefix-arg)
                          (opencode-ide--read-instance-name working-dir)))
         ;; A live instance may already own the base name — e.g. two
         ;; projects sharing a basename both render as *opencode[proj]*.
         ;; Uniquify instead of clobbering or refusing.
         (buffer-name (let* ((base (opencode-ide--instance-buffer-name working-dir instance-name))
                             (existing (get-buffer base)))
                        (if (and existing (opencode-ide--buffer-session existing))
                            (generate-new-buffer-name base)
                          base)))
         (session-id (opencode-ide--generate-session-id working-dir))
         (session nil)
         (registered nil))
    (condition-case err
        (progn
          ;; Start this instance's MCP server
          (setq session (opencode-ide-mcp-create-session working-dir session-id instance-name))
          (setf (opencode-ide-mcp-session-window-slot session)
                (opencode-ide--assign-window-slot working-dir))
          ;; Register with the MCP tools server BEFORE spawning the CLI so
          ;; an early /mcp/<session-id> request finds its context
          (opencode-ide-mcp-server-session-started session-id working-dir nil)
          (setq registered t)
          (opencode-ide-session-ensure-backend session)
          (opencode-ide-session-bind session (cond (continue 'continue) (resume 'resume) (t 'new)))
          (let ((existing (opencode-ide-session-owner session)))
            (when existing
              (opencode-ide--cleanup-session session)
              (opencode-ide-session-recover existing
               (lambda (owner error)
                 (when error (opencode-ide-transcript-notice owner error))
                 (opencode-ide-browser-show-owner owner)))
              (throw 'opencode-ide-reused-instance existing)))
          (setf (opencode-ide-mcp-session-frontend session) 'tui)
          (opencode-ide-session-init session)
          (opencode-ide-protocol-connect session)
          (let* ((port (opencode-ide-mcp-session-port session))
                 (buffer-and-process (opencode-ide--create-terminal-session
                                      buffer-name working-dir port continue resume session-id))
                 (buffer (car buffer-and-process))
                 (process (cdr buffer-and-process)))
            (setf (opencode-ide-mcp-session-buffer session) buffer
                  (opencode-ide-mcp-session-process session) process
                  (opencode-ide-mcp-session-terminal-buffer session) buffer
                  (opencode-ide-mcp-session-terminal-process session) process)
            (opencode-ide-mcp-server-update-session-buffer session-id buffer)
            (with-current-buffer buffer
              (setq-local opencode-ide--session session))
            ;; Install global terminal advice for the first live instance
            (opencode-ide--maybe-install-global-advice)
            ;; Set up process sentinel to clean up when OpenCode exits.
            ;; The ghostel backend stashes its native sentinel on the
            ;; process so we can chain it here — otherwise ghostel's
            ;; buffer-local timers and focus-change hook never tear down.
            (let ((prev-sentinel (process-get process 'opencode-ide--ghostel-sentinel)))
              (set-process-sentinel process
                                    (lambda (proc event)
                                      (when prev-sentinel
                                        (ignore-errors (funcall prev-sentinel proc event)))
                                      ;; Check for abnormal exit with error code
                                      (when (string-match "exited abnormally with code \\([0-9]+\\)" event)
                                        (let ((exit-code (match-string 1 event)))
                                          (opencode-ide-debug "OpenCode process exited with code %s, event: %s"
                                                                 exit-code event)
                                          (message "OpenCode exited with error code %s" exit-code)))
                                      (when (or (string-match "finished" event)
                                                (string-match "exited" event)
                                                (string-match "killed" event)
                                                (string-match "terminated" event))
                                        (if (buffer-live-p (opencode-ide-mcp-session-native-buffer session))
                                            (opencode-ide-native-terminal-closed session)
                                          (opencode-ide--cleanup-session session))))))
            ;; Also add buffer kill hook as a backup.  The buffer-dying
            ;; flag stops cleanup from nested-killing the buffer while
            ;; the backend's own kill hooks still have to run on it.
            (with-current-buffer buffer
              (add-hook 'kill-buffer-hook
                        (lambda ()
                          (unless opencode-ide-native--stopping
                            (if (buffer-live-p (opencode-ide-mcp-session-native-buffer session))
                                (opencode-ide-native-terminal-closed session)
                              (opencode-ide--cleanup-session session 'buffer-dying))))
                        nil t)
              ;; Set up terminal keybindings
              (opencode-ide--setup-terminal-keybindings)
              ;; Add terminal-specific exit hooks
              (cond
               ((eq opencode-ide-terminal-backend 'vterm)
                ;; Add vterm exit hook to ensure buffer is killed when process exits
                ;; vterm runs OpenCode directly, no shell involved
                (add-hook 'vterm-exit-functions
                          (lambda (&rest _)
                            (when (buffer-live-p buffer)
                              (kill-buffer buffer)))
                          nil t))
               ((eq opencode-ide-terminal-backend 'eat)
                ;; eat uses kill-buffer-on-exit variable
                (setq-local eat-kill-buffer-on-exit t))))
            ;; Stabilization period for terminal layout initialization
            (sleep-for opencode-ide-terminal-initialization-delay)
            ;; The CLI can die within the stabilization delay (e.g. it
            ;; failed to exec in the terminal backend's environment), in
            ;; which case the exit sentinel has already killed the buffer.
            ;; Displaying the dead buffer would surface only as a cryptic
            ;; wrong-type-argument, so fail with a real explanation.
            (unless (and (buffer-live-p buffer) (process-live-p process))
              (error "OpenCode exited immediately after startup.  Verify that `opencode-ide-cli-path' (%s) is executable in the %s backend's environment"
                     opencode-ide-cli-path opencode-ide-terminal-backend))
            ;; Display the buffer in a side window
            (opencode-ide--display-buffer-in-side-window buffer)
            (opencode-ide-log "OpenCode %sstarted in %s with MCP on port %d%s"
                                 (cond (continue "continued and ")
                                       (resume "resumed and ")
                                       (t ""))
                                 (opencode-ide--session-display-name session)
                                 port
                                 (if opencode-ide-cli-debug " (debug mode enabled)" ""))
            ;; Delayed so the startup message above stays readable first
            (run-with-timer 2 nil #'opencode-ide--maybe-recommend-ghostel)))
      ((error quit)
       ;; Session creation failed (or was quit) - tear down only THIS
       ;; instance; a directory-wide stop would kill sibling instances'
       ;; servers.  Once a terminal buffer exists, the full per-session
       ;; cleanup also kills it and its process — leaving it around would
       ;; orphan a running CLI nothing tracks anymore.
       (unless (and session (opencode-ide-mcp-session-cleanup-done session))
         (if (and session (opencode-ide-mcp-session-buffer session))
             (opencode-ide--cleanup-session session)
           (when registered
             (opencode-ide-mcp-server-session-ended session-id))
           (when session
             (opencode-ide-mcp--stop-session session))))
       ;; Re-signal the error with improved message
       (signal (car err) (cdr err))))))

;;;###autoload
(defun opencode-ide ()
  "Start a new OpenCode instance for the current project or directory.
Always creates a new instance; a project may run several concurrently.
When the project already has instances (or with a prefix argument),
prompts for an optional instance name.  Use `opencode-ide-toggle',
`opencode-ide-switch-to-buffer' or `opencode-ide-list-sessions'
to reach running instances."
  (interactive)
  (opencode-ide--start-session))

;;;###autoload
(defun opencode-ide-resume ()
  "Resume OpenCode in a new instance for the current project or directory.
This starts OpenCode with the -r (resume) flag to continue a previous
conversation.  Always creates a new instance."
  (interactive)
  (opencode-ide--start-session nil t))

;;;###autoload
(defun opencode-ide-continue ()
  "Continue the most recently updated root conversation in this project.
Reuse an attached instance; otherwise attach a new instance to saved history.
Reconnect a disconnected owner without resending unfinished prompts.
An empty history does not create a new conversation."
  (interactive)
  (opencode-ide--start-session t))

;;;###autoload
(defun opencode-ide-check-status ()
  "Check OpenCode CLI status."
  (interactive)
  (opencode-ide--detect-cli)
  (if opencode-ide--cli-available
      (let ((version-output
             (with-temp-buffer
               (call-process opencode-ide-cli-path nil t nil "--version")
               (buffer-string))))
        (opencode-ide-log "OpenCode CLI version: %s" (string-trim version-output)))
    (opencode-ide-log "OpenCode is not installed.")))

;;;###autoload
(defun opencode-ide-stop ()
  "Stop an OpenCode instance and close its chat buffer.
Stopping is destructive, so the target is never guessed: the current
terminal buffer, the sole instance, or the sole visible one is
unambiguous; otherwise (and with a prefix argument) a completing-read
picks the instance."
  (interactive)
  (let ((session (opencode-ide--resolve-session 'prompt "Stop OpenCode instance: ")))
    (if (not session)
        (opencode-ide-log "No OpenCode session is running in this directory")
      (let ((display-name (opencode-ide--session-display-name session))
            (buffer (opencode-ide-mcp-session-buffer session)))
        (if (buffer-live-p (opencode-ide-mcp-session-native-buffer session))
            (opencode-ide-native-close session)
          (if (and buffer (buffer-live-p buffer))
            ;; Kill the buffer (cleanup will be handled by hooks)
            ;; The process sentinel will handle cleanup when the process dies
            (kill-buffer buffer)
            (opencode-ide--cleanup-session session)))
        (opencode-ide-log "Stopping OpenCode %s..." display-name)))))

;;;###autoload
(defun opencode-ide-stop-all (&optional all-projects)
  "Stop every OpenCode instance in the current project and close its chat.
With prefix argument ALL-PROJECTS, stop the instances of all projects."
  (interactive "P")
  (let ((sessions (if all-projects
                      (opencode-ide-mcp--active-sessions)
                    (opencode-ide-mcp--sessions-for-project
                     (opencode-ide--get-working-directory)))))
    (if (null sessions)
        (opencode-ide-log "No OpenCode sessions to stop")
      (when (y-or-n-p (if all-projects
                          (format "Stop all %d OpenCode instance%s? "
                                  (length sessions)
                                  (if (cdr sessions) "s" ""))
                        (format "Stop %d OpenCode instance%s in %s? "
                                (length sessions)
                                (if (cdr sessions) "s" "")
                                (file-name-nondirectory
                                 (directory-file-name
                                  (opencode-ide--get-working-directory))))))
        ;; One instance's teardown error must not strand the rest
        (dolist (session sessions)
          (condition-case err
              (let ((buffer (opencode-ide-mcp-session-buffer session)))
                (if (buffer-live-p (opencode-ide-mcp-session-native-buffer session))
                    (opencode-ide-native-close session)
                  (if (and buffer (buffer-live-p buffer))
                      (kill-buffer buffer)
                    (opencode-ide--cleanup-session session))))
            (error
             (opencode-ide-log "Error stopping %s: %s"
                                  (opencode-ide--session-display-name session)
                                  (error-message-string err)))))
        (opencode-ide-log "Stopped %d OpenCode instance%s"
                             (length sessions)
                             (if (cdr sessions) "s" ""))))))

;;;###autoload
(defun opencode-ide-rename-session ()
  "Rename a OpenCode instance of the current project.
The name shows up in the buffer name, session lists and prompts.
Empty input converts the instance to the lowest free auto number."
  (interactive)
  (let ((session (opencode-ide--resolve-session 'prompt "Rename OpenCode instance: ")))
    (unless session
      (user-error "No OpenCode session for this project"))
    (let* ((project-dir (opencode-ide-mcp-session-project-dir session))
           (old-name (opencode-ide--session-display-name session))
           (new-name (opencode-ide--read-instance-name
                      project-dir
                      (format "Rename %s to (empty for auto number): " old-name)
                      session)))
      (setf (opencode-ide-mcp-session-instance-name session) new-name)
      (when-let* ((buffer (opencode-ide-mcp-session-buffer session)))
        (when (buffer-live-p buffer)
          (with-current-buffer buffer
            (rename-buffer (opencode-ide--instance-buffer-name project-dir new-name) t))))
      (opencode-ide-log "Renamed OpenCode session %s to %s"
                           old-name
                           (opencode-ide--session-display-name session)))))

;;;###autoload
(defun opencode-ide-switch-to-buffer ()
  "Switch to a OpenCode buffer of the current project.
With several instances the most recently used one is chosen (a prefix
argument picks explicitly).  The window is always focused: explicit
navigation overrides `opencode-ide-focus-on-open'."
  (interactive)
  (let ((session (opencode-ide--resolve-session 'auto "Switch to OpenCode instance: ")))
    (unless session
      (user-error "No OpenCode session for this project.  Use M-x opencode-ide to start one"))
    (let ((buffer (opencode-ide-mcp-session-buffer session)))
      (if-let* ((window (and buffer (get-buffer-window buffer))))
          ;; Buffer is visible, just focus it
          (select-window window)
        ;; Buffer exists but not visible, display it and focus it
        (when-let* ((window (opencode-ide--display-buffer-in-side-window buffer)))
          (select-window window))))))

;;;###autoload
(defun opencode-ide-list-sessions ()
  "List all active OpenCode instances and switch to the selected one."
  (interactive)
  (opencode-ide--cleanup-dead-sessions)
  (let* ((sessions (sort (opencode-ide-mcp--active-sessions)
                         (lambda (a b)
                           (> (or (opencode-ide-mcp-session-last-used a) 0)
                              (or (opencode-ide-mcp-session-last-used b) 0)))))
         (candidates
          (mapcar (lambda (session)
                    (cons (format "%s — %s (%s)"
                                  (opencode-ide--session-display-name session)
                                  (abbreviate-file-name
                                   (opencode-ide-mcp-session-project-dir session))
                                  (if (opencode-ide-mcp-session-client session)
                                      "connected" "waiting"))
                          session))
                  sessions)))
    (if candidates
        (let* ((choice (completing-read "Switch to OpenCode session: "
                                        candidates nil t))
               (session (cdr (assoc choice candidates))))
          (when session
            (let ((buffer (opencode-ide-mcp-session-buffer session)))
              (if (and buffer (buffer-live-p buffer))
                  (when-let* ((window (opencode-ide--display-buffer-in-side-window buffer)))
                    (select-window window))
                (user-error "Buffer for session %s no longer exists" choice)))))
      (opencode-ide-log "No active OpenCode sessions"))))

;;;###autoload
(defun opencode-ide-insert-at-mentioned ()
  "Insert selected text into a OpenCode prompt.
Targets one instance: the current terminal, the sole or sole-visible
instance, else the most recently used one (prefix argument picks)."
  (interactive)
  (let ((session (opencode-ide--resolve-session 'auto "Send selection to OpenCode instance: ")))
    (if (and session (opencode-ide-mcp-session-client session))
        (progn
          (opencode-ide-mcp-send-at-mentioned session)
          (opencode-ide-debug "Sent selection to OpenCode"))
      (user-error "OpenCode is not connected.  Please start OpenCode first"))))

;;;###autoload
(defun opencode-ide-clear-selection ()
  "Drop the file or selection OpenCode shows in its prompt.
The prompt's \"In <file>\" or \"N lines selected\" label disappears and
the next prompt carries no opened-file or selection reminder.  The file
stays dismissed while the cursor moves inside it; selecting a region or
visiting another file shares editor context again.
Targets one instance: the current terminal, the sole or sole-visible
instance, else the most recently used one (prefix argument picks)."
  (interactive)
  (let ((session (opencode-ide--resolve-session
                  'auto "Clear editor context of OpenCode instance: ")))
    (if (and session (opencode-ide-mcp-session-client session))
        (progn
          (opencode-ide-mcp-clear-selection session)
          (opencode-ide-debug "Cleared editor context"))
      (user-error "OpenCode is not connected.  Please start OpenCode first"))))

;;;###autoload
(defun opencode-ide-send-escape ()
  "Dismiss a native interaction or interrupt; forward Escape in the TUI."
  (interactive)
  (let ((session (opencode-ide--resolve-session 'auto)))
    (unless session (user-error "No OpenCode instance"))
    (if (eq (opencode-ide-mcp-session-frontend session) 'native)
        (cond
         ((opencode-ide-mcp-session-forms session) (opencode-ide-form-cancel session (car (opencode-ide-mcp-session-forms session))))
         ((opencode-ide-mcp-session-permissions session) (opencode-ide-permission-reply session (car (opencode-ide-mcp-session-permissions session)) "reject"))
         (t (opencode-ide-interrupt session)))
      (with-current-buffer (opencode-ide-mcp-session-buffer session) (opencode-ide--terminal-send-escape)))))

(defun opencode-ide-toggle-vterm-optimization ()
  "Toggle vterm rendering optimization.
This command switches the advanced rendering optimization on or off.
Use this to balance between visual smoothness and raw responsiveness."
  (interactive)
  (setq opencode-ide-vterm-anti-flicker
        (not opencode-ide-vterm-anti-flicker))
  (message "Vterm rendering optimization %s"
           (if opencode-ide-vterm-anti-flicker
               "enabled (smoother display with minimal latency)"
             "disabled (direct rendering, maximum responsiveness)")))

;;;###autoload
(defun opencode-ide-send-prompt (&optional prompt session)
  "Edit a native prompt or submit PROMPT to SESSION's active frontend."
  (interactive)
  (let* ((origin (current-buffer)) (context (opencode-ide-context-snapshot origin))
         (session (or session (opencode-ide--resolve-session 'auto "Send prompt to OpenCode instance: "))))
    (unless session (user-error "No OpenCode session for this project"))
    (if (eq (opencode-ide-mcp-session-frontend session) 'native)
        (if prompt
            (let ((saved (opencode-ide-mcp-session-draft-origin session)))
              (unwind-protect
                  (progn (when context (setf (opencode-ide-mcp-session-draft-origin session) (opencode-ide-context-capture-origin origin)))
                         (opencode-ide-prompt-submit session prompt))
                (setf (opencode-ide-mcp-session-draft-origin session) saved)))
          (let ((buffer (opencode-ide-mcp-session-native-buffer session)))
            (opencode-ide-context-track)
            (opencode-ide-context-select session)
            (opencode-ide--display-buffer-in-side-window buffer)
            (with-current-buffer buffer (opencode-ide-focus-prompt))))
      (let ((text (or prompt (read-string "OpenCode prompt: "))))
        (unless (string-empty-p text)
          (with-current-buffer (opencode-ide-mcp-session-buffer session)
            (opencode-ide--terminal-send-string text) (sit-for 0.1) (opencode-ide--terminal-send-return)))))))

(defun opencode-ide--current-tab-key ()
  "Return a key identifying the current tab-bar tab, or \"none\".
Tab-bar tabs keep independent window layouts, so everything that
remembers window sets must be scoped per tab."
  (or (and (fboundp 'tab-bar--current-tab)
           (alist-get 'name (tab-bar--current-tab)))
      "none"))

(defun opencode-ide--hidden-panel-get (scope)
  "Return the remembered hidden window set for SCOPE in this frame's tab.
SCOPE is a project directory for the project panel, or `:all' for the
whole-tab panel of `opencode-ide-toggle-recent'."
  (cdr (assoc (cons (opencode-ide--current-tab-key) scope)
              (frame-parameter nil 'opencode-ide-hidden-panel))))

(defun opencode-ide--hidden-panel-set (scope sessions)
  "Remember SESSIONS as SCOPE's hidden window set in this frame's tab.
A nil SESSIONS drops the entry, so consumed or stale sets don't keep
dead session structs alive in the frame parameter.  Entries belonging
to tabs that no longer exist are pruned on the way."
  (let* ((key (cons (opencode-ide--current-tab-key) scope))
         (live-tabs (and (fboundp 'tab-bar-tabs)
                         (mapcar (lambda (tab) (alist-get 'name (cdr tab)))
                                 (tab-bar-tabs))))
         (rest (cl-remove-if (lambda (entry)
                               (or (equal (car entry) key)
                                   (and live-tabs
                                        (not (member (caar entry) live-tabs)))))
                             (frame-parameter nil 'opencode-ide-hidden-panel))))
    (set-frame-parameter nil 'opencode-ide-hidden-panel
                         (if sessions
                             (cons (cons key sessions) rest)
                           rest))))

;;;###autoload
(defun opencode-ide-toggle (&optional pick)
  "Toggle the current project's OpenCode windows as a panel.
When any of the project's instances is visible, hide them all and
remember the set; otherwise restore the remembered set, falling back
to the most recently used instance.  With prefix argument PICK,
choose a single instance and toggle only its window.
Tab-bar tabs keep independent window layouts, so hiding and restoring
apply to the current tab only."
  (interactive "P")
  (let* ((project-dir (opencode-ide--get-working-directory))
         (sessions (opencode-ide-mcp--sessions-for-project project-dir)))
    (unless sessions
      (user-error "No OpenCode session for this project"))
    (if pick
        (when-let* ((session (opencode-ide--read-project-session
                              "Toggle OpenCode instance: " project-dir)))
          (opencode-ide--toggle-existing-window session))
      (let ((visible (opencode-ide--visible-project-sessions project-dir)))
        (if visible
            (progn
              (opencode-ide--hidden-panel-set project-dir visible)
              (dolist (session visible)
                (opencode-ide--toggle-existing-window session))
              ;; Stay silent for a single window, matching the
              ;; single-instance behavior before panels existed
              (when (cdr visible)
                (message "Hid %d OpenCode windows" (length visible))))
          ;; Restore the remembered set (skipping stopped instances),
          ;; else show the most recently used instance
          (let ((restore (or (cl-remove-if-not (lambda (s) (memq s sessions))
                                               (opencode-ide--hidden-panel-get project-dir))
                             (list (opencode-ide-mcp--mru-session project-dir)))))
            (opencode-ide--hidden-panel-set project-dir nil)
            (dolist (session restore)
              (opencode-ide--toggle-existing-window session))))))))

;;;###autoload
(defun opencode-ide-show-all (&optional all-projects)
  "Show every OpenCode instance of the current project.
Each hidden instance's window opens in its own side-window slot;
already visible ones are left in place.  Unlike `opencode-ide-toggle',
this ignores the remembered panel set, so it also recovers instances
whose windows were deleted manually.  With prefix argument
ALL-PROJECTS, show the instances of all projects."
  (interactive "P")
  (let ((sessions (if all-projects
                      (opencode-ide-mcp--active-sessions)
                    (opencode-ide-mcp--sessions-for-project
                     (opencode-ide--get-working-directory))))
        (shown 0))
    (unless sessions
      (user-error "No OpenCode session%s"
                  (if all-projects "s" " for this project")))
    (dolist (session sessions)
      (let ((buffer (opencode-ide-mcp-session-buffer session)))
        (when (and buffer
                   (buffer-live-p buffer)
                   (not (opencode-ide--session-visible-p session)))
          (opencode-ide--display-buffer-in-side-window buffer)
          (cl-incf shown))))
    (message (if (zerop shown)
                 "All OpenCode instances already visible"
               (format "Showing %d OpenCode instance%s"
                       shown (if (> shown 1) "s" ""))))))

(define-obsolete-function-alias 'opencode-ide-toggle-window
  #'opencode-ide-toggle "0.3.0")

;;;###autoload
(defun opencode-ide-toggle-recent ()
  "Toggle visibility of all OpenCode windows in the current tab.
If any OpenCode window is visible, hide all of them and remember the
set.  If none is visible, restore the remembered set, falling back to
the most recently accessed instance.  Tab-bar tabs keep independent
window layouts, so each tab hides and restores its own set."
  (interactive)
  (let ((visible (cl-remove-if-not #'opencode-ide--session-visible-p
                                   (opencode-ide-mcp--active-sessions))))
    (cond
     ;; Close all visible windows, remembering the set
     (visible
      (opencode-ide--hidden-panel-set :all visible)
      (dolist (session visible)
        (opencode-ide--toggle-existing-window session))
      (message "Closed all OpenCode windows%s"
               (if (and (fboundp 'tab-bar-tabs)
                        (cdr (tab-bar-tabs)))
                   " in this tab" "")))

     ;; Restore the remembered set (skipping stopped instances)
     ((cl-remove-if #'opencode-ide-mcp-session-cleanup-done
                    (opencode-ide--hidden-panel-get :all))
      (let ((restore (cl-remove-if #'opencode-ide-mcp-session-cleanup-done
                                   (opencode-ide--hidden-panel-get :all))))
        (opencode-ide--hidden-panel-set :all nil)
        (dolist (session restore)
          (opencode-ide--display-buffer-in-side-window
           (opencode-ide-mcp-session-buffer session)))
        (message "Restored %d OpenCode window%s"
                 (length restore) (if (cdr restore) "s" ""))))

     ;; No remembered set, show the most recent one
     ((and opencode-ide--last-accessed-buffer
           (buffer-live-p opencode-ide--last-accessed-buffer))
      (opencode-ide--display-buffer-in-side-window opencode-ide--last-accessed-buffer)
      (message "Opened most recent OpenCode session"))

     ;; No recent session available
     (t
      (user-error "No recent OpenCode session to toggle")))))

(require 'opencode-ide-v2)
(defun opencode-ide-session-bind (session &optional mode native-id)
  "Bind SESSION to MODE (new, continue, resume), or explicit NATIVE-ID."
  (let* ((directory (directory-file-name (opencode-ide-mcp-session-project-dir session)))
         (path (concat "/api/session?order=desc&parentID=null&directory=" (url-hexify-string directory)
                       (when (eq mode 'continue) "&limit=1")))
         (history (when (memq mode '(continue resume))
                    (let (items next)
                      (while path
                        (let ((page (opencode-ide-v2--request session "GET" path)))
                          (setq items (append items (alist-get 'data page))
                                next (alist-get 'next (alist-get 'cursor page))
                                path (when (and next (not (eq mode 'continue))) (concat "/api/session?order=desc&parentID=null&directory="
                                                        (url-hexify-string directory) "&cursor=" (url-hexify-string next))))))
                      items)))
         (chosen (or native-id
                     (pcase mode
                       ('continue
                        (or (alist-get 'id (car history))
                            (user-error "No saved OpenCode conversations in this project; use Start new")))
                       ('resume
                        (unless history (user-error "No OpenCode conversations in this project"))
                        (let* ((choices (mapcar (lambda (item) (cons (format "%s [%s]" (alist-get 'title item) (alist-get 'id item)) (alist-get 'id item))) history))
                               (answer (completing-read "Resume OpenCode conversation: " choices nil t)))
                          (cdr (assoc answer choices))))))))
    (setf (opencode-ide-mcp-session-v2-id session)
          (or chosen (alist-get 'id (alist-get 'data (opencode-ide-v2--request
                                                    session "POST" "/api/session"
                                                    (opencode-ide-client-create-body directory))))))
    (opencode-ide-mcp-session-v2-id session)))


(require 'opencode-ide-session)
(require 'opencode-ide-native)
(require 'opencode-ide-files)
(require 'opencode-ide-sidebar)
(opencode-ide-persistent-sidebar-mode 1)

(defun opencode-ide--start-session (&optional continue resume)
  "Start the chosen frontend using the common managed backend."
  (catch 'opencode-ide-reused-instance
    (if (eq opencode-ide-frontend 'native)
        (opencode-ide-native-start continue resume)
      (opencode-ide--start-tui-session continue resume))))

(defun opencode-ide--cleanup-session (session &optional buffer-dying)
  "Release SESSION according to its frontend ownership."
  (if (buffer-live-p (and session (opencode-ide-mcp-session-native-buffer session)))
      (opencode-ide-native-stop session buffer-dying)
    (opencode-ide--cleanup-tui-session session buffer-dying)))

(opencode-ide-context-mode 1)
(provide 'opencode-ide)
;;; opencode-ide.el ends here
