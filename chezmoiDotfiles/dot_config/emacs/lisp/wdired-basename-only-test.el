;;; wdired-basename-only-test.el --- Tests for basename-only Wdired -*- lexical-binding: t; -*-

(require 'ert)
(require 'wdired-basename-only)

(defmacro my/wdired-basename-only-test--with-tree (bindings &rest body)
  "Create temporary BINDINGS and evaluate BODY.

Each binding is (SYMBOL RELATIVE-PATH KIND), where KIND is `file' or
`directory'.  ROOT is bound to the temporary root directory."
  (declare (indent 1) (debug (sexp body)))
  `(let ((root (file-name-as-directory
                (make-temp-file "wdired-basename-only-" t))))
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

(defun my/wdired-basename-only-test--open (root relative-path)
  "Open RELATIVE-PATH beneath ROOT as an explicit Wdired listing."
  (let ((buffer (dired-noselect (cons root (list relative-path)))))
    (with-current-buffer buffer
      (wdired-change-to-wdired-mode)
      (goto-char (point-min))
      (dired-goto-file (expand-file-name relative-path root))
      ;; Force Wdired's normal lazy preprocessing without changing text.
      (wdired--before-change-fn (point) (point)))
    buffer))

(defun my/wdired-basename-only-test--positions (buffer)
  "Return (BEGIN BASENAME-START END) for BUFFER's current Wdired row."
  (with-current-buffer buffer
    (pcase-let* ((`(,begin . ,end)
                  (my/wdired-basename-only--filename-bounds))
                 (basename-start
                  (my/wdired-basename-only--basename-start begin end)))
      (list begin basename-start end))))

(defun my/wdired-basename-only-test--abort-and-kill (buffer)
  "Abort Wdired changes in BUFFER, then kill it."
  (when (buffer-live-p buffer)
    (with-current-buffer buffer
      (when (derived-mode-p 'wdired-mode)
        (wdired-abort-changes))
      (set-buffer-modified-p nil))
    (kill-buffer buffer)))

(ert-deftest my/wdired-basename-only-protects-file-parent-prefix ()
  (my/wdired-basename-only-test--with-tree
      ((file "parent with spaces/nested/item.png" file))
    (let ((buffer
           (my/wdired-basename-only-test--open
            root "parent with spaces/nested/item.png")))
      (unwind-protect
          (pcase-let ((`(,begin ,basename-start ,end)
                       (my/wdired-basename-only-test--positions buffer)))
            (with-current-buffer buffer
              (should (equal (buffer-substring-no-properties
                              begin basename-start)
                             "parent with spaces/nested/"))
              (should (equal (buffer-substring-no-properties
                              basename-start end)
                             "item.png"))
              (should (get-text-property begin 'read-only))
              (should-not (get-text-property basename-start 'read-only))
              (goto-char basename-start)
              (should-error (delete-char -1) :type 'text-read-only)
              (goto-char basename-start)
              (insert "renamed-")
              (should (equal (wdired-get-filename nil nil)
                             (expand-file-name
                              "parent with spaces/nested/renamed-item.png"
                              root)))))
        (my/wdired-basename-only-test--abort-and-kill buffer)))))

(ert-deftest my/wdired-basename-only-protects-directory-parent-prefix ()
  (my/wdired-basename-only-test--with-tree
      ((directory "folders/test" directory))
    (let ((buffer
           (my/wdired-basename-only-test--open root "folders/test")))
      (unwind-protect
          (pcase-let ((`(,begin ,basename-start ,end)
                       (my/wdired-basename-only-test--positions buffer)))
            (with-current-buffer buffer
              (should (equal (buffer-substring-no-properties
                              begin basename-start)
                             "folders/"))
              (should (equal (buffer-substring-no-properties
                              basename-start end)
                             "test"))
              (should (get-text-property (1- basename-start) 'read-only))
              (should-not (get-text-property basename-start 'read-only))))
        (my/wdired-basename-only-test--abort-and-kill buffer)))))

(ert-deftest my/wdired-basename-only-leaves-simple-name-editable ()
  (my/wdired-basename-only-test--with-tree
      ((file "item.png" file))
    (let ((buffer (my/wdired-basename-only-test--open root "item.png")))
      (unwind-protect
          (pcase-let ((`(,begin ,basename-start ,end)
                       (my/wdired-basename-only-test--positions buffer)))
            (with-current-buffer buffer
              (should (= begin basename-start))
              (should-not (get-text-property begin 'read-only))
              (delete-region begin end)
              (goto-char begin)
              (insert "other.png")
              (should (equal (wdired-get-filename nil nil)
                             (expand-file-name "other.png" root)))))
        (my/wdired-basename-only-test--abort-and-kill buffer)))))

(ert-deftest my/wdired-basename-only-successful-rename-stays-in-parent ()
  (my/wdired-basename-only-test--with-tree
      ((file "folders/item.png" file))
    (let ((buffer
           (my/wdired-basename-only-test--open root "folders/item.png"))
          (renamed (expand-file-name "folders/renamed.png" root)))
      (unwind-protect
          (progn
            (pcase-let ((`(,_begin ,basename-start ,end)
                         (my/wdired-basename-only-test--positions buffer)))
              (with-current-buffer buffer
                (delete-region basename-start end)
                (goto-char basename-start)
                (insert "renamed.png")
                (wdired-finish-edit)))
            (should-not (file-exists-p file))
            (should (file-exists-p renamed))
            (should (with-current-buffer buffer
                      (derived-mode-p 'dired-mode)))
            (should-not (with-current-buffer buffer
                          (text-property-not-all
                           (point-min) (point-max) 'read-only nil))))
        (when (buffer-live-p buffer)
          (set-buffer-modified-p nil)
          (kill-buffer buffer))))))

(ert-deftest my/wdired-basename-only-rejects-empty-prefixed-name ()
  (my/wdired-basename-only-test--with-tree
      ((file "folders/item.png" file))
    (let ((buffer
           (my/wdired-basename-only-test--open root "folders/item.png")))
      (unwind-protect
          (pcase-let ((`(,_begin ,basename-start ,end)
                       (my/wdired-basename-only-test--positions buffer)))
            (with-current-buffer buffer
              (delete-region basename-start end)
              (let ((error (should-error (wdired-finish-edit)
                                         :type 'user-error)))
                (should (equal (error-message-string error)
                               "Filename cannot be empty")))
              (should (derived-mode-p 'wdired-mode))
              (should (= (point) basename-start))
              (should (file-exists-p file))))
        (my/wdired-basename-only-test--abort-and-kill buffer)))))

(ert-deftest my/wdired-basename-only-rejects-empty-simple-name ()
  (my/wdired-basename-only-test--with-tree
      ((file "item.png" file))
    (let ((buffer (my/wdired-basename-only-test--open root "item.png")))
      (unwind-protect
          (pcase-let ((`(,begin ,_basename-start ,end)
                       (my/wdired-basename-only-test--positions buffer)))
            (with-current-buffer buffer
              (delete-region begin end)
              (should-error (wdired-finish-edit) :type 'user-error)
              (should (derived-mode-p 'wdired-mode))
              (should (file-exists-p file))))
        (my/wdired-basename-only-test--abort-and-kill buffer)))))

(ert-deftest my/wdired-basename-only-abort-removes-protection ()
  (my/wdired-basename-only-test--with-tree
      ((file "folders/item.png" file))
    (let ((buffer
           (my/wdired-basename-only-test--open root "folders/item.png")))
      (unwind-protect
          (with-current-buffer buffer
            (should (text-property-not-all
                     (point-min) (point-max) 'read-only nil))
            (wdired-abort-changes)
            (should (derived-mode-p 'dired-mode))
            (should-not (text-property-not-all
                         (point-min) (point-max) 'read-only nil)))
        (when (buffer-live-p buffer)
          (set-buffer-modified-p nil)
          (kill-buffer buffer))))))

(provide 'wdired-basename-only-test)
;;; wdired-basename-only-test.el ends here
