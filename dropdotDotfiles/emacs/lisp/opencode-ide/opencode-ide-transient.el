;;; opencode-ide-transient.el --- Transient menus for OpenCode IDE  -*- lexical-binding: t; -*-

;; Copyright (C) 2025

;; Author: Yoav Orot
;; Keywords: ai, opencode, transient, menu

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

;; This file provides transient menus for OpenCode IDE, offering
;; a convenient interface for all OpenCode operations.

;;; Code:

(require 'transient)
(require 'cl-lib)
(require 'opencode-ide-debug)

;; Declare functions from other files to avoid circular dependencies
(declare-function opencode-ide "opencode-ide" ())
(declare-function opencode-ide-resume "opencode-ide" ())
(declare-function opencode-ide-continue "opencode-ide" ())
(declare-function opencode-ide-stop "opencode-ide" ())
(declare-function opencode-ide-stop-all "opencode-ide" (&optional all-projects))
(declare-function opencode-ide-rename-session "opencode-ide" ())
(declare-function opencode-ide-list-sessions "opencode-ide" ())
(declare-function opencode-ide-status "opencode-ide-browser" ())
(declare-function opencode-ide-session-buffer-list "opencode-ide-browser" ())
(declare-function opencode-ide-history "opencode-ide-browser" ())
(declare-function opencode-ide-switch-to-buffer "opencode-ide" ())
(declare-function opencode-ide-insert-at-mentioned "opencode-ide" ())
(declare-function opencode-ide-clear-selection "opencode-ide" ())
(declare-function opencode-ide-send-prompt "opencode-ide" (&optional prompt session))
(declare-function opencode-ide-send-escape "opencode-ide" ())
(declare-function opencode-ide-insert-newline "opencode-ide" ())
(declare-function opencode-ide-toggle "opencode-ide" (&optional pick))
(declare-function opencode-ide-show-all "opencode-ide" (&optional all-projects))
(declare-function opencode-ide-check-status "opencode-ide" ())
(declare-function opencode-ide--ensure-cli "opencode-ide" ())
(declare-function opencode-ide--session-display-name "opencode-ide" (session))
(declare-function opencode-ide--session-visible-p "opencode-ide" (session))
(declare-function opencode-ide-mcp--active-sessions "opencode-ide-mcp" ())
(declare-function opencode-ide-mcp--sessions-for-project "opencode-ide-mcp" (project-dir))
(declare-function opencode-ide-mcp-session-project-dir "opencode-ide-mcp" (session))
(declare-function opencode-ide-mcp-session-port "opencode-ide-mcp" (session))
(declare-function opencode-ide-mcp-session-client "opencode-ide-mcp" (session))
(declare-function opencode-ide-mcp-session-buffer "opencode-ide-mcp" (session))
(declare-function opencode-ide-mcp-session-cli-pid "opencode-ide-mcp" (session))
(declare-function opencode-ide-mcp-session-last-buffer "opencode-ide-mcp" (session))
(declare-function opencode-ide--get-working-directory "opencode-ide" ())

;; Declare variables
(defvar opencode-ide-cli-path)
(defvar opencode-ide-debug)
(defvar opencode-ide-window-side)
(defvar opencode-ide-window-width)
(defvar opencode-ide-window-height)
(defvar opencode-ide-focus-on-open)
(defvar opencode-ide-focus-opencode-after-ediff)
(defvar opencode-ide-show-opencode-window-in-ediff)
(defvar opencode-ide-use-ide-diff)
(defvar opencode-ide-switch-tab-on-ediff)
(defvar opencode-ide-use-side-window)
(defvar opencode-ide-cli-debug)
(defvar opencode-ide-cli-extra-flags)
(defvar opencode-ide-system-prompt)
(defvar opencode-ide-share-opened-file)

;;; Helper Functions

(defun opencode-ide--project-session-count ()
  "Return the number of instances in the current project."
  (length (opencode-ide-mcp--sessions-for-project
           (opencode-ide--get-working-directory))))

(defun opencode-ide--start-description ()
  "Dynamic description for the start command."
  (let ((count (opencode-ide--project-session-count)))
    (if (> count 0)
        (format "Start new OpenCode instance (%d running)" count)
      "Start new OpenCode instance")))

(defun opencode-ide--session-status ()
  "Return a string describing the current project's instances."
  (let* ((project-dir (opencode-ide--get-working-directory))
         (sessions (opencode-ide-mcp--sessions-for-project project-dir))
         (all-count (length (opencode-ide-mcp--active-sessions))))
    (cond
     (sessions
      (let* ((project-name (file-name-nondirectory (directory-file-name project-dir)))
             (connected (cl-count-if #'opencode-ide-mcp-session-client sessions))
             (header (propertize (format "%s — %d instance%s (%d connected)"
                                         project-name
                                         (length sessions)
                                         (if (cdr sessions) "s" "")
                                         connected)
                                 'face 'success))
             (shown (cl-subseq sessions 0 (min 4 (length sessions))))
             (lines (mapcar
                     (lambda (session)
                       (let ((line (format "  %-20s port %-6s %s%s"
                                           (opencode-ide--session-display-name session)
                                           (or (opencode-ide-mcp-session-port session) "?")
                                           (if (opencode-ide-mcp-session-client session)
                                               "connected" "disconnected")
                                           (if (opencode-ide--session-visible-p session)
                                               "  visible" ""))))
                         (if (opencode-ide-mcp-session-client session)
                             line
                           (propertize line 'face 'transient-inactive-value))))
                     shown)))
        (when (> (length sessions) (length shown))
          (setq lines (append lines
                              (list (propertize
                                     (format "  …and %d more" (- (length sessions) (length shown)))
                                     'face 'transient-inactive-value)))))
        (mapconcat #'identity (cons header lines) "\n")))
     ((> all-count 0)
      (propertize (format "No session in this project (%d running elsewhere)" all-count)
                  'face 'transient-inactive-value))
     (t
      (propertize "No active sessions" 'face 'transient-inactive-value)))))

(defun opencode-ide-show-version-info ()
  "Show detailed version information for OpenCode CLI."
  (interactive)
  (if (opencode-ide--ensure-cli)
      (let ((version-output
             (with-temp-buffer
               (call-process opencode-ide-cli-path nil t nil "--version")
               (buffer-string))))
        (with-output-to-temp-buffer "*OpenCode Version*"
          (princ "OpenCode CLI Version Information\n")
          (princ "===================================\n\n")
          (princ version-output)
          (princ "\n\nExecutable path: ")
          (princ (executable-find opencode-ide-cli-path))))
    (user-error "OpenCode CLI not available")))

(defun opencode-ide-show-mcp-sessions ()
  "Show information about active MCP sessions, one block per instance."
  (interactive)
  (let ((sessions (opencode-ide-mcp--active-sessions)))
    (if sessions
        (with-output-to-temp-buffer "*OpenCode MCP Sessions*"
          (princ "Active MCP Sessions\n")
          (princ "==================\n\n")
          (dolist (session sessions)
            (princ (format "Instance: %s\n" (opencode-ide--session-display-name session)))
            (princ (format "  Project: %s\n" (opencode-ide-mcp-session-project-dir session)))
            (princ (format "  Buffer: %s\n"
                           (let ((buffer (opencode-ide-mcp-session-buffer session)))
                             (if (and buffer (buffer-live-p buffer))
                                 (buffer-name buffer)
                               "None"))))
            (princ (format "  Port: %d\n" (opencode-ide-mcp-session-port session)))
            (princ (format "  Connected: %s\n"
                           (if (opencode-ide-mcp-session-client session)
                               (if-let* ((pid (opencode-ide-mcp-session-cli-pid session)))
                                   (format "Yes (CLI PID %s)" pid)
                                 "Yes")
                             "No")))
            (princ (format "  Last file: %s\n"
                           (if (opencode-ide-mcp-session-last-buffer session)
                               (buffer-name (opencode-ide-mcp-session-last-buffer session))
                             "None")))
            (princ "\n")))
      (opencode-ide-log "No active MCP sessions"))))

(defun opencode-ide-show-active-ports ()
  "Show active ports used by MCP servers, one row per instance."
  (interactive)
  (let ((sessions (opencode-ide-mcp--active-sessions)))
    (if sessions
        (with-output-to-temp-buffer "*OpenCode Active Ports*"
          (princ "Active MCP Server Ports\n")
          (princ "======================\n\n")
          (dolist (session sessions)
            (princ (format "Port %d: %-20s %s (%s)\n"
                           (opencode-ide-mcp-session-port session)
                           (opencode-ide--session-display-name session)
                           (abbreviate-file-name (opencode-ide-mcp-session-project-dir session))
                           (if (opencode-ide-mcp-session-client session)
                               "connected" "disconnected")))))
      (opencode-ide-log "No active MCP servers"))))

(defun opencode-ide-toggle-debug-mode ()
  "Toggle OpenCode debug mode."
  (interactive)
  (setq opencode-ide-debug (not opencode-ide-debug))
  (opencode-ide-log "Debug mode %s" (if opencode-ide-debug "enabled" "disabled")))

;;; Transient Infix Classes

(transient-define-suffix opencode-ide--set-window-side (side)
  "Set window side."
  :description "Set window side"
  (interactive (list (intern (completing-read "Window side: "
                                              '("left" "right" "top" "bottom")
                                              nil t nil nil
                                              (symbol-name opencode-ide-window-side)))))
  (setq opencode-ide-window-side side)
  (opencode-ide-log "Window side set to %s" side))

(transient-define-suffix opencode-ide--set-window-width (width)
  "Set window width."
  :description "Set window width"
  (interactive (list (read-number "Window width: " opencode-ide-window-width)))
  (setq opencode-ide-window-width width)
  (opencode-ide-log "Window width set to %d" width))

(transient-define-suffix opencode-ide--set-window-height (height)
  "Set window height."
  :description "Set window height"
  (interactive (list (read-number "Window height: " opencode-ide-window-height)))
  (setq opencode-ide-window-height height)
  (opencode-ide-log "Window height set to %d" height))

(transient-define-suffix opencode-ide--set-cli-path (path)
  "Set CLI path."
  :description "Set CLI path"
  (interactive (list (read-file-name "OpenCode CLI path: " nil opencode-ide-cli-path t)))
  (setq opencode-ide-cli-path path)
  (opencode-ide-log "CLI path set to %s" path))

(transient-define-suffix opencode-ide--set-cli-extra-flags (flags)
  "Set additional CLI flags."
  :description "Set additional CLI flags"
  (interactive (list (read-string "Additional CLI flags: " opencode-ide-cli-extra-flags)))
  (setq opencode-ide-cli-extra-flags flags)
  (opencode-ide-log "CLI extra flags set to %s" flags))

(transient-define-suffix opencode-ide--set-system-prompt (prompt)
  "Set the system prompt to append."
  :description "Set system prompt"
  (interactive (list (if opencode-ide-system-prompt
                         (read-string "System prompt (leave empty to disable): "
                                      opencode-ide-system-prompt)
                       (read-string "System prompt: "))))
  (setq opencode-ide-system-prompt (if (string-empty-p prompt) nil prompt))
  (opencode-ide-log "System prompt %s"
                       (if opencode-ide-system-prompt
                           (format "set to: %s" opencode-ide-system-prompt)
                         "disabled")))

;;; Transient Suffix Functions

(transient-define-suffix opencode-ide--toggle-focus-on-open ()
  "Toggle focus on open setting."
  (interactive)
  (setq opencode-ide-focus-on-open (not opencode-ide-focus-on-open))
  (opencode-ide-log "Focus on open %s" (if opencode-ide-focus-on-open "enabled" "disabled")))

(transient-define-suffix opencode-ide--toggle-focus-after-ediff ()
  "Toggle focus after ediff setting."
  (interactive)
  (setq opencode-ide-focus-opencode-after-ediff (not opencode-ide-focus-opencode-after-ediff))
  (opencode-ide-log "Focus after ediff %s" (if opencode-ide-focus-opencode-after-ediff "enabled" "disabled")))

(transient-define-suffix opencode-ide--toggle-show-opencode-in-ediff ()
  "Toggle showing OpenCode window during ediff."
  (interactive)
  (setq opencode-ide-show-opencode-window-in-ediff (not opencode-ide-show-opencode-window-in-ediff))
  (opencode-ide-log "Show OpenCode window in ediff %s" (if opencode-ide-show-opencode-window-in-ediff "enabled" "disabled")))

(transient-define-suffix opencode-ide--toggle-use-side-window ()
  "Toggle use side window setting."
  (interactive)
  (setq opencode-ide-use-side-window (not opencode-ide-use-side-window))
  (opencode-ide-log "Use side window %s" (if opencode-ide-use-side-window "enabled" "disabled")))

(transient-define-suffix opencode-ide--toggle-use-ide-diff ()
  "Toggle IDE diff viewer setting."
  (interactive)
  (setq opencode-ide-use-ide-diff (not opencode-ide-use-ide-diff))
  (opencode-ide-log "IDE diff viewer %s" (if opencode-ide-use-ide-diff "enabled" "disabled")))

(transient-define-suffix opencode-ide--toggle-switch-tab-on-ediff ()
  "Toggle tab switching on ediff setting."
  (interactive)
  (setq opencode-ide-switch-tab-on-ediff (not opencode-ide-switch-tab-on-ediff))
  (opencode-ide-log "Switch tab on ediff %s" (if opencode-ide-switch-tab-on-ediff "enabled" "disabled")))

(transient-define-suffix opencode-ide--toggle-share-opened-file ()
  "Toggle reporting the open file to OpenCode without a region."
  (interactive)
  (setq opencode-ide-share-opened-file (not opencode-ide-share-opened-file))
  (opencode-ide-log "Sharing the open file %s"
                       (if opencode-ide-share-opened-file "enabled" "disabled")))

(transient-define-suffix opencode-ide--toggle-cli-debug ()
  "Toggle CLI debug mode."
  (interactive)
  (setq opencode-ide-cli-debug (not opencode-ide-cli-debug))
  (opencode-ide-log "CLI debug mode %s" (if opencode-ide-cli-debug "enabled" "disabled")))

(defun opencode-ide--save-config ()
  "Save current configuration to custom file."
  (interactive)
  (customize-save-variable 'opencode-ide-window-side opencode-ide-window-side)
  (customize-save-variable 'opencode-ide-window-width opencode-ide-window-width)
  (customize-save-variable 'opencode-ide-window-height opencode-ide-window-height)
  (customize-save-variable 'opencode-ide-focus-on-open opencode-ide-focus-on-open)
  (customize-save-variable 'opencode-ide-focus-opencode-after-ediff opencode-ide-focus-opencode-after-ediff)
  (customize-save-variable 'opencode-ide-show-opencode-window-in-ediff opencode-ide-show-opencode-window-in-ediff)
  (customize-save-variable 'opencode-ide-use-ide-diff opencode-ide-use-ide-diff)
  (customize-save-variable 'opencode-ide-switch-tab-on-ediff opencode-ide-switch-tab-on-ediff)
  (customize-save-variable 'opencode-ide-use-side-window opencode-ide-use-side-window)
  (customize-save-variable 'opencode-ide-cli-path opencode-ide-cli-path)
  (customize-save-variable 'opencode-ide-cli-extra-flags opencode-ide-cli-extra-flags)
  (customize-save-variable 'opencode-ide-system-prompt opencode-ide-system-prompt)
  (customize-save-variable 'opencode-ide-share-opened-file opencode-ide-share-opened-file)
  (opencode-ide-log "Configuration saved to custom file"))

;;; Transient Menus

;;;###autoload (autoload 'opencode-ide-menu "opencode-ide-transient" "OpenCode IDE main menu." t)
(transient-define-prefix opencode-ide-menu ()
  "OpenCode IDE main menu."
  [:description opencode-ide--session-status]
  ["OpenCode IDE"
   ["Session Management"
    ("s" opencode-ide :description opencode-ide--start-description)
    ("c" "Continue most recent" opencode-ide-continue)
    ("r" "Browse saved conversations" opencode-ide-history)
    ("m" "Manage sessions" opencode-ide-status)
    ("q" "Stop instance" opencode-ide-stop)
    ("Q" "Stop all instances" opencode-ide-stop-all)
    ("R" "Rename instance" opencode-ide-rename-session)
    ("l" "Live session buffers" opencode-ide-session-buffer-list)]
   ["Navigation"
    ("b" "Switch to OpenCode buffer" opencode-ide-switch-to-buffer)
    ("w" "Toggle project windows" opencode-ide-toggle)
    ("W" "Toggle all windows" opencode-ide-toggle-recent)
    ("a" "Show all instances" opencode-ide-show-all)]
   ["Interaction"
    ("i" "Insert selection" opencode-ide-insert-at-mentioned)
    ("x" "Clear editor context" opencode-ide-clear-selection)
    ("p" "Edit/send prompt" opencode-ide-send-prompt)
    ("e" "Dismiss/escape" opencode-ide-send-escape)
    ("n" "Insert newline" opencode-ide-insert-newline)]
   ["Submenus"
    ("C" "Configuration" opencode-ide-config-menu)
    ("d" "Debugging" opencode-ide-debug-menu)]]
  ["Native frontend"
   ("N" "Native buffer" opencode-ide-open-native)
   ("T" "TUI fallback" opencode-ide-open-tui)
   ("k" "Interrupt" opencode-ide-interrupt)
   ("D" "Session changes" opencode-ide-session-diff)
   ("F" "Changed files sidebar" opencode-ide-files)
   ("t" "Rename conversation" opencode-ide-rename-conversation)])

(transient-define-prefix opencode-ide-config-menu ()
  "OpenCode configuration menu."
  ["OpenCode Configuration"
   ["Window Settings"
    ("s" "Set window side" opencode-ide--set-window-side)
    ("w" "Set window width" opencode-ide--set-window-width)
    ("h" "Set window height" opencode-ide--set-window-height)
    ("f" "Toggle focus on open" opencode-ide--toggle-focus-on-open
     :description (lambda () (format "Focus on open (%s)"
                                     (if opencode-ide-focus-on-open "ON" "OFF"))))
    ("e" "Toggle focus after ediff" opencode-ide--toggle-focus-after-ediff
     :description (lambda () (format "Focus after ediff (%s)"
                                     (if opencode-ide-focus-opencode-after-ediff "ON" "OFF"))))
    ("E" "Toggle show OpenCode in ediff" opencode-ide--toggle-show-opencode-in-ediff
     :description (lambda () (format "Show OpenCode in ediff (%s)"
                                     (if opencode-ide-show-opencode-window-in-ediff "ON" "OFF"))))
    ("i" "Toggle IDE diff viewer" opencode-ide--toggle-use-ide-diff
     :description (lambda () (format "IDE diff viewer (%s)"
                                     (if opencode-ide-use-ide-diff "ON" "OFF"))))
    ("t" "Toggle tab switching on ediff" opencode-ide--toggle-switch-tab-on-ediff
     :description (lambda () (format "Tab switch on ediff (%s)"
                                     (if opencode-ide-switch-tab-on-ediff "ON" "OFF"))))
    ("u" "Toggle side window" opencode-ide--toggle-use-side-window
     :description (lambda () (format "Use side window (%s)"
                                     (if opencode-ide-use-side-window "ON" "OFF"))))]
   ["CLI Settings"
    ("p" "Set CLI path" opencode-ide--set-cli-path)
    ("x" "Set extra CLI flags" opencode-ide--set-cli-extra-flags)
    ("a" "Set system prompt" opencode-ide--set-system-prompt)]
   ["Editor Context"
    ("o" "Toggle sharing the open file" opencode-ide--toggle-share-opened-file
     :description (lambda () (format "Share open file without region (%s)"
                                     (if opencode-ide-share-opened-file "ON" "OFF"))))]]
  ["Save"
   ("S" "Save configuration" opencode-ide--save-config)])

(transient-define-prefix opencode-ide-debug-menu ()
  "OpenCode debug menu."
  ["OpenCode Debug"
   ["Status"
    ("S" "Check CLI status" opencode-ide-check-status)
    ("v" "Show version info" opencode-ide-show-version-info)]
   ["Debug Settings"
    ("d" "Toggle debug mode" opencode-ide-toggle-debug-mode
     :description (lambda () (format "Debug mode (%s)"
                                     (if opencode-ide-debug "ON" "OFF"))))
    ("D" "Toggle CLI debug mode" opencode-ide--toggle-cli-debug
     :description (lambda () (format "CLI debug mode (%s)"
                                     (if opencode-ide-cli-debug "ON" "OFF"))))]
   ["Debug Logs"
    ("l" "Show debug log" opencode-ide-show-debug)
    ("c" "Clear debug log" opencode-ide-clear-debug)]
   ["MCP Server"
    ("m" "Show MCP sessions" opencode-ide-show-mcp-sessions)
    ("p" "Show active ports" opencode-ide-show-active-ports)]])

(provide 'opencode-ide-transient)

;;; opencode-ide-transient.el ends here
