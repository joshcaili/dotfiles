;;; dforderless-dired-relative-picker-test.el --- Tests for the fd/Wdired picker -*- lexical-binding: t; -*-

(require 'ert)
(require 'dforderless-dired-relative-picker)
(require 'dired)
(require 'dirvish)
(require 'evil)

(defvar minifiles--buffer-commands)
(defvar minifiles--route-async-buffer)

(defmacro dforderless-dired-relative-picker-test--with-tree (bindings &rest body)
  "Create temporary BINDINGS and evaluate BODY.

Each binding is (SYMBOL RELATIVE-PATH).  ROOT is bound to the tree root."
  (declare (indent 1) (debug (sexp body)))
  `(let ((root (file-name-as-directory
                (make-temp-file "dforderless-dired-relative-picker-" t))))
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

(ert-deftest dforderless-dired-relative-picker-is-an-interactive-command ()
  (should (featurep 'dforderless-dired-relative-picker))
  (should (commandp 'dforderless-dired-relative-picker)))

(ert-deftest dforderless-dired-relative-picker-is-routed-through-minifiles-owner ()
  "This picker must avoid rendering inside a Minifiles column, like every
other DF Orderless / live-search picker."
  (require 'minifiles)
  (should (memq 'dforderless-dired-relative-picker minifiles--buffer-commands)))

(ert-deftest dforderless-dired-relative-picker-start-defers-minifiles-route-finish ()
  "When Minifiles routes this command, its persistent workspace must mark
`minifiles--route-async-buffer' with the query buffer.  Otherwise
`minifiles--route-command' finishes the route -- and reclaims the owner
window -- the instant this command returns, which silently steals keyboard
focus away from the live \"Find:\" filter before the user can type anything."
  (skip-unless (executable-find "fd"))
  (dforderless-dired-relative-picker-test--with-tree
      ((only "f.txt"))
    (let (minifiles--route-async-buffer query result)
      (unwind-protect
          (progn
            (dforderless-dired-relative-picker--start root)
            (setq query dforderless-dired-relative-picker--active-query-buffer)
            (setq result (buffer-local-value
                          'dforderless-dired-relative-picker--result-buffer
                          query))
            (should (eq minifiles--route-async-buffer query)))
        (when (buffer-live-p query) (kill-buffer query))
        (when (buffer-live-p result) (kill-buffer result))
        (setq dforderless-dired-relative-picker--active-query-buffer nil)))))

(ert-deftest dforderless-dired-relative-picker-switches-search-files-and-directories ()
  (let ((switches (dforderless-dired-relative-picker--switches)))
    (should (member "--type=file" switches))
    (should (member "--type=directory" switches))
    (should-not (member "--hidden" switches))
    (should-not (member "--no-ignore" switches))
    (should-not (member "--no-ignore-vcs" switches))))

(ert-deftest dforderless-dired-relative-picker-prefix-length-splits-last-slash ()
  (should (= (dforderless-dired-relative-picker--prefix-length
              "sub/dir/foo.txt")
             8))
  (should (= (dforderless-dired-relative-picker--prefix-length "foo.txt") 0))
  (should (= (dforderless-dired-relative-picker--prefix-length "sub/dir") 4))
  (should (= (dforderless-dired-relative-picker--prefix-length
              "a/b/c/deep.org")
             6)))

(ert-deftest dforderless-dired-relative-picker-max-prefix-width-picks-widest ()
  (dforderless-dired-relative-picker-test--with-tree
      ((short "a/b.txt")
       (long "cc/dd/e.txt")
       (flat "f.txt"))
    (let ((buffer (dired-noselect
                   (cons root '("a/b.txt" "cc/dd/e.txt" "f.txt")))))
      (unwind-protect
          (with-current-buffer buffer
            (should
             (= (dforderless-dired-relative-picker--compute-max-prefix-width)
                (length "cc/dd/"))))
        (kill-buffer buffer)))))

(ert-deftest dforderless-dired-relative-picker-max-prefix-width-is-zero-when-flat ()
  (dforderless-dired-relative-picker-test--with-tree
      ((only "f.txt"))
    (let ((buffer (dired-noselect (cons root '("f.txt")))))
      (unwind-protect
          (with-current-buffer buffer
            (should
             (= (dforderless-dired-relative-picker--compute-max-prefix-width)
                0)))
        (kill-buffer buffer)))))

(ert-deftest dforderless-dired-relative-picker-column-pad-aligns-to-widest-prefix ()
  "Shorter prefixes pad out to the widest prefix, plus a fixed column gap.
The longest prefix still gets the gap, so the basename column never collides
with the path column."
  (let ((dforderless-dired-relative-picker--max-prefix-width
         (length "deep/nested/path/"))
        (dforderless-dired-relative-picker-column-gap 2))
    (should (= (dforderless-dired-relative-picker--column-pad
                (length "deep/nested/path/"))
               2))
    (should (= (dforderless-dired-relative-picker--column-pad
                (length "a/b/"))
               (+ 2 (- (length "deep/nested/path/") (length "a/b/")))))
    (should (= (dforderless-dired-relative-picker--column-pad 0)
               (+ 2 (length "deep/nested/path/"))))))

(ert-deftest dforderless-dired-relative-picker-basename-bounds-skip-prefix ()
  (dforderless-dired-relative-picker-test--with-tree
      ((nested "a/b/c.txt")
       (flat "z.txt"))
    (let ((buffer (dired-noselect (cons root '("a/b/c.txt" "z.txt")))))
      (unwind-protect
          (with-current-buffer buffer
            (dired-goto-file nested)
            (let ((bounds (dforderless-dired-relative-picker--basename-bounds)))
              (should bounds)
              (should (equal (buffer-substring-no-properties
                              (car bounds) (cdr bounds))
                             "c.txt")))
            (dired-goto-file flat)
            (let ((bounds (dforderless-dired-relative-picker--basename-bounds)))
              (should bounds)
              (should (equal (buffer-substring-no-properties
                              (car bounds) (cdr bounds))
                             "z.txt"))))
        (kill-buffer buffer)))))

(ert-deftest dforderless-dired-relative-picker-clamp-rejects-path-prefix ()
  "Point on the parent path, or past the filename, is moved onto the basename."
  (dforderless-dired-relative-picker-test--with-tree
      ((nested "a/b/c.txt"))
    (let ((buffer (dired-noselect (cons root '("a/b/c.txt")))))
      (unwind-protect
          (with-current-buffer buffer
            (dired-goto-file nested)
            (let ((bounds (dforderless-dired-relative-picker--basename-bounds)))
              (goto-char (dired-move-to-filename))
              (should (< (point) (car bounds)))
              (dforderless-dired-relative-picker--clamp-point)
              (should (= (point) (car bounds)))
              (goto-char (car bounds))
              (dforderless-dired-relative-picker--clamp-point)
              (should (= (point) (car bounds)))))
        (kill-buffer buffer)))))

(ert-deftest dforderless-relative-path-attribute-requires-hidden-details ()
  (let* ((entry (alist-get 'dforderless-relative-path dirvish--available-attrs))
         (pred (nth 2 entry)))
    (should entry)
    (with-temp-buffer
      (setq-local dirvish--props '((:fd-info . t)))
      (setq-local dired-hide-details-mode nil)
      (should-not (eval pred '((win-width . 80))))
      (setq-local dired-hide-details-mode t)
      (should (eval pred '((win-width . 80)))))))

(ert-deftest dforderless-relative-path-attribute-requires-fd-info ()
  (let* ((entry (alist-get 'dforderless-relative-path dirvish--available-attrs))
         (pred (nth 2 entry)))
    (with-temp-buffer
      (setq-local dired-hide-details-mode t)
      (setq-local dirvish--props nil)
      (should-not (eval pred '((win-width . 80)))))))

(provide 'dforderless-dired-relative-picker-test)
;;; dforderless-dired-relative-picker-test.el ends here
