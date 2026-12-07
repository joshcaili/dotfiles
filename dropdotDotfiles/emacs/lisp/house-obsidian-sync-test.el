;;; house-obsidian-sync-test.el --- Tests for House Obsidian synchronization -*- lexical-binding: t; -*-

(require 'ert)
(require 'house-obsidian-sync)

(defmacro my/house-obsidian-sync-test--with-vault (&rest body)
  "Create an isolated vault and evaluate BODY."
  (declare (indent 0))
  `(let* ((test-vault (make-temp-file "house-sync-test-" t))
          (test-house (expand-file-name "House/" test-vault))
          (my/house-obsidian-sync-vault-root test-vault)
          (my/house-obsidian-sync-house-root test-house)
          (my/house-obsidian-sync-commit-attempts 3))
     (unwind-protect
         (progn (make-directory test-house t) ,@body)
       (delete-directory test-vault t))))

(defun my/house-obsidian-sync-test--phase (payload)
  (alist-get 'phase payload))

(ert-deftest my/house-obsidian-sync-decodes-real-cli-prefix ()
  (let ((response (my/house-obsidian-sync--decode-response
                   "=> {\"ok\":true,\"status\":\"healthy\"}\n")))
    (should (my/house-obsidian-sync--field 'ok response))
    (should (equal (my/house-obsidian-sync--field 'status response)
                   "healthy"))))

(ert-deftest my/house-obsidian-sync-encodes-json-transport-as-base64 ()
  (let* ((payload '((version . 1)
                    (transactionId . "transport-001")
                    (phase . "prepare")
                    (operations . (((type . "rename")
                                    (kind . "file")
                                    (from . "House/café \"quoted\".md")
                                    (to . "House/b.md"))))))
         (code (my/house-obsidian-sync--eval-code payload)))
    (should (string-match "atob('\\([^']+\\)')" code))
    (let* ((decoded (decode-coding-string
                     (base64-decode-string (match-string 1 code)) 'utf-8))
           (request (json-parse-string decoded :object-type 'alist
                                       :array-type 'list)))
      (should (equal (alist-get 'transactionId request) "transport-001"))
      (should (equal (alist-get 'from (car (alist-get 'operations request)))
                     "House/café \"quoted\".md")))))

(ert-deftest my/house-obsidian-sync-classifies-house-paths ()
  (my/house-obsidian-sync-test--with-vault
    (should (eq (my/house-obsidian-sync--path-scope test-house) 'root))
    (should (eq (my/house-obsidian-sync--path-scope
                 (expand-file-name "A" test-house)) 'inside))
    (should (eq (my/house-obsidian-sync--path-scope
                 (expand-file-name "Elsewhere" test-vault)) 'outside))))

(ert-deftest my/house-obsidian-sync-prepare-errors-have-distinct-condition ()
  (dolist (failure '(transport rejection quit))
    (let* (executed
           (my/house-obsidian-sync--transport-function
            (lambda (&rest _)
              (pcase failure
                ('transport (error "Obsidian is closed"))
                ('quit (signal 'quit nil))
                (_ '((ok . nil) (error . ((message . "Plugin unavailable")))))))))
      (should-error
       (my/house-obsidian-sync--run-transaction
        nil (lambda () (setq executed t)))
       :type 'my/house-obsidian-sync-prepare-error)
      (should-not executed))))

(ert-deftest my/house-obsidian-sync-renames-through-one-transaction ()
  (my/house-obsidian-sync-test--with-vault
    (let* ((from (expand-file-name "A" test-house))
           (to (expand-file-name "B" test-house))
           phases operation)
      (make-directory from)
      (let ((my/house-obsidian-sync--transport-function
             (lambda (payload _timeout)
               (push (my/house-obsidian-sync-test--phase payload) phases)
               (when-let* ((operations (alist-get 'operations payload)))
                 (setq operation (car operations)))
               '((ok . t)))))
        (my/house-obsidian-sync--rename-a
         (lambda (old new _ok) (rename-file old new) 'renamed)
         from to nil))
      (should (equal (nreverse phases) '("prepare" "commit")))
      (should (equal (alist-get 'from operation) "House/A"))
      (should (equal (alist-get 'to operation) "House/B"))
      (should (equal (alist-get 'kind operation) "folder"))
      (should (file-directory-p to)))))

(ert-deftest my/house-obsidian-sync-blocks-before-mutation-when-prepare-fails ()
  (my/house-obsidian-sync-test--with-vault
    (let ((from (expand-file-name "A" test-house))
          (to (expand-file-name "B" test-house))
          called)
      (make-directory from)
      (let ((my/house-obsidian-sync--transport-function
             (lambda (_payload _timeout)
               '((ok . nil) (error . ((message . "CLI unavailable")))))))
        (should-error
         (my/house-obsidian-sync--rename-a
          (lambda (&rest _) (setq called t)) from to nil)
         :type 'user-error))
      (should-not called)
      (should (file-directory-p from)))))

(ert-deftest my/house-obsidian-sync-blocks-when-cli-executable-is-unavailable ()
  (my/house-obsidian-sync-test--with-vault
    (let ((from (expand-file-name "A" test-house))
          (to (expand-file-name "B" test-house))
          (my/house-obsidian-sync-cli-program
           "definitely-no-such-obsidian-cli-executable")
          (my/house-obsidian-sync--transport-function
           #'my/house-obsidian-sync--invoke-cli)
          called)
      (make-directory from)
      (should-error
       (my/house-obsidian-sync--rename-a
        (lambda (&rest _) (setq called t)) from to nil)
       :type 'user-error)
      (should-not called)
      (should (file-directory-p from)))))

(ert-deftest my/house-obsidian-sync-aborts-when-filesystem-operation-fails ()
  (my/house-obsidian-sync-test--with-vault
    (let ((from (expand-file-name "A" test-house))
          (to (expand-file-name "B" test-house))
          phases)
      (make-directory from)
      (let ((my/house-obsidian-sync--transport-function
             (lambda (payload _timeout)
               (push (my/house-obsidian-sync-test--phase payload) phases)
               '((ok . t)))))
        (should-error
         (my/house-obsidian-sync--rename-a
          (lambda (&rest _) (error "rename failed")) from to nil)))
      (should (equal (nreverse phases) '("prepare" "abort"))))))

(ert-deftest my/house-obsidian-sync-rejects-outbound-moves ()
  (my/house-obsidian-sync-test--with-vault
    (let ((from (expand-file-name "A" test-house))
          (to (expand-file-name "Elsewhere/A" test-vault))
          called)
      (make-directory from)
      (should-error
       (my/house-obsidian-sync--rename-a
        (lambda (&rest _) (setq called t)) from to nil)
       :type 'user-error)
      (should-not called))))

(ert-deftest my/house-obsidian-sync-ignores-operations-originating-outside-house ()
  (my/house-obsidian-sync-test--with-vault
    (let ((from (expand-file-name "outside" test-vault))
          (to (expand-file-name "House/imported" test-vault))
          transport-called)
      (make-directory from)
      (let ((my/house-obsidian-sync--transport-function
             (lambda (&rest _) (setq transport-called t))))
        (my/house-obsidian-sync--rename-a
         (lambda (old new _ok) (rename-file old new)) from to nil))
      (should-not transport-called)
      (should (file-directory-p to)))))

(ert-deftest my/house-obsidian-sync-wraps-dired-deletion ()
  (my/house-obsidian-sync-test--with-vault
    (let ((file (expand-file-name "photo.jpg" test-house))
          phases operation)
      (write-region "image" nil file nil 'silent)
      (let ((my/house-obsidian-sync--transport-function
             (lambda (payload _timeout)
               (push (my/house-obsidian-sync-test--phase payload) phases)
               (when-let* ((operations (alist-get 'operations payload)))
                 (setq operation (car operations)))
               '((ok . t)))))
        (my/house-obsidian-sync--delete-a
         (lambda (path &rest _) (delete-file path)) file nil nil))
      (should (equal (nreverse phases) '("prepare" "commit")))
      (should (equal (alist-get 'type operation) "delete"))
      (should (equal (alist-get 'kind operation) "file"))
      (should-not (file-exists-p file)))))

(ert-deftest my/house-obsidian-sync-batches-wdired-final-renames ()
  (my/house-obsidian-sync-test--with-vault
    (let ((a (expand-file-name "A" test-house))
          (b (expand-file-name "B" test-house))
          captured phases primitive-advice-state)
      (make-directory a) (make-directory b)
      (let ((my/house-obsidian-sync--transport-function
             (lambda (payload _timeout)
               (push (my/house-obsidian-sync-test--phase payload) phases)
               (when (alist-get 'operations payload)
                 (setq captured (alist-get 'operations payload)))
               '((ok . t)))))
        (my/house-obsidian-sync--wdired-renames-a
         (lambda (_renames)
           (setq primitive-advice-state
                 my/house-obsidian-sync--suppress-primitive-advice)
           ;; Wdired uses temporary names for this exact swap.
           (let ((temporary (expand-file-name ".swap" test-house)))
             (rename-file a temporary)
             (rename-file b a)
             (rename-file temporary b)))
         (list (cons a b) (cons b a))))
      (should primitive-advice-state)
      (should (equal (nreverse phases) '("prepare" "commit")))
      (should (= (length captured) 2))
      (should (equal (mapcar (lambda (item) (alist-get 'from item)) captured)
                     '("House/A" "House/B"))))))

(ert-deftest my/house-obsidian-sync-retries-commit-idempotently ()
  (my/house-obsidian-sync-test--with-vault
    (let ((from (expand-file-name "A" test-house))
          (to (expand-file-name "B" test-house))
          (commits 0)
          (mutations 0))
      (make-directory from)
      (let ((my/house-obsidian-sync--transport-function
             (lambda (payload _timeout)
               (if (string-equal (my/house-obsidian-sync-test--phase payload)
                                 "commit")
                   (progn
                     (cl-incf commits)
                     (if (< commits 3)
                         '((ok . nil) (error . ((message . "not ready"))))
                       '((ok . t))))
                 '((ok . t))))))
        (my/house-obsidian-sync--rename-a
         (lambda (old new _ok)
           (cl-incf mutations)
           (rename-file old new))
         from to nil))
      (should (= mutations 1))
      (should (= commits 3)))))

(ert-deftest my/house-obsidian-sync-retries-commit-after-quit ()
  (my/house-obsidian-sync-test--with-vault
    (let ((from (expand-file-name "A" test-house))
          (to (expand-file-name "B" test-house))
          (commits 0)
          (mutations 0))
      (make-directory from)
      (let ((my/house-obsidian-sync--transport-function
             (lambda (payload _timeout)
               (if (string-equal (my/house-obsidian-sync-test--phase payload)
                                 "commit")
                   (progn
                     (cl-incf commits)
                     (if (= commits 1)
                         (signal 'quit nil)
                       '((ok . t))))
                 '((ok . t))))))
        (my/house-obsidian-sync--rename-a
         (lambda (old new _ok)
           (cl-incf mutations)
           (rename-file old new))
         from to nil))
      (should (= mutations 1))
      (should (= commits 2))
      (should (file-directory-p to)))))

(ert-deftest my/house-obsidian-sync-raises-emergency-after-commit-recovery-fails ()
  (my/house-obsidian-sync-test--with-vault
    (let ((from (expand-file-name "A" test-house))
          (to (expand-file-name "B" test-house))
          (my/house-obsidian-sync-commit-attempts 1)
          warning-level)
      (make-directory from)
      (let ((my/house-obsidian-sync--transport-function
             (lambda (payload _timeout)
               (if (string-equal (my/house-obsidian-sync-test--phase payload)
                                 "commit")
                   '((ok . nil) (error . ((message . "recovery failed"))))
                 '((ok . t))))))
        (cl-letf (((symbol-function 'display-warning)
                   (lambda (_type _message level &rest _)
                     (setq warning-level level))))
          (should-error
           (my/house-obsidian-sync--rename-a
            (lambda (old new _ok) (rename-file old new)) from to nil)
           :type 'user-error)))
      (should (eq warning-level :emergency))
      (should (file-directory-p to)))))

(ert-deftest my/house-obsidian-sync-batches-minifiles-house-moves ()
  (require 'minifiles)
  (my/house-obsidian-sync-test--with-vault
    (let* ((a (expand-file-name "A" test-house))
           (b (expand-file-name "B" test-house))
           (dest (expand-file-name "Inewitems" test-house))
           (a-dest (expand-file-name "A" dest))
           (b-dest (expand-file-name "B" dest))
           phases captured applied)
      (make-directory a)
      (make-directory b)
      (make-directory dest)
      (let ((my/house-obsidian-sync--transport-function
             (lambda (payload _timeout)
               (push (my/house-obsidian-sync-test--phase payload) phases)
               (when-let* ((operations (alist-get 'operations payload)))
                 (setq captured operations))
               '((ok . t))))
            (operations
             (list (minifiles--operation-create
                    :kind 'move :source a :destination a-dest
                    :entry (minifiles--entry-create :path a :kind 'directory))
                   (minifiles--operation-create
                    :kind 'move :source b :destination b-dest
                    :entry (minifiles--entry-create :path b :kind 'directory)))))
        (setq applied
              (my/house-obsidian-sync--minifiles-apply-a
               #'minifiles--apply-operations operations)))
      (should (equal (nreverse phases) '("prepare" "commit")))
      (should (= (length captured) 2))
      (should (equal (mapcar (lambda (item) (alist-get 'from item)) captured)
                     '("House/A" "House/B")))
      (should (file-directory-p a-dest))
      (should (file-directory-p b-dest))
      (should (= (length applied) 2)))))

(ert-deftest my/house-obsidian-sync-blocks-minifiles-when-prepare-fails ()
  (require 'minifiles)
  (my/house-obsidian-sync-test--with-vault
    (let* ((from (expand-file-name "A" test-house))
           (to (expand-file-name "B" test-house))
           applied)
      (make-directory from)
      (let ((my/house-obsidian-sync--transport-function
             (lambda (_payload _timeout)
               '((ok . nil) (error . ((message . "CLI unavailable"))))))
            (operations
             (list (minifiles--operation-create
                    :kind 'move :source from :destination to
                    :entry (minifiles--entry-create :path from :kind 'directory)))))
        (should-error
         (my/house-obsidian-sync--minifiles-apply-a
          (lambda (_ops) (setq applied t) nil)
          operations)
         :type 'user-error))
      (should-not applied)
      (should (file-directory-p from))
      (should-not (file-directory-p to)))))

(ert-deftest my/house-obsidian-sync-focuses-obsidian-after-sidebar-open ()
  "Successful House sidebar open brings Obsidian forward on macOS."
  (my/house-obsidian-sync-test--with-vault
    (let* ((path (expand-file-name "room/note.md" test-house))
           (opened nil)
           (focus-args nil))
      (make-directory (file-name-directory path) t)
      (write-region "x" nil path nil 'silent)
      (cl-letf (((symbol-function 'my/house-obsidian-sync--invoke-eval-code)
                 (lambda (_code _timeout)
                   (setq opened t)
                   '((ok . t) (path . "House/room/note.md"))))
                ((symbol-function 'start-process)
                 (lambda (name _buffer program &rest args)
                   (setq focus-args (cons name (cons program args)))
                   nil))
                (my/house-obsidian-sync-focus-app t)
                (system-type 'darwin))
        (my/house-obsidian-sync-open-house-sidebar path)
        (should opened)
        (should (equal focus-args
                       (list "house-obsidian-focus" "open" "-a" "Obsidian")))))))

(ert-deftest my/house-obsidian-sync-skips-focus-when-disabled ()
  (my/house-obsidian-sync-test--with-vault
    (let* ((path (expand-file-name "room/note.md" test-house))
           (focused nil))
      (make-directory (file-name-directory path) t)
      (write-region "x" nil path nil 'silent)
      (cl-letf (((symbol-function 'my/house-obsidian-sync--invoke-eval-code)
                 (lambda (_code _timeout) '((ok . t))))
                ((symbol-function 'start-process)
                 (lambda (&rest _) (setq focused t) nil))
                (my/house-obsidian-sync-focus-app nil)
                (system-type 'darwin))
        (my/house-obsidian-sync-open-house-sidebar path)
        (should-not focused)))))

(provide 'house-obsidian-sync-test)
;;; house-obsidian-sync-test.el ends here
