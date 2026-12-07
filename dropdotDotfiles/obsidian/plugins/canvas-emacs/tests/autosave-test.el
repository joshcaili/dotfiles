;;; autosave-test.el --- Embedded autosave persistence checks -*- lexical-binding: t; -*-
(require 'ert)
(load (expand-file-name "../autosave.el" (file-name-directory load-file-name)) nil t)

(ert-deftest canvas-emacs-autosave-persists-a-typing-burst ()
  (let* ((file (make-temp-file "canvas-autosave-"))
         (buffer (find-file-noselect file))
         (saves 0))
    (unwind-protect
        (with-current-buffer buffer
          (setq-local backup-inhibited t)
          (canvas-emacs-autosave-mode 1)
          (add-hook 'after-save-hook (lambda () (setq saves (1+ saves))) nil t)
          (insert "first ")
          (sleep-for 0.2)
          (insert "second")
          (sleep-for 0.7)
          (should (= saves 1))
          (should-not (buffer-modified-p))
          (should (equal (with-temp-buffer (insert-file-contents file) (buffer-string)) "first second")))
      (when (buffer-live-p buffer) (with-current-buffer buffer (set-buffer-modified-p nil)) (kill-buffer buffer))
      (delete-file file))))

(ert-deftest canvas-emacs-autosave-cancels-on-buffer-close ()
  (let* ((file (make-temp-file "canvas-autosave-"))
         (buffer (find-file-noselect file)) timer)
    (unwind-protect
        (progn
          (with-current-buffer buffer
            (canvas-emacs-autosave-mode 1)
            (insert "pending")
            (setq timer canvas-emacs-autosave-timer)
            (set-buffer-modified-p nil))
          (kill-buffer buffer)
          (should-not (memq timer timer-list))
          (sleep-for 0.6)
          (should (equal (with-temp-buffer (insert-file-contents file) (buffer-string)) "")))
      (when (buffer-live-p buffer) (kill-buffer buffer))
      (delete-file file))))
