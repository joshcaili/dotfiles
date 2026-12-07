;;; autosave.el --- Save embedded editor buffers after typing -*- lexical-binding: t; -*-
(defvar-local canvas-emacs-autosave-timer nil)
(defvar canvas-emacs-autosaving nil)

(defun canvas-emacs-autosave-cancel ()
  (when (timerp canvas-emacs-autosave-timer)
    (cancel-timer canvas-emacs-autosave-timer))
  (setq canvas-emacs-autosave-timer nil))

(defun canvas-emacs-autosave-flush (buffer)
  (when (buffer-live-p buffer)
    (with-current-buffer buffer
      (canvas-emacs-autosave-cancel)
      (when (and canvas-emacs-autosave-mode buffer-file-name (buffer-modified-p))
        (let ((canvas-emacs-autosaving t) (inhibit-message t))
          (save-buffer))))))

(defun canvas-emacs-autosave-schedule (&rest _)
  (unless canvas-emacs-autosaving
    (canvas-emacs-autosave-cancel)
    (setq canvas-emacs-autosave-timer
          (run-at-time 0.5 nil #'canvas-emacs-autosave-flush (current-buffer)))))

(define-minor-mode canvas-emacs-autosave-mode
  "Save this embedded editor buffer half a second after its last change."
  :lighter nil
  (if canvas-emacs-autosave-mode
      (progn
        ;; The bridge can poll during a save; publish by rename rather than
        ;; letting it read a partially rewritten Markdown snapshot.
        (setq-local file-precious-flag t)
        (add-hook 'after-change-functions #'canvas-emacs-autosave-schedule nil t)
        (add-hook 'kill-buffer-hook #'canvas-emacs-autosave-cancel nil t))
    (remove-hook 'after-change-functions #'canvas-emacs-autosave-schedule t)
    (remove-hook 'kill-buffer-hook #'canvas-emacs-autosave-cancel t)
    (canvas-emacs-autosave-cancel)))
(provide 'canvas-emacs-autosave)
