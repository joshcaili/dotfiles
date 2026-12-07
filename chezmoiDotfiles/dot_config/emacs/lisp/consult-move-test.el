;;; consult-move-test.el --- Tests for Consult move -*- lexical-binding: t; -*-

(require 'ert)
(require 'consult-move)

(defmacro consult-move-test--with-tree (&rest body)
  "Create a temporary project and House tree, then evaluate BODY."
  (declare (indent 0))
  `(let* ((temporary-root (make-temp-file "consult-move-test-" t))
          (project-root (expand-file-name "Project/" temporary-root))
          (my/house-dired-root (expand-file-name "House/" project-root))
          (my/house-dired-icons-root (expand-file-name "icons/" temporary-root))
          (my/house-dired-placeholder
           (expand-file-name "icons/_templates/placeholder.png" temporary-root)))
     (unwind-protect
         (progn
           (make-directory my/house-dired-root t)
           (make-directory (file-name-directory my/house-dired-placeholder) t)
           (write-region "placeholder" nil my/house-dired-placeholder nil 'silent)
           ,@body)
       (delete-directory temporary-root t))))

(ert-deftest consult-move-is-an-interactive-command ()
  (should (featurep 'consult-move))
  (should (commandp 'consult-move))
  (should (commandp 'consult-move-embark)))

(ert-deftest consult-move-embark-action-keeps-chmod-and-uses-uppercase-m ()
  (should (eq (lookup-key embark-file-map (kbd "m")) #'chmod))
  (should (eq (lookup-key embark-file-map (kbd "M")) #'consult-move-embark)))

(ert-deftest consult-move-candidate-prefix-is-house-only ()
  (consult-move-test--with-tree
    (let* ((house-folder (expand-file-name "Kitchen/" my/house-dired-root))
           (plain-folder (expand-file-name "Other/" project-root))
           (consult-move--root project-root))
      (make-directory house-folder t)
      (make-directory plain-folder t)
      (cl-letf (((symbol-function #'my/house-dired-icon-for-folder)
                 (lambda (_) "/tmp/icon.png"))
                ((symbol-function #'my/house-dired--image-string)
                 (lambda (_) "AVATAR")))
        (let ((my/house-show-avatars t))
          (should (string-prefix-p
                   "AVATAR" (consult-move--candidate-prefix "House/Kitchen/")))
          (should-not (consult-move--candidate-prefix "Other/")))))))

(ert-deftest consult-move-house-files-remain-vanilla ()
  (consult-move-test--with-tree
    (let ((house-file (expand-file-name "note.txt" my/house-dired-root))
          (consult-move--root project-root))
      (write-region "note" nil house-file nil 'silent)
      (should-not (consult-move--candidate-prefix "House/note.txt")))))

(ert-deftest consult-move-picker-uses-selected-window-and-scoped-style ()
  (let (action styles category-overrides settings)
    (let ((this-command 'consult-move))
      (consult-move--call-with-picker
       default-directory
       (lambda ()
         (setq action vertico-buffer-display-action
               styles completion-styles
               category-overrides completion-category-overrides
               settings (alist-get 'consult-move
                                    vertico-multiform-commands)))))
    (should (equal action '(display-buffer-same-window)))
    (should (equal styles '(consult-move-orderless-path)))
    (should (equal category-overrides
                   '((file (styles consult-move-orderless-path)))))
    (should (eq (car settings) 'buffer))))

(defun consult-move-test--path-match-p (query candidate)
  "Return non-nil when QUERY path-matches CANDIDATE."
  (consult-move-orderless-path-match-p
   (mapcar (lambda (level) (cdr (orderless-compile level)))
           (split-string query "/" nil))
   (split-string candidate "/" nil)))

(ert-deftest consult-move-orderless-path-is-ordered-and-skip-aware ()
  (let ((candidate "src/floor one/kitchen-notes.org"))
    (should (consult-move-test--path-match-p "kitchen" candidate))
    (should (consult-move-test--path-match-p "src/kitchen" candidate))
    (should (consult-move-test--path-match-p "src/one floor" candidate))
    (should (consult-move-test--path-match-p "src/note kitchen" candidate))
    (should-not (consult-move-test--path-match-p "src/kitchen/floor" candidate))))

(ert-deftest consult-move-orderless-highlights-skipped-path-components ()
  (let* ((orderless-match-faces
          [orderless-match-face-0 orderless-match-face-1])
         (query-levels
          (mapcar (lambda (level) (cdr (orderless-compile level)))
                  '("src" "note kitchen")))
         (highlighted
          (consult-move-orderless-path-highlight
           query-levels "src/floor one/kitchen-notes.org")))
    (should (eq (get-text-property 0 'face highlighted)
                'orderless-match-face-0))
    (should (eq (get-text-property 14 'face highlighted)
                'orderless-match-face-1))
    (should (eq (get-text-property 22 'face highlighted)
                'orderless-match-face-0))))

(ert-deftest consult-move-fd-enumerates-source-and-directory-sets ()
  (consult-move-test--with-tree
    (let ((folder (expand-file-name "Folder/" project-root))
          (file (expand-file-name "note.txt" project-root)))
      (make-directory folder t)
      (write-region "note" nil file nil 'silent)
      (let ((source-candidates (consult-move--fd-candidates project-root))
            (directory-candidates
             (consult-move--fd-candidates project-root t t)))
        (should (member "Folder/" source-candidates))
        (should (member "note.txt" source-candidates))
        (should (equal (car directory-candidates) "./"))
        (should (member "Folder/" directory-candidates))
        (should-not (member "note.txt" directory-candidates))))))

(ert-deftest consult-move-source-uses-static-candidates-with-consult-read ()
  (let (enumeration-arguments read-collection read-options)
    (cl-letf (((symbol-function #'consult-move--fd-candidates)
               (lambda (&rest arguments)
                 (setq enumeration-arguments arguments)
                 '("src/" "src/file.txt")))
              ((symbol-function #'consult--read)
               (lambda (collection &rest options)
                 (setq read-collection collection read-options options)
                 "src/file.txt")))
      (should (equal (consult-move--read-source "/tmp/project/")
                     "/tmp/project/src/file.txt")))
    (should (equal enumeration-arguments '("/tmp/project/")))
    (should (equal read-collection '("src/" "src/file.txt")))
    (should (eq (plist-get read-options :category) 'file))
    (should (eq (plist-get read-options :require-match) t))))

(ert-deftest consult-move-destination-filtering ()
  (consult-move-test--with-tree
    (let* ((source (expand-file-name "one/source/" project-root))
           (child (expand-file-name "child/" source))
           (sibling (expand-file-name "two/" project-root)))
      (make-directory child t)
      (make-directory sibling t)
      (should-not (consult-move--valid-destination-p "one/" source project-root))
      (should-not (consult-move--valid-destination-p
                   "one/source/" source project-root))
      (should-not (consult-move--valid-destination-p
                   "one/source/child/" source project-root))
      (should (consult-move--valid-destination-p "./" source project-root))
      (should (consult-move--valid-destination-p "two/" source project-root)))))

(ert-deftest consult-move-moves-file-and-preserves-basename ()
  (consult-move-test--with-tree
    (let* ((source-directory (expand-file-name "from/" project-root))
           (destination (expand-file-name "to/" project-root))
           (source (expand-file-name "note.txt" source-directory)))
      (make-directory source-directory t)
      (make-directory destination t)
      (write-region "note" nil source nil 'silent)
      (cl-letf (((symbol-function #'consult-move--read-destination)
                 (lambda (&rest _) destination)))
        (should (equal (consult-move--move source project-root)
                       (expand-file-name "note.txt" destination))))
      (should-not (file-exists-p source))
      (should (file-exists-p (expand-file-name "note.txt" destination))))))

(ert-deftest consult-move-moves-directory-and-preserves-basename ()
  (consult-move-test--with-tree
    (let* ((source (expand-file-name "from/Album/" project-root))
           (destination (expand-file-name "to/" project-root)))
      (make-directory source t)
      (make-directory destination t)
      (cl-letf (((symbol-function #'consult-move--read-destination)
                 (lambda (&rest _) destination)))
        (consult-move--move source project-root))
      (should-not (file-exists-p source))
      (should (file-directory-p (expand-file-name "Album/" destination))))))

(ert-deftest consult-move-direct-command-runs-source-then-destination ()
  (consult-move-test--with-tree
    (let ((source (expand-file-name "source.txt" project-root))
          captured-source captured-root)
      (write-region "source" nil source nil 'silent)
      (cl-letf (((symbol-function #'consult-move--project-root)
                 (lambda () project-root))
                ((symbol-function #'consult-move--read-source)
                 (lambda (_) source))
                ((symbol-function #'consult-move--move)
                 (lambda (selected root)
                   (setq captured-source selected captured-root root))))
        (call-interactively #'consult-move))
      (should (equal captured-source source))
      (should (equal captured-root project-root)))))

(ert-deftest consult-move-embark-skips-source-picker ()
  (consult-move-test--with-tree
    (let ((source (expand-file-name "source.txt" project-root))
          (default-directory project-root)
          read-source-called captured-source captured-root)
      (write-region "source" nil source nil 'silent)
      (cl-letf (((symbol-function #'consult-move--read-source)
                 (lambda (&rest _) (setq read-source-called t)))
                ((symbol-function #'consult-move--move)
                 (lambda (selected root)
                   (setq captured-source selected captured-root root))))
        (consult-move-embark source))
      (should-not read-source-called)
      (should (equal captured-source source))
      (should (equal captured-root project-root)))))

(ert-deftest consult-move-rejects-source-outside-root ()
  (consult-move-test--with-tree
    (let ((source (expand-file-name "outside.txt" temporary-root)))
      (write-region "outside" nil source nil 'silent)
      (should-error (consult-move--move source project-root)
                    :type 'user-error))))

(ert-deftest consult-move-is-isolated-from-consult-dir ()
  (should-not (alist-get 'consult-dir vertico-multiform-commands))
  (should-not (advice-member-p #'consult-move--call-with-picker
                               #'consult-dir--pick)))

(provide 'consult-move-test)
;;; consult-move-test.el ends here
