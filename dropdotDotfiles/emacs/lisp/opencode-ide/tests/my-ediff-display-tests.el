;;; my-ediff-display-tests.el --- Ordinary Ediff presentation tests -*- lexical-binding: t; -*-
(require 'ert)
(require 'my-ediff-display)

(ert-deftest my-ediff-ordinary-comparison-attaches-and-cleans-up ()
  (save-window-excursion
    (let ((left (generate-new-buffer " *ordinary ediff A*"))
          (right (generate-new-buffer " *ordinary ediff B*"))
          (ediff-window-setup-function #'ediff-setup-windows-plain)
          (ediff-grab-mouse nil) (ediff-force-faces t) control state)
      (unwind-protect
          (progn
            (with-current-buffer left (insert "same\nold\ntail\n"))
            (with-current-buffer right (insert "same\nnew\nextra\ntail\n"))
            (setq control (ediff-buffers left right))
            (with-current-buffer control
              (should (eq ediff-split-window-function #'split-window-horizontally))
              (should opencode-ide-diff-colors--ediff-p)
              (should opencode-ide-review-display-mode)
              (setq state opencode-ide-review-display--state)
              (should (eq (overlay-get ediff-current-diff-overlay-A 'face)
                          'opencode-ide-diff-modified-current))
              (opencode-ide-review-display-attach control)
              (should (eq state opencode-ide-review-display--state))
              (ediff-really-quit nil))
            (should-not (opencode-ide-review-display-state-enabled state))
            (dolist (buffer (list left right))
              (with-current-buffer buffer
                (should-not opencode-ide-review-display--controls)
                (should-not opencode-ide-review-display--states))))
        (when (buffer-live-p control) (kill-buffer control))
        (dolist (buffer (list left right)) (when (buffer-live-p buffer) (kill-buffer buffer)))))))

(ert-deftest my-ediff-excludes-three-way-and-merge-jobs ()
  (with-temp-buffer
    (setq major-mode 'ediff-mode)
    (let ((ediff-3way-job t) (ediff-merge-job nil))
      (should-not (my/ediff-two-pane-p)))
    (let ((ediff-3way-job nil) (ediff-merge-job t))
      (should-not (my/ediff-two-pane-p)))))

(provide 'my-ediff-display-tests)
