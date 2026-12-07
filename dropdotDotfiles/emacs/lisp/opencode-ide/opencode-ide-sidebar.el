;;; opencode-ide-sidebar.el --- Follow the active agent across tabs -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'tab-bar)
(require 'opencode-ide-core)
(require 'opencode-ide-layout)
(defvar opencode-ide-persistent-sidebar-mode)
(defvar opencode-ide-sidebar--restoring nil)
(defvar opencode-ide-sidebar--putting-state nil)
(defvar opencode-ide-focus-on-open)
(declare-function opencode-ide--buffer-session "opencode-ide")
(declare-function opencode-ide--display-buffer-in-side-window "opencode-ide")
(declare-function opencode-ide--get-working-directory "opencode-ide")
(declare-function opencode-ide--toggle-existing-window "opencode-ide")
(declare-function opencode-ide-mcp--sessions-for-project "opencode-ide-mcp")

(defun opencode-ide-sidebar--conversation-p (buffer)
  "Whether BUFFER is a session's conversation, rather than an auxiliary view."
  (when-let* ((session (and (buffer-live-p buffer) (opencode-ide--buffer-session buffer))))
    (or (eq buffer (opencode-ide-mcp-session-buffer session))
        (eq buffer (opencode-ide-mcp-session-native-buffer session)))))

(defun opencode-ide-sidebar--editor-window (window)
  "Find a regular editor window beside owned side WINDOW."
  (when (and (window-live-p window) (window-parameter window 'window-side)
             (or (window-parameter window 'opencode-ide-sidebar)
                 (opencode-ide-sidebar--conversation-p (window-buffer window))
                 ;; Desktop/tab restoration precedes session creation.  Its
                 ;; placeholder still belongs to the sidebar, even though it
                 ;; cannot yet have a live conversation backpointer.
                 (opencode-ide-sidebar--placeholder-p (window-buffer window))))
    (cl-find-if (lambda (candidate)
                  (and (not (window-parameter candidate 'window-side))
                       (not (window-dedicated-p candidate))))
                (window-list (window-frame window) 'nomini))))

(defun opencode-ide-sidebar--split (function &optional window size side pixelwise)
  "Run split FUNCTION in the editor when WINDOW is an OpenCode side window."
  (funcall function (or (and (not opencode-ide-sidebar--putting-state)
                            (not ignore-window-parameters)
                            (not (eq window-combination-resize 'side))
                            (opencode-ide-sidebar--editor-window (or window (selected-window)))) window)
           size side pixelwise))

(defun opencode-ide-sidebar--put-state (function state &optional window ignore)
  "Restore STATE through FUNCTION without using the agent as the layout root.
Desktop-restored tabs call `window-state-put' with a nil WINDOW.  That uses
the selected window after deleting its siblings, so selecting an editor must
happen before restoration starts.  Internal splits must retain their targets."
  (let ((opencode-ide-sidebar--putting-state t)
        (previous (selected-window))
        (editor (and (null window)
                     (opencode-ide-sidebar--editor-window (selected-window)))))
    (when editor (select-window editor))
    (condition-case err
        (funcall function state window ignore)
      ((error quit)
       (when (and editor (window-live-p previous)) (select-window previous))
       (signal (car err) (cdr err))))))

(defun opencode-ide-sidebar--new-tab (function &rest arguments)
  "Create a tab from an editor, keeping the active agent in its sidebar."
  (when-let* ((editor (opencode-ide-sidebar--editor-window (selected-window))))
    (select-window editor))
  (apply function arguments))

(defun opencode-ide-sidebar--displayed (buffer &rest _)
  "Remember explicitly displayed agent BUFFER for this frame."
  (unless opencode-ide-sidebar--restoring
    (when (opencode-ide-sidebar--conversation-p buffer)
      (dolist (window (get-buffer-window-list buffer nil (selected-frame)))
        (set-window-parameter window 'opencode-ide-sidebar t))
      (set-frame-parameter nil 'opencode-ide-sidebar (cons buffer t)))))

(defun opencode-ide-sidebar--placeholder-p (buffer &optional owned)
  "Whether BUFFER is a tab-bar placeholder for a former OpenCode buffer.
OWNED identifies a placeholder saved with the sidebar ownership parameter.
Recognize layouts saved before sidebar windows carried an ownership parameter."
  (and (buffer-live-p buffer)
       (let ((placeholder (opencode-ide-layout-placeholder buffer)))
         ;; Old layouts sometimes marked auxiliary panes as conversation
         ;; sidebars.  Their own restoration must decide what to show there.
         (if placeholder (eq (car placeholder) 'conversation) owned))
       (with-current-buffer buffer
         (and (derived-mode-p 'special-mode)
              (save-excursion
                (goto-char (point-min))
                (looking-at-p "This window displayed the buffer "))))))

(defun opencode-ide-sidebar--hide-window (window)
  "Remove owned WINDOW, retaining an editor when it is the sole window."
  (unless (ignore-errors (delete-window window) t)
    (set-window-dedicated-p window nil)
    (set-window-parameter window 'window-side nil)
    (set-window-parameter window 'opencode-ide-sidebar nil)
    (switch-to-prev-buffer window 'bury)
    (when (or (opencode-ide-sidebar--conversation-p (window-buffer window))
              (opencode-ide-sidebar--placeholder-p (window-buffer window)))
      (set-window-buffer window (get-buffer-create "*scratch*")))))

(defun opencode-ide-sidebar--toggle (function session)
  "Run FUNCTION on SESSION and remember an explicit hide across tabs."
  (let* ((buffer (opencode-ide-mcp-session-buffer session))
         (visible (and (buffer-live-p buffer) (get-buffer-window buffer))))
    (prog1 (funcall function session)
      (when visible
        (set-frame-parameter nil 'opencode-ide-sidebar (cons buffer nil))
        (opencode-ide-sidebar--restore)))))

(defun opencode-ide-sidebar--toggle-panel (function &optional pick)
  "Toggle the frame's sidebar, or delegate project selection to FUNCTION.
PICK retains the explicit project instance selector.  A restored conversation
placeholder can be closed even before any OpenCode instance has been started."
  (let* ((state (frame-parameter nil 'opencode-ide-sidebar))
         (buffer (car state))
         (session (and (buffer-live-p buffer) (opencode-ide--buffer-session buffer)))
         (placeholders (cl-remove-if-not
                        (lambda (window)
                          (opencode-ide-sidebar--placeholder-p
                           (window-buffer window) (window-parameter window 'opencode-ide-sidebar)))
                        (window-list nil 'nomini))))
    (cond
     (pick (funcall function pick))
     ;; The followed agent may belong to a different project than the editor.
     ((and (opencode-ide-core-live-p session) (get-buffer-window buffer))
      (opencode-ide--toggle-existing-window session))
     (placeholders
      (dolist (window placeholders) (opencode-ide-sidebar--hide-window window))
      (when state
        (set-frame-parameter nil 'opencode-ide-sidebar (cons buffer nil)))
      (message "Closed restored OpenCode sidebar"))
     ;; Show the followed agent again when this tab has no instance of its own.
     ((and (opencode-ide-core-live-p session)
           (null (opencode-ide-mcp--sessions-for-project (opencode-ide--get-working-directory))))
      (opencode-ide--toggle-existing-window session))
     (t (funcall function pick)))))

(defun opencode-ide-sidebar--restore (&rest _)
  "Restore the frame's chosen sidebar after tab changes without taking focus."
  (let* ((state (frame-parameter nil 'opencode-ide-sidebar))
         (buffer (car state))
         (session (and (buffer-live-p buffer) (opencode-ide--buffer-session buffer)))
         (shown (and (cdr state) (opencode-ide-core-live-p session)))
         (opencode-ide-sidebar--restoring t)
         (opencode-ide-focus-on-open nil))
    (when state
      (save-selected-window
        ;; A killed buffer restores as a tab-bar placeholder, which has no
        ;; session backpointer.  Keep ownership independent of its live buffer.
        (dolist (window (window-list))
          ;; Auxiliary views share the session backpointer and old saved
          ;; layouts may even tag them as sidebars.  Only a conversation or
          ;; its actual tab-bar placeholder belongs to this visibility toggle.
          (when (and (or (and (or (window-parameter window 'window-side)
                                  (window-parameter window 'opencode-ide-sidebar))
                              (opencode-ide-sidebar--conversation-p (window-buffer window)))
                         (opencode-ide-sidebar--placeholder-p
                          (window-buffer window) (window-parameter window 'opencode-ide-sidebar)))
                     (or (not shown) (not (eq (window-buffer window) buffer))))
            (opencode-ide-sidebar--hide-window window)))
        (when (and shown (not (get-buffer-window buffer)))
          (opencode-ide--display-buffer-in-side-window buffer))))))

(defun opencode-ide-sidebar-recover (session)
  "Reconcile SESSION's recovered chat without changing sidebar visibility."
  (when opencode-ide-persistent-sidebar-mode
    (let ((state (frame-parameter nil 'opencode-ide-sidebar)))
      ;; Replace a dead restored conversation, retaining its visibility bit.
      ;; A different live followed agent must keep ownership of the sidebar.
      (unless (buffer-live-p (car state))
        (set-frame-parameter nil 'opencode-ide-sidebar
                             (cons (opencode-ide-mcp-session-buffer session) (cdr state))))
      (opencode-ide-sidebar--restore))))

(defun opencode-ide-sidebar-review-window (session)
  "Return the chat window for a review while respecting its visibility toggle."
  (if opencode-ide-persistent-sidebar-mode
      (progn
        (opencode-ide-sidebar--restore)
        (let ((state (frame-parameter nil 'opencode-ide-sidebar)))
          (and (cdr state) (buffer-live-p (car state)) (get-buffer-window (car state)))))
    (when-let* ((buffer (opencode-ide-mcp-session-buffer session)))
      (when (buffer-live-p buffer) (opencode-ide--display-buffer-in-side-window buffer)))))

;;;###autoload
(define-minor-mode opencode-ide-persistent-sidebar-mode
  "Show the chosen OpenCode agent across this frame's tabs.
The same buffer, draft and backend follow tab changes.  Explicitly hiding
the agent hides it across tabs.  Disabling restores ordinary per-tab behavior."
  :global t :group 'opencode-ide
  (if opencode-ide-persistent-sidebar-mode
      (progn
        (add-to-list 'window-persistent-parameters '(opencode-ide-sidebar . writable))
        (advice-add 'opencode-ide--display-buffer-in-side-window :after #'opencode-ide-sidebar--displayed)
        (advice-add 'opencode-ide--toggle-existing-window :around #'opencode-ide-sidebar--toggle)
        (advice-add 'opencode-ide-toggle :around #'opencode-ide-sidebar--toggle-panel)
        (advice-add 'split-window :around #'opencode-ide-sidebar--split)
        (advice-add 'window-state-put :around #'opencode-ide-sidebar--put-state)
        (advice-add 'tab-bar-new-tab-to :around #'opencode-ide-sidebar--new-tab)
        (add-hook 'tab-bar-tab-post-select-functions #'opencode-ide-sidebar--restore 90)
        (add-hook 'tab-bar-tab-post-open-functions #'opencode-ide-sidebar--restore 90)
        (dolist (window (window-list))
          (when (opencode-ide-sidebar--conversation-p (window-buffer window))
            (opencode-ide-sidebar--displayed (window-buffer window)))))
    (advice-remove 'opencode-ide--display-buffer-in-side-window #'opencode-ide-sidebar--displayed)
    (advice-remove 'opencode-ide--toggle-existing-window #'opencode-ide-sidebar--toggle)
    (advice-remove 'opencode-ide-toggle #'opencode-ide-sidebar--toggle-panel)
    (advice-remove 'split-window #'opencode-ide-sidebar--split)
    (advice-remove 'window-state-put #'opencode-ide-sidebar--put-state)
    (advice-remove 'tab-bar-new-tab-to #'opencode-ide-sidebar--new-tab)
    (remove-hook 'tab-bar-tab-post-select-functions #'opencode-ide-sidebar--restore)
    (remove-hook 'tab-bar-tab-post-open-functions #'opencode-ide-sidebar--restore)
    (dolist (frame (frame-list)) (set-frame-parameter frame 'opencode-ide-sidebar nil))))
(provide 'opencode-ide-sidebar)
;;; opencode-ide-sidebar.el ends here
