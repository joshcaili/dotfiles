;;; minifiles-git-test.el --- Git decoration regressions -*- lexical-binding: t; -*-
(require 'ert)
(require 'minifiles)
(require 'dforderless-minifiles-relative-picker-mv)

(defun minifiles-git-test--git (root &rest args)
  (let ((default-directory root))
    (with-temp-buffer
      (should (zerop (apply #'process-file "git" nil t nil
                           "-c" "user.name=MiniFiles Test" "-c" "user.email=test@example.invalid"
                           "-c" "commit.gpgsign=false" "-c" "core.hooksPath=/dev/null" args))))))

(defun minifiles-git-test--file (root name text)
  (let ((path (concat root name)))
    (make-directory (file-name-directory path) t)
    (write-region text nil path nil 'silent)
    path))

(defmacro minifiles-git-test--tree (&rest body)
  (declare (indent 0))
  `(let* ((root (file-name-as-directory (make-temp-file "minifiles-git-test-" t)))
          (minifiles-git-enabled t)
          (minifiles-git--repos (make-hash-table :test 'equal))
          (minifiles-git--discoveries (make-hash-table :test 'equal))
          (minifiles-git--buffers nil)
          (session (minifiles--new-session root))
          (minifiles--sessions (list session)))
     (unwind-protect
         (save-window-excursion
           (cl-letf (((symbol-function 'minifiles--show) #'ignore)
                     ((symbol-function 'minifiles--avatar-p) (lambda (&rest _) nil))
                     ((symbol-function 'minifiles--icon) (lambda (&rest _) "")))
             (minifiles-git-test--git root "init" "-q")
             (minifiles-git-test--file root "dir/tracked.txt" "original\n")
             (minifiles-git-test--file root ".gitignore" "ignored/\n")
             (minifiles-git-test--git root "add" ".")
             (minifiles-git-test--git root "commit" "-qm" "Initial")
             ,@body))
       (dolist (buffer (copy-sequence minifiles-git--buffers))
         (when (buffer-live-p buffer)
           (with-current-buffer buffer (minifiles-git--detach))))
       (minifiles--dispose session)
       (delete-directory root t))))

(defmacro minifiles-git-test--wait (&rest condition)
  `(let ((deadline (+ (float-time) 8)))
     (while (and (not (progn ,@condition)) (< (float-time) deadline))
       (accept-process-output nil 0.01))
     (should (progn ,@condition))))

(defun minifiles-git-test--parse (text)
  (with-temp-buffer
    (insert text)
    (let ((parser (minifiles-git--parser-create
                   :buffer (current-buffer) :files (make-hash-table :test 'equal)
                   :directories (make-hash-table :test 'equal))))
      (while (not (minifiles-git--parse-step parser)))
      parser)))

(ert-deftest minifiles-git-status-mapping-and-conflicts ()
  (dolist (pair '(("A " . added) ("AM" . added) ("M " . modified-staged)
                  (" M" . modified-unstaged) ("MM" . modified-staged)
                  (" T" . modified-unstaged) ("T " . modified-staged)
                  ("D " . deleted) (" D" . deleted) ("R " . renamed)
                  ("C " . copied) ("??" . untracked)))
    (should (eq (car (minifiles-git--status (car pair))) (cdr pair))))
  (dolist (xy '("AA" "DD" "AU" "UA" "DU" "UD" "UU"))
    (should (eq (car (minifiles-git--status xy)) 'conflict)))
  (should-not (minifiles-git--status "!!"))
  (should-not (minifiles-git--status "  ")))

(ert-deftest minifiles-git-parser-preserves-paths-and-rename-records ()
  (let* ((parser (minifiles-git-test--parse
                  (concat " M dir/日本語 \"quote\" \\ name\0"
                          "R  new/destination\0old/original\0"
                          "C  copies/new\0clean/source\0"
                          "?? deep/new/file\0!! ignored/file\0"
                          " M dir/tab\tline\nname\0")))
         (files (minifiles-git--parser-files parser))
         (dirs (minifiles-git--parser-directories parser)))
    (should (gethash "dir/日本語 \"quote\" \\ name" files))
    (should (gethash "dir/tab\tline\nname" files))
    (should (eq (car (gethash "new/destination" files)) 'renamed))
    (should (eq (car (gethash "old" dirs)) 'renamed))
    (should (eq (car (gethash "copies/new" files)) 'copied))
    (should-not (gethash "clean" dirs))
    (should-not (gethash "old/original" files))
    (should-not (gethash "ignored/file" files))
    (should (eq (car (gethash "deep" dirs)) 'untracked))))

(ert-deftest minifiles-git-directory-summary-priority ()
  (let* ((parser (minifiles-git-test--parse
                  (concat "?? src/untracked\0A  src/added\0 D src/deleted\0"
                          " M src/unstaged\0M  src/staged\0UU src/conflict\0"
                          "A  other/added\0?? other/untracked\0")))
         (dirs (minifiles-git--parser-directories parser)))
    (should (eq (car (gethash "src" dirs)) 'conflict))
    (should (eq (car (gethash "other" dirs)) 'added))
    (should-not (gethash "sr" dirs))))

(ert-deftest minifiles-git-parser-yields-and-preserves-rename-state ()
  (with-temp-buffer
    (insert "R  new/name\0old/name\0 M deep/file\0")
    (let ((minifiles-git--work-budget 0)
          (parser (minifiles-git--parser-create
                   :buffer (current-buffer) :files (make-hash-table :test 'equal)
                   :directories (make-hash-table :test 'equal))))
      (should-not (minifiles-git--parse-step parser))
      (should (minifiles-git--parser-rename parser))
      (should-not (minifiles-git--parse-step parser))
      (should-not (minifiles-git--parser-rename parser))
      (should (gethash "old" (minifiles-git--parser-directories parser)))
      (should (minifiles-git--parse-step parser)))))

(ert-deftest minifiles-git-shares-snapshot-across-columns-and-keeps-edit-state ()
  (minifiles-git-test--tree
    (minifiles-git-test--file root "dir/tracked.txt" "changed\n")
    (minifiles-git-test--file root "added.txt" "staged\n")
    (minifiles-git-test--git root "add" "added.txt")
    (minifiles-git-test--file root "new name.txt" "untracked\n")
    (minifiles-git-test--file root "ignored/cache" "ignored\n")
    (let ((run (symbol-function 'minifiles-git--run)) (status-calls 0))
      (cl-letf (((symbol-function 'minifiles-git--run)
                 (lambda (directory arguments callback)
                   (when (member "status" arguments) (cl-incf status-calls))
                   (funcall run directory arguments callback))))
        (let* ((parent (minifiles--buffer session root))
               (child (minifiles--buffer session (concat root "dir/")))
               (left (selected-window)) (right (split-window-right)))
          (should (= status-calls 0))
          (set-window-buffer left parent) (set-window-buffer right child)
          (with-current-buffer parent (minifiles-git--visible))
          (with-current-buffer child
            (minifiles-git--visible)
            (goto-char (point-min))
            (let ((start (nth 2 (minifiles--line))))
              (goto-char start) (insert "renamed-")))
          (minifiles-git-test--wait
           (and (buffer-local-value 'minifiles-git--repo parent)
                (minifiles-git--repo-files (buffer-local-value 'minifiles-git--repo parent))
                (buffer-local-value 'minifiles-git--repo child)))
          (should (eq (buffer-local-value 'minifiles-git--repo parent)
                      (buffer-local-value 'minifiles-git--repo child)))
          (should (= status-calls 1))
          (with-current-buffer parent
            (minifiles-git--paint parent)
            (should (cl-some (lambda (ov) (equal (overlay-get ov 'after-string) " *"))
                             minifiles-git--overlays))
            (should-not (buffer-modified-p))
            (should-not (gethash "ignored/cache" (minifiles-git--repo-files minifiles-git--repo))))
          (with-current-buffer child
            (let ((text (buffer-string)) (undo buffer-undo-list)
                  (point (point)) (operations (minifiles--operations session)))
              (minifiles-git--paint child)
              (should (equal text (buffer-string)))
              (should (eq undo buffer-undo-list))
              (should (= point (point)))
              (should (buffer-modified-p))
              (should (equal operations (minifiles--operations session)))
              (should (eq (overlay-get (car minifiles-git--overlays) 'face)
                          'minifiles-git-modified-unstaged))
              (minifiles-git-refresh)
              (minifiles-git-test--wait (= status-calls 2))
              (should (equal text (buffer-string))))))))))

(ert-deftest minifiles-git-visible-only-and-unchanged-overlays-do-no-io ()
  (minifiles-git-test--tree
    (let* ((buffer (minifiles--buffer session root))
           (repo (minifiles-git--repo-create :root root :revision 1
                                           :files (make-hash-table :test 'equal))))
      (set-window-buffer (selected-window) buffer)
      (with-current-buffer buffer
        (let ((inhibit-modification-hooks t))
          (erase-buffer)
          (dotimes (index 10000)
            (let* ((name (format "file-%05d" index)) (id (+ 100000 index)))
              (insert (format "/%d %s\n" id name))
              (puthash id (minifiles--entry-create :id id :path (concat root name) :kind 'file)
                       (minifiles--session-baseline session))
              (puthash name (minifiles-git--status " M") (minifiles-git--repo-files repo)))))
        (goto-char (point-min))
        (set-window-start (selected-window) (point-min))
        (setq minifiles-git--repo repo minifiles-git--root-alias root
              minifiles-git--canonical-directory root)
        (cl-letf (((symbol-function 'minifiles-git--run) (lambda (&rest _) (ert-fail "Git in viewport")))
                  ((symbol-function 'file-truename) (lambda (&rest _) (ert-fail "Filesystem in viewport")))
                  ((symbol-function 'file-attributes) (lambda (&rest _) (ert-fail "Filesystem in viewport")))
                  ((symbol-function 'file-relative-name) (lambda (&rest _) (ert-fail "Path IO in viewport"))))
          (minifiles-git--paint buffer)
          (should (> (length minifiles-git--overlays) 5))
          (should (< (length minifiles-git--overlays) 200))
          (let ((original (copy-sequence minifiles-git--overlays)))
            (cl-letf (((symbol-function 'overlay-put) (lambda (&rest _) (ert-fail "Unchanged redraw"))))
              (minifiles-git--paint buffer))
            (should (equal original minifiles-git--overlays)))
          (goto-char (point-min)) (forward-line 200)
          (set-window-start (selected-window) (point))
          (minifiles-git--paint buffer)
          (should (< (length minifiles-git--overlays) 200))
          (dotimes (_ 10) (minifiles-git--visible))
          (minifiles-git--changed)
          (minifiles-git--paint buffer))))))

(ert-deftest minifiles-git-recursive-picker-has-badges-and-match-priority ()
  (minifiles-git-test--tree
    (minifiles-git-test--file root "dir/tracked.txt" "changed\n")
    (let* ((state (dfm--make root (selected-window)))
           (buffer (dfm--state-buffer state))
           (dfm-session (dfm--state-session state)))
      (unwind-protect
          (progn
            (setf (dfm--state-stage state) 'source)
            (dfm--render state (list (concat root "dir/tracked.txt")) (dfm--compile-query "tracked"))
            (set-window-buffer (selected-window) buffer)
            (with-current-buffer buffer (minifiles-git--visible))
            (minifiles-git-test--wait
             (and (buffer-local-value 'minifiles-git--repo buffer)
                  (minifiles-git--repo-files (buffer-local-value 'minifiles-git--repo buffer))))
            (with-current-buffer buffer
              (let ((text (buffer-string)))
                (minifiles-git--paint buffer)
                (should (= (length minifiles-git--overlays) 1))
                (should (= 1 (overlay-get (car minifiles-git--overlays) 'priority)))
                (should (equal (overlay-get (car minifiles-git--overlays) 'after-string) " ~"))
                (should (cl-some (lambda (ov) (equal 10 (overlay-get ov 'priority)))
                                 (overlays-in (point-min) (point-max))))
                (should (equal text (buffer-string)))
                (should-not (buffer-modified-p)))))
        (dfm--cleanup state)
        (should (minifiles--session-closing dfm-session))))))

(ert-deftest minifiles-git-symlinked-directory-maps-to-real-status ()
  (minifiles-git-test--tree
    (make-symbolic-link (concat root "dir") (concat root "alias"))
    (minifiles-git-test--file root "dir/tracked.txt" "changed\n")
    (let ((buffer (minifiles--buffer session (concat root "alias/"))))
      (set-window-buffer (selected-window) buffer)
      (with-current-buffer buffer (minifiles-git--visible))
      (minifiles-git-test--wait
       (and (buffer-local-value 'minifiles-git--repo buffer)
            (minifiles-git--repo-files (buffer-local-value 'minifiles-git--repo buffer))))
      (with-current-buffer buffer
        (minifiles-git--paint buffer)
        (should (= (length minifiles-git--overlays) 1))))))

(ert-deftest minifiles-git-worktree-gitfile-is-discovered ()
  (minifiles-git-test--tree
    (minifiles-git-test--git root "worktree" "add" "-q" "--detach" "work" "HEAD")
    (minifiles-git-test--file root "work/dir/tracked.txt" "changed\n")
    (let ((buffer (minifiles--buffer session (concat root "work/dir/"))))
      (set-window-buffer (selected-window) buffer)
      (with-current-buffer buffer (minifiles-git--visible))
      (minifiles-git-test--wait
       (and (buffer-local-value 'minifiles-git--repo buffer)
            (minifiles-git--repo-files (buffer-local-value 'minifiles-git--repo buffer))))
      (with-current-buffer buffer
        (should (string-suffix-p "/work/" (minifiles-git--repo-root minifiles-git--repo)))
        (minifiles-git--paint buffer)
        (should (= (length minifiles-git--overlays) 1))))))

(ert-deftest minifiles-git-stale-snapshot-is-discarded-and-requeued ()
  (let* ((repo (minifiles-git--repo-create :root "/test/" :generation 2 :dirty t :revision 1))
         (minifiles-git--repos (make-hash-table :test 'equal))
         (output (generate-new-buffer " *minifiles stale test*"))
         (parser (minifiles-git--parser-create :buffer output)) (requests 0))
    (puthash "/test/" repo minifiles-git--repos)
    (cl-letf (((symbol-function 'minifiles-git--request) (lambda (_) (cl-incf requests))))
      (minifiles-git--finish repo 1 parser))
    (should (= requests 1))
    (should (= (minifiles-git--repo-revision repo) 1))
    (should-not (buffer-live-p output))))

(ert-deftest minifiles-git-in-flight-invalidation-coalesces-and-cleans-up ()
  (minifiles-git-test--tree
    (let ((buffer (minifiles--buffer session root)))
      (set-window-buffer (selected-window) buffer)
      (with-current-buffer buffer (minifiles-git--visible))
      (minifiles-git-test--wait
       (and (buffer-local-value 'minifiles-git--repo buffer)
            (minifiles-git--repo-files (buffer-local-value 'minifiles-git--repo buffer))))
      (with-current-buffer buffer
        (let* ((repo minifiles-git--repo) (run (symbol-function 'minifiles-git--run)) (calls 0)
               (revision (minifiles-git--repo-revision repo)))
          (cl-letf (((symbol-function 'minifiles-git--run)
                     (lambda (&rest arguments) (cl-incf calls) (apply run arguments))))
            (minifiles-git--start repo)
            (dotimes (_ 10) (minifiles-git--request repo t))
            (minifiles-git-test--wait (> (minifiles-git--repo-revision repo) revision))
            (should (= calls 2)))
          (minifiles-git--request repo t)
          (let ((timer (minifiles-git--repo-timer repo)))
            (minifiles-git--detach)
            (should-not (memq timer timer-list))
            (should (= 0 (hash-table-count minifiles-git--repos)))
            (should (= 0 (hash-table-count minifiles-git--discoveries)))))))))

(ert-deftest minifiles-git-outside-repository-does-not-query-child-projects ()
  (minifiles-git-test--tree
    (let* ((parent (file-name-as-directory (make-temp-file "minifiles-nonrepo-" t)))
           (run (symbol-function 'minifiles-git--run)) (status-calls 0))
      (unwind-protect
          (cl-letf (((symbol-function 'minifiles-git--run)
                     (lambda (directory arguments callback)
                       (when (member "status" arguments) (cl-incf status-calls))
                       (funcall run directory arguments callback))))
            (make-symbolic-link root (concat parent "project"))
            (with-current-buffer (minifiles--buffer session parent)
              (set-window-buffer (selected-window) (current-buffer))
              (minifiles-git--visible)
              (minifiles-git-test--wait
               (minifiles-git--discovery-done minifiles-git--discovery))
              (should-not minifiles-git--repo)
              (dotimes (_ 10) (minifiles-git--visible))
              (should (= status-calls 0))))
        (delete-directory parent t)))))

(ert-deftest minifiles-git-failed-command-clears-and-next-refresh-recovers ()
  (minifiles-git-test--tree
    (minifiles-git-test--file root "dir/tracked.txt" "changed\n")
    (let ((buffer (minifiles--buffer session (concat root "dir/"))))
      (set-window-buffer (selected-window) buffer)
      (with-current-buffer buffer (minifiles-git--visible))
      (minifiles-git-test--wait
       (and (buffer-local-value 'minifiles-git--repo buffer)
            (minifiles-git--repo-files (buffer-local-value 'minifiles-git--repo buffer))))
      (with-current-buffer buffer
        (let* ((repo minifiles-git--repo) (revision (minifiles-git--repo-revision repo))
               (run (symbol-function 'minifiles-git--run)))
          (cl-letf (((symbol-function 'minifiles-git--run)
                     (lambda (directory _arguments callback)
                       (funcall run directory '("not-a-git-command") callback))))
            (minifiles-git-refresh)
            (minifiles-git-test--wait (> (minifiles-git--repo-revision repo) revision)))
          (should-not (minifiles-git--repo-files repo))
          (minifiles-git--paint buffer)
          (should-not minifiles-git--overlays)
          (minifiles-git-refresh)
          (minifiles-git-test--wait (minifiles-git--repo-files repo))
          (minifiles-git--paint buffer)
          (should (= (length minifiles-git--overlays) 1)))))))

(ert-deftest minifiles-git-listing-replacement-leaves-no-orphan-overlays ()
  (minifiles-git-test--tree
    (minifiles-git-test--file root "dir/second.txt" "untracked\n")
    (minifiles-git-test--file root "dir/tracked.txt" "changed\n")
    (let ((buffer (minifiles--buffer session (concat root "dir/"))))
      (set-window-buffer (selected-window) buffer)
      (with-current-buffer buffer (minifiles-git--visible))
      (minifiles-git-test--wait
       (and (buffer-local-value 'minifiles-git--repo buffer)
            (minifiles-git--repo-files (buffer-local-value 'minifiles-git--repo buffer))))
      (with-current-buffer buffer
        (minifiles-git--paint buffer)
        (should (= (length minifiles-git--overlays) 2))
        (let ((original (copy-sequence minifiles-git--overlays)))
          (minifiles--read-directory)
          (minifiles-git--paint buffer)
          (should (= (length minifiles-git--overlays) 2))
          (should (= 2 (cl-count-if (lambda (ov) (overlay-get ov 'minifiles-git))
                                   (overlays-in (point-min) (point-max)))))
          (dolist (overlay original) (should-not (overlay-buffer overlay))))))))

(ert-deftest minifiles-git-save-magit-sync-and-application-focus-invalidate ()
  (minifiles-git-test--tree
    (let ((buffer (minifiles--buffer session root)))
      (set-window-buffer (selected-window) buffer)
      (with-current-buffer buffer (minifiles-git--visible))
      (minifiles-git-test--wait
       (and (buffer-local-value 'minifiles-git--repo buffer)
            (minifiles-git--repo-files (buffer-local-value 'minifiles-git--repo buffer))))
      (let ((repo (buffer-local-value 'minifiles-git--repo buffer))
            (minifiles-git--emacs-focused t) (focused t) (requests 0))
        (cl-letf (((symbol-function 'minifiles-git--request)
                   (lambda (target &optional force)
                     (should (eq target repo)) (when force (cl-incf requests))))
                  ((symbol-function 'frame-focus-state) (lambda (_) focused)))
          (with-temp-buffer
            (setq buffer-file-name (concat root "dir/tracked.txt"))
            (minifiles-git--saved))
          (let ((default-directory root)) (minifiles-git--magit-refreshed))
          (minifiles--directory-refresh session)
          (should (= requests 3))
          ;; Moving between native column frames is not application re-entry.
          (minifiles-git--focus-settled)
          (should (= requests 3))
          (setq focused nil) (minifiles-git--focus-settled)
          (setq focused t) (minifiles-git--focus-settled)
          (should (= requests 4)))))))

(ert-deftest minifiles-git-disabled-or-missing-git-does-not-start-processes ()
  (minifiles-git-test--tree
    (let ((buffer (minifiles--buffer session root)))
      (set-window-buffer (selected-window) buffer)
      (with-current-buffer buffer
        (cl-letf (((symbol-function 'minifiles-git--run) (lambda (&rest _) (ert-fail "Started Git"))))
          (let ((minifiles-git-enabled nil)) (minifiles-git--visible))
          (cl-letf (((symbol-function 'executable-find) (lambda (_) nil)))
            (minifiles-git--visible)))
        (should-not minifiles-git--overlays)
        (should-not minifiles-git--repo)))))

(ert-deftest minifiles-git-large-snapshot-parsing-yields-to-other-timers ()
  (minifiles-git-test--tree
    (let* ((buffer (minifiles--buffer session root))
           (output (generate-new-buffer " *minifiles parser test*"))
           (repo (minifiles-git--repo-create :root root :buffers (list buffer)))
           (minifiles-git--work-budget 0.001)
           (beats 0) heartbeat)
      (unwind-protect
          (progn
            (with-current-buffer output
              (dotimes (index 10000) (insert (format " M deep/sub/file-%05d\0" index))))
            (puthash root repo minifiles-git--repos)
            (setf (minifiles-git--repo-parser repo)
                  (minifiles-git--parser-create :buffer output
                    :files (make-hash-table :test 'equal) :directories (make-hash-table :test 'equal)))
            (with-current-buffer buffer
              (setq minifiles-git--repo repo minifiles-git--was-visible t))
            (set-window-buffer (selected-window) buffer)
            (setq heartbeat (run-with-timer 0 0.005 (lambda () (cl-incf beats))))
            (minifiles-git--parse repo 0)
            (should (minifiles-git--repo-parser repo))
            (minifiles-git-test--wait (minifiles-git--repo-files repo))
            (should (> beats 2))
            (should (= 10000 (hash-table-count (minifiles-git--repo-files repo))))
            (should-not (buffer-live-p output)))
        (when (timerp heartbeat) (cancel-timer heartbeat))
        (when (buffer-live-p output) (kill-buffer output))))))

(provide 'minifiles-git-test)
;;; minifiles-git-test.el ends here
