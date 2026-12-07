;;; dired-basename-navigation-test.el --- Tests for basename motions -*- lexical-binding: t; -*-

(require 'ert)
(require 'dired-basename-navigation)

(defmacro my/dired-basename-navigation-test--with-tree (bindings &rest body)
  "Create temporary BINDINGS and evaluate BODY.

Each binding is (SYMBOL RELATIVE-PATH).  ROOT is bound to the tree root."
  (declare (indent 1) (debug (sexp body)))
  `(let ((root (file-name-as-directory
                (make-temp-file "dired-basename-navigation-" t))))
     (unwind-protect
         (let ,(mapcar
                (pcase-lambda (`(,symbol ,path))
                  `(,symbol (expand-file-name ,path root)))
                bindings)
           ,@(mapcar
              (pcase-lambda (`(,symbol ,_path))
                `(progn
                   (make-directory (file-name-directory ,symbol) t)
                   (write-region "test" nil ,symbol nil 'silent)))
              bindings)
           ,@body)
       (delete-directory root t))))

(ert-deftest my/dired-move-to-basename-keeps-parent-path-visible ()
  (my/dired-basename-navigation-test--with-tree
      ((file "parent/nested/item.png"))
    (let ((buffer (dired-noselect (cons root '("parent/nested/item.png")))))
      (unwind-protect
          (with-current-buffer buffer
            (dired-goto-file file)
            (my/dired-move-to-basename)
            (should (looking-at "item\\.png"))
            (let ((basename-start (point)))
              (dired-move-to-filename)
              (should (equal (buffer-substring-no-properties
                              (point) basename-start)
                             "parent/nested/"))))
        (kill-buffer buffer)))))

(ert-deftest my/dired-line-motions-land-on-the-next-basename ()
  (my/dired-basename-navigation-test--with-tree
      ((first "first/item.png")
       (second "second/other.js"))
    (let ((buffer (dired-noselect
                   (cons root '("first/item.png" "second/other.js")))))
      (unwind-protect
          (with-current-buffer buffer
            (dired-goto-file first)
            (my/dired-move-to-basename)
            (should (looking-at "item\\.png"))
            (my/dired-next-line-to-basename 1)
            (should (looking-at "other\\.js"))
            (my/dired-previous-line-to-basename 1)
            (should (looking-at "item\\.png")))
        (kill-buffer buffer)))))

(provide 'dired-basename-navigation-test)
;;; dired-basename-navigation-test.el ends here
