;;; dired-basename-navigation.el --- Basename motions for Dired -*- lexical-binding: t; -*-

;; This file is not part of GNU Emacs.

;;; Commentary:

;; Dired can display explicit or recursive entries containing parent paths.
;; These motions retain access to both useful positions: the ordinary filename
;; start and the start of the final path component.

;;; Code:

(require 'dired)

(defun my/dired-move-to-basename ()
  "Move point to the start of the final path component on this Dired row."
  (interactive)
  (unless (dired-move-to-filename)
    (user-error "No filename on this line"))
  (let ((begin (point)))
    (dired-move-to-end-of-filename t)
    (let ((end (point)))
      (goto-char end)
      (if (search-backward "/" begin t)
          (forward-char)
        (goto-char begin)))))

(defun my/dired-next-line-to-basename (count)
  "Move down COUNT Dired rows and land at each row's basename start."
  (interactive "p")
  (dired-next-line count)
  (my/dired-move-to-basename))

(defun my/dired-previous-line-to-basename (count)
  "Move up COUNT Dired rows and land at each row's basename start."
  (interactive "p")
  (dired-previous-line count)
  (my/dired-move-to-basename))

(provide 'dired-basename-navigation)
;;; dired-basename-navigation.el ends here
