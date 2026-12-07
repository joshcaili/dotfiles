;;; opencode-ide-mcp-handlers.el --- MCP tool handlers for OpenCode IDE  -*- lexical-binding: t; -*-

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

;; This file contains the MCP tool handler implementations for OpenCode IDE.
;; These handlers implement the actual functionality that OpenCode can invoke
;; through the MCP protocol.

;;; Code:

(require 'cl-lib)
(require 'json)
(require 'ediff)
(require 'display-line-numbers)
(require 'opencode-ide-diagnostics)
(require 'opencode-ide-debug)
(require 'opencode-ide-review-display)
(require 'opencode-ide-review-actions)
(require 'opencode-ide-layout)

(declare-function opencode-ide-mcp-complete-deferred "opencode-ide-mcp" (session method result &optional unique-key))
(declare-function opencode-ide-mcp--get-current-session "opencode-ide-mcp" ())
(declare-function opencode-ide-mcp--get-buffer-project "opencode-ide-mcp" ())
(declare-function opencode-ide-mcp-session-active-diffs "opencode-ide-mcp" (session))
(declare-function opencode-ide-mcp-session-original-tab "opencode-ide-mcp" (session))
(declare-function opencode-ide-mcp-session-project-dir "opencode-ide-mcp" (session))
(declare-function opencode-ide-mcp-session-buffer "opencode-ide-mcp" (session))
(declare-function opencode-ide-mcp-session-instance-name "opencode-ide-mcp" (session))
(declare-function opencode-ide-mcp-session-port "opencode-ide-mcp" (session))
(declare-function opencode-ide-mcp--setup-buffer-cache-hooks "opencode-ide-mcp" ())
(declare-function opencode-ide--display-buffer-in-side-window "opencode-ide" (buffer))
(declare-function opencode-ide-files-close-review "opencode-ide-files" (instance))
(defvar ediff-control-buffer)
(defvar ediff-buffer-B)
(defvar ediff-window-setup-function)
(defvar ediff-split-window-function)
(defvar opencode-ide-show-opencode-window-in-ediff)
(defvar opencode-ide-focus-opencode-after-ediff)
(defvar opencode-ide-switch-tab-on-ediff)
(defvar opencode-ide-use-ide-diff)

;;; Tool Registry - Define variables first to ensure they're available

(defvar opencode-ide-mcp-tools nil
  "Alist of tool names to handler functions.")

(defvar opencode-ide-mcp-tool-schemas nil
  "Tool input schemas for MCP protocol.")

(defvar opencode-ide-mcp-tool-descriptions nil
  "Tool descriptions for MCP protocol.")

;;; Constants

(defconst opencode-ide-mcp-handlers-idle-timer-delay 0
  "Delay in seconds for idle timer when deferring responses.")

;;; Helper Functions

(defun opencode-ide-mcp--get-active-diffs (session)
  "Get the active diffs hash table for SESSION."
  (when session
    (opencode-ide-mcp-session-active-diffs session)))

(defun opencode-ide-mcp--create-diff-buffers (old-file-path new-file-contents tab-name)
  "Create buffers for diff comparison.
OLD-FILE-PATH is the path to the original file.
NEW-FILE-CONTENTS is the new content to diff against.
TAB-NAME is used for naming the new buffer.
Returns a cons cell (buffer-A . buffer-B)."
  (let ((file-exists (file-exists-p old-file-path))
        buffer-A buffer-B)
    ;; An immutable snapshot must not lock or mutate the user's source buffer.
    (setq buffer-A (generate-new-buffer (format " *OpenCode before: %s*"
                                                (file-name-nondirectory old-file-path))))
    (with-current-buffer buffer-A
      (when file-exists (insert-file-contents old-file-path))
      (opencode-ide-review-actions-set-mode old-file-path)
      (setq buffer-read-only t)
      (set-buffer-modified-p nil))

    ;; Create buffer B (new content)
    (setq buffer-B (generate-new-buffer (format "*%s*" tab-name)))
    (with-current-buffer buffer-B
      (insert new-file-contents)
      ;; Set the mode based on the file extension
      (let ((mode (assoc-default old-file-path auto-mode-alist 'string-match)))
        (when mode
          (condition-case err
              (funcall mode)
            (error
             ;; If mode activation fails (e.g., syntax errors), use fundamental-mode
             (opencode-ide-debug "Failed to activate %s for diff buffer: %s. Using fundamental-mode."
                                    mode (error-message-string err))
             (fundamental-mode))))))

    (cons buffer-A buffer-B)))

(defun opencode-ide-mcp--setup-diff-hooks (tab-name session saved-winconf)
  "Set up ediff hooks for TAB-NAME with SESSION and SAVED-WINCONF.
Returns a cons cell (before-setup-hook-fn . startup-hook-fn)."
  (let* ((captured-tab-name tab-name)
         (captured-session session)
         (captured-winconf saved-winconf)
         (before-setup-hook-fn nil)
         (startup-hook-fn nil))

    ;; Define the before-setup hook function
    (setq before-setup-hook-fn
          (lambda ()
            ;; Remove this hook after use
            (remove-hook 'ediff-before-setup-hook before-setup-hook-fn)))

    ;; Define the startup hook function with lexical closure
    (setq startup-hook-fn
          (lambda ()
            (opencode-ide-mcp--handle-ediff-startup
             captured-tab-name captured-session captured-winconf startup-hook-fn)))

    (cons before-setup-hook-fn startup-hook-fn)))

(defun opencode-ide-mcp--handle-ediff-startup (tab-name session saved-winconf startup-hook-fn)
  "Handle ediff startup for TAB-NAME with SESSION and SAVED-WINCONF.
STARTUP-HOOK-FN is the hook function to remove after use.
`ediff-startup-hook' is global, so when two instances enter ediff
concurrently the wrong closure can fire first.  Our own ediff is
recognized by its buffer-B identity (the control buffer's name cannot
carry a marker: `ediff-control-buffer-suffix' is derived by ediff from
the generated name, not consumed); a foreign ediff is left untouched
and the hook stays armed for ours."
  ;; Capture the control buffer and store it in diff-info
  (let* ((active-diffs (opencode-ide-mcp--get-active-diffs session))
         (diff-info (and active-diffs (gethash tab-name active-diffs)))
         (review-path (and diff-info (alist-get 'old-file-path diff-info)))
         ;; This variable is buffer-local.  Sidebar display and focus hooks
         ;; below can change the current buffer before attachment runs.
         (control ediff-control-buffer))
    (when (and (buffer-live-p control)
               diff-info
               (eq (buffer-local-value 'ediff-buffer-B control)
                   (alist-get 'buffer-B diff-info)))
      ;; File and generated proposal buffers can inherit different numbering
      ;; settings.  Configure both after their modes and Ediff are initialized.
      (dolist (key '(buffer-A buffer-B))
        (when-let* ((buffer (alist-get key diff-info)))
          (when (buffer-live-p buffer)
            (with-current-buffer buffer
              (setq-local display-line-numbers-type 'relative)
              (display-line-numbers-mode 1)))))
      ;; Store the control buffer in our diff-info
      (setf (alist-get 'control-buffer diff-info) control)
      (puthash tab-name diff-info active-diffs)

      (with-current-buffer control
        ;; Set up quit hook with captured values in lexical closure
        (setq-local ediff-quit-hook
                    (list (lambda ()
                            ;; Check if this quit was initiated by OpenCode
                            (let* ((active-diffs (opencode-ide-mcp--get-active-diffs session))
                                   (diff-info (gethash tab-name active-diffs))
                                   (quit-from-opencode (alist-get 'quit-from-opencode diff-info)))
                              (unless quit-from-opencode
                                ;; Only handle quit if not initiated by OpenCode
                                (opencode-ide-mcp--handle-ediff-quit
                                 tab-name
                                 session)))
                            ;; Always restore window configuration
                            (when saved-winconf
                              (condition-case nil
                                  (opencode-ide-layout-restore-review saved-winconf review-path)
                                (error nil)))
                            ;; The saved layout may itself contain the tree.
                            ;; Close it after restoration so quitting the
                            ;; review also dismisses its Changes panel.
                            (when (fboundp 'opencode-ide-files-close-review)
                              (opencode-ide-files-close-review session))))))

      ;; Jump to the first difference if there are any
      (with-current-buffer control (ignore-errors (ediff-next-difference)))

      ;; Save the current window before any operations
      (let ((original-window (selected-window))
            (opencode-window nil))
        ;; Restore OpenCode side window only if user wants it shown during ediff
        (when opencode-ide-show-opencode-window-in-ediff
          (require 'opencode-ide-sidebar)
          (setq opencode-window (opencode-ide-sidebar-review-window session)))

        ;; Handle focus based on user preference
        (cond
         ;; If user wants OpenCode window focus and it's visible, select it
         ((and opencode-ide-focus-opencode-after-ediff opencode-window)
          (select-window opencode-window))
         ;; Otherwise, restore the original window (which might be one of the ediff windows)
         (t
          (select-window original-window))))

      (opencode-ide-review-display-attach control)
      (when-let* ((review (and (boundp 'opencode-ide-v2--reviews)
                              (gethash tab-name opencode-ide-v2--reviews)))
                  (draft (plist-get review :draft)))
        (opencode-ide-review-actions-attach control draft tab-name))

      ;; Remove this startup hook after use
      (remove-hook 'ediff-startup-hook startup-hook-fn))))

;;; Tool Handler Functions

(defun opencode-ide-mcp-handle-open-file (arguments &optional _session)
  "Open a file with optional text selection.
ARGUMENTS should contain:
- `filePath': File path to open
- `startLine' (optional): Start line for selection
- `endLine' (optional): End line for selection
- `startText' (optional): Start text pattern for selection
- `endText' (optional): End text pattern for selection"
  (let ((path (alist-get 'filePath arguments))
        (start-line (alist-get 'startLine arguments))
        (end-line (alist-get 'endLine arguments))
        (start-text (alist-get 'startText arguments))
        (end-text (alist-get 'endText arguments)))
    (unless path
      (signal 'mcp-error '("Missing required parameter: filePath")))
    (condition-case err
        (progn
          (find-file path)
          ;; Set up buffer cache hooks for the newly opened file
          (with-current-buffer (current-buffer)
            (opencode-ide-mcp--setup-buffer-cache-hooks))
          ;; Text pattern selection takes precedence over line numbers
          (cond
           ;; Both start and end text patterns provided
           ((and start-text end-text)
            (goto-char (point-min))
            (if (search-forward start-text nil t)
                (let ((start-pos (match-beginning 0)))
                  (if (search-forward end-text nil t)
                      (let ((end-pos (match-end 0)))
                        (goto-char start-pos)
                        (push-mark end-pos t t)
                        (activate-mark))
                    ;; End text not found, just go to start
                    (goto-char start-pos)))
              ;; Start text not found, fall back to line numbers if provided
              (when start-line
                (goto-char (point-min))
                (forward-line (1- start-line))
                (when end-line
                  (push-mark (point) t t)
                  (forward-line (- end-line start-line))
                  (end-of-line)
                  (activate-mark)))))
           ;; Only start text provided
           (start-text
            (goto-char (point-min))
            (when (search-forward start-text nil t)
              (goto-char (match-beginning 0))))
           ;; Line number selection
           (start-line
            (goto-char (point-min))
            (forward-line (1- start-line))
            (when end-line
              (push-mark (point) t t)
              (forward-line (- end-line start-line))
              (end-of-line)
              (activate-mark))))
          ;; Return in VS Code format
          (list `((type . "text")
                  (text . "FILE_OPENED"))))
      (error
       (signal 'mcp-error (list (format "Failed to open file: %s"
                                        (error-message-string err))))))))

(defun opencode-ide-mcp-handle-get-diagnostics (arguments &optional session)
  "Get diagnostics (errors/warnings) for the current workspace.
ARGUMENTS may contain an optional `uri' parameter.
Optional SESSION contains the MCP session context."
  (opencode-ide-diagnostics-handler arguments session))

(defun opencode-ide-mcp-handle-close-tab (arguments &optional session)
  "Close a tab/buffer for SESSION.
ARGUMENTS should contain `path' or `tab_name' of the file to close."
  (let ((path (alist-get 'path arguments))
        (tab-name (alist-get 'tab_name arguments)))
    (cond
     (path
      (let ((buffer (find-buffer-visiting path)))
        (if buffer
            (progn
              (kill-buffer buffer)
              ;; Return in VS Code format
              (list `((type . "text")
                      (text . "TAB_CLOSED"))))
          ;; Error case
          (signal 'mcp-error (list (format "No buffer visiting %s" path))))))
     (tab-name
      ;; Diff tabs are looked up only in the REQUESTING session.  Sibling
      ;; instances of the same project produce identical CLI tab names, so
      ;; a cross-session search would close the wrong instance's diff.
      (let* ((found-diff-info (and session
                                   (gethash tab-name
                                            (opencode-ide-mcp-session-active-diffs session))))
             (found-session (and found-diff-info session)))
        (if found-diff-info
            (progn
              ;; Check if ediff is still active and quit it using stored control buffer
              (when-let* ((control-buf (alist-get 'control-buffer found-diff-info)))
                (when (buffer-live-p control-buf)
                  ;; Set a flag in diff-info to indicate this quit is from OpenCode
                  (setf (alist-get 'quit-from-opencode found-diff-info) t)
                  ;; Store all ediff buffer references in diff-info before quitting
                  (with-current-buffer control-buf
                    (when (and (boundp 'ediff-error-buffer) ediff-error-buffer)
                      (setf (alist-get 'error-buffer found-diff-info) ediff-error-buffer))
                    (when (and (boundp 'ediff-diff-buffer) ediff-diff-buffer)
                      (setf (alist-get 'diff-buffer found-diff-info) ediff-diff-buffer))
                    (when (and (boundp 'ediff-fine-diff-buffer) ediff-fine-diff-buffer)
                      (setf (alist-get 'fine-diff-buffer found-diff-info) ediff-fine-diff-buffer))
                    (when (and (boundp 'ediff-custom-diff-buffer) ediff-custom-diff-buffer)
                      (setf (alist-get 'custom-diff-buffer found-diff-info) ediff-custom-diff-buffer)))
                  (puthash tab-name found-diff-info (opencode-ide-mcp-session-active-diffs found-session))
                  ;; Use ediff's proper quit mechanism if available
                  (condition-case err
                      (if (fboundp 'ediff-really-quit)
                          ;; Properly quit ediff which will run our quit hooks
                          (with-current-buffer control-buf
                            (ediff-really-quit nil))
                        ;; Fallback: just kill the control buffer
                        (kill-buffer control-buf))
                    (error
                     ;; If ediff-really-quit fails (e.g., side window issues),
                     ;; just kill the control buffer directly
                     (opencode-ide-debug "Error quitting ediff: %s. Killing control buffer directly."
                                            (error-message-string err))
                     (when (buffer-live-p control-buf)
                       (kill-buffer control-buf))))))

              ;; Clean up the diff buffers with the found session
              (opencode-ide-mcp--cleanup-diff tab-name found-session)

              ;; Return in VS Code format
              (list `((type . "text")
                      (text . "TAB_CLOSED"))))
          ;; Not a diff - treat tab_name as buffer name
          (let ((buffer (get-buffer tab-name)))
            (if buffer
                (progn
                  (kill-buffer buffer)
                  ;; Return in VS Code format
                  (list `((type . "text")
                          (text . "TAB_CLOSED"))))
              ;; Error case - VS Code returns isError: true
              (signal 'mcp-error (list (format "No buffer named %s" tab-name))))))))
     (t
      (signal 'mcp-error '("Either 'path' or 'tab_name' must be provided"))))))

(defun opencode-ide-mcp-handle-open-diff (arguments &optional session)
  "Open a diff view using ediff for SESSION.
SESSION is the instance whose websocket carried the request; the diff
state and the deferred response belong to it.
ARGUMENTS should contain:
- `old_file_path': Original file path
- `new_file_path': New file path (usually same as old)
- `new_file_contents': New content to diff against
- `tab_name': Name for the diff tab"
  (let ((old-file-path (alist-get 'old_file_path arguments))
        (new-file-path (alist-get 'new_file_path arguments))
        (new-file-contents (alist-get 'new_file_contents arguments))
        (tab-name (alist-get 'tab_name arguments)))
    ;; Validate required parameters
    (unless (and old-file-path new-file-path new-file-contents tab-name)
      (signal 'mcp-error '("Missing required parameters for openDiff")))

    ;; Ensure we have a valid session
    (unless session
      (signal 'mcp-error '("No active MCP session found")))

    ;; Get the active diffs for this specific session
    (let ((active-diffs (opencode-ide-mcp--get-active-diffs session)))
      ;; Check if there's already a diff with this tab_name
      (when-let* ((existing-diff (gethash tab-name active-diffs)))
        ;; Clean up existing diff
        (opencode-ide-mcp--cleanup-diff tab-name session)))

    ;; Switch to original tab if we're on a different one (when configured)
    (when (and opencode-ide-switch-tab-on-ediff
               (opencode-ide-mcp-session-original-tab session))
      (let ((original-tab (opencode-ide-mcp-session-original-tab session)))
        (when (and (fboundp 'tab-bar-mode)
                   tab-bar-mode
                   (fboundp 'tab-bar--current-tab)
                   (fboundp 'tab-bar-select-tab-by-name))
          (let ((current-tab (tab-bar--current-tab)))
            ;; Compare tab names or indices
            (when (and original-tab current-tab
                       (not (equal (alist-get 'name original-tab)
                                   (alist-get 'name current-tab))))
              ;; Switch to the original tab
              (tab-bar-select-tab-by-name (alist-get 'name original-tab)))))))

    ;; Save current window configuration
    (let* ((saved-winconf (current-window-configuration))
           (buffers (opencode-ide-mcp--create-diff-buffers
                     old-file-path new-file-contents tab-name))
           (buffer-A (car buffers))
           (buffer-B (cdr buffers))
           (file-exists (file-exists-p old-file-path)))

      (when (stringp (alist-get 'old_file_contents arguments))
        (with-current-buffer buffer-A
          (let ((inhibit-read-only t))
            (erase-buffer) (insert (alist-get 'old_file_contents arguments)))
          (set-buffer-modified-p nil)))
      ;; Store diff session info with session reference
      (let ((active-diffs (opencode-ide-mcp--get-active-diffs session)))
        (puthash tab-name
                 `((buffer-A . ,buffer-A)
                   (snapshot-A . t)
                   (buffer-B . ,buffer-B)
                   (old-file-path . ,old-file-path)
                   (new-file-path . ,new-file-path)
                   (file-exists . ,file-exists)
                   (saved-winconf . ,saved-winconf)
                   (session . ,session)  ; Store the session reference
                   (created-at . ,(current-time)))
                 active-diffs))

      ;; Set up startup hook to configure ediff after it's fully initialized
      (let* ((hooks (opencode-ide-mcp--setup-diff-hooks tab-name session saved-winconf))
             (before-setup-hook-fn (car hooks))
             (startup-hook-fn (cdr hooks)))

        ;; Add hooks
        (add-hook 'ediff-before-setup-hook before-setup-hook-fn)
        (add-hook 'ediff-startup-hook startup-hook-fn)

        ;; Start ediff
        (condition-case err
            (progn
              ;; Delete all side windows before starting ediff
              ;; This prevents "Cannot split side window" errors
              (dolist (window (window-list))
                (when (and (window-live-p window)
                           (window-parameter window 'window-side))
                  (if (window-parent window)
                      (delete-window window)
                    ;; An interrupted desktop restore can leave its side
                    ;; window as the frame's sole window.  Reuse it as an
                    ;; editor: deleting the last window cannot succeed.
                    (set-window-dedicated-p window nil)
                    (dolist (parameter '(window-side window-slot opencode-ide-sidebar))
                      (set-window-parameter window parameter nil)))))

              ;; Start ediff with plain window setup (control panel at bottom).
              ;; Concurrent ediffs are distinguished by buffer identity in the
              ;; startup hook; ediff itself uniquifies control buffer names.
              (let ((old-setup-fn ediff-window-setup-function)
                    (old-split-fn ediff-split-window-function))
                (unwind-protect
                    (progn
                      (setq ediff-window-setup-function 'ediff-setup-windows-plain
                            ediff-split-window-function 'split-window-horizontally)
                      (ediff-buffers buffer-A buffer-B))
                  ;; Restore original values
                  (setq ediff-window-setup-function old-setup-fn
                        ediff-split-window-function old-split-fn))))
          (error
           ;; Handle ediff startup errors
           (when buffer-B
             (kill-buffer buffer-B))
           (let ((active-diffs (opencode-ide-mcp--get-active-diffs session)))
             (remhash tab-name active-diffs))
           ;; Remove the hooks we added
           (remove-hook 'ediff-before-setup-hook before-setup-hook-fn)
           (remove-hook 'ediff-startup-hook startup-hook-fn)
           ;; Re-signal the error
           (signal (car err) (cdr err))))

        ;; Return deferred indicator; the dispatcher correlates the
        ;; response id with the requesting session itself
        `((deferred . t)
          (unique-key . ,tab-name))))))

(defun opencode-ide-mcp--handle-ediff-quit (tab-name session)
  "Handle ediff quit for TAB-NAME in SESSION.
Prompts user to accept/reject changes and sends appropriate MCP response.
SESSION is the instance that opened the diff; the quit hooks capture it
lexically, and diff-info's stored session serves as a backstop."
  (let* ((active-diffs (opencode-ide-mcp--get-active-diffs session))
         (diff-info (and active-diffs (gethash tab-name active-diffs))))
    (if (not diff-info)
        ;; Already cleaned up, just exit
        nil
      ;; Process the diff
      (let* ((buffer-B (alist-get 'buffer-B diff-info))
             (final-session (or session
                                (alist-get 'session diff-info))))

        (let ((accept-changes (y-or-n-p "Accept the changes? ")))

          ;; Window configuration is now restored by the quit hook closure
          ;; so we don't need to restore it here

          ;; Defer the response to ensure ediff cleanup completes first
          (run-with-idle-timer opencode-ide-mcp-handlers-idle-timer-delay nil
                               (lambda ()
                                 (if accept-changes
                                     ;; User accepted changes
                                     (let ((final-content (with-current-buffer buffer-B
                                                            (buffer-string))))
                                       ;; Don't save the file - let OpenCode handle the actual file modification
                                       ;; Just return the content that should be saved

                                       ;; Send FILE_SAVED response with the new content
                                       (opencode-ide-mcp-complete-deferred
                                        final-session
                                        "openDiff"
                                        (list `((type . "text") (text . "FILE_SAVED"))
                                              `((type . "text") (text . ,final-content)))
                                        tab-name)

                                       ;; Mark that we've responded so close_tab knows ediff should be cleaned up
                                       (when final-session
                                         (let ((session-diffs (opencode-ide-mcp--get-active-diffs final-session)))
                                           (puthash tab-name
                                                    (cons '(responded . t) diff-info)
                                                    session-diffs))))

                                   ;; User rejected changes - send DIFF_REJECTED response
                                   (opencode-ide-mcp-complete-deferred
                                    final-session
                                    "openDiff"
                                    (list `((type . "text") (text . "DIFF_REJECTED"))
                                          `((type . "text") (text . ,tab-name)))
                                    tab-name)

                                   ;; Mark that we've responded so close_tab knows ediff should be cleaned up
                                   ;; Don't clean up immediately - let ediff quit process complete first
                                   (when final-session
                                     (let ((session-diffs (opencode-ide-mcp--get-active-diffs final-session)))
                                       (puthash tab-name
                                                (cons '(responded . t) diff-info)
                                                session-diffs)))))))))))

(defun opencode-ide-mcp--cleanup-diff (tab-name session)
  "Clean up the diff state of TAB-NAME owned by SESSION."
  (let ((active-diffs (opencode-ide-mcp--get-active-diffs session)))
    (when-let* ((diff-info (and active-diffs (gethash tab-name active-diffs))))
      (let ((buffer-A (alist-get 'buffer-A diff-info))
            (buffer-B (alist-get 'buffer-B diff-info))
            (control-buf (alist-get 'control-buffer diff-info))
            (file-exists (alist-get 'file-exists diff-info))
            ;; First try to get buffers from diff-info (stored during close_tab)
            (error-buffer (alist-get 'error-buffer diff-info))
            (diff-buffer (alist-get 'diff-buffer diff-info))
            (fine-diff-buffer (alist-get 'fine-diff-buffer diff-info))
            (custom-diff-buffer (alist-get 'custom-diff-buffer diff-info)))
        ;; Get all ediff buffers from control buffer before killing it
        (when (and control-buf (buffer-live-p control-buf))
          (with-current-buffer control-buf
            ;; Capture all ediff-related buffers
            (opencode-ide-debug "Capturing ediff buffers from control buffer")
            (when (and (boundp 'ediff-error-buffer) ediff-error-buffer (not error-buffer))
              (setq error-buffer ediff-error-buffer))
            (when (and (boundp 'ediff-diff-buffer) ediff-diff-buffer (not diff-buffer))
              (setq diff-buffer ediff-diff-buffer))
            (when (and (boundp 'ediff-fine-diff-buffer) ediff-fine-diff-buffer (not fine-diff-buffer))
              (setq fine-diff-buffer ediff-fine-diff-buffer))
            (when (and (boundp 'ediff-custom-diff-buffer) ediff-custom-diff-buffer (not custom-diff-buffer))
              (setq custom-diff-buffer ediff-custom-diff-buffer))
            (setq ediff-quit-hook nil))  ; Prevent quit hooks from running
          (kill-buffer control-buf))
        ;; Kill all the auxiliary buffers
        (dolist (buf (list error-buffer diff-buffer fine-diff-buffer custom-diff-buffer))
          (when (and buf (buffer-live-p buf))
            (opencode-ide-debug "Killing ediff auxiliary buffer: %s" (buffer-name buf))
            (kill-buffer buf)))
        ;; Kill the temporary buffer (buffer B)
        (when (and buffer-B (buffer-live-p buffer-B))
          (kill-buffer buffer-B))
        ;; Kill owned snapshots, preserving original source buffers from older reviews.
        (when (and buffer-A (buffer-live-p buffer-A) (or (alist-get 'snapshot-A diff-info) (not file-exists)))
          ;; This is an owned immutable snapshot
          (kill-buffer buffer-A))
        ;; Remove from active diffs
        (remhash tab-name active-diffs)))))

(defun opencode-ide-mcp-handle-close-all-diff-tabs (_arguments &optional session)
  "Close all diff tabs/buffers belonging to SESSION only."
  (let ((closed-count 0)
        (session (or session (opencode-ide-mcp--get-current-session))))
    (when session
      ;; Only clean up diffs for the requesting session
      (let ((session-diffs (opencode-ide-mcp-session-active-diffs session)))
        (maphash (lambda (tab-name _diff-info)
                   (opencode-ide-mcp--cleanup-diff tab-name session)
                   (setq closed-count (1+ closed-count)))
                 session-diffs)))
    ;; Return success in VS Code format
    (list `((type . "text")
            (text . ,(format "CLOSED_%d_DIFF_TABS" closed-count))))))

(defun opencode-ide-mcp--execute-code-available-p ()
  "Whether unrestricted evaluation is enabled outside the IDE review workflow."
  (and (bound-and-true-p opencode-ide-enable-execute-code)
       (not (bound-and-true-p opencode-ide-use-ide-diff))))

(defun opencode-ide-mcp-handle-execute-code (arguments &optional _session)
  "Execute code in Emacs.
ARGUMENTS should contain:
- `code': The Elisp expression to evaluate.
Unrestricted evaluation is unavailable while IDE diff review is enabled."
  ;; Enforce this at execution too: a connected model may retain a cached tool
  ;; catalog.  Arbitrary Lisp can mutate buffers or files without any proposal.
  (when (bound-and-true-p opencode-ide-use-ide-diff)
    (signal 'mcp-error '("executeCode is unavailable while IDE diff review is enabled. Use edit, write, or patch for changes so Emacs can review them; use the read-only Emacs inspection tools for context.")))
  (unless (bound-and-true-p opencode-ide-enable-execute-code)
    (signal 'mcp-error '("executeCode is disabled")))
  (let ((code (alist-get 'code arguments)))
    (unless code
      (signal 'mcp-error '("Missing required parameter: code")))
    (condition-case err
        (let* ((result (eval (car (read-from-string code)) t))
               (output (format "%S" result)))
          (list `((type . "text") (text . ,output))))
      (error
       (signal 'mcp-error (list (format "Evaluation error: %s" (error-message-string err))))))))

;;; Tool Registry - Set the values

(defun opencode-ide-mcp--build-tool-list ()
  "Build the tool list, conditionally including ediff tools."
  `(("openFile" . opencode-ide-mcp-handle-open-file)
    ("getDiagnostics" . opencode-ide-mcp-handle-get-diagnostics)
    ("close_tab" . opencode-ide-mcp-handle-close-tab)
    ,@(when (bound-and-true-p opencode-ide-use-ide-diff)
        '(("openDiff" . opencode-ide-mcp-handle-open-diff)
          ("closeAllDiffTabs" . opencode-ide-mcp-handle-close-all-diff-tabs)))
    ,@(when (opencode-ide-mcp--execute-code-available-p)
        '(("executeCode" . opencode-ide-mcp-handle-execute-code)))))

(setq opencode-ide-mcp-tools (opencode-ide-mcp--build-tool-list))

(defun opencode-ide-mcp--build-tool-schemas ()
  "Build the tool schemas, conditionally including ediff tools."
  `(("openFile" . ((type . "object")
                   (properties . ((filePath . ((type . "string")
                                               (description . "Path to the file to open")))
                                  (startLine . ((type . "integer")
                                                (description . "Start line for selection")))
                                  (endLine . ((type . "integer")
                                              (description . "End line for selection")))
                                  (startText . ((type . "string")
                                                (description . "Start text pattern for selection (takes precedence over line numbers)")))
                                  (endText . ((type . "string")
                                              (description . "End text pattern for selection")))))
                   (required . ["filePath"])))
    ("getDiagnostics" . ((type . "object")
                         (properties . ((uri . ((type . "string")
                                                (description . "Optional file URI to get diagnostics for. If not provided, gets diagnostics for all files.")))))
                         (required . [])))
    ("close_tab" . ((type . "object")
                    (properties . ((path . ((type . "string")
                                            (description . "Path to the file to close")))
                                   (tab_name . ((type . "string")
                                                (description . "Name of the tab to close")))))
                    (required . [])))
    ,@(when (bound-and-true-p opencode-ide-use-ide-diff)
        '(("openDiff" . ((type . "object")
                         (properties . ((old_file_path . ((type . "string")
                                                          (description . "Path to the original file")))
                                        (new_file_path . ((type . "string")
                                                          (description . "Path to the new file (usually same as old)")))
                                        (new_file_contents . ((type . "string")
                                                              (description . "New content to diff against")))
                                        (tab_name . ((type . "string")
                                                     (description . "Name for the diff tab")))))
                         (required . ["old_file_path" "new_file_path" "new_file_contents" "tab_name"])))
          ("closeAllDiffTabs" . ((type . "object")
                                 (properties . :json-empty)))))
    ,@(when (opencode-ide-mcp--execute-code-available-p)
        '(("executeCode" . ((type . "object")
                            (properties . ((code . ((type . "string")
                                                    (description . "Elisp expression to evaluate")))))
                            (required . ["code"])))))))

(setq opencode-ide-mcp-tool-schemas (opencode-ide-mcp--build-tool-schemas))

(defun opencode-ide-mcp--build-tool-descriptions ()
  "Build the tool descriptions, conditionally including ediff tools."
  `(("openFile" . "Open a file in the editor and optionally select a range of text")
    ("getDiagnostics" . "Get language diagnostics from Emacs")
    ("close_tab" . "Close a tab/buffer")
    ,@(when (bound-and-true-p opencode-ide-use-ide-diff)
        '(("openDiff" . "Open a diff view comparing old and new file contents")
          ("closeAllDiffTabs" . "Close all open diff tabs in the current session")))
    ,@(when (opencode-ide-mcp--execute-code-available-p)
        '(("executeCode" . "Evaluate an Elisp expression in Emacs and return the result")))))

(setq opencode-ide-mcp-tool-descriptions (opencode-ide-mcp--build-tool-descriptions))

(provide 'opencode-ide-mcp-handlers)

;;; opencode-ide-mcp-handlers.el ends here
