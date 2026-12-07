;;; opencode-ide-progress-view.el --- Final-only native presentation -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'opencode-ide-progress)
(require 'opencode-ide-renderer)

(defvar-local opencode-ide-progress--diff-mask nil)
(defvar-local opencode-ide-progress--preview nil)
(defun opencode-ide-progress-mask-diff (&rest _)
  "Mask a noninteractive changes buffer in Off without discarding its contents.
Approval Ediffs use different modes and remain available for user decisions."
  (when (or (derived-mode-p 'opencode-ide-diff-mode) opencode-ide-progress--preview)
    (if (opencode-ide-progress-hidden-p)
        (progn
          (unless (overlayp opencode-ide-progress--diff-mask)
            (setq opencode-ide-progress--diff-mask (make-overlay (point-min) (point-max) nil nil t))
            (overlay-put opencode-ide-progress--diff-mask 'invisible t)
            (overlay-put opencode-ide-progress--diff-mask 'before-string
                         "Intermediate activity hidden (Progress: Off).\n"))
          (move-overlay opencode-ide-progress--diff-mask (point-min) (point-max)))
      (when (overlayp opencode-ide-progress--diff-mask)
        (delete-overlay opencode-ide-progress--diff-mask)
        (setq opencode-ide-progress--diff-mask nil)))))

(defun opencode-ide-progress-watch-diff ()
  "Apply the activity rule after future asynchronous diff refreshes too."
  (add-hook 'after-change-functions #'opencode-ide-progress-mask-diff nil t)
  (opencode-ide-progress-mask-diff))
(add-hook 'opencode-ide-diff-mode-hook #'opencode-ide-progress-watch-diff)

(defun opencode-ide-progress-final-response (conversation turn)
  "Return (MESSAGE . TEXT) for TURN's final response in CONVERSATION.
Only a completed execution may publish a response.  Earlier prose, including
text before a tool in the same message, is never promoted into a final result.
This reads the stored activity without modifying or removing any records."
  (when (plist-get turn :complete)
    (let (result)
      (dolist (id (plist-get turn :messages))
        (let ((message (gethash id (opencode-ide-conversation-state-messages conversation))))
          (pcase (opencode-ide-message-kind message)
            ((or 'user 'shell) (setq result nil))
            ('assistant
             (let (text)
               (setq result nil)
               (dolist (part (opencode-ide-message-segments message))
                 (pcase (opencode-ide-segment-kind part)
                   ('tool (setq text nil))
                   ('text
                    (unless (string-empty-p (or (opencode-ide-segment-text part) ""))
                      (push (opencode-ide-segment-text part) text)))))
               (when text (setq result (cons message (string-join (nreverse text) "\n")))))))))
      (when (and result
                 (member (plist-get turn :outcome) '(failed "failed" interrupted "interrupted"))
                 (not (member (opencode-ide-message-finish (car result)) '(stop "stop"))))
        ;; A failed/interrupted stream is not a completed final response.
        (setq result nil))
      result)))

(defun opencode-ide-progress-render-turn (conversation turn)
  "Render only user inputs and TURN's completed final response.
No folded section or raw-data button can reveal intermediate activity in Off."
  (dolist (id (plist-get turn :inputs))
    (let* ((message (gethash id (opencode-ide-conversation-state-messages conversation)))
           (metadata (alist-get 'opencodeIde (opencode-ide-message-metadata message))))
      (opencode-ide-renderer-prompt (or (alist-get 'displayText metadata)
                                      (opencode-ide-message-text message) ""))))
  (when (plist-get turn :complete)
    (let* ((response (opencode-ide-progress-final-response conversation turn))
           (message (car response))
           (start (point)))
      (cond
       (response (opencode-ide-renderer-markdown (cdr response)) (insert "\n\n"))
       ((plist-get turn :error)
        (opencode-ide-renderer-markdown (concat "Task could not complete: "
                                              (opencode-ide-error-text (plist-get turn :error))))
        (insert "\n\n"))
       ((member (plist-get turn :outcome) '(interrupted "interrupted"))
        (insert "Task interrupted.\n\n")))
      (when message
        (add-text-properties start (point)
          (list 'opencode-message-id (opencode-ide-message-id message)
                'opencode-message-key (list (opencode-ide-conversation-state-id conversation)
                                            (opencode-ide-message-id message))))))))

(provide 'opencode-ide-progress-view)
;;; opencode-ide-progress-view.el ends here
