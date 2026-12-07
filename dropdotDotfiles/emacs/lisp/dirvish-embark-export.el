;;; dirvish-embark-export.el --- Exact filesystem exports in Dirvish -*- lexical-binding: t; -*-

;; Embark exports filesystem candidates by passing `dired-noselect' an
;; explicit list of the form (ROOT ITEM...).  Dirvish normally caches buffers
;; by ROOT alone, which can make a later explicit-list request return an
;; ordinary cached root buffer and discard ITEMs.  Use an isolated Dirvish
;; session for explicit lists so they remain exact and retain Dirvish features.

(require 'cl-lib)
(require 'dirvish)
(require 'embark)

(defun my/dirvish-explicit-list-new-session-a
    (original dired-function directory-or-list &rest arguments)
  "Give explicit DIRECTORY-OR-LIST requests a fresh Dirvish session.

ORIGINAL is `dirvish-dired-noselect-a' and DIRED-FUNCTION is the
underlying `dired-noselect' implementation.  String directory requests
retain Dirvish's normal session and root-buffer reuse behavior."
  (if (consp directory-or-list)
      ;; The temporary buffer guarantees that `dirvish-curr' is nil.  Hiding
      ;; existing sessions from the subsequent lookup makes Dirvish construct
      ;; a session whose root buffer is the requested explicit Dired listing.
      (with-temp-buffer
        (cl-letf (((symbol-function 'dirvish--get-session)
                   (lambda (&rest _ignored) nil)))
          (apply original dired-function directory-or-list arguments)))
    (apply original dired-function directory-or-list arguments)))

(unless (advice-member-p #'my/dirvish-explicit-list-new-session-a
                         'dirvish-dired-noselect-a)
  (advice-add 'dirvish-dired-noselect-a :around
              #'my/dirvish-explicit-list-new-session-a))

;; Most filesystem completion tables use the `file' category, even when every
;; candidate is a directory.  Also support pickers which distinguish a
;; dedicated `directory' category.
(setf (alist-get 'directory embark-exporters-alist)
      'embark-export-dired)

(provide 'dirvish-embark-export)
;;; dirvish-embark-export.el ends here
