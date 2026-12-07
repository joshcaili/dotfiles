;;; opencode-ide-review-recovery-tests.el -*- lexical-binding: t; -*-
(require 'ert)
(require 'opencode-ide)

(defmacro opencode-ide-recovery-test (&rest body)
  (declare (indent 0))
  `(let* ((root (make-temp-file "opencode-recovery-test-" t))
          (opencode-ide-review-recovery-directory (expand-file-name "journals" root))
          (opencode-ide-review-recovery-enabled t)
          (opencode-ide-review-recovery-on-file-open t)
          (opencode-ide-review-recovery--opening (make-hash-table :test 'equal))
          (opencode-ide-review-recovery--last-buffer nil)
          (opencode-ide-review-recovery--file-timer nil)
          (opencode-ide-review-recovery--operations (make-hash-table :test 'equal))
          (opencode-ide-review-recovery--loaded nil)
          (opencode-ide-review-recovery--scans (make-hash-table :test 'eq))
          (opencode-ide-review-recovery--shutting-down nil)
          (opencode-ide-v2--reviews (make-hash-table :test 'equal))
          (opencode-ide-v2--pending-reviews nil)
          (opencode-ide-v2--active-review nil)
          (session (make-opencode-ide-mcp-session :session-id "new-instance" :v2-id "ses_root"
                                                  :project-dir root :active-diffs (make-hash-table :test 'equal)
                                                  :deferred (make-hash-table :test 'equal) :generation 0 :binding-generation 0))
          (record `((version . 1) (id . "operation") (directory . ,root) (sessionID . "ses_root")
                    (messageID . "msg_original") (toolID . "tool_original") (agent . "build")
                    (tool . "write") (input . ((path . "a") (content . "proposed\n")))
                    (changes . (((path . ,(expand-file-name "a" root)) (before . "")
                                 (after . "proposed\n") (kind . "add"))))
                    (snapshots . (((path . ,(expand-file-name "a" root)) (exists . :json-false)
                                   (content . "") (hash))))
                    (accepted) (status . "pending") (createdAt . 1))))
     (unwind-protect (progn ,@body) (delete-directory root t))))

(ert-deftest opencode-ide-recovery-checkpoint-captures-buffer-b-and-view ()
  (opencode-ide-recovery-test
   (let ((proposal (generate-new-buffer " *recovery proposal*"))
         (control (generate-new-buffer " *recovery control*")))
     (unwind-protect
         (progn
           (opencode-ide-review-recovery-register session record)
           (with-current-buffer proposal (insert "my edited proposal\n") (goto-char 5))
           (with-current-buffer control
             (setq-local ediff-current-difference 2 opencode-ide-review-display-mode nil))
           (puthash "review" `((buffer-B . ,proposal) (control-buffer . ,control))
                    (opencode-ide-mcp-session-active-diffs session))
           (puthash "review" (list :session session :item '((operationID . "operation") (fileIndex . 0))
                                   :result '((status . "pending"))) opencode-ide-v2--reviews)
           (should (opencode-ide-review-recovery-query-exit))
           (let* ((file (opencode-ide-review-recovery--file record))
                  (loaded (with-temp-buffer (insert-file-contents file)
                                            (json-parse-buffer :object-type 'alist :array-type 'list
                                                               :false-object :json-false)))
                  (draft (alist-get (intern "0") (alist-get 'drafts loaded))))
             (should (equal (alist-get 'text draft) "my edited proposal\n"))
             (should (= (alist-get 'point (alist-get 'view draft)) 5))
             (should (= (alist-get 'difference (alist-get 'view draft)) 2))
             (should (eq (alist-get 'aligned (alist-get 'view draft)) :json-false))
             (should (= (logand (file-modes file) #o777) #o600))
             (should (= (logand (file-modes opencode-ide-review-recovery-directory) #o777) #o700))))
       (kill-buffer proposal) (kill-buffer control)))))

(ert-deftest opencode-ide-recovery-registration-is-durable-before-review ()
  (opencode-ide-recovery-test
   (should-not (file-exists-p (opencode-ide-review-recovery--file record)))
   (opencode-ide-review-recovery-register session record)
   (should (file-exists-p (opencode-ide-review-recovery--file record)))
   (should (opencode-ide-review-recovery--registered-p
            session '((operationID . "operation"))))))

(ert-deftest opencode-ide-recovery-registration-failure-does-not-open-review ()
  (opencode-ide-recovery-test
   (cl-letf (((symbol-function 'rename-file) (lambda (&rest _) (error "Disk full"))))
     (should-error (opencode-ide-review-recovery-register session record)))
   (should-not (gethash "operation" opencode-ide-review-recovery--operations))
   (should-not (file-exists-p (opencode-ide-review-recovery--file record)))))

(ert-deftest opencode-ide-recovery-unregistered-review-vetoes-exit ()
  (opencode-ide-recovery-test
   (puthash "legacy" (list :session session :item '((path . "a"))
                            :result '((status . "pending"))) opencode-ide-v2--reviews)
   (should (equal (opencode-ide-review-recovery--unregistered-review) "legacy"))
   (should-not (opencode-ide-review-recovery-query-exit))
   (should-not opencode-ide-review-recovery--shutting-down)
   (setf (alist-get 'status (plist-get (gethash "legacy" opencode-ide-v2--reviews) :result)) "rejected")
   (should (opencode-ide-review-recovery-query-exit))))

(ert-deftest opencode-ide-recovery-legacy-review-warns-on-open ()
  (opencode-ide-recovery-test
   (let (warnings)
     (cl-letf (((symbol-function 'opencode-ide-v2--check-buffers) #'ignore)
               ((symbol-function 'opencode-ide-v2--files-notify) #'ignore)
               ((symbol-function 'run-at-time) #'ignore)
               ((symbol-function 'opencode-ide-review-recovery--notice)
                (lambda (_session text) (push text warnings))))
       (opencode-ide-v2--request-review session '((path . "a") (after . "new")))
       (should (= (length warnings) 1))
       (should (string-match-p "cannot survive Emacs restart" (car warnings)))
       (opencode-ide-review-recovery-register session record)
       (opencode-ide-v2--request-review
        session '((path . "a") (after . "new") (operationID . "operation")))
       (should (= (length warnings) 1))))))

(ert-deftest opencode-ide-recovery-save-failure-vetoes-exit-with-live-review ()
  (opencode-ide-recovery-test
   (opencode-ide-review-recovery-register session record)
   (cl-letf (((symbol-function 'rename-file) (lambda (&rest _) (error "Disk full"))))
     (should-not (opencode-ide-review-recovery-query-exit)))
   (should (gethash "operation" opencode-ide-review-recovery--operations))
   (should-not opencode-ide-review-recovery--shutting-down)
   (should-not (directory-files opencode-ide-review-recovery-directory nil "\\.review-"))))

(ert-deftest opencode-ide-recovery-suspend-precedes-cancellation-and-explicit-stop-discards ()
  (opencode-ide-recovery-test
   (opencode-ide-review-recovery-register session record)
   (opencode-ide-review-recovery-suspend)
   (opencode-ide-review-recovery-review-finished '((operationID . "operation") (fileIndex . 0)) "rejected" nil)
   (opencode-ide-review-recovery-stop session)
   (should (equal (alist-get 'status record) "pending"))
   (should (file-exists-p (opencode-ide-review-recovery--file record)))
   (let ((opencode-ide-review-recovery--shutting-down nil))
     (opencode-ide-review-recovery-stop session)
     (should-not (file-exists-p (opencode-ide-review-recovery--file record)))
     (should-not (gethash "operation" opencode-ide-review-recovery--operations)))))

(ert-deftest opencode-ide-recovery-acceptance-race-preserves-progress ()
  (opencode-ide-recovery-test
   (opencode-ide-review-recovery-register session record)
   (opencode-ide-review-recovery-review-finished '((operationID . "operation") (fileIndex . 0)) "accepted" "edited")
   (opencode-ide-review-recovery-save)
   (should (equal (alist-get 'accepted record) '("edited")))
   (opencode-ide-review-recovery-review-finished '((operationID . "operation") (fileIndex . 1)) "rejected" nil)
   (should (equal (alist-get 'status record) "rejected"))
   (should (equal (alist-get 'accepted record) '("edited")))))

(ert-deftest opencode-ide-recovery-resume-scope-deduplication-and-uncertain-guard ()
  (opencode-ide-recovery-test
   (opencode-ide-review-recovery--write record)
   (let ((other (copy-tree record)) (uncertain (copy-tree record)) calls)
     (setf (alist-get 'id other) "unrelated" (alist-get 'sessionID other) "ses_other")
     (setf (alist-get 'id uncertain) "uncertain" (alist-get 'status uncertain) "applying")
     (opencode-ide-review-recovery--write other)
     (opencode-ide-review-recovery--write uncertain)
     (cl-letf (((symbol-function 'opencode-ide-client-submit-prompt)
                (lambda (_session _conversation _payload callback) (funcall callback nil nil)))
               ((symbol-function 'process-live-p) (lambda (_) t))
               ((symbol-function 'opencode-ide-session-family)
                (lambda (_session id cb &rest _) (funcall cb (equal id "ses_root"))))
               ((symbol-function 'opencode-ide-protocol-request)
                (lambda (_session _method _path body cb &rest _)
                  (push (alist-get 'operationID (alist-get 'input body)) calls)
                  (funcall cb '((output . ((status . "started")))) nil))))
       (opencode-ide-review-recovery-resume session)
       (opencode-ide-review-recovery-resume session)
       (should (equal calls '("operation")))
       (should (equal (alist-get 'id (opencode-ide-review-recovery-get session "operation")) "operation"))
       (should-error (opencode-ide-review-recovery-get session "unrelated"))
       (should (file-exists-p (opencode-ide-review-recovery--file other)))
       (should (cl-some (lambda (notice) (string-match-p "will not replay" notice))
                        (opencode-ide-mcp-session-notices session)))))))

(ert-deftest opencode-ide-recovery-outcome-report-does-not-generate-and-resolves-once ()
  (opencode-ide-recovery-test
   (opencode-ide-review-recovery-register session record)
   (setf (plist-get (gethash "operation" opencode-ide-review-recovery--operations) :recovered) t)
   (let (report callback)
     (cl-letf (((symbol-function 'opencode-ide-client-submit-prompt)
                (lambda (_session _id payload cb) (setq report payload callback cb))))
       (opencode-ide-review-recovery-progress session '((operationID . "operation") (status . "applied")))
       (should (eq (alist-get 'resume report) :json-false))
       (should (string-match-p "applied" (alist-get 'text report)))
       (should (file-exists-p (opencode-ide-review-recovery--file record)))
       (funcall callback nil nil)
       (should-not (file-exists-p (opencode-ide-review-recovery--file record)))
       (should-not (gethash "operation" opencode-ide-review-recovery--operations))))))

(ert-deftest opencode-ide-recovery-repaired-failure-has-a-distinct-applied-report ()
  "An idempotent inbox must not mistake final acceptance for the old failure."
  (opencode-ide-recovery-test
    (opencode-ide-review-recovery-register session record)
    (setf (plist-get (gethash "operation" opencode-ide-review-recovery--operations) :recovered) t)
    (let ((inbox (make-hash-table :test 'equal)))
      (cl-letf (((symbol-function 'opencode-ide-client-submit-prompt)
                 (lambda (_session _id payload callback)
                   (let ((id (alist-get 'id payload)))
                     (unless (gethash id inbox) (puthash id payload inbox)))
                   (funcall callback nil nil))))
        (opencode-ide-review-recovery-progress
         session '((operationID . "operation") (status . "failed") (reason . "Window setup failed")))
        (opencode-ide-review-recovery--report session record)
        (should (= (hash-table-count inbox) 1))
        ;; A verified repair preserves the operation and resets its failure.
        (setf (alist-get 'status record) "pending"
              (alist-get 'reason record) nil
              (alist-get 'reportDone record) nil)
        (opencode-ide-review-recovery-progress
         session '((operationID . "operation") (status . "applied")))
        (should (= (hash-table-count inbox) 2))
        (should (cl-some (lambda (payload)
                           (and (string-match-p ": applied" (alist-get 'text payload))
                                (eq (alist-get 'resume payload) :json-false)))
                         (hash-table-values inbox)))
        (should-not (gethash "operation" opencode-ide-review-recovery--operations))))))

(ert-deftest opencode-ide-recovery-invalid-journal-and-disabled-persistence ()
  (opencode-ide-recovery-test
   (make-directory opencode-ide-review-recovery-directory)
   (with-temp-file (expand-file-name "bad.json" opencode-ide-review-recovery-directory) (insert "not json"))
   (opencode-ide-review-recovery--load)
   (should (= 0 (hash-table-count opencode-ide-review-recovery--operations)))
   (let ((opencode-ide-review-recovery-enabled nil))
     (opencode-ide-review-recovery-register session record)
     (opencode-ide-review-recovery-save)
     (should-not (file-exists-p (opencode-ide-review-recovery--file record))))))

(ert-deftest opencode-ide-recovery-fresh-process-roundtrip ()
  (opencode-ide-recovery-test
   (setf (alist-get 'drafts record) '((\0 . ((text . "saved manual edit") (view . ((point . 8)))))))
   (opencode-ide-review-recovery-register session record)
   (opencode-ide-review-recovery-save)
   (let ((script (expand-file-name "restore.el" root))
         (library (file-name-directory (locate-library "opencode-ide-review-recovery"))))
     (with-temp-file script
       (prin1 `(progn (add-to-list 'load-path ,library)
                      (require 'opencode-ide-review-recovery)
                      (setq opencode-ide-review-recovery-directory ,opencode-ide-review-recovery-directory)
                      (opencode-ide-review-recovery--load)
                      (let* ((entry (gethash "operation" opencode-ide-review-recovery--operations))
                             (record (plist-get entry :record))
                             (draft (alist-get (intern "0") (alist-get 'drafts record))))
                        (unless (and (equal (alist-get 'text draft) "saved manual edit")
                                     (equal (alist-get 'sessionID record) "ses_root")
                                     (plist-get entry :recovered))
                          (error "Fresh-process recovery lost proposal")))) (current-buffer)))
     (with-temp-buffer
       (should (= 0 (call-process (expand-file-name invocation-name invocation-directory)
                                  nil (current-buffer) nil "-Q" "--batch" "-l" script)))))))

(ert-deftest opencode-ide-recovery-queued-family-reviews-preserve-order-and-stale-binding ()
  (opencode-ide-recovery-test
   (let ((child (copy-tree record)) (later (copy-tree record)) calls ancestry)
     (setf (alist-get 'id child) "child" (alist-get 'sessionID child) "ses_child"
           (alist-get 'createdAt child) 2 (alist-get 'accepted child) '("accepted first file"))
     ;; A second change keeps this a valid partially accepted operation.
     (setf (alist-get 'changes child) (append (alist-get 'changes child) (copy-tree (alist-get 'changes child))))
     (setf (alist-get 'id later) "later" (alist-get 'createdAt later) 3)
     (dolist (item (list later record child)) (opencode-ide-review-recovery--write item))
     (cl-letf (((symbol-function 'process-live-p) (lambda (_) t))
               ((symbol-function 'opencode-ide-session-family)
                (lambda (_session _id callback &rest _) (setq ancestry callback)))
               ((symbol-function 'opencode-ide-protocol-request)
                (lambda (_session _method _path body callback &rest _)
                  (push (alist-get 'operationID (alist-get 'input body)) calls)
                  (funcall callback nil nil))))
       (opencode-ide-review-recovery-resume session)
       ;; A repeated restore must not start later entries ahead of this lookup.
       (let ((first ancestry))
         (opencode-ide-review-recovery-resume session)
         (should (eq ancestry first)))
       (should (plist-get (gethash "operation" opencode-ide-review-recovery--operations) :ticket))
       (funcall ancestry t)
       (funcall ancestry t)
       (funcall ancestry t)
       (should (equal (reverse calls) '("operation" "child" "later")))
       (should (equal (alist-get 'accepted (opencode-ide-review-recovery-get session "child"))
                      '("accepted first file")))
       (let ((entry (gethash "operation" opencode-ide-review-recovery--operations)))
         (setf (plist-get entry :ticket) nil)
         (opencode-ide-review-recovery-resume session)
         (setf (opencode-ide-mcp-session-binding-generation session) 1)
         (funcall ancestry t)
         (should-not (plist-get entry :ticket))
         (should (= (length calls) 3)))))))

(ert-deftest opencode-ide-recovery-restores-changes-for-unhydrated-child ()
  (opencode-ide-recovery-test
   (let ((opencode-ide-files--stores (make-hash-table :test 'eq))
         (opencode-ide-files--views (make-hash-table :test 'eq))
         (opencode-ide-files-preview--snapshots (make-hash-table :test 'eq))
         (opencode-ide-files-auto-show t)
         (opencode-ide-session-event-hook '(opencode-ide-files-notice))
         opened)
     (setf (alist-get 'sessionID record) "ses_child"
           (alist-get 'accepted record) '("approved\n")
           (alist-get 'changes record)
           (append (alist-get 'changes record)
                   `(((path . ,(expand-file-name "b" root))
                      (destination . ,(expand-file-name "c" root))
                      (before . "before\n") (after . "proposed\n") (kind . "update"))))
           (alist-get 'drafts record) '((\1 . ((text . "manual\n")))))
     (let ((entry (list :session nil :record record :recovered t :ticket nil)))
       (puthash "operation" entry opencode-ide-review-recovery--operations)
       (should-not (opencode-ide-files-member-p session "ses_child"))
       (cl-letf (((symbol-function 'opencode-ide-files-open)
                  (lambda (owner &rest _) (setq opened owner)))
                 ((symbol-function 'opencode-ide-protocol-request)
                  (lambda (_session _method _path _body callback &rest _)
                    (funcall callback nil nil))))
         (opencode-ide-review-recovery--start session entry #'ignore))
       (should (eq opened session))
       (should (opencode-ide-files-member-p session "ses_child"))
       (let ((rows (opencode-ide-files-records session)))
         (should (= (length rows) 2))
         (should (cl-every (lambda (row) (equal (plist-get row :status) "proposed")) rows)))
       (should (equal (plist-get (opencode-ide-files-preview--snapshot
                                 session (list :conversation "ses_child" :tool "tool_original"
                                               :path (expand-file-name "a" root))) :after)
                      "approved\n"))
       (should (equal (plist-get (opencode-ide-files-preview--snapshot
                                 session (list :conversation "ses_child" :tool "tool_original"
                                               :path (expand-file-name "c" root))) :after)
                      "manual\n"))))))

(ert-deftest opencode-ide-recovery-late-report-cannot-resurrect-discarded-operation ()
  (opencode-ide-recovery-test
   (opencode-ide-review-recovery-register session record)
   (setf (plist-get (gethash "operation" opencode-ide-review-recovery--operations) :recovered) t)
   (let (callback)
     (cl-letf (((symbol-function 'opencode-ide-client-submit-prompt)
                (lambda (_session _id _payload cb) (setq callback cb))))
       (opencode-ide-review-recovery-progress session '((operationID . "operation") (status . "uncertain")))
       (opencode-ide-review-recovery-stop session)
       (funcall callback nil nil)
       (should-not (file-exists-p (opencode-ide-review-recovery--file record)))
       (should-not (gethash "operation" opencode-ide-review-recovery--operations))))))

(defmacro opencode-ide-recovery-ediff-test (&rest body)
  "Run BODY with a real review, opened explicitly with `open-review'."
  (declare (indent 0))
  `(opencode-ide-recovery-test
    (save-window-excursion
      (let* ((owner (generate-new-buffer " *recovery owner*"))
             (target (expand-file-name "review.txt" root))
             (common (mapconcat (lambda (index) (format "shared line %d\n" index))
                                (number-sequence 1 20) ""))
             (before (concat "old first\n" common "old last\n"))
             (after (concat "new first\n" common "new last\n"))
             ;; This fixture exercises the legacy preference-driven layout.
             (opencode-ide-persistent-sidebar-mode nil)
             (opencode-ide-show-opencode-window-in-ediff t)
             (opencode-ide-focus-opencode-after-ediff t)
             (opencode-ide-switch-tab-on-ediff nil)
             (ediff-grab-mouse nil)
             key info control proposal owner-window)
        (unwind-protect
            (cl-letf (((symbol-function 'run-at-time) #'ignore)
                      ((symbol-function 'opencode-ide-v2--files-notify) #'ignore)
                      ((symbol-function 'opencode-ide-transcript-schedule) #'ignore)
                      ((symbol-function 'opencode-ide-files-preview-notice) #'ignore))
              (with-temp-file target (insert before))
              (setf (opencode-ide-mcp-session-buffer session) owner
                    (alist-get 'changes record)
                    `(((path . ,target) (before . ,before) (after . ,after) (kind . "update"))))
              (opencode-ide-review-recovery-register session record)
              (cl-labels
                  ((open-review ()
                     (setq key
                           (alist-get 'id
                                      (opencode-ide-v2--request-review
                                       session `((path . ,target) (after . ,after)
                                                 (operationID . "operation") (fileIndex . 0)
                                                 (view . ((point . 35) (difference . 1) (aligned . t)))))))
                     (opencode-ide-v2--next-review)
                     (setq info (gethash key (opencode-ide-mcp-session-active-diffs session))
                           control (alist-get 'control-buffer info)
                           proposal (alist-get 'buffer-B info)
                           owner-window (get-buffer-window owner t))))
                ,@body))
          (let ((opencode-ide-review-recovery--shutting-down t)
                (kill-buffer-query-functions nil))
            (when key (opencode-ide-mcp--cleanup-diff key session))
            (dolist (buffer (list (get-file-buffer target) owner))
              (when (buffer-live-p buffer)
                (with-current-buffer buffer (set-buffer-modified-p nil))
                (kill-buffer buffer)))))))))

(ert-deftest opencode-ide-recovery-real-ediff-restores-view-from-sidebar-focus ()
  (dolist (aligned '(t :json-false))
    (opencode-ide-recovery-ediff-test
      (open-review)
      (should (buffer-live-p control))
      (should (eq (selected-window) owner-window))
      (with-current-buffer control
        (should (= ediff-number-of-differences 2))
        ;; Move away from the saved hunk so restoration must navigate.
        (with-selected-window (get-buffer-window control t)
          (ediff-jump-to-difference 1)))
      (should-not
       (opencode-ide-review-recovery-restore-view
        `((view . ((point . 35) (difference . 1) (aligned . ,aligned)))) info))
      (should (eq (selected-window) owner-window))
      (should (= (buffer-local-value 'ediff-current-difference control) 1))
      (should (eq (buffer-local-value 'opencode-ide-review-display-mode control)
                  (eq aligned t)))
      (with-current-buffer proposal
        (should (= (point) 35))
        (should-not buffer-read-only)
        (insert "manual edit")
        (should (string-match-p "manual edit" (buffer-string))))
      (should (equal (alist-get 'status (plist-get (gethash key opencode-ide-v2--reviews) :result))
                     "pending"))
      (should (equal (alist-get 'status record) "pending")))))

(ert-deftest opencode-ide-recovery-ediff-after-focused-desktop-placeholder ()
  "Restoring a dead sidebar must retain an editor for the next review."
  (dolist (owned '(nil t))
    (opencode-ide-recovery-ediff-test
      (let ((placeholder (generate-new-buffer
                          (if owned " *restored agent*"
                            " *Old buffer *opencode[recovery]**"))))
        (unwind-protect
            (progn
              (delete-other-windows)
              (with-current-buffer placeholder
                (insert "This window displayed the buffer ‘*opencode[recovery]*’.\n")
                (special-mode))
              (let ((side (display-buffer-in-side-window
                           placeholder '((side . right) (window-width . 20)))))
                (when owned (set-window-parameter side 'opencode-ide-sidebar t))
                (select-window side)
                ;; Desktop restores a readable state through a nil target.
                ;; The previous process's sidebar has no live session yet.
                (window-state-put (window-state-get (frame-root-window) t) nil 'safe))
              (should (cl-some (lambda (window)
                                 (not (window-parameter window 'window-side)))
                               (window-list)))
              (open-review)
              (should (buffer-live-p control))
              (should (get-buffer-window proposal t))
              (should (equal (alist-get 'status record) "pending")))
          (kill-buffer placeholder))))))

(ert-deftest opencode-ide-recovery-ediff-repairs-sole-sidebar-window ()
  "Recover a layout already left with a side parameter on its sole window."
  (opencode-ide-recovery-ediff-test
    (delete-other-windows)
    (set-window-parameter (selected-window) 'window-side 'right)
    (set-window-parameter (selected-window) 'window-slot 0)
    (set-window-parameter (selected-window) 'opencode-ide-sidebar t)
    (set-window-dedicated-p (selected-window) t)
    (open-review)
    (should (buffer-live-p control))
    (should (get-buffer-window proposal t))
    (should (get-buffer-window (alist-get 'buffer-A info) t))
    (should (eq (selected-window) owner-window))
    (should (equal (alist-get 'status record) "pending"))))

(ert-deftest opencode-ide-recovery-hidden-control-skips-navigation-with-warning ()
  (opencode-ide-recovery-ediff-test
    (open-review)
    (delete-window (get-buffer-window control t))
    (should-not (get-buffer-window control t))
    (let ((original-window (selected-window)) warning)
      (cl-letf (((symbol-function 'ediff-jump-to-difference)
                 (lambda (&rest _) (ert-fail "Navigated without a control window"))))
        (setq warning
              (opencode-ide-review-recovery-restore-view
               '((view . ((point . 35) (difference . 0) (aligned . :json-false)))) info)))
      (should (stringp warning))
      (should (string-match-p "control window" warning))
      (should (eq (selected-window) original-window))
      (should-not (buffer-local-value 'opencode-ide-review-display-mode control))
      (should (= (buffer-local-value 'ediff-current-difference control) 1))
      (should (= (with-current-buffer proposal (point)) 35))
      (should (buffer-live-p proposal)))))

(ert-deftest opencode-ide-recovery-view-failure-keeps-live-review-pending ()
  (opencode-ide-recovery-ediff-test
    (cl-letf (((symbol-function 'opencode-ide-review-recovery-restore-view)
               (lambda (&rest _) (error "Saved view failed"))))
      (open-review))
    (should (buffer-live-p control))
    (should (buffer-live-p proposal))
    (should (equal opencode-ide-v2--active-review key))
    (should (equal (alist-get 'status (plist-get (gethash key opencode-ide-v2--reviews) :result))
                   "pending"))
    (should (equal (alist-get 'status record) "pending"))
    (should (cl-some (lambda (notice) (string-match-p "Saved view failed" notice))
                     (opencode-ide-mcp-session-notices session)))))

(ert-deftest opencode-ide-recovery-control-warning-is-published-without-rejection ()
  (opencode-ide-recovery-ediff-test
    (cl-letf (((symbol-function 'opencode-ide-review-recovery-restore-view)
               (lambda (&rest _) "Saved control window is hidden")))
      (open-review))
    (should (buffer-live-p control))
    (should (equal (alist-get 'status (plist-get (gethash key opencode-ide-v2--reviews) :result))
                   "pending"))
    (should (cl-some (lambda (notice) (string-match-p "control window is hidden" notice))
                     (opencode-ide-mcp-session-notices session)))))

(ert-deftest opencode-ide-recovery-ediff-startup-failure-still-rejects-review ()
  (opencode-ide-recovery-ediff-test
    (cl-letf (((symbol-function 'opencode-ide-mcp-handle-open-diff)
               (lambda (&rest _) (error "Ediff startup failed"))))
      (open-review))
    (let ((result (plist-get (gethash key opencode-ide-v2--reviews) :result)))
      (should (equal (alist-get 'status result) "rejected"))
      (should (equal (alist-get 'reason result) "Ediff startup failed")))
    (should-not opencode-ide-v2--active-review)
    (should (equal (alist-get 'status record) "rejected"))))

(provide 'opencode-ide-review-recovery-tests)
