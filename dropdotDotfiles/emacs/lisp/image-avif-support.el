;;; image-avif-support.el --- Register native AVIF image detection -*- lexical-binding: t; -*-

;;; Commentary:
;; Emacs 30's libheif decoder reads AVIF, but its image detection tables omit
;; AVIF.  Register the format once for all consumers of the image API, including
;; image-mode, inline images, previews, and folder avatars.

;;; Code:

(require 'image)
(require 'image-file)

(defun my/image-enable-avif ()
  "Register AVIF with an available native image decoder.
Prefer a dedicated AVIF decoder if this Emacs provides one, otherwise use
the HEIC/libheif decoder.  Preserve existing format detection rules."
  (when-let* ((type (cond ((image-type-available-p 'avif) 'avif)
                         ((image-type-available-p 'heic) 'heic))))
    ;; Header recognition also covers in-memory image data and files without
    ;; an extension.  Append so built-in detection keeps precedence.
    (add-to-list 'image-type-header-regexps
                 (cons "\\`....ftypavif" type) t)
    (add-to-list 'image-type-file-name-regexps
                 (cons "\\.[aA][vV][iI][fF]\\'" type) t)
    (add-to-list 'auto-mode-alist
                 '("\\.[aA][vV][iI][fF]\\'" . image-mode) t)
    (add-to-list 'image-file-name-extensions "avif" t)
    ;; An active file handler holds a regexp built from the extension list.
    (when auto-image-file-mode
      (auto-image-file-mode 1))
    type))

(my/image-enable-avif)

(provide 'image-avif-support)
;;; image-avif-support.el ends here
