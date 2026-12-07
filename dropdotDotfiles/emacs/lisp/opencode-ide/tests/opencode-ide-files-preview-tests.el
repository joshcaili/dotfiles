;;; opencode-ide-files-preview-tests.el --- Cursor-following comparisons -*- lexical-binding: t; -*-
(require 'opencode-ide-files-tests)

(defun opencode-ide-files-preview-test-select (tree path)
  "Select TREE's row for PATH and run its cursor preview now."
  (select-window (get-buffer-window tree t))
  (with-current-buffer tree
    (goto-char (point-min))
    (while (and (< (point) (point-max))
                (not (equal path (plist-get (get-text-property (line-beginning-position)
                                                              'opencode-files-record) :path))))
      (forward-line 1))
    (should (< (point) (point-max)))
    (opencode-ide-files-preview-at-point)
    (when (timerp opencode-ide-files-preview--timer)
      (cancel-timer opencode-ide-files-preview--timer))
    (opencode-ide-files-preview--run tree opencode-ide-files-preview--generation
                                   (get-text-property (line-beginning-position) 'opencode-files-record))))

(ert-deftest opencode-ide-files-preview-movement-debounces-and-skips-directories ()
  (opencode-ide-files-test
    (save-window-excursion
      (let ((tree (current-buffer)) (calls 0))
        (switch-to-buffer tree)
        (let ((inhibit-read-only t))
          (erase-buffer)
          (insert (propertize "folder\n" 'opencode-files-directory t))
          (insert (propertize "one\n" 'opencode-files-record
                              '(:path "/tmp/one" :conversation "ses_test")))
          (insert (propertize "two\n" 'opencode-files-record
                              '(:path "/tmp/two" :conversation "ses_test"))))
        (unwind-protect
            (cl-letf (((symbol-function 'run-with-idle-timer)
                       (lambda (&rest _) (cl-incf calls) nil)))
              (goto-char (point-min)) (opencode-ide-files-preview-at-point)
              (should (= calls 0))
              (forward-line 1) (opencode-ide-files-preview-at-point)
              (opencode-ide-files-preview-at-point)
              (should (= calls 1))
              (forward-line 1) (opencode-ide-files-preview-at-point)
              (should (= calls 2))
              (let ((opencode-ide-files-follow-cursor nil))
                (opencode-ide-files-preview-at-point)
                (should (= calls 2))))
          (opencode-ide-files-preview-cancel))))))

(ert-deftest opencode-ide-files-preview-full-patch-retains-newline-and-header-like-text ()
  (should (equal (opencode-ide-files-preview--patch-text
                  "--- a/file\n+++ b/file\n@@ -1,2 +1,2 @@\n same\n---text\n+++text\n\\ No newline at end of file\n")
                 '("same\n--text\n" "same\n++text")))
  (should (equal (opencode-ide-files-preview--patch-text
                  "@@ -0,0 +1,2 @@\n+one\n+two\n") '("" "one\ntwo\n")))
  (should-error (opencode-ide-files-preview--patch-text "@@ -8,1 +8,1 @@\n-a\n+b\n")))

(ert-deftest opencode-ide-files-preview-late-results-never-replace-new-selection ()
  (opencode-ide-files-test
    (save-window-excursion
      (switch-to-buffer (current-buffer))
      (let ((tree (current-buffer)) callbacks shown)
        (cl-letf (((symbol-function 'opencode-ide-client-get-diff)
                   (lambda (_s _c callback &rest _) (push callback callbacks) nil))
                  ((symbol-function 'opencode-ide-files-preview--show)
                   (lambda (_tree _generation record before after)
                     (push (list (plist-get record :path) before after) shown))))
          (setq opencode-ide-files-preview--generation 1)
          (opencode-ide-files-preview--run tree 1 '(:path "/tmp/one" :directory "/tmp/" :conversation "ses_test"))
          (setq opencode-ide-files-preview--generation 2)
          (opencode-ide-files-preview--run tree 2 '(:path "/tmp/two" :directory "/tmp/" :conversation "ses_test"))
          (funcall (cadr callbacks) '((:file "one" :before "old" :after "stale")) nil)
          (should-not shown)
          (funcall (car callbacks) '((:file "two" :before "before" :after "after")) nil)
          (should (equal shown '(("/tmp/two" "before" "after"))))
          (opencode-ide-files-preview-cancel)
          (funcall (car callbacks) '((:file "two" :before "before" :after "late")) nil)
          (should (= (length shown) 1)))))))

(ert-deftest opencode-ide-files-preview-queued-file-preserves-editable-active-review ()
  (opencode-ide-files-test
    (let ((opencode-ide-mcp--sessions (make-hash-table :test 'equal))
          (opencode-ide-v2--reviews (make-hash-table :test 'equal))
          (opencode-ide-v2--pending-reviews nil) (opencode-ide-v2--active-review nil)
          (opencode-ide-files-auto-show t)
          (opencode-ide-session-event-hook '(opencode-ide-files-notice))
          (opencode-ide-show-opencode-window-in-ediff nil)
          (opencode-ide-switch-tab-on-ediff nil)
          (ediff-startup-hook (copy-sequence ediff-startup-hook))
          (ediff-before-setup-hook (copy-sequence ediff-before-setup-hook))
          (first-path (make-temp-name "/tmp/cursor-first-"))
          (second-path (make-temp-name "/tmp/cursor-second-"))
          first second tree control proposal)
      (setf (opencode-ide-mcp-session-deferred s) (make-hash-table :test 'equal))
      (puthash "native-test" s opencode-ide-mcp--sessions)
      (save-window-excursion
        (cl-letf (((symbol-function 'run-at-time) (lambda (&rest _) nil)))
          (unwind-protect
              (progn
                (switch-to-buffer buffer)
                (setq first (alist-get 'id (opencode-ide-v2--request-review s
                                `((path . ,first-path) (before . "") (after . "first proposal\n")))))
                (opencode-ide-v2--next-review)
                (setq control (alist-get 'control-buffer (gethash first (opencode-ide-mcp-session-active-diffs s)))
                      proposal (alist-get 'buffer-B (gethash first (opencode-ide-mcp-session-active-diffs s))))
                (with-current-buffer proposal (goto-char (point-max)) (insert "user edit\n"))
                (setq second (alist-get 'id (opencode-ide-v2--request-review s
                                 `((path . ,second-path) (before . "old\n") (after . "second proposal\n"))))
                      tree (gethash s opencode-ide-files--views))
                (opencode-ide-files-preview-test-select tree second-path)
                (should (eq (window-buffer (selected-window)) tree))
                (let ((preview (buffer-local-value 'opencode-ide-files-preview--control tree)))
                  (should (buffer-live-p preview))
                  (should-not (eq control preview))
                  (with-current-buffer preview
                    (should (equal (with-current-buffer ediff-buffer-A (buffer-string)) "old\n"))
                    (should (equal (with-current-buffer ediff-buffer-B (buffer-string)) "second proposal\n"))
                    (should (buffer-local-value 'buffer-read-only ediff-buffer-A))
                    (should-not (buffer-local-value 'buffer-read-only ediff-buffer-B))))
                (should (equal opencode-ide-v2--active-review first))
                (should (equal opencode-ide-v2--pending-reviews (list second)))
                (dolist (key (list first second))
                  (should (equal (alist-get 'status (plist-get (gethash key opencode-ide-v2--reviews) :result)) "pending")))
                (opencode-ide-files-preview-test-select tree first-path)
                (should-not (buffer-local-value 'opencode-ide-files-preview--control tree))
                (should (eq (window-buffer (selected-window)) tree))
                (should (get-buffer-window proposal t))
                (with-current-buffer proposal
                  (should-not buffer-read-only)
                  (should (equal (buffer-string) "first proposal\nuser edit\n"))))
            (when (buffer-live-p tree)
              (with-current-buffer tree (opencode-ide-files-preview-cancel)))
            (dolist (key (list first second)) (when key (opencode-ide-v2--cancel-review key)))
            (when (buffer-live-p tree) (kill-buffer tree))))))))

(ert-deftest opencode-ide-files-preview-applied-file-quit-cleans-only-preview ()
  (opencode-ide-files-test
    (save-window-excursion
      (let ((tree (current-buffer))
            (unrelated (generate-new-buffer " *preview unrelated sidebar*"))
            left right control)
        (unwind-protect
            (progn
              (puthash s tree opencode-ide-files--views)
              (opencode-ide-files-show tree)
              (select-window (get-buffer-window tree t))
              (let ((w (display-buffer-in-side-window unrelated '((side . right) (slot . 3)))))
                (set-window-dedicated-p w t))
              (cl-letf (((symbol-function 'opencode-ide-client-get-diff)
                         (lambda (_s _c callback &rest _)
                           (funcall callback '((:file "applied.el"
                                               :patch "--- a/applied.el\n+++ b/applied.el\n@@ -1 +1 @@\n-old\n+new\n")) nil)
                           nil)))
                (opencode-ide-files-preview--run tree 0
                  '(:path "/tmp/applied.el" :directory "/tmp/" :conversation "ses_test" :status "applied")))
              (setq control opencode-ide-files-preview--control)
              (should (buffer-live-p control))
              (should (eq (window-buffer (selected-window)) tree))
              (should (window-dedicated-p (get-buffer-window unrelated t)))
              (with-current-buffer control
                (setq left ediff-buffer-A right ediff-buffer-B)
                (should (equal (with-current-buffer left (buffer-string)) "old\n"))
                (should (equal (with-current-buffer right (buffer-string)) "new\n"))
                (ediff-really-quit nil))
              (should-not (buffer-live-p left))
              (should-not (buffer-live-p right))
              (should-not (buffer-live-p tree))
              (should (buffer-live-p unrelated))
              (should (get-buffer-window unrelated t)))
          (when (buffer-live-p tree) (with-current-buffer tree (opencode-ide-files-preview-cancel)))
          (when (buffer-live-p unrelated) (kill-buffer unrelated)))))))
(ert-deftest opencode-ide-files-preview-unregistered-rename-follows-evil-cursor ()
  "The later file in a mutation is previewable before its review is requested."
  (skip-unless (require 'evil nil t))
  (dolist (state '(normal insert))
    (opencode-ide-files-test
      (let* ((opencode-ide-mcp--sessions (make-hash-table :test 'equal))
             (opencode-ide-v2--reviews (make-hash-table :test 'equal))
             (opencode-ide-v2--pending-reviews nil) (opencode-ide-v2--active-review nil)
             (opencode-ide-files-preview--snapshots (make-hash-table :test 'eq))
             (opencode-ide-files-auto-show t)
             (opencode-ide-session-event-hook '(opencode-ide-files-notice))
             (opencode-ide-show-opencode-window-in-ediff nil)
             (opencode-ide-switch-tab-on-ediff nil)
             (ediff-startup-hook (copy-sequence ediff-startup-hook))
             (ediff-before-setup-hook (copy-sequence ediff-before-setup-hook))
             (prefix (make-temp-name "/tmp/cursor-rename-"))
             (first-path (concat prefix "-a.el"))
             (source (concat prefix "-old.css"))
             (target (concat prefix "-z.css"))
             first tree control proposal)
        (setf (opencode-ide-mcp-session-deferred s) (make-hash-table :test 'equal))
        (puthash "native-test" s opencode-ide-mcp--sessions)
        (save-window-excursion
          (cl-letf (((symbol-function 'run-at-time) (lambda (&rest _) nil))
                    ((symbol-function 'opencode-ide-client-get-diff)
                     (lambda (&rest _) (ert-fail "Unapplied proposal fell back to recorded diff"))))
            (unwind-protect
                (progn
                  (switch-to-buffer buffer)
                  (opencode-ide-v2--review-status s
                    `((id . "batch") (sessionID . "ses_test") (toolID . "batch") (status . "proposed")
                      (files . (((path . ,first-path)) ((path . ,source) (destination . ,target))))
                      (previews . (((path . ,first-path) (before . "") (after . "first\n"))
                                   ((path . ,source) (destination . ,target) (before . "old\n") (after . "renamed\n"))))))
                  (setq first (alist-get 'id (opencode-ide-v2--request-review s
                                `((path . ,first-path) (before . "") (after . "first\n")
                                  (toolID . "batch") (sessionID . "ses_test")))))
                  (opencode-ide-v2--next-review)
                  (setq tree (gethash s opencode-ide-files--views)
                        control (alist-get 'control-buffer (gethash first (opencode-ide-mcp-session-active-diffs s)))
                        proposal (alist-get 'buffer-B (gethash first (opencode-ide-mcp-session-active-diffs s))))
                  (with-current-buffer proposal (goto-char (point-max)) (insert "user edit\n"))
                  (should-not (file-exists-p target))
                  (should (= 1 (hash-table-count opencode-ide-v2--reviews)))
                  (opencode-ide-files-preview-test-select tree first-path)
                  (with-current-buffer tree
                    (evil-local-mode 1)
                    (if (eq state 'normal) (evil-normal-state) (evil-insert-state))
                    (execute-kbd-macro (kbd (if (eq state 'normal) "j" "<down>")))
                    (should (equal target (plist-get (get-text-property (line-beginning-position) 'opencode-files-record) :path)))
                    (should (timerp opencode-ide-files-preview--timer))
                    (cancel-timer opencode-ide-files-preview--timer)
                    (let ((position (point)) (queue (copy-sequence opencode-ide-v2--pending-reviews)))
                      (opencode-ide-files-preview--run tree opencode-ide-files-preview--generation
                        (get-text-property (line-beginning-position) 'opencode-files-record))
                      (should (eq (window-buffer (selected-window)) tree))
                      (should (= position (point)))
                      (should (eq state evil-state))
                      (should (equal queue opencode-ide-v2--pending-reviews))
                      (should (equal first opencode-ide-v2--active-review))
                      (let ((preview opencode-ide-files-preview--control))
                        (should (get-buffer-window preview t))
                        (should-not (get-buffer-window control t))
                        (with-current-buffer preview
                          (should (get-buffer-window ediff-buffer-A t))
                          (should (get-buffer-window ediff-buffer-B t))
                          (should (equal target opencode-ide-files-preview--path))
                          (should (equal (with-current-buffer ediff-buffer-A (buffer-string)) "old\n"))
                          (should (equal (with-current-buffer ediff-buffer-B (buffer-string)) "renamed\n"))
                          (should (buffer-local-value 'buffer-read-only ediff-buffer-A))
                    (should-not (buffer-local-value 'buffer-read-only ediff-buffer-B))))
                      (should (opencode-ide-files-tree-active-p
                               (get-text-property (line-beginning-position) 'opencode-files-record) s))
                      (should (memq 'opencode-ide-files-active-face
                                    (get-text-property (1- (line-end-position)) 'face)))
                      (should-not (opencode-ide-files-tree-active-p (list :path first-path) s)))
                    (execute-kbd-macro (kbd (if (eq state 'normal) "k" "<up>")))
                    (cancel-timer opencode-ide-files-preview--timer)
                    (opencode-ide-files-preview--run tree opencode-ide-files-preview--generation
                      (get-text-property (line-beginning-position) 'opencode-files-record))
                    (should (eq state evil-state))
                    (should (get-buffer-window control t))
                    (should-not opencode-ide-files-preview--control))
                  (with-current-buffer proposal
                    (should-not buffer-read-only)
                    (should (equal (buffer-string) "first\nuser edit\n"))))
              (when (buffer-live-p tree) (with-current-buffer tree (opencode-ide-files-preview-cancel)))
              (when first (opencode-ide-v2--cancel-review first))
              (when (buffer-live-p tree) (kill-buffer tree)))))))))

(ert-deftest opencode-ide-files-preview-private-snapshots-stay-out-of-observers ()
  (opencode-ide-files-test
    (let ((opencode-ide-files-preview--snapshots (make-hash-table :test 'eq)) notices)
      (setf (opencode-ide-mcp-session-reviews s) (make-hash-table :test 'equal))
      (let ((opencode-ide-session-event-hook
             (list (lambda (kind _session data) (when (eq kind 'files) (push data notices))))))
        (cl-letf (((symbol-function 'opencode-ide-transcript-schedule) #'ignore))
          (opencode-ide-v2--review-status s
            '((id . "batch") (toolID . "batch") (status . "proposed")
              (files . (((path . "/tmp/old") (destination . "/tmp/new"))))
              (previews . (((path . "/tmp/old") (destination . "/tmp/new") (before . "private old") (after . "private new"))))))))
      (should-not (assq 'previews (car notices)))
      (should-not (string-match-p "private" (prin1-to-string notices)))
      (should-not (string-match-p "private" (prin1-to-string (gethash "batch" (opencode-ide-mcp-session-reviews s)))))
      (should (equal "private new" (plist-get (opencode-ide-files-preview--snapshot s
                                               '(:conversation "ses_test" :tool "batch" :path "/tmp/new")) :after)))
      (should (opencode-ide-files-preview--snapshot s '(:conversation "ses_test" :tool "batch" :path "/tmp/old")))
      (should-not (opencode-ide-files-preview--snapshot (make-opencode-ide-mcp-session)
                    '(:conversation "ses_test" :tool "batch" :path "/tmp/new"))))))

(ert-deftest opencode-ide-files-preview-snapshot-revisions-and-lifecycle ()
  (opencode-ide-files-test
    (save-window-excursion
      (switch-to-buffer (current-buffer))
      (let* ((tree (current-buffer)) (opencode-ide-files-preview--snapshots (make-hash-table :test 'eq))
             (record '(:conversation "ses_test" :tool "batch" :path "/tmp/new" :old-path "/tmp/old")))
        (puthash s tree opencode-ide-files--views)
        (let ((inhibit-read-only t)) (insert (propertize "new\n" 'opencode-files-record record)))
        (goto-char (point-min))
        (unwind-protect
            (cl-letf (((symbol-function 'opencode-ide-client-get-diff) (lambda (&rest _) nil)))
              (opencode-ide-files-preview-at-point)
              (let ((generation opencode-ide-files-preview--generation))
                (opencode-ide-files-preview-notice s
                  '((toolID . "batch") (status . "proposed")
                    (previews . (((path . "/tmp/old") (destination . "/tmp/new") (before . "old") (after . "new"))))))
                (should (> opencode-ide-files-preview--generation generation))
                (should-not (opencode-ide-files-preview--current-p tree generation)))
              (let ((generation opencode-ide-files-preview--generation))
                (opencode-ide-files-preview-notice s
                  '((toolID . "batch") (path . "/tmp/old") (status . "accepted") (content . "user edited")))
                (should (> opencode-ide-files-preview--generation generation))
                (should (equal "user edited" (plist-get (opencode-ide-files-preview--snapshot s record) :after))))
              (opencode-ide-files-preview-notice s '((toolID . "batch") (status . "applied")))
              (should (opencode-ide-files-preview--snapshot s record))
              (opencode-ide-files-preview-notice s
                '((toolID . "next") (status . "proposed")
                  (previews . (((path . "/tmp/new") (before . "user edited") (after . "next"))))))
              (should-not (opencode-ide-files-preview--snapshot s record))
              (dolist (status '("rejected" "cancelled" "failed" "conflicting" "unchanged"))
                (opencode-ide-files-preview-notice s
                  '((toolID . "next") (previews . (((path . "/tmp/new") (before . "old") (after . "next"))))))
                (opencode-ide-files-preview-notice s `((toolID . "next") (status . ,status)))
                (should-not (opencode-ide-files-preview--snapshot s '(:conversation "ses_test" :tool "next" :path "/tmp/new"))))
              (opencode-ide-files-preview-lifecycle s 'transport-stopped)
              (should-not (gethash s opencode-ide-files-preview--snapshots))
              (should-not opencode-ide-files-preview--timer))
          (opencode-ide-files-preview-cancel))))))

(ert-deftest opencode-ide-files-preview-recorded-rename-uses-source-path ()
  (opencode-ide-files-test
    (save-window-excursion
      (switch-to-buffer (current-buffer))
      (let ((tree (current-buffer)) shown)
        (cl-letf (((symbol-function 'opencode-ide-client-get-diff)
                   (lambda (_s _c callback &rest _)
                     (funcall callback '((:file "old" :before "before" :after "after")) nil)))
                  ((symbol-function 'opencode-ide-files-preview--show)
                   (lambda (_tree _generation _record before after) (setq shown (list before after)))))
          (opencode-ide-files-preview--run tree 0
            '(:conversation "ses_test" :path "/tmp/new" :old-path "/tmp/old" :directory "/tmp/"))
          (should (equal shown '("before" "after"))))))))

(ert-deftest opencode-ide-files-preview-accepted-edits-survive-review-removal ()
  (opencode-ide-files-test
    (let ((opencode-ide-files-preview--snapshots (make-hash-table :test 'eq))
          (opencode-ide-v2--reviews (make-hash-table :test 'equal))
          (opencode-ide-v2--pending-reviews nil) (opencode-ide-v2--active-review nil)
          (item '((path . "/tmp/old") (destination . "/tmp/new")
                  (sessionID . "ses_test") (toolID . "batch") (before . "old") (after . "proposal"))))
      (setf (opencode-ide-mcp-session-deferred s) (make-hash-table :test 'equal))
      (opencode-ide-files-preview-notice s
        `((toolID . "batch") (status . "proposed") (previews . (,item))))
      (puthash "accepted-review" (list :session s :item item :result '((status . "pending"))) opencode-ide-v2--reviews)
      (cl-letf (((symbol-function 'run-at-time) (lambda (&rest _) nil)))
        (opencode-ide-v2--finish-review "accepted-review" "accepted" "user edited")
        ;; The bridge deletes the per-file review after receiving the answer.
        (remhash "accepted-review" opencode-ide-v2--reviews)
        (should (equal "user edited"
                       (plist-get (opencode-ide-files-preview--snapshot s
                                    '(:conversation "ses_test" :tool "batch" :path "/tmp/new")) :after)))))))

(ert-deftest opencode-ide-files-preview-unavailable-identifies-selected-file ()
  (opencode-ide-files-test
    (save-window-excursion
      (switch-to-buffer (current-buffer))
      (cl-letf (((symbol-function 'opencode-ide-client-get-diff)
                 (lambda (_s _c callback &rest _) (funcall callback nil nil))))
        (opencode-ide-files-preview--run (current-buffer) 0
          '(:conversation "ses_test" :path "/tmp/missing-proposal" :directory "/tmp/"))
        (should (string-match-p "/tmp/missing-proposal.*No text comparison" opencode-ide-files-preview--error))
        (should (equal " Preview unavailable" (substring-no-properties (opencode-ide-files-details))))))))

(ert-deftest opencode-ide-files-preview-highlights-before-and-after-immediately ()
  "Sidebar snapshots show semantic differences without control-panel input."
  (opencode-ide-files-test
    (save-window-excursion
      (let ((tree (current-buffer))
            (ediff-force-faces t)
            ;; A user preference for ASCII/unselected regions must not leave
            ;; the sidebar's newly opened snapshots without change colors.
            (ediff-use-faces nil)
            (ediff-highlight-all-diffs nil)
            (global-remapping (copy-tree (default-value 'face-remapping-alist))))
        (when (display-graphic-p)
          (let ((removed (color-values (face-background 'diff-removed nil t)))
                (added (color-values (face-background 'diff-added nil t))))
            (should (> (car removed) (cadr removed)))
            (should (> (cadr added) (car added)))))
        (puthash s tree opencode-ide-files--views)
        (opencode-ide-files-show tree)
        (select-window (get-buffer-window tree t))
        (unwind-protect
            (dolist (texts '(("a { color: red; }\n\nkeep\nkeep\nkeep\n\nb { color: blue; }\n"
                              "a { color: pink; }\n\nkeep\nkeep\nkeep\n\nb { color: green; }\n")
                             ("" "a { color: green; }\n")
                             ("a { color: red; }\n" "")
                             ("same\n" "same\n")))
              (opencode-ide-files-preview--show tree 0
                '(:path "/tmp/MangaAdd.css" :directory "/tmp/" :conversation "ses_test")
                (car texts) (cadr texts))
              (should-not opencode-ide-files-preview--error)
              (should (eq (window-buffer (selected-window)) tree))
              (with-current-buffer opencode-ide-files-preview--control
                (should ediff-use-faces)
                (should ediff-highlight-all-diffs)
                (should (eq ediff-highlighting-style 'face))
                (should (= ediff-current-difference
                           (if (equal (car texts) (cadr texts)) -1 0)))
                (cl-mapc
                 (lambda (buffer text read-only)
                   (with-current-buffer buffer
                     (should (eq buffer-read-only read-only))
                     (should-not buffer-file-name)
                     (should (equal (buffer-string) text))))
                 (list ediff-buffer-A ediff-buffer-B) texts '(t nil))
                (when (> ediff-number-of-differences 0)
                  (let ((face (opencode-ide-diff-colors-face
                               (opencode-ide-diff-colors-kind (length (car texts)) (length (cadr texts)))
                               "current")))
                    (should (eq face (overlay-get ediff-current-diff-overlay-A 'face)))
                    (should (eq face (overlay-get ediff-current-diff-overlay-B 'face))))
                  (when (and (> (length (car texts)) 0) (> (length (cadr texts)) 0))
                    (should (< (overlay-start ediff-current-diff-overlay-A)
                               (overlay-end ediff-current-diff-overlay-A)))
                    (should (< (overlay-start ediff-current-diff-overlay-B)
                               (overlay-end ediff-current-diff-overlay-B)))))
                (when (> ediff-number-of-differences 1)
                  ;; Later hunks are colored before navigating to them, too.
                  (should (eq (overlay-get (ediff-get-diff-overlay 1 'A) 'face)
                              'opencode-ide-diff-modified))
                  (should (eq (overlay-get (ediff-get-diff-overlay 1 'B) 'face)
                              'opencode-ide-diff-modified))))
              (should (equal global-remapping (default-value 'face-remapping-alist))))
          (when (buffer-live-p tree)
            (with-current-buffer tree (opencode-ide-files-preview-cancel))))))))

(provide 'opencode-ide-files-preview-tests)
