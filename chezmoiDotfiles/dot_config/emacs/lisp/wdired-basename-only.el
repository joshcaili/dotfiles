;;; wdired-basename-only.el --- Restrict Wdired edits to basenames -*- lexical-binding: t; -*-

;; This file is not part of GNU Emacs.

;;; Commentary:

;; Explicit and recursive Dired buffers can display entries such as
;; "parent/child.txt".  Wdired normally makes that entire displayed path
;; editable, allowing an accidental edit to move the entry to another parent.
;; Keep the displayed parent prefix read-only and leave only the final path
;; component editable.

;;; Code:

(require 'cl-lib)
(require 'dired)
(require 'wdired)

(defun my/wdired-basename-only--filename-bounds ()
  "Return the current row's displayed filename bounds, or nil.

The returned cons is (BEGIN . END), excluding any `-F' classifier."
  (save-excursion
    (when (dired-move-to-filename)
      (let ((begin (point)))
        (dired-move-to-end-of-filename t)
        (cons begin (point))))))

(defun my/wdired-basename-only--basename-start (begin end)
  "Return the basename start between displayed filename BEGIN and END."
  (save-excursion
    (goto-char end)
    (if (search-backward "/" begin t)
        (1+ (point))
      begin)))

(defun my/wdired-basename-only--protect-parent (&rest _ignored)
  "Protect the current Wdired row's displayed parent path.

This runs after `wdired--preprocess-files', before the user's first edit
to the row."
  (when-let* ((bounds (my/wdired-basename-only--filename-bounds))
              (begin (car bounds))
              (end (cdr bounds))
              (basename-start
               (my/wdired-basename-only--basename-start begin end))
              ((> basename-start begin)))
    (let ((inhibit-read-only t))
      (with-silent-modifications
        (put-text-property begin basename-start 'read-only t)
        ;; Do not copy `read-only' from the final slash into text inserted at
        ;; the beginning of the basename.
        (add-text-properties
         (1- basename-start) basename-start
         '(rear-nonsticky (read-only)))))))

(defun my/wdired-basename-only--restore-properties-a (original &rest arguments)
  "Let Wdired run ORIGINAL metadata repair across protected prefixes.

ARGUMENTS are the change bounds supplied to
`wdired--restore-properties'.  User edits remain subject to the
`read-only' properties; only Wdired's internal after-change repair runs
with them inhibited."
  (let ((inhibit-read-only t))
    (apply original arguments)))

(defun my/wdired-basename-only--empty-row-position ()
  "Return the first edited row whose final component is empty, or nil."
  (save-excursion
    (goto-char (point-min))
    (catch 'empty
      (while (not (eobp))
        (when (and (wdired--line-preprocessed-p)
                   (ignore-errors (wdired-get-filename nil t)))
          (when-let* ((bounds (my/wdired-basename-only--filename-bounds))
                      (begin (car bounds))
                      (end (cdr bounds)))
            (when (= (my/wdired-basename-only--basename-start begin end) end)
              (throw 'empty end))))
        (forward-line 1))
      nil)))

(defun my/wdired-basename-only--validate-before-finish (&rest _ignored)
  "Reject an empty final path component before Wdired changes files."
  (when-let* ((position (my/wdired-basename-only--empty-row-position)))
    (goto-char position)
    (user-error "Filename cannot be empty")))

(unless (advice-member-p #'my/wdired-basename-only--protect-parent
                         'wdired--preprocess-files)
  (advice-add 'wdired--preprocess-files :after
              #'my/wdired-basename-only--protect-parent))

(unless (advice-member-p #'my/wdired-basename-only--restore-properties-a
                         'wdired--restore-properties)
  (advice-add 'wdired--restore-properties :around
              #'my/wdired-basename-only--restore-properties-a))

(unless (advice-member-p #'my/wdired-basename-only--validate-before-finish
                         'wdired-finish-edit)
  (advice-add 'wdired-finish-edit :before
              #'my/wdired-basename-only--validate-before-finish))

(provide 'wdired-basename-only)
;;; wdired-basename-only.el ends here
