;;; opencode-ide-files-tests.el --- Changes tree and Git regressions -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
(require 'opencode-ide-native-tests)
(require 'opencode-ide-files)
(require 'opencode-ide-test-support)
(defmacro opencode-ide-files-test (&rest body)
  (declare (indent 0))
  `(opencode-ide-native-test
     (let ((opencode-ide-files--stores (make-hash-table :test 'eq))
           (opencode-ide-files--views (make-hash-table :test 'eq))
           (opencode-ide-files-auto-show nil))
       (with-temp-buffer
         (opencode-ide-files-mode)
         (setq-local opencode-ide--session s default-directory "/tmp/")
         ,@body))))
(defun opencode-ide-files-test-notice (instance status &optional tool)
  (opencode-ide-files-notice 'files instance
    `((sessionID . "ses_test") (toolID . ,(or tool "tool_one")) (status . ,status)
      (files . (((path . "/tmp/src/a.el") (kind . "update"))
                ((path . "/tmp/new.el") (kind . "add"))
                ((path . "/tmp/old.el") (destination . "/tmp/renamed.el") (kind . "update")))))))

(ert-deftest opencode-ide-files-proposals-applied-rejected-and-rename ()
  (opencode-ide-files-test
    (opencode-ide-files-test-notice s "proposed")
    (should (= 3 (length (opencode-ide-files-records s))))
    (should-not (cl-some (lambda (r) (plist-get r :applied)) (opencode-ide-files-records s)))
    (opencode-ide-files-test-notice s "accepted")
    (should-not (cl-some (lambda (r) (plist-get r :applied)) (opencode-ide-files-records s)))
    (opencode-ide-files-test-notice s "applied")
    (opencode-ide-files-test-notice s "proposed" "tool_two")
    (opencode-ide-files-test-notice s "rejected" "tool_two")
    (dolist (r (opencode-ide-files-records s)) (should (plist-get r :applied)) (should (equal "rejected" (plist-get r :status))))
    (let ((r (gethash '("ses_test" "/tmp/renamed.el") (opencode-ide-files-store s))))
      (should (equal "rename" (plist-get r :kind))) (should (equal "/tmp/old.el" (plist-get r :old-path))))))

(ert-deftest opencode-ide-files-individual-approval-does-not-approve-siblings ()
  (opencode-ide-files-test
    (opencode-ide-files-test-notice s "proposed")
    (opencode-ide-files-notice 'files s '((sessionID . "ses_test") (toolID . "tool_one") (path . "/tmp/new.el") (status . "accepted") (reviewID . "review-one")))
    (should (equal "accepted" (plist-get (gethash '("ses_test" "/tmp/new.el") (opencode-ide-files-store s)) :status)))
    (should (equal "proposed" (plist-get (gethash '("ses_test" "/tmp/src/a.el") (opencode-ide-files-store s)) :status)))))

(ert-deftest opencode-ide-files-rejected-proposals-disappear-immediately ()
  (opencode-ide-files-test
    (puthash s (current-buffer) opencode-ide-files--views)
    (opencode-ide-files-test-notice s "proposed")
    (opencode-ide-files-render)
    (should (string-match-p "new.el" (buffer-string)))
    ;; One rejected file disappears while its pending siblings remain.
    (opencode-ide-files-notice 'files s
      '((sessionID . "ses_test") (toolID . "tool_one")
        (path . "/tmp/new.el") (status . "rejected")))
    (should-not (string-match-p "new.el" (buffer-string)))
    (should (string-match-p "a.el" (buffer-string)))
    (should (string-match-p "renamed.el" (buffer-string)))
    ;; Tool-wide rejection also removes the remaining rows and directory count.
    (opencode-ide-files-notice 'files s
      '((sessionID . "ses_test") (toolID . "tool_one") (status . "rejected")))
    (should (string-match-p "Changes (0)" (buffer-string)))
    (should-not (string-match-p "a.el\\|renamed.el" (buffer-string)))
    ;; Keep outcomes available for transcript/history rather than losing them.
    (should (= 3 (length (opencode-ide-files-records s))))))

(ert-deftest opencode-ide-files-rejecting-later-edit-keeps-applied-file ()
  (opencode-ide-files-test
    (puthash s (current-buffer) opencode-ide-files--views)
    (opencode-ide-files-record s "ses_test" "kept.el" "update" "applied" nil "first")
    (opencode-ide-files-notice 'files s
      '((sessionID . "ses_test") (toolID . "later") (status . "proposed") (path . "kept.el")))
    (opencode-ide-files-notice 'files s
      '((sessionID . "ses_test") (toolID . "later") (status . "rejected") (path . "kept.el")))
    (should (string-match-p "kept.el" (buffer-string)))
    (should (string-match-p "Changes (1)" (buffer-string)))))

(ert-deftest opencode-ide-files-hydration-does-not-resurrect-proposals ()
  (opencode-ide-files-test
    (opencode-ide-files-record s "ses_test" "a.el" "update" "applied")
    (opencode-ide-files-record s "ses_test" "a.el" "update" "conflicting")
    (opencode-ide-files-record s "ses_test" "a.el" "modified" "recorded")
    (let ((r (car (opencode-ide-files-records s))))
      (should (equal "conflicting" (plist-get r :status))) (should (plist-get r :applied)))))

(ert-deftest opencode-ide-files-tree-folds-git-and-stable-selection ()
  (opencode-ide-files-test
    (opencode-ide-files-test-notice s "applied")
    (puthash "/tmp/src/a.el" '(:index "M" :worktree "M") opencode-ide-files--git)
    (opencode-ide-files-render)
    (should (string-match-p "MM" (buffer-string)))
    (goto-char 1) (search-forward "src/") (beginning-of-line)
    (let ((key (get-text-property (point) 'opencode-files-key)))
      (opencode-ide-files-toggle-node)
      (should (gethash key opencode-ide-files--folds))
      (should-not (string-match-p "a.el" (buffer-string)))
      (opencode-ide-files-render)
      (should (equal key (get-text-property (line-beginning-position) 'opencode-files-key)))
      (opencode-ide-files-toggle-node)
      (should (string-match-p "a.el" (buffer-string))))))

(ert-deftest opencode-ide-files-conversation-child-and-sibling-isolation ()
  (opencode-ide-files-test
    (let ((state (opencode-ide-session-init s)) (child (opencode-ide-state-new-conversation "ses_child")))
      (setf (opencode-ide-conversation-state-parent-id child) "ses_test")
      (puthash "ses_child" child (opencode-ide-state-conversations state))
      (opencode-ide-files-record s "ses_test" "root.el" "add" "applied")
      (opencode-ide-files-record s "ses_child" "child.el" "add" "applied")
      (opencode-ide-files-record s "ses_unrelated" "other.el" "add" "applied")
      (should (= 2 (length (opencode-ide-files-records s))))
      (opencode-ide-files-render) (should (string-match-p "child.el" (buffer-string)))
      (should-not (string-match-p "ses_child" (buffer-string)))
      (should-not (string-match-p "other.el" (buffer-string)))
      (setf (opencode-ide-mcp-session-v2-id s) "ses_child")
      (should (= 1 (length (opencode-ide-files-records s)))))))

(ert-deftest opencode-ide-files-visit-keeps-active-ediff-and-queue-order ()
  (opencode-ide-files-test
    (let ((control (generate-new-buffer " *files ediff*")) visited)
      (unwind-protect
          (progn
            (opencode-ide-files-record s "ses_test" "/tmp/absent-proposal-file" "add" "waiting" nil "tool" "review")
            (puthash "review" `((control-buffer . ,control)) (opencode-ide-mcp-session-active-diffs s))
            (opencode-ide-files-render)
            (goto-char (point-min)) (search-forward "absent-proposal-file") (beginning-of-line)
            (cl-letf (((symbol-function 'opencode-ide-v2-show-review) (lambda (id) (setq visited id)))
                      ((symbol-function 'pop-to-buffer) (lambda (&rest _) (ert-fail "Only selected control instead of restoring panes"))))
              (opencode-ide-files-visit))
            (should (equal visited "review"))
            (clrhash (opencode-ide-mcp-session-active-diffs s))
            (cl-letf (((symbol-function 'find-file-other-window) (lambda (&rest _) (ert-fail "Visited virtual file")))
                      ((symbol-function 'opencode-ide-v2--next-review) (lambda () (ert-fail "Reordered approvals"))))
              (opencode-ide-files-visit)))
        (kill-buffer control)))))

(ert-deftest opencode-ide-files-click-never-replaces-one-active-review-pane ()
  (opencode-ide-files-test
    (let ((control (generate-new-buffer " *files protected ediff*")))
      (unwind-protect
          (progn
            (puthash "review" `((control-buffer . ,control) (old-file-path . "/tmp/first.el"))
                     (opencode-ide-mcp-session-active-diffs s))
            (dolist (status '("applied" "waiting"))
              (opencode-ide-files-record s "ses_test" "/tmp/second.el" "update" status)
              (opencode-ide-files-render)
              (goto-char (point-min)) (search-forward "second.el") (beginning-of-line)
              (cl-letf (((symbol-function 'file-exists-p) (lambda (_) t))
                        ((symbol-function 'find-file-other-window) (lambda (&rest _) (ert-fail "Replaced one comparison pane")))
                        ((symbol-function 'opencode-ide-v2--next-review) (lambda () (ert-fail "Advanced review queue"))))
                (opencode-ide-files-visit))))
        (kill-buffer control)))))

(ert-deftest opencode-ide-files-click-recovers-review-by-file-path ()
  (opencode-ide-files-test
    (let ((control (generate-new-buffer " *files recovered ediff*")) restored)
      (unwind-protect
          (progn
            (opencode-ide-files-record s "ses_test" "/tmp/renamed.el" "rename" "waiting" nil "new-tool" "new-queued-review")
            (puthash "active-review" `((control-buffer . ,control) (new-file-path . "/tmp/renamed.el"))
                     (opencode-ide-mcp-session-active-diffs s))
            (opencode-ide-files-render)
            (goto-char (point-min)) (search-forward "renamed.el") (beginning-of-line)
            (cl-letf (((symbol-function 'opencode-ide-v2-show-review) (lambda (id) (setq restored id)))
                      ((symbol-function 'find-file-other-window) (lambda (&rest _) (ert-fail "Replaced review pane"))))
              (opencode-ide-files-visit))
            (should (equal restored "active-review")))
        (kill-buffer control)))))

(ert-deftest opencode-ide-files-paginated-resume-hydration-and-cwd ()
  (opencode-ide-files-test
    (let ((original default-directory) (pages 0) ranges)
      (cl-letf (((symbol-function 'opencode-ide-git-refresh) (lambda (_ done) (funcall done nil "No Git") #'ignore))
                ((symbol-function 'opencode-ide-client-list-messages)
                 (lambda (_ _id callback &rest args)
                   (cl-incf pages)
                   (funcall callback
                    (if (plist-get args :cursor)
                        (list :items (list (make-opencode-ide-message :id "idle" :kind 'idle :time '(:created 3) :finish "succeeded")))
                      (list :items (list (make-opencode-ide-message :id "u" :kind 'user :text "prompt" :time '(:created 1))
                                         (make-opencode-ide-message :id "a" :kind 'assistant :time '(:created 2))) :next "cursor")) nil)))
                ((symbol-function 'opencode-ide-client-get-diff)
                 (lambda (_ _id callback &rest args)
                   (push args ranges) (funcall callback '((:file "src/recovered.el" :status "added")) nil))))
        (opencode-ide-files-refresh)
        (should (= pages 2)) (should (= 1 (length ranges)))
        (should (equal (plist-get (car ranges) :from) "u"))
        (should (string-match-p "recovered.el" (buffer-string)))
        (should (= 0 opencode-ide-files--loading))
        (should (equal default-directory original))
        (should (equal "/tmp/" (opencode-ide-mcp-session-project-dir s)))))))

(ert-deftest opencode-ide-files-stale-http-and-close-cleanup ()
  (opencode-ide-files-test
    (let (callback cancelled)
      (puthash s (current-buffer) opencode-ide-files--views)
      (cl-letf (((symbol-function 'opencode-ide-client-list-messages) (lambda (_ _id done &rest _) (setq callback done)))
                ((symbol-function 'opencode-ide-git-refresh) (lambda (&rest _) (lambda () (setq cancelled t)))))
        (opencode-ide-files-record s "ses_test" "one.el" "update" "applied")
        (opencode-ide-files-refresh)
        (setq opencode-ide-files--subscription (opencode-ide-session-subscribe s #'ignore))
        (opencode-ide-files-release)
        (should cancelled)
        (should-not (memq #'ignore (opencode-ide-mcp-session-subscribers s)))
        (funcall callback (list :items (list (make-opencode-ide-message :id "late" :kind 'user))) nil)
        (should (= 1 (hash-table-count (opencode-ide-files-store s))))))))

(ert-deftest opencode-ide-files-ediff-restores-only-owned-sidebar ()
  (opencode-ide-files-test
    (let ((proposal (generate-new-buffer " *files proposal*")) shown)
      (unwind-protect
          (progn
            (puthash s (current-buffer) opencode-ide-files--views)
            (puthash "review" `((buffer-B . ,proposal)) (opencode-ide-mcp-session-active-diffs s))
            (cl-letf (((symbol-function 'opencode-ide-files-show) (lambda (b) (push b shown))))
              (let ((ediff-buffer-B nil)) (opencode-ide-files-ediff)) (should-not shown)
              (let ((ediff-buffer-B proposal)) (opencode-ide-files-ediff))
              (should (equal shown (list (current-buffer))))))
        (kill-buffer proposal)))))

(ert-deftest opencode-ide-files-ediff-quit-closes-restored-own-panel ()
  (opencode-ide-files-test
    (save-window-excursion
      (let ((sidebar (opencode-ide-files-open s t))
            (other (make-opencode-ide-mcp-session :session-id "other" :project-dir "/tmp/"))
            (opencode-ide-show-opencode-window-in-ediff nil)
            (opencode-ide-switch-tab-on-ediff nil)
            (ediff-startup-hook (copy-sequence ediff-startup-hook))
            (ediff-before-setup-hook (copy-sequence ediff-before-setup-hook))
            control foreign)
        (unwind-protect
            (progn
              (setq foreign (opencode-ide-files-open other t))
              ;; Capture a layout already containing the Changes panel, as
              ;; automatic proposal notification does before opening Ediff.
              (select-window (cl-find-if (lambda (w) (not (window-parameter w 'window-side)))
                                        (window-list)))
              (opencode-ide-mcp-handle-open-diff
               `((old_file_path . ,(make-temp-name "/tmp/quit-panel-"))
                 (new_file_path . "/tmp/quit-panel-destination")
                 (new_file_contents . "proposal\n") (tab_name . "quit-panel")) s)
              (setq control (alist-get 'control-buffer
                                      (gethash "quit-panel" (opencode-ide-mcp-session-active-diffs s))))
              (should (get-buffer-window sidebar t))
              ;; Leave verdict handling to its own tests; exercise real Ediff
              ;; teardown and this review's installed quit/layout hook.
              (cl-letf (((symbol-function 'opencode-ide-mcp--handle-ediff-quit) #'ignore))
                (with-current-buffer control (ediff-really-quit nil)))
              (should-not (buffer-live-p sidebar))
              (should-not (gethash s opencode-ide-files--views))
              (should (buffer-live-p foreign))
              (should (get-buffer-window foreign t)))
          (when (buffer-live-p control)
            (with-current-buffer control (setq ediff-quit-hook nil)))
          (opencode-ide-mcp--cleanup-diff "quit-panel" s)
          (dolist (b (list sidebar foreign))
            (when (buffer-live-p b) (with-current-buffer b (opencode-ide-files-close)))))))))

(ert-deftest opencode-ide-git-porcelain-nul-renames-and-unusual-paths ()
  (let ((table (opencode-ide-git-parse (concat "MM src/space file.el\0?? new\nline.el\0R  newname.el\0oldname.el\0!! ignored/\0UU conflict.el\0") "/tmp/")))
    (should (equal "Git index:M work:M" (opencode-ide-git-label (gethash "/tmp/src/space file.el" table))))
    (should (equal "Git ??" (opencode-ide-git-label (gethash "/tmp/new\nline.el" table))))
    (should (equal "oldname.el" (plist-get (gethash "/tmp/newname.el" table) :original)))
    (should (gethash "/tmp/oldname.el" table))
    (should (equal "Git ignored" (opencode-ide-git-label (gethash "/tmp/ignored/" table))))
    (should (equal "Git index:U work:U" (opencode-ide-git-label (gethash "/tmp/conflict.el" table))))))

(defun opencode-ide-files-test-git (&rest args)
  (unless (= 0 (apply #'call-process "git" nil nil nil args)) (error "Git fixture failed %S" args)))
(ert-deftest opencode-ide-git-real-worktree-and-no-repository ()
  (skip-unless (executable-find "git"))
  (let* ((root (make-temp-file "opencode-files-git-" t)) (default-directory root) result failure done cancel)
    (unwind-protect
        (progn
          (setq cancel (opencode-ide-git-refresh root (lambda (table error) (setq result table failure error done t))))
          (let ((end (+ (float-time) 5))) (while (and (not done) (< (float-time) end)) (accept-process-output nil 0.02)))
          (should done) (should failure)
          (opencode-ide-files-test-git "init" "-q")
          (with-temp-file (expand-file-name "a.el" root) (insert "base"))
          (opencode-ide-files-test-git "add" "a.el")
          (opencode-ide-files-test-git "-c" "user.name=Fixture" "-c" "user.email=fixture@example.test" "commit" "-qm" "base")
          (opencode-ide-files-test-git "worktree" "add" "-qb" "files-worktree" "tree")
          (let ((default-directory (expand-file-name "tree/" root)))
            (with-temp-file (expand-file-name "a.el" default-directory) (insert "index"))
            (opencode-ide-files-test-git "add" "a.el")
            (with-temp-file (expand-file-name "a.el" default-directory) (insert "working"))
            (with-temp-file (expand-file-name "new.el" default-directory) (insert "new"))
            (setq done nil cancel (opencode-ide-git-refresh default-directory (lambda (table error) (setq result table failure error done t))))
            (let ((end (+ (float-time) 5))) (while (and (not done) (< (float-time) end)) (accept-process-output nil 0.02)))
            (should done) (should-not failure)
            (should (equal "Git index:M work:M" (opencode-ide-git-label (gethash (expand-file-name "a.el" default-directory) result))))
            (should (equal "Git ??" (opencode-ide-git-label (gethash (expand-file-name "new.el" default-directory) result))))))
      (when cancel (funcall cancel)) (delete-directory root t))))

(provide 'opencode-ide-files-tests)

(ert-deftest opencode-ide-files-render-does-no-io-and-keeps-window-node ()
  (opencode-ide-files-test
    (save-window-excursion
      (switch-to-buffer (current-buffer))
      (opencode-ide-files-record s "ses_test" "z.el" "add" "applied")
      (opencode-ide-files-render)
      (goto-char (point-min)) (search-forward "z.el") (beginning-of-line)
      (set-window-point (selected-window) (point))
      (let ((key (get-text-property (point) 'opencode-files-key)))
        (opencode-ide-files-record s "ses_test" "a.el" "update" "waiting")
        (cl-letf (((symbol-function 'opencode-ide-client-list-messages) (lambda (&rest _) (ert-fail "Render read history")))
                  ((symbol-function 'opencode-ide-git-refresh) (lambda (&rest _) (ert-fail "Render ran Git"))))
          (opencode-ide-files-render))
        (should (equal key (get-text-property (line-beginning-position) 'opencode-files-key)))))))

(ert-deftest opencode-ide-files-git-callbacks-cannot-write-after-close ()
  (opencode-ide-files-test
    (let (callback cancelled)
      (opencode-ide-files-record s "ses_test" "a.el" "add" "applied")
      (cl-letf (((symbol-function 'opencode-ide-git-refresh)
                 (lambda (_ done) (setq callback done) (lambda () (setq cancelled t)))))
        (opencode-ide-files-refresh-git)
        (opencode-ide-files-cancel)
        (should cancelled)
        (funcall callback (let ((h (make-hash-table :test 'equal))) (puthash "/tmp/a.el" '(:index "M" :worktree " ") h) h) nil)
        (should (= 0 (hash-table-count opencode-ide-files--git)))))))

(ert-deftest opencode-ide-files-git-refresh-clears-previous-dirty-badges ()
  (opencode-ide-files-test
    (opencode-ide-files-record s "ses_test" "a.el" "add" "applied")
    (let ((table (make-hash-table :test 'equal)))
      (puthash "/tmp/a.el" '(:index "M" :worktree " ") opencode-ide-files--git)
      (cl-letf (((symbol-function 'opencode-ide-git-refresh) (lambda (_ done) (funcall done table nil) #'ignore)))
        (opencode-ide-files-refresh-git))
      (should-not (gethash "/tmp/a.el" opencode-ide-files--git))
      (should-not (string-match-p "a.el.*M" (buffer-string)))
      (goto-char (point-min)) (search-forward "a.el")
      (should (string-match-p "Git clean" (get-text-property (point) 'help-echo))))))

(ert-deftest opencode-ide-files-stopped-sibling-and-reconnect-isolation ()
  (opencode-ide-files-test
    (let ((other (opencode-ide-shared-instance "sibling")))
      (puthash s (current-buffer) opencode-ide-files--views)
      (opencode-ide-files-subscribe)
      (should opencode-ide-files--subscription)
      (opencode-ide-files-lifecycle other 'server-exited)
      (should opencode-ide-files--subscription)
      (opencode-ide-files-lifecycle s 'server-exited)
      (should-not opencode-ide-files--subscription)
      (opencode-ide-files-notice 'state s (make-opencode-ide-event :kind 'connection-changed))
      (should opencode-ide-files--subscription)
      (should (timerp opencode-ide-files--timer)))))

(ert-deftest opencode-ide-files-decoration-errors-cannot-break-review ()
  (let ((opencode-ide-session-event-hook (list (lambda (&rest _) (error "Bad optional decoration")))))
    (should (progn (opencode-ide-v2--files-notify (opencode-ide-shared-instance) '((status . "accepted"))) t))))

(ert-deftest opencode-ide-git-ignored-directory-and-unavailable-remote ()
  (let ((table (make-hash-table :test 'equal)))
    (puthash "/tmp/ignored/" '(:index "!" :worktree "!") table)
    (should (equal "Git ignored" (opencode-ide-git-label (opencode-ide-git-entry "/tmp/ignored/missing.el" table))))
    (cl-letf (((symbol-function 'file-truename) (lambda (&rest _) (ert-fail "Contacted remote"))))
      (should-not (opencode-ide-git-entry "/ssh:fixture:/project/a" table)))))

(ert-deftest opencode-ide-files-project-root-and-compact-review-details ()
  (opencode-ide-files-test
    (opencode-ide-files-record s "ses_test" "settings.json" "update" "applied")
    (opencode-ide-files-record s "ses_test" "settings.json" "update" "cancelled")
    (puthash "/tmp/" "Not a Git working tree" opencode-ide-files--git-errors)
    (setq opencode-ide-files--loading 0)
    (opencode-ide-files-render)
    (should (string-match-p "▾ .*tmp/" (buffer-string)))
    (should-not (string-match-p "Conversation\\|ses_test\\|Fetching history\\|cancelled\\|Git unavailable" (buffer-string)))
    (goto-char (point-min)) (search-forward "settings.json") (beginning-of-line)
    (should-not (string-match-p "Git\\|cancelled" (thing-at-point 'line t)))
    (should (string-match-p "cancelled" (opencode-ide-files-details)))
    (should (string-match-p "Not a Git working tree" (get-text-property (point) 'help-echo)))
    (should (string-match-p "Git: Not a Git working tree  Retry" (buffer-string)))
    (goto-char (point-min)) (search-forward "tmp/") (beginning-of-line)
    (opencode-ide-files-toggle-node)
    (should-not (string-match-p "settings.json" (buffer-string)))
    (opencode-ide-files-expand)
    (should (string-match-p "settings.json" (buffer-string)))))

(ert-deftest opencode-ide-files-directories-first-and-root-stable-when-empty ()
  (opencode-ide-files-test
    (opencode-ide-files-render)
    (should (string-match-p "▾ .*tmp/" (buffer-string)))
    (opencode-ide-files-record s "ses_test" "aaa.el" "add" "applied")
    (opencode-ide-files-record s "ses_test" "zebra/deep/last.el" "update" "applied")
    (opencode-ide-files-record s "ses_test" "zebra/a.el" "update" "applied")
    (opencode-ide-files-render)
    (goto-char (point-min))
    (search-forward "tmp/") (search-forward "zebra/") (search-forward "deep/")
    (search-forward "last.el") (search-forward "a.el") (search-forward "aaa.el")
    (should (string-match-p "Changes (3)" (buffer-string)))
    (should (string-match-p "zebra/" (buffer-string)))))

(ert-deftest opencode-ide-files-identical-child-paths-share-one-node-and-active-ediff ()
  (opencode-ide-files-test
    (let* ((state (opencode-ide-session-init s))
           (child (opencode-ide-state-new-conversation "ses_child"))
           (control (generate-new-buffer " *tree ediff*")) visited)
      (unwind-protect
          (progn
            (setf (opencode-ide-conversation-state-parent-id child) "ses_test")
            (puthash "ses_child" child (opencode-ide-state-conversations state))
            (opencode-ide-files-record s "ses_test" "same.el" "update" "applied")
            (opencode-ide-files-record s "ses_child" "same.el" "update" "waiting" nil "tool" "review")
            (puthash "review" `((control-buffer . ,control)) (opencode-ide-mcp-session-active-diffs s))
            (opencode-ide-files-render)
            (should (string-match-p "Changes (1)" (buffer-string)))
            (goto-char (point-min)) (search-forward "same.el") (beginning-of-line)
            (should (= 2 (length (get-text-property (point) 'opencode-files-records))))
            (should (string-match-p "ses_child" (get-text-property (point) 'help-echo)))
            (cl-letf (((symbol-function 'opencode-ide-v2-show-review) (lambda (id) (setq visited id))))
              (opencode-ide-files-visit))
            (should (equal visited "review")))
        (kill-buffer control)))))

(ert-deftest opencode-ide-files-external-paths-get-an-explicit-root ()
  (opencode-ide-files-test
    (opencode-ide-files-record s "ses_test" "/elsewhere/new.el" "add" "proposed")
    (opencode-ide-files-render)
    (should (string-match-p "▾ .*elsewhere/" (buffer-string)))
    (should (string-match-p "▾ .*tmp/" (buffer-string)))
    (should-not (string-match-p "\\.\\./" (buffer-string)))
    (should (equal "/tmp/" default-directory))
    (should (equal "/tmp/" (opencode-ide-mcp-session-project-dir s)))))

(ert-deftest opencode-ide-files-tree-render-is-filesystem-free-and-safe-for-odd-names ()
  (opencode-ide-files-test
    (opencode-ide-files-record s "ses_test" "line\nbreak\t100%.el" "update" "applied")
    (cl-letf (((symbol-function 'file-truename) (lambda (&rest _) (ert-fail "Render resolved filesystem path"))))
      (opencode-ide-files-render))
    (goto-char (point-min)) (search-forward "line↵break⇥100%.el")
    (should (string-match-p "line\nbreak\t100%.el" (get-text-property (point) 'help-echo)))))

(ert-deftest opencode-ide-files-navigation-uses-real-parent-nodes ()
  (let ((opencode-ide-files-compact-directories nil))
    (opencode-ide-files-test
    (opencode-ide-files-record s "ses_test" "src/deep/a.el" "update" "applied")
    (opencode-ide-files-render)
    (goto-char (point-min)) (search-forward "a.el") (beginning-of-line)
    (opencode-ide-files-parent)
    (should (string-match-p "deep/" (thing-at-point 'line t)))
    (opencode-ide-files-parent)
    (should-not (string-match-p "a.el" (buffer-string)))
    (opencode-ide-files-parent)
    (should (string-match-p "src/" (thing-at-point 'line t)))
    (opencode-ide-files-expand)
    (should (string-match-p "deep/" (thing-at-point 'line t)))
    (opencode-ide-files-expand)
    (should (string-match-p "a.el" (buffer-string))))))

(ert-deftest opencode-ide-files-git-error-once-and-retry-button ()
  (opencode-ide-files-test
    (opencode-ide-files-test-notice s "applied")
    (puthash "/tmp/" "Not a Git working tree" opencode-ide-files--git-errors)
    (puthash "/elsewhere/" "Not a Git working tree" opencode-ide-files--git-errors)
    (opencode-ide-files-render)
    (goto-char (point-min)) (search-forward "Not a Git working tree")
    (should-not (search-forward "Not a Git working tree" nil t))
    (goto-char (point-min)) (search-forward "Retry")
    (let ((button (button-at (1- (point)))) refreshed)
      (cl-letf (((symbol-function 'opencode-ide-files-refresh) (lambda () (setq refreshed t))))
        (button-activate button))
      (should refreshed))))

(ert-deftest opencode-ide-git-compact-badges-and-colors ()
  (dolist (pair '((nil . "") ((:index "M" :worktree " ") . "M")
                  ((:index " " :worktree "D") . "D") ((:index "M" :worktree "M") . "MM")
                  ((:index "?" :worktree "?") . "U") ((:index "!" :worktree "!") . "I")
                  ((:index "U" :worktree "U") . "!")))
    (should (equal (opencode-ide-git-badge (car pair)) (cdr pair))))
  (dolist (pair '(("A " . opencode-ide-git-added-face)
                  ("??" . opencode-ide-git-untracked-face)
                  ("R " . opencode-ide-git-renamed-face)
                  ("C " . opencode-ide-git-added-face)
                  (" M" . opencode-ide-git-modified-face)
                  ("MM" . opencode-ide-git-modified-face)
                  ("AM" . opencode-ide-git-modified-face)
                  ("RM" . opencode-ide-git-modified-face)
                  (" T" . opencode-ide-git-modified-face)
                  (" D" . opencode-ide-git-deleted-face)
                  ("AD" . opencode-ide-git-deleted-face)
                  ("UU" . opencode-ide-git-conflict-face)
                  ("AA" . opencode-ide-git-conflict-face)
                  ("DD" . opencode-ide-git-conflict-face)
                  ("!!" . opencode-ide-git-ignored-face)))
    (should (eq (opencode-ide-git-face (list :index (substring (car pair) 0 1)
                                          :worktree (substring (car pair) 1 2)))
                (cdr pair))))
  (opencode-ide-files-test
    (opencode-ide-files-record s "ses_test" "added.el" "add" "applied")
    (puthash "/tmp/added.el" '(:index "A" :worktree " ") opencode-ide-files--git)
    (opencode-ide-files-render)
    (goto-char (point-min)) (search-forward "added.el")
    (should (eq 'opencode-ide-git-added-face (get-text-property (1- (point)) 'face)))
    (should (string-match-p "^A  " (thing-at-point 'line t)))))

(ert-deftest opencode-ide-files-nested-child-cwd-remains-under-project-root ()
  (opencode-ide-files-test
    (let* ((state (opencode-ide-session-init s))
           (child (opencode-ide-state-new-conversation "ses_child")))
      (setf (opencode-ide-conversation-state-parent-id child) "ses_test"
            (opencode-ide-conversation-state-location child) '(:directory "/tmp/src/"))
      (puthash "ses_child" child (opencode-ide-state-conversations state))
      (opencode-ide-files-record s "ses_child" "nested.el" "add" "applied")
      (opencode-ide-files-render)
      (should (string-match-p "▾ .*tmp/" (buffer-string)))
      (should (string-match-p "src/" (buffer-string)))
      (should-not (string-match-p "^▾ SRC" (buffer-string)))
      (should (equal "/tmp/src/" (plist-get (opencode-ide-conversation-state-location child) :directory))))))

(ert-deftest opencode-ide-files-file-to-directory-and-empty-root-navigation ()
  (opencode-ide-files-test
    (opencode-ide-files-record s "ses_test" "old" "delete" "applied")
    (opencode-ide-files-record s "ses_test" "old/new.el" "add" "applied")
    (opencode-ide-files-record s "ses_test" "/elsewhere/external.el" "add" "applied")
    (opencode-ide-files-render)
    (should (string-match-p "old/" (buffer-string)))
    (should (string-match-p "new.el" (buffer-string)))
    (should (string-match-p " old\n" (buffer-string)))
    (clrhash (opencode-ide-files-store s))
    (opencode-ide-files-record s "ses_test" "/zzz/external.el" "add" "applied")
    (opencode-ide-files-render)
    (goto-char (point-min)) (search-forward "tmp/") (beginning-of-line)
    (let ((before (point)))
      (opencode-ide-files-expand)
      (should (= before (point))))))

(ert-deftest opencode-ide-files-tool-stream-opens-without-review-bridge ()
  (opencode-ide-files-test
    (let ((opencode-ide-files-auto-show t)
          (opencode-ide-session-event-hook '(opencode-ide-files-notice)) sidebar)
      (unwind-protect
          (save-window-excursion
            (switch-to-buffer buffer)
            (let ((window (selected-window)) (position (point)))
              (dolist (name '("edit" "write" "patch"))
                (let* ((input (if (equal name "patch")
                                  '((patchText . "*** Begin Patch\n*** Update File: old.el\n*** Move to: renamed.el\n@@\n-old\n+new\n*** Add File: added.el\n+new\n*** Delete File: removed.el\n*** End Patch"))
                                `((path . ,(concat name ".el")))))
                       (segment-id (opencode-ide-event-make-segment-id "ses_test" name 'tool name)))
                  (opencode-ide-transcript-upsert s
                    `((id . ,name) (type . "assistant")
                      (content . (((id . ,name) (type . "tool") (name . ,name)
                                   (state . ((status . "running") (input . ,input))))))))
                  (opencode-ide-session-dispatch s
                    (make-opencode-ide-event :kind 'tool-updated :source 'local
                      :conversation-id "ses_test" :message-id name :segment-id segment-id
                      :tool-id name :data (list :status 'running :input input)))
                  (setq sidebar (gethash s opencode-ide-files--views))
                  (should (get-buffer-window sidebar t))
                  (should (eq window (selected-window)))
                  (should (= position (point)))
                  (opencode-ide-session-dispatch s
                    (make-opencode-ide-event :kind 'tool-finished :source 'local
                      :conversation-id "ses_test" :message-id name :segment-id segment-id
                      :tool-id name :data '(:status completed :executed t)))))
              (should (= 5 (length (opencode-ide-files-records s))))
              (dolist (record (opencode-ide-files-records s))
                (should (equal "applied" (plist-get record :status))))
              (let ((rename (gethash '("ses_test" "/tmp/renamed.el") (opencode-ide-files-store s))))
                (should (equal "rename" (plist-get rename :kind)))
                (should (equal "/tmp/old.el" (plist-get rename :old-path))))))
        (when (buffer-live-p sidebar) (kill-buffer sidebar))))))

(ert-deftest opencode-ide-files-tool-input-ignores-incomplete-json-and-read-tools ()
  (should-not (opencode-ide-files-tool-paths "edit" "{\"path\":"))
  (should-not (opencode-ide-files-tool-paths "read" '((path . "a.el"))))
  (should (equal '((:path "a.el" :kind "update"))
                 (opencode-ide-files-tool-paths "edit" "{\"filePath\":\"a.el\"}"))))

(ert-deftest opencode-ide-files-tool-failure-preserves-rejected-review ()
  (opencode-ide-files-test
    (let ((opencode-ide-files-auto-show t)
          (opencode-ide-session-event-hook '(opencode-ide-files-notice)))
      (opencode-ide-files-test-notice s "rejected" "edit")
      (opencode-ide-transcript-upsert s
        '((id . "edit") (type . "assistant")
          (content . (((id . "edit") (type . "tool") (name . "edit")
                       (state . ((status . "running") (input . ((path . "src/a.el"))))))))))
      (opencode-ide-session-dispatch s
        (make-opencode-ide-event :kind 'tool-finished :source 'local
          :conversation-id "ses_test" :message-id "edit" :tool-id "edit"
          :segment-id (opencode-ide-event-make-segment-id "ses_test" "edit" 'tool "edit")
          :data '(:status error)))
      (should-not (gethash s opencode-ide-files--views))
      (dolist (record (opencode-ide-files-records s))
        (should (equal "rejected" (plist-get record :status)))))))

(ert-deftest opencode-ide-files-agent-mutations-auto-open-without-stealing-focus ()
  (opencode-ide-files-test
    (let ((opencode-ide-files-auto-show t)
          (opencode-ide-session-event-hook '(opencode-ide-files-notice)) sidebar)
      (unwind-protect
          (save-window-excursion
            (switch-to-buffer buffer)
            (let ((window (selected-window)) (position (point)))
              (dolist (tool '("edit" "write" "patch"))
                (opencode-ide-v2--files-notify s
                  `((sessionID . "ses_test") (toolID . ,tool) (status . "proposed")
                    (files . (((path . ,(concat tool ".el")) (kind . "update"))
                              ((path . "src/other.el") (kind . "add"))))))
                (let ((view (gethash s opencode-ide-files--views)))
                  (when sidebar (should (eq sidebar view)))
                  (setq sidebar view))
                (should (get-buffer-window sidebar t))
                (should (eq window (selected-window)))
                (should (eq buffer (current-buffer)))
                (should (= position (point)))
                (with-current-buffer sidebar
                  (should (string-match-p (concat tool ".el") (buffer-string)))
                  (should (string-match-p "other.el" (buffer-string)))
                  (should opencode-ide-files--subscription)
                  (should (timerp opencode-ide-files--timer))
                  (should-not opencode-ide-files--requests)))
              ;; A repeated review request must not toggle the view closed.
              (opencode-ide-v2--files-notify s '((sessionID . "ses_test") (toolID . "patch")
                                               (path . "patch.el") (status . "waiting")))
              (should (eq sidebar (gethash s opencode-ide-files--views)))
              (should (get-buffer-window sidebar t))
              (should (eq window (selected-window)))))
        (when (buffer-live-p sidebar) (kill-buffer sidebar))))))

(ert-deftest opencode-ide-files-auto-open-scoping-opt-out-and-resolved-notices ()
  (opencode-ide-files-test
    (save-window-excursion
      (opencode-ide-files-test-notice s "proposed")
      (should-not (gethash s opencode-ide-files--views))
      (let ((opencode-ide-files-auto-show t) sidebar)
        (unwind-protect
            (progn
              (opencode-ide-files-notice 'files s '((sessionID . "ses_unrelated") (status . "proposed") (path . "other.el")))
              (opencode-ide-files-notice 'files s '((status . "proposed") (path . "")))
              (dolist (status '("accepted" "applied" "rejected" "cancelled" "failed" "conflicting"))
                (opencode-ide-files-test-notice s status))
              (should-not (gethash s opencode-ide-files--views))
              (let* ((state (opencode-ide-session-init s)) (child (opencode-ide-state-new-conversation "ses_child")))
                (setf (opencode-ide-conversation-state-parent-id child) "ses_test")
                (puthash "ses_child" child (opencode-ide-state-conversations state)))
              (opencode-ide-files-notice 'files s '((sessionID . "ses_child") (status . "proposed") (path . "child.el")))
              (setq sidebar (gethash s opencode-ide-files--views))
              (should (get-buffer-window sidebar t))
              (with-current-buffer sidebar (opencode-ide-files-close))
              (opencode-ide-files-test-notice s "applied")
              (should-not (gethash s opencode-ide-files--views))
              ;; The next new mutation opens it again.
              (opencode-ide-files-test-notice s "proposed" "next-edit")
              (setq sidebar (gethash s opencode-ide-files--views))
              (should (get-buffer-window sidebar t)))
          (when (buffer-live-p sidebar) (kill-buffer sidebar)))))))

(ert-deftest opencode-ide-files-review-bridge-auto-opens-alongside-real-ediff ()
  (skip-unless (executable-find "diff"))
  (opencode-ide-files-test
    (let ((opencode-ide-files-auto-show t)
          (opencode-ide-session-event-hook '(opencode-ide-files-notice))
          (opencode-ide-mcp--sessions (make-hash-table :test 'equal))
          (opencode-ide-v2--reviews (make-hash-table :test 'equal))
          (opencode-ide-v2--pending-reviews nil) (opencode-ide-v2--active-review nil)
          (opencode-ide-show-opencode-window-in-ediff t)
          (opencode-ide-focus-opencode-after-ediff t)
          (ediff-startup-hook (copy-sequence ediff-startup-hook))
          (ediff-before-setup-hook (copy-sequence ediff-before-setup-hook))
          sidebar key)
      (setf (opencode-ide-mcp-session-deferred s) (make-hash-table :test 'equal)
            (opencode-ide-mcp-session-buffer s) buffer)
      (puthash "native-test" s opencode-ide-mcp--sessions)
      (unwind-protect
          (save-window-excursion
            (switch-to-buffer buffer)
            ;; Exercise the fallback emitted by Emacs itself, without a prior
            ;; plugin proposal, server, manual sidebar, or backend request.
            (cl-letf (((symbol-function 'run-at-time) (lambda (&rest _) nil)))
              (setq key (alist-get 'id (opencode-ide-v2--request-review s
                           `((path . ,(make-temp-name "/tmp/opencode-auto-new-"))
                             (kind . "add")
                             (after . ,(concat "new proposal\n" (make-string 240 ?x) "\n"
                                               (make-string 100 ?\n)))
                             (toolID . "write"))))))
            (setq sidebar (gethash s opencode-ide-files--views))
            (should (get-buffer-window sidebar t))
            (should (equal (list key) opencode-ide-v2--pending-reviews))
            (opencode-ide-v2--next-review)
            (let* ((info (gethash key (opencode-ide-mcp-session-active-diffs s)))
                   (proposal (alist-get 'buffer-B info)))
              (should (buffer-live-p (alist-get 'control-buffer info)))
              (should (buffer-local-value 'opencode-ide-review-display--owned
                                          (alist-get 'control-buffer info)))
              (should (buffer-local-value 'opencode-ide-review-display-mode
                                          (alist-get 'control-buffer info)))
              (let* ((control (alist-get 'control-buffer info))
                     (state (buffer-local-value 'opencode-ide-review-display--state control)))
                ;; Disabling alignment keeps commands in both panes and the
                ;; control panel.  Restoration must preserve that choice.
                (with-current-buffer proposal (opencode-ide-review-display-toggle))
                (dolist (b (list control proposal (alist-get 'buffer-A info)))
                  (with-current-buffer b
                    (should (eq (key-binding (kbd "C-c C-l"))
                                #'opencode-ide-review-display-toggle))))
                (opencode-ide-v2-show-review key)
                (should (eq state (buffer-local-value 'opencode-ide-review-display--state control)))
                (should-not (opencode-ide-review-display-state-enabled state))
                ;; Simulate a review opened by an older loaded handler.  The
                ;; registry alone must let M-x recover from Buffer B.
                (with-current-buffer control (opencode-ide-review-display--cleanup))
                (should-not (buffer-local-value 'opencode-ide-review-display--owned control))
                (with-current-buffer proposal (opencode-ide-review-display-toggle))
                (should (buffer-local-value 'opencode-ide-review-display-mode control))
                (with-current-buffer control (opencode-ide-review-display--cleanup))
                (opencode-ide-v2-show-review key)
                (should (buffer-local-value 'opencode-ide-review-display-mode control))
                (when (display-graphic-p)
                  (setq state (buffer-local-value 'opencode-ide-review-display--state control))
                  (opencode-ide-review-display--run state (opencode-ide-review-display-state-generation state))
                  (let ((windows (opencode-ide-review-display--windows state)))
                    (dolist (w windows) (set-window-start w 1 t) (set-window-point w 1))
                    (redisplay t)
                    (should (opencode-ide-review-display-state-overlays state))
                    (with-selected-window (car windows) (pixel-scroll-precision-scroll-down 503))
                    (redisplay t)
                    (dolist (w windows)
                      (ert-info ((format "pane=%s target=503 coordinate=%s viewport=%S"
                                         (window-buffer w) (opencode-ide-review-display--coordinate state w)
                                         (opencode-ide-review-display--stamp w)))
                        (should (<= (abs (- 503 (opencode-ide-review-display--coordinate state w))) 1))))
                    (with-selected-window (cadr windows) (pixel-scroll-precision-scroll-up 211))
                    (redisplay t)
                    (dolist (w windows)
                      (ert-info ((format "pane=%s target=292 coordinate=%s viewport=%S"
                                         (window-buffer w) (opencode-ide-review-display--coordinate state w)
                                         (opencode-ide-review-display--stamp w)))
                        (should (<= (abs (- 292 (opencode-ide-review-display--coordinate state w))) 1)))))))
              (should (get-buffer-window sidebar t))
              (should-not (eq (window-buffer (selected-window)) sidebar))
              (with-current-buffer proposal
                (should-not buffer-read-only)
                (goto-char (point-max)) (insert "still editable\n"))
              ;; Ediff rebuilds its windows after startup too.  Restoring the
              ;; comparison must restore its changes tree on every setup.
              (delete-windows-on sidebar)
              (should-not (get-buffer-window sidebar t))
              (with-current-buffer (alist-get 'control-buffer info)
                (ediff-recenter t))
              (should (get-buffer-window sidebar t))
              ;; Restore the same editable comparison after ordinary frontend
              ;; navigation has replaced all its windows.
              (select-window (get-buffer-window (alist-get 'buffer-A info) t))
              (let ((ignore-window-parameters t)) (delete-other-windows))
              (switch-to-buffer buffer)
              (should-not (get-buffer-window proposal t))
              (opencode-ide-native-render s)
              (should (eq (current-buffer) buffer))
              (should-not (buffer-narrowed-p))
              (ert-info ((format "Review result: %S" (plist-get (gethash key opencode-ide-v2--reviews) :result)))
                (should (equal "waiting" (alist-get 'status (gethash key (opencode-ide-mcp-session-reviews s))))))
              (goto-char (point-min)) (search-forward "[Open review]")
              (button-activate (button-at (1- (point))))
              (should (eq info (gethash key (opencode-ide-mcp-session-active-diffs s))))
              (should (get-buffer-window (alist-get 'buffer-A info) t))
              (should (get-buffer-window proposal t))
              (should (get-buffer-window sidebar t))
              ;; Clicking the tree must restore a pair even if prior source
              ;; navigation replaced exactly one comparison pane.
              (set-window-buffer (get-buffer-window proposal t) buffer)
              (with-current-buffer sidebar
                (goto-char (point-min))
                (search-forward "opencode-auto-new-") (beginning-of-line)
                (opencode-ide-files-visit))
              (should (get-buffer-window (alist-get 'buffer-A info) t))
              (should (get-buffer-window proposal t))
              (should (equal "pending" (alist-get 'status (plist-get (gethash key opencode-ide-v2--reviews) :result))))
              (with-current-buffer proposal (should (string-match-p "still editable" (buffer-string))))))
        (cl-letf (((symbol-function 'run-at-time) (lambda (&rest _) nil)))
          (when key (opencode-ide-v2--cancel-review key)))
        (when (buffer-live-p sidebar) (kill-buffer sidebar))))))

(ert-deftest opencode-ide-files-review-startup-errors-reach-native-transcript ()
  (opencode-ide-files-test
    (let ((opencode-ide-v2--reviews (make-hash-table :test 'equal))
          (opencode-ide-v2--pending-reviews nil) (opencode-ide-v2--active-review nil) key)
      (setf (opencode-ide-mcp-session-deferred s) (make-hash-table :test 'equal))
      (cl-letf (((symbol-function 'run-at-time) (lambda (&rest _) nil))
                ((symbol-function 'opencode-ide-mcp-handle-open-diff)
                 (lambda (&rest _) (error "Ediff window setup failed"))))
        (setq key (alist-get 'id (opencode-ide-v2--request-review s
                    '((path . "/tmp/opencode-unwritten-proposal") (after . "proposed")))))
        (opencode-ide-v2--next-review))
      (should (equal "Ediff window setup failed"
                     (alist-get 'reason (gethash key (opencode-ide-mcp-session-reviews s)))))
      (with-current-buffer buffer
        (opencode-ide-native-render s)
        (should (string-match-p "Ediff window setup failed" (buffer-string))))
      (should-error (opencode-ide-v2-show-review key) :type 'user-error))))

(ert-deftest opencode-ide-files-missing-ediff-control-rejects-instead-of-waiting-forever ()
  (opencode-ide-files-test
    (let ((opencode-ide-v2--reviews (make-hash-table :test 'equal))
          (opencode-ide-v2--pending-reviews nil) (opencode-ide-v2--active-review nil) key)
      (setf (opencode-ide-mcp-session-deferred s) (make-hash-table :test 'equal))
      (cl-letf (((symbol-function 'run-at-time) (lambda (&rest _) nil))
                ((symbol-function 'opencode-ide-mcp-handle-open-diff) #'ignore))
        (setq key (alist-get 'id (opencode-ide-v2--request-review s
                    '((path . "/tmp/opencode-no-control") (after . "proposed")))))
        (opencode-ide-v2--next-review))
      (should (equal "rejected" (alist-get 'status (plist-get (gethash key opencode-ide-v2--reviews) :result))))
      (should (string-match-p "live review control buffer"
                             (alist-get 'reason (gethash key (opencode-ide-mcp-session-reviews s)))))
      (should-not opencode-ide-v2--active-review))))

(ert-deftest opencode-ide-files-review-status-does-not-inherit-previous-rejection ()
  (opencode-ide-files-test
    (let ((opencode-ide-v2--reviews (make-hash-table :test 'equal))
          (opencode-ide-v2--pending-reviews nil) (opencode-ide-v2--active-review nil))
      (setf (opencode-ide-mcp-session-deferred s) (make-hash-table :test 'equal))
      (cl-letf (((symbol-function 'run-at-time) (lambda (&rest _) nil)))
        (let ((first (alist-get 'id (opencode-ide-v2--request-review s
                       '((path . "/tmp/opencode-first-review") (after . "first"))))))
          (opencode-ide-v2--cancel-review first)
          (let* ((second (alist-get 'id (opencode-ide-v2--request-review s
                           '((path . "/tmp/opencode-second-review") (after . "second")))))
                 (cards (opencode-ide-mcp-session-reviews s)))
            (should (equal "rejected" (alist-get 'status (gethash first cards))))
            (should (equal "waiting" (alist-get 'status (gethash second cards))))
            (opencode-ide-v2--finish-review second "accepted" "edited")
            (should (equal "rejected" (alist-get 'status (gethash first cards))))
            (should (equal "accepted" (alist-get 'status (gethash second cards))))))))))
