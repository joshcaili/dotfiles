;;; my-ediff-display.el --- Shared two-pane Ediff presentation -*- lexical-binding: t; -*-

(require 'ediff)
(require 'opencode-ide-review-display)

(defun my/ediff-two-pane-p ()
  "Return non-nil in a two-way comparison control buffer."
  (and (derived-mode-p 'ediff-mode)
       (not ediff-3way-job) (not ediff-merge-job)))

(defun my/ediff-side-by-side ()
  "Arrange two-way comparisons side by side."
  (when (my/ediff-two-pane-p)
    (setq-local ediff-split-window-function #'split-window-horizontally)))

(defun my/ediff-attach-presentation ()
  "Apply the shared OpenCode presentation to a two-way comparison."
  (when (my/ediff-two-pane-p)
    (opencode-ide-review-display-attach (current-buffer))))

(add-hook 'ediff-before-setup-windows-hook #'my/ediff-side-by-side)
(add-hook 'ediff-startup-hook #'my/ediff-attach-presentation)

(provide 'my-ediff-display)
