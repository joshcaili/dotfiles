;;; opencode-ide-mcp.el --- MCP server for OpenCode IDE  -*- lexical-binding: t; -*-

;; Copyright (C) 2025

;; Author: Yoav Orot
;; Keywords: ai, opencode, mcp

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
;; Session state and editor tracking shared by the OpenCode HTTP adapter.
;;; Code:
(require 'json)
(require 'cl-lib)
(require 'project)
(require 'url-parse)
(require 'opencode-ide-debug)
(require 'opencode-ide-mcp-handlers)
(require 'opencode-ide-mcp-server)
(declare-function opencode-ide-mcp--send-notification "opencode-ide-v2" (method params session))

;; External declarations
(declare-function opencode-ide-mcp--build-tool-list "opencode-ide-mcp-handlers" ())
(declare-function opencode-ide-mcp--build-tool-schemas "opencode-ide-mcp-handlers" ())
(declare-function opencode-ide-mcp--build-tool-descriptions "opencode-ide-mcp-handlers" ())

;;; Constants

(defconst opencode-ide-mcp-version "2024-11-05"
  "MCP protocol version.")

(defconst opencode-ide-mcp-selection-delay 0.05
  "Delay in seconds before sending selection changes to avoid flooding.")

(defconst opencode-ide-mcp--empty-selection
  '((selection . ((start . ((line . 0) (character . 0)))
                  (end . ((line . 0) (character . 0))))))
  "`selection_changed' payload that clears the editor context of a CLI.
The CLI applies a notification only when `selection' has both ends, and
one without `filePath' or `text' makes it forget the current file: the
prompt loses its \"In <file>\" label and the next prompt carries no
opened-file or selection reminder.")

;;; Customization

(defcustom opencode-ide-share-opened-file t
  "Non-nil reports the file you are in to OpenCode even without a region.
The CLI then shows an \"In <file>\" label in its prompt and attaches an
opened-file reminder to the next prompt.  When nil, only active regions
are reported: a region is shared while it is active and dropped when it
is deactivated, and the file itself is never mentioned."
  :type 'boolean
  :group 'opencode-ide)

;;; Variables

;; Only keep the global sessions table
(defvar opencode-ide-mcp--sessions (make-hash-table :test 'equal)
  "Hash table mapping session IDs to MCP sessions.
A project directory may own any number of sessions; use
`opencode-ide-mcp--sessions-for-project' to enumerate them.")

(defvar opencode-ide-mcp--selection-timers (make-hash-table :test 'equal)
  "Hash table mapping project directories to selection debounce timers.
One timer per project; when it fires the selection is fanned out to
every session of that project.")

(defvar-local opencode-ide--session nil
  "The MCP session owned by this terminal buffer.
Set in OpenCode terminal buffers only; this backpointer is the
authoritative way to recognize a OpenCode buffer and identify its
instance.")

;; Buffer-local cache variables for performance optimization
(defvar-local opencode-ide-mcp--buffer-project-cache nil
  "Cached project directory for the current buffer.
This avoids repeated project lookups on every cursor movement.")

(defvar-local opencode-ide-mcp--buffer-cache-valid nil
  "Whether the buffer-local cache is valid.
Set to nil when cache needs to be invalidated.")

;;; Error Definition

(define-error 'mcp-error "MCP Error" 'error)

;;; Session Management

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
  cli-pid)         ; PID of the connected CLI process

(defun opencode-ide-mcp--get-buffer-project ()
  "Get the project directory for the current buffer.
Returns the expanded project root path if a project is found,
otherwise returns nil.
Uses buffer-local cache to avoid repeated project lookups."
  ;; Check if we have a valid cache
  (if opencode-ide-mcp--buffer-cache-valid
      ;; Cache is valid, return cached value (even if nil)
      opencode-ide-mcp--buffer-project-cache
    ;; Cache is invalid or doesn't exist, recalculate
    (let ((project-dir
           (expand-file-name
            (if-let* ((project (project-current)))
                (project-root project)
              (let ((location (or (buffer-file-name) default-directory)) nearest)
                (maphash
                 (lambda (_id session)
                   (let ((root (opencode-ide-mcp-session-project-dir session)))
                     (when (and (file-in-directory-p location root)
                                (or (null nearest) (> (length root) (length nearest))))
                       (setq nearest root))))
                 opencode-ide-mcp--sessions)
                (or nearest default-directory))))))
      ;; Update cache
      (setq opencode-ide-mcp--buffer-project-cache project-dir
            opencode-ide-mcp--buffer-cache-valid t)
      project-dir)))

(defun opencode-ide-mcp--get-session-by-id (session-id)
  "Get the MCP session with SESSION-ID, or nil."
  (when session-id
    (gethash session-id opencode-ide-mcp--sessions)))

(defun opencode-ide-mcp--sessions-for-project (project-dir)
  "Return the list of MCP sessions whose project is PROJECT-DIR.
Sessions are returned in no particular order."
  (when project-dir
    (let ((expanded (file-name-as-directory (expand-file-name project-dir)))
          (sessions '()))
      (maphash (lambda (_id session)
                 (when (string= (file-name-as-directory (expand-file-name
                                 (opencode-ide-mcp-session-project-dir session)))
                                expanded)
                   (push session sessions)))
               opencode-ide-mcp--sessions)
      sessions)))

(defun opencode-ide-mcp--mru-session (project-dir)
  "Return the most recently used session of PROJECT-DIR, or nil."
  (let ((best nil))
    (dolist (session (opencode-ide-mcp--sessions-for-project project-dir))
      (when (or (null best)
                (> (or (opencode-ide-mcp-session-last-used session) 0)
                   (or (opencode-ide-mcp-session-last-used best) 0)))
        (setq best session)))
    best))

(defun opencode-ide-mcp--get-current-session ()
  "Get the MCP session the current buffer belongs to.
Resolution order: the terminal buffer's own session backpointer, the
sole session of the buffer's project, or the project's most recently
used session."
  (or opencode-ide--session
      (when-let* ((project-dir (opencode-ide-mcp--get-buffer-project)))
        (let ((sessions (opencode-ide-mcp--sessions-for-project project-dir)))
          (if (cdr sessions)
              (opencode-ide-mcp--mru-session project-dir)
            (car sessions))))))

(defun opencode-ide-mcp--active-sessions ()
  "Return a list of all active MCP sessions."
  (let ((sessions '()))
    (maphash (lambda (_id session)
               (push session sessions))
             opencode-ide-mcp--sessions)
    sessions))

(defun opencode-ide-mcp--invalidate-buffer-cache ()
  "Invalidate the buffer-local project cache.
This should be called when the buffer's context might have changed."
  (setq opencode-ide-mcp--buffer-project-cache nil
        opencode-ide-mcp--buffer-cache-valid nil))

(defun opencode-ide-mcp--setup-buffer-cache-hooks ()
  "Set up hooks to invalidate cache when buffer context changes."
  ;; Invalidate cache when file is saved to a new location
  (add-hook 'after-save-hook #'opencode-ide-mcp--invalidate-buffer-cache nil t)
  ;; Invalidate cache when buffer's file association changes
  (add-hook 'after-change-major-mode-hook #'opencode-ide-mcp--invalidate-buffer-cache nil t))

;;; Selection and Buffer Tracking

(defun opencode-ide-mcp--track-selection ()
  "Track selection changes and notify OpenCode for the current buffer's project."
  ;; Early exit for non-file buffers
  (when (buffer-file-name)
    (when-let* ((project-dir (opencode-ide-mcp--get-buffer-project)))
      ;; Only proceed if the project has sessions
      (when (opencode-ide-mcp--sessions-for-project project-dir)
        ;; One debounce timer per project; when it fires the selection is
        ;; fanned out to every session of the project.
        (when-let* ((timer (gethash project-dir opencode-ide-mcp--selection-timers)))
          (cancel-timer timer))
        (let ((current-buffer (current-buffer)))
          (puthash project-dir
                   (run-with-timer opencode-ide-mcp-selection-delay nil
                                   (lambda ()
                                     ;; Make sure we're in the right buffer context when timer fires
                                     (when (buffer-live-p current-buffer)
                                       (with-current-buffer current-buffer
                                         (opencode-ide-mcp--send-selection-for-project project-dir)))))
                   opencode-ide-mcp--selection-timers))))))

(defun opencode-ide-mcp--get-current-selection ()
  "Build the current selection payload for the selection_changed notification.
Returns an alist with `text', `filePath', and `selection' keys matching
the CLI's SelectionChangedSchema."
  (let ((file-path (or (buffer-file-name) "")))
    (if (use-region-p)
        (let* ((start (region-beginning))
               (end (region-end))
               (text (buffer-substring-no-properties start end))
               (start-line (line-number-at-pos start))
               (end-line (line-number-at-pos end))
               (start-col (save-excursion
                            (goto-char start)
                            (1+ (current-column))))
               (end-col (save-excursion
                          (goto-char end)
                          (1+ (current-column)))))
          `((text . ,text)
            (filePath . ,file-path)
            (selection . ((start . ((line . ,start-line)
                                    (character . ,start-col)))
                          (end . ((line . ,end-line)
                                  (character . ,end-col)))))))
      ;; No selection - return cursor position
      (let* ((cursor-line (line-number-at-pos))
             (cursor-col (1+ (current-column))))
        `((text . "")
          (filePath . ,file-path)
          (selection . ((start . ((line . ,cursor-line)
                                  (character . ,cursor-col)))
                        (end . ((line . ,cursor-line)
                                (character . ,cursor-col))))))))))

(defun opencode-ide-mcp--send-selection-for-project (project-dir)
  "Send current selection to every OpenCode instance of PROJECT-DIR.
The payload is computed once; dedupe state stays per session so a
freshly connected instance still receives state its siblings already
deduplicated."
  (remhash project-dir opencode-ide-mcp--selection-timers)
  (let* ((sessions (opencode-ide-mcp--sessions-for-project project-dir))
         (file-path (buffer-file-name))
         (file-in-project (and file-path
                               (string-prefix-p (file-name-as-directory (expand-file-name project-dir))
                                                (expand-file-name file-path))))
         ;; Without `opencode-ide-share-opened-file' a bare cursor
         ;; position is nothing to report
         (reportable (and file-in-project
                          (or opencode-ide-share-opened-file (use-region-p))))
         ;; The file path is part of the dedupe state: switching to another
         ;; file at identical coordinates is still a context change
         (current-state (when reportable
                          (let ((cursor-pos (point)))
                            (if (use-region-p)
                                (list file-path cursor-pos (region-beginning) (region-end))
                              (list file-path cursor-pos cursor-pos cursor-pos)))))
         (selection (when reportable
                      (opencode-ide-mcp--get-current-selection))))
    (dolist (session sessions)
      (cond
       ;; Something to report - send to each client whose state changed,
       ;; except cursor movement inside the file the user dismissed
       ((and reportable
             (opencode-ide-mcp-session-client session))
        (cond
         ((and (equal file-path (opencode-ide-mcp-session-dismissed-file session))
               (not (use-region-p))))
         ((equal current-state
                 (opencode-ide-mcp-session-last-selection session)))
         (t
          ;; A region, or another file, ends the dismissal
          (setf (opencode-ide-mcp-session-dismissed-file session) nil
                (opencode-ide-mcp-session-last-selection session) current-state)
          (opencode-ide-mcp--send-notification "selection_changed" selection session))))
       ;; A bare cursor position under region-only reporting - the
       ;; instance forgets the region it showed
       ((and file-in-project (not reportable))
        (opencode-ide-mcp--clear-selection session))
       ;; File outside project or non-file buffer - reset selection state;
       ;; leaving the dismissed file ends its dismissal as well
       ((not file-in-project)
        (setf (opencode-ide-mcp-session-last-selection session) nil
              (opencode-ide-mcp-session-dismissed-file session) nil))))))

(defun opencode-ide-mcp--clear-selection (session)
  "Make SESSION's instance forget the file or region it was last told about.
A nil `last-selection' already means the instance shows nothing (a fresh
connection starts empty), so only an instance that was told about a
file receives `opencode-ide-mcp--empty-selection'."
  (when (opencode-ide-mcp-session-last-selection session)
    (setf (opencode-ide-mcp-session-last-selection session) nil)
    (opencode-ide-mcp--send-notification "selection_changed"
                                            opencode-ide-mcp--empty-selection
                                            session)))

(defun opencode-ide-mcp--track-active-buffer ()
  "Track active buffer changes for every instance of the current project."
  (let ((current-buffer (current-buffer))
        (file-path (buffer-file-name)))
    ;; Early exit for non-file buffers
    (when file-path
      (when-let* ((project-dir (opencode-ide-mcp--get-buffer-project)))
        (when (string-prefix-p (file-name-as-directory (expand-file-name project-dir))
                               (expand-file-name file-path))
          (dolist (session (opencode-ide-mcp--sessions-for-project project-dir))
            (when (and (opencode-ide-mcp-session-client session)
                       (not (eq current-buffer
                                (opencode-ide-mcp-session-last-buffer session))))
              (setf (opencode-ide-mcp-session-last-buffer session) current-buffer)
              ;; Update MCP tools server's last active buffer
              (opencode-ide-mcp-server-update-last-active-buffer
               (opencode-ide-mcp-session-session-id session)
               current-buffer))))))))

(defun opencode-ide-mcp-clear-selection (session)
  "Drop the file or selection shown by SESSION's OpenCode instance.
Sends `opencode-ide-mcp--empty-selection' whenever a client is
connected, so a stale label cannot survive a lost notification.  The
file that was showing becomes SESSION's dismissed file: cursor movement
inside it is no longer reported until a region is selected or another
file is visited."
  (setf (opencode-ide-mcp-session-dismissed-file session)
        (car (opencode-ide-mcp-session-last-selection session))
        (opencode-ide-mcp-session-last-selection session) nil)
  (opencode-ide-mcp--send-notification "selection_changed"
                                          opencode-ide-mcp--empty-selection
                                          session))


(provide 'opencode-ide-mcp)
