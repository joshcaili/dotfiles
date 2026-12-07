;;; markdown-modern-emphasis.el --- Visible Markdown emphasis -*- lexical-binding: t; -*-

(require 'face-remap)

(defvar-local my/markdown-modern-prose-face-cookie nil)

(defun my/markdown-modern-regular-prose ()
  "Use regular prose so Markdown's bold face has a visible weight contrast."
  (when my/markdown-modern-prose-face-cookie
    (face-remap-remove-relative my/markdown-modern-prose-face-cookie))
  (setq my/markdown-modern-prose-face-cookie
        (face-remap-add-relative 'default :weight 'normal)))

(with-eval-after-load 'markdown-modern
  ;; Inheriting `default' also inherits its background, covering hl-line.
  (custom-theme-set-faces
   'user
   '(markdown-modern-bold ((t (:inherit nil :weight bold
                              :background unspecified :foreground unspecified))))
   '(markdown-modern-bold-italic ((t (:inherit nil :weight bold :slant italic
                                     :background unspecified :foreground unspecified)))))
  (add-hook 'markdown-modern-mode-hook #'my/markdown-modern-regular-prose)
  (dolist (buffer (buffer-list))
    (with-current-buffer buffer
      (when (derived-mode-p 'markdown-modern-mode)
        (my/markdown-modern-regular-prose)))))

(provide 'markdown-modern-emphasis)
;;; markdown-modern-emphasis.el ends here
