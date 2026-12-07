;;; dirvish-embark-export-test.el --- Tests for filesystem exports -*- lexical-binding: t; -*-

(require 'ert)
(require 'dirvish-embark-export)
(require 'wdired-basename-only)

(defmacro my/dirvish-embark-export-test--with-root (bindings &rest body)
  "Create a temporary filesystem tree described by BINDINGS, then run BODY.

BINDINGS is a list of (SYMBOL RELATIVE-PATH KIND), where KIND is either
`file' or `directory'."
  (declare (indent 1) (debug (sexp body)))
  `(let ((root (file-name-as-directory
                (make-temp-file "dirvish-embark-export-" t))))
     (unwind-protect
         (let ,(mapcar
                (pcase-lambda (`(,symbol ,path ,_kind))
                  `(,symbol (expand-file-name ,path root)))
                bindings)
           ,@(mapcar
              (pcase-lambda (`(,symbol ,_path ,kind))
                (pcase kind
                  ('file `(progn
                            (make-directory (file-name-directory ,symbol) t)
                            (write-region "test" nil ,symbol nil 'silent)))
                  ('directory `(make-directory ,symbol t))))
              bindings)
           ,@body)
       (delete-directory root t))))

(defun my/dirvish-embark-export-test--listed-p (buffer path)
  "Return non-nil when BUFFER contains a Dired entry for PATH."
  (with-current-buffer buffer
    (save-excursion
      (goto-char (point-min))
      (dired-goto-file path))))

(defun my/dirvish-embark-export-test--kill (buffer)
  "Kill BUFFER and remove only its associated test Dirvish session."
  (when (buffer-live-p buffer)
    (let ((session (with-current-buffer buffer (dirvish-curr))))
      (kill-buffer buffer)
      (when session
        (mapc (lambda (candidate)
                (when (buffer-live-p candidate) (kill-buffer candidate)))
              (append (dv-preview-buffers session)
                      (dv-special-buffers session)))
        (remhash (dv-id session) dirvish--sessions)))))

(ert-deftest my/dirvish-explicit-list-preserves-files-with-cached-root ()
  (my/dirvish-embark-export-test--with-root
      ((first "one/test-one.txt" file)
       (second "two/test-two.txt" file)
       (unrelated "unrelated.txt" file))
    (let ((was-enabled dirvish-override-dired-mode)
          ordinary exported)
      (unwind-protect
          (progn
            (dirvish-override-dired-mode 1)
            (setq ordinary (dired-noselect root)
                  exported
                  (dired-noselect
                   (cons root (list (file-relative-name first root)
                                    (file-relative-name second root)))))
            (should-not (eq ordinary exported))
            (should (consp (buffer-local-value 'dired-directory exported)))
            (should (my/dirvish-embark-export-test--listed-p exported first))
            (should (my/dirvish-embark-export-test--listed-p exported second))
            (should-not
             (my/dirvish-embark-export-test--listed-p exported unrelated))
            (should (with-current-buffer exported (dirvish-curr))))
        (my/dirvish-embark-export-test--kill exported)
        (when (buffer-live-p ordinary) (kill-buffer ordinary))
        (unless was-enabled (dirvish-override-dired-mode -1))))))

(ert-deftest my/dirvish-explicit-list-supports-directories-and-mixed-items ()
  (my/dirvish-embark-export-test--with-root
      ((file "files/result.txt" file)
       (directory "directories/result" directory)
       (unrelated "not-selected.txt" file))
    (let ((was-enabled dirvish-override-dired-mode)
          directories mixed)
      (unwind-protect
          (progn
            (dirvish-override-dired-mode 1)
            (setq directories
                  (dired-noselect
                   (cons root (list (file-relative-name directory root))))
                  mixed
                  (dired-noselect
                   (cons root (mapcar (lambda (path)
                                        (file-relative-name path root))
                                      (list file directory)))))
            (should (my/dirvish-embark-export-test--listed-p
                     directories directory))
            (should (with-current-buffer directories (dirvish-curr)))
            (should (my/dirvish-embark-export-test--listed-p mixed file))
            (should (my/dirvish-embark-export-test--listed-p mixed directory))
            (should-not
             (my/dirvish-embark-export-test--listed-p mixed unrelated))
            (should (with-current-buffer mixed (dirvish-curr))))
        (my/dirvish-embark-export-test--kill directories)
        (my/dirvish-embark-export-test--kill mixed)
        (unless was-enabled (dirvish-override-dired-mode -1))))))

(ert-deftest my/dirvish-explicit-list-exports-remain-distinct ()
  (my/dirvish-embark-export-test--with-root
      ((first "first.txt" file)
       (second "second.txt" file))
    (let ((was-enabled dirvish-override-dired-mode)
          first-buffer second-buffer)
      (unwind-protect
          (progn
            (dirvish-override-dired-mode 1)
            (setq first-buffer (dired-noselect (cons root '("first.txt")))
                  second-buffer (dired-noselect (cons root '("second.txt"))))
            (should-not (eq first-buffer second-buffer))
            (should (my/dirvish-embark-export-test--listed-p
                     first-buffer first))
            (should-not (my/dirvish-embark-export-test--listed-p
                         first-buffer second))
            (should (my/dirvish-embark-export-test--listed-p
                     second-buffer second))
            (should-not (my/dirvish-embark-export-test--listed-p
                         second-buffer first)))
        (my/dirvish-embark-export-test--kill first-buffer)
        (my/dirvish-embark-export-test--kill second-buffer)
        (unless was-enabled (dirvish-override-dired-mode -1))))))

(ert-deftest my/dirvish-string-directory-keeps-normal-cache-reuse ()
  (my/dirvish-embark-export-test--with-root ()
    (let ((was-enabled dirvish-override-dired-mode)
          first second)
      (unwind-protect
          (progn
            (dirvish-override-dired-mode 1)
            (setq first (dired-noselect root)
                  second (dired-noselect root))
            (should (eq first second)))
        (when (buffer-live-p first) (kill-buffer first))
        (unless was-enabled (dirvish-override-dired-mode -1))))))

(ert-deftest my/embark-filesystem-exporter-routing-is-specific ()
  (should (eq (alist-get 'file embark-exporters-alist)
              'embark-export-dired))
  (should (eq (alist-get 'directory embark-exporters-alist)
              'embark-export-dired))
  (should (eq (alist-get 'buffer embark-exporters-alist)
              'embark-export-ibuffer))
  (should (eq (alist-get 'bookmark embark-exporters-alist)
              'embark-export-bookmarks))
  (should (eq (alist-get t embark-exporters-alist)
              'embark-collect)))

(ert-deftest my/embark-export-dired-uses-an-exact-dirvish-list ()
  (my/dirvish-embark-export-test--with-root
      ((first "one/selected.txt" file)
       (second "two/selected-directory" directory)
       (unrelated "unrelated.txt" file))
    (let ((was-enabled dirvish-override-dired-mode)
          exported)
      (unwind-protect
          (progn
            (dirvish-override-dired-mode 1)
            (cl-letf (((symbol-function 'pop-to-buffer)
                       (lambda (buffer &rest _ignored)
                         (setq exported (get-buffer buffer)))))
              (embark-export-dired (list first second)))
            (should (buffer-live-p exported))
            (should (my/dirvish-embark-export-test--listed-p exported first))
            (should (my/dirvish-embark-export-test--listed-p exported second))
            (should-not
             (my/dirvish-embark-export-test--listed-p exported unrelated))
            (should (with-current-buffer exported (dirvish-curr))))
        (my/dirvish-embark-export-test--kill exported)
        (unless was-enabled (dirvish-override-dired-mode -1))))))

(ert-deftest my/embark-export-dirvish-wdired-protects-parent-path ()
  (my/dirvish-embark-export-test--with-root
      ((file "folders/item.png" file)
       (other "another/place.txt" file))
    (let ((was-enabled dirvish-override-dired-mode)
          exported)
      (unwind-protect
          (progn
            (dirvish-override-dired-mode 1)
            (cl-letf (((symbol-function 'pop-to-buffer)
                       (lambda (buffer &rest _ignored)
                         (setq exported (get-buffer buffer)))))
              (embark-export-dired (list file other)))
            (with-current-buffer exported
              (wdired-change-to-wdired-mode)
              (goto-char (point-min))
              (dired-goto-file file)
              (wdired--before-change-fn (point) (point))
              (pcase-let* ((`(,begin . ,end)
                            (my/wdired-basename-only--filename-bounds))
                           (basename-start
                            (my/wdired-basename-only--basename-start
                             begin end)))
                (should (equal (buffer-substring-no-properties
                                begin basename-start)
                               "folders/"))
                (should (get-text-property begin 'read-only))
                (should-not
                 (get-text-property basename-start 'read-only)))))
        (when (buffer-live-p exported)
          (with-current-buffer exported
            (when (derived-mode-p 'wdired-mode)
              (wdired-abort-changes))))
        (my/dirvish-embark-export-test--kill exported)
        (unless was-enabled (dirvish-override-dired-mode -1))))))

(provide 'dirvish-embark-export-test)
;;; dirvish-embark-export-test.el ends here
