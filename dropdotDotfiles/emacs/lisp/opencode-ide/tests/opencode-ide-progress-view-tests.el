;;; opencode-ide-progress-view-tests.el --- Native activity visibility -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
(require 'opencode-ide-progress-tests)
(require 'opencode-ide-header-tests)
(require 'opencode-ide-files-tests)

(defun opencode-ide-progress-view-test-messages (&optional completed)
  "Return a turn with every intermediate activity kind and a final answer."
  (append
   '(((id . "msg_user") (type . "user") (text . "Change this file")
      (sessionID . "ses_test") (time . ((created . 1))))
     ((id . "msg_work") (type . "assistant") (sessionID . "ses_test")
      (time . ((created . 2) (completed . 3)))
      (content . (((type . "text") (text . "PROGRESS_NARRATION I will inspect the code."))
                  ((type . "reasoning") (text . "PRIVATE_REASONING"))
                  ((type . "plan") (items . ("PLAN_CONTENT")))
                  ((type . "tool") (id . "tool_edit") (name . "edit")
                   (state . ((status . "completed") (input . ((path . "/tmp/a.cpp")))
                             (metadata . ((diff . "@@ -1 +1 @@\n-DIFF_BEFORE\n+DIFF_AFTER")))
                             (content . (((type . "text") (text . "TOOL_RESULT"))))))))))
     ((id . "msg_shell") (type . "shell") (sessionID . "ses_test") (time . ((created . 4)))
      (command . "TERMINAL_COMMAND") (status . "completed") (output . "TERMINAL_OUTPUT"))
     ((id . "msg_final") (type . "assistant") (sessionID . "ses_test")
      (time . ((created . 5) (completed . 6)))
      (content . (((type . "reasoning") (text . "FINAL_REASONING"))
                  ((type . "text") (text . "FINAL_RESPONSE: Changed the file; verification passed."))))))
   (when completed
     '(((id . "msg_idle") (type . "idle") (sessionID . "ses_test")
        (time . ((created . 7))) (outcome . "succeeded"))))))

(defun opencode-ide-progress-view-test-assert-hidden ()
  "Assert that no intermediate activity is present, even as collapsed text."
  (dolist (text '("PROGRESS_NARRATION" "PRIVATE_REASONING" "FINAL_REASONING" "PLAN_CONTENT"
                  "TOOL_RESULT" "DIFF_BEFORE" "DIFF_AFTER" "TERMINAL_COMMAND" "TERMINAL_OUTPUT"
                  "Thinking" "Raw details" "Edited" "Turn 1" "tools" "[Changes]" "running"))
    (should-not (string-match-p (regexp-quote text) (buffer-string)))))

(ert-deftest opencode-ide-progress-view-off-waits-for-execution-completion ()
  (opencode-ide-progress-test
    (opencode-ide-preferences-remember 'progress "off")
    (setf (opencode-ide-mcp-session-messages s) (opencode-ide-progress-view-test-messages)
          (opencode-ide-mcp-session-execution s) 'running
          (opencode-ide-mcp-session-notices s) '("HIDDEN_NOTICE"))
    (opencode-ide-native-render s)
    (should (string-match-p "Change this file" (buffer-string)))
    (should-not (string-match-p "FINAL_RESPONSE\\|HIDDEN_NOTICE" (buffer-string)))
    (opencode-ide-progress-view-test-assert-hidden)
    (should (equal (opencode-ide-composer-placeholder) "Tell OpenCode what to do…"))
    (should-not opencode-ide-composer-timer)
    (should-not (string-match-p "last step" (opencode-ide-header-format s)))
    ;; All assistant steps are already completed above; only the execution's
    ;; idle boundary below publishes the final response.
    (setf (opencode-ide-mcp-session-messages s) (opencode-ide-progress-view-test-messages t)
          (opencode-ide-mcp-session-execution s) 'idle)
    (opencode-ide-native-render s)
    (should (string-match-p "FINAL_RESPONSE" (buffer-string)))
    (opencode-ide-progress-view-test-assert-hidden)
    (should-not opencode-ide-section--overlays)))

(ert-deftest opencode-ide-progress-view-modes-switch-without-data-loss-or-submission ()
  (opencode-ide-progress-test
    (setf (opencode-ide-mcp-session-messages s) (opencode-ide-progress-view-test-messages t))
    (let ((activity (copy-tree (opencode-ide-mcp-session-messages s))))
      (goto-char opencode-ide-prompt-start) (insert "draft to preserve") (undo-boundary)
      (cl-letf (((symbol-function 'opencode-ide-session-submit) (lambda (&rest _) (ert-fail "Submitted")))
                ((symbol-function 'opencode-ide-client-interrupt) (lambda (&rest _) (ert-fail "Interrupted"))))
        (dolist (level '("Minimal" "Off" "Detailed" "Off" "Minimal"))
          (cl-letf (((symbol-function 'completing-read) (lambda (&rest _) level)))
            (opencode-ide-select-progress))
          (if (equal level "Off")
              (opencode-ide-progress-view-test-assert-hidden)
            (dolist (text '("PROGRESS_NARRATION" "Thinking" "Edited" "TERMINAL_OUTPUT" "Turn 1"))
              (should (string-match-p (regexp-quote text) (buffer-string)))))
          (should (string-match-p "FINAL_RESPONSE" (buffer-string)))
          (should (equal (opencode-ide-prompt-text) "draft to preserve"))
          (should (equal activity (opencode-ide-mcp-session-messages s)))))
      (goto-char opencode-ide-prompt-end)
      (let ((last-command nil)) (undo-only 1))
      (should (string-empty-p (opencode-ide-prompt-text))))))

(ert-deftest opencode-ide-progress-view-off-keeps-permissions-questions-and-pending-reviews ()
  (opencode-ide-progress-test
    (opencode-ide-preferences-remember 'progress "off")
    (setf (opencode-ide-mcp-session-permissions s)
          '(((id . "permission") (sessionID . "ses_test") (action . "read outside project") (resources . ("/outside"))))
          (opencode-ide-mcp-session-forms s)
          '(((id . "question") (sessionID . "ses_test") (title . "Which file?")
             (fields . (((key . "file") (type . "string") (title . "Choose a file"))))))
          (opencode-ide-mcp-session-notices s) '("Approval failed; choose again"))
    (puthash "waiting" '((status . "waiting") (path . "review.cpp")) (opencode-ide-mcp-session-reviews s))
    (puthash "done" '((status . "applied") (path . "HIDDEN_FINISHED_REVIEW")) (opencode-ide-mcp-session-reviews s))
    (opencode-ide-native-render s)
    (dolist (text '("Approval required" "[Allow once]" "[Reject]" "Question · Which file?"
                    "Choose a file" "[Open review]" "[Cancel review]" "Approval failed; choose again"))
      (should (string-match-p (regexp-quote text) (buffer-string))))
    (should-not (string-match-p "HIDDEN_FINISHED_REVIEW" (buffer-string)))
    (let (reply)
      (cl-letf (((symbol-function 'opencode-ide-permission-reply)
                 (lambda (_session _request decision) (setq reply decision))))
        (goto-char (point-min)) (search-forward "[Allow once]")
        (button-activate (button-at (1- (point))))
        (should (equal reply "once"))))
    ;; Answer drafts survive mode changes too.
    (let ((key (opencode-ide-forms-key s (car (opencode-ide-mcp-session-forms s))
                                      (car (alist-get 'fields (car (opencode-ide-mcp-session-forms s)))))))
      (opencode-ide-forms-set s (car (opencode-ide-mcp-session-forms s))
                             (car (alist-get 'fields (car (opencode-ide-mcp-session-forms s))))
                             "chosen.cpp" buffer)
      (opencode-ide-preferences-remember 'progress "minimal")
      (opencode-ide-progress-refresh)
      (should (equal (gethash key opencode-ide-forms-drafts) "chosen.cpp")))))

(ert-deftest opencode-ide-progress-view-off-hides-child-activity-in-root-but-keeps-child-permissions ()
  (opencode-ide-progress-test
    (opencode-ide-preferences-remember 'progress "off")
    (setf (opencode-ide-mcp-session-messages s)
          (append (opencode-ide-progress-view-test-messages t)
                  '(((id . "child_answer") (type . "assistant") (sessionID . "ses_child")
                     (content . (((type . "text") (text . "CHILD_INTERNAL_REPORT")))))
                    ((id . "child_idle") (type . "idle") (sessionID . "ses_child") (outcome . "succeeded"))))
          (opencode-ide-mcp-session-permissions s)
          '(((id . "child_permission") (sessionID . "ses_child") (action . "child approval"))))
    (opencode-ide-native-render s)
    (should-not (string-match-p "Child session\\|CHILD_INTERNAL_REPORT" (buffer-string)))
    (should (string-match-p "FINAL_RESPONSE\\|child approval" (buffer-string)))
    (should (string-match-p "child approval" (buffer-string)))))

(ert-deftest opencode-ide-progress-view-final-selection-never-promotes-pre-tool-prose ()
  (opencode-ide-progress-test
    (let* ((conversation (opencode-ide-state-new-conversation "ses_test"))
           (message (opencode-ide-event-normalize-message
                     '((id . "mixed") (type . "assistant")
                       (content . (((type . "text") (text . "BEFORE_TOOL"))
                                   ((type . "tool") (id . "tool") (name . "read") (state . ((status . "completed"))))
                                   ((type . "text") (text . "AFTER_TOOL"))))) "ses_test"))
           (turn '(:messages ("mixed") :complete t)))
      (opencode-ide-state-store-message conversation message)
      (should (equal (cdr (opencode-ide-progress-final-response conversation turn)) "AFTER_TOOL"))
      (setf (opencode-ide-message-segments message) (seq-take (opencode-ide-message-segments message) 2))
      (should-not (opencode-ide-progress-final-response conversation turn)))))

(ert-deftest opencode-ide-progress-view-global-change-refreshes-all-open-native-views ()
  (opencode-ide-progress-test
    (setf (opencode-ide-mcp-session-messages s) (opencode-ide-progress-view-test-messages))
    (let ((first-buffer buffer) (first-session s))
      (opencode-ide-native-test
        (setf (opencode-ide-mcp-session-messages s) (opencode-ide-progress-view-test-messages))
        (dolist (choice '("Off" "Detailed" "Minimal"))
          (cl-letf (((symbol-function 'completing-read) (lambda (&rest _) choice)))
            (opencode-ide-select-progress))
          (dolist (view (list first-buffer buffer))
            (with-current-buffer view
              (if (equal choice "Off")
                  (should-not (string-match-p "PROGRESS_NARRATION" (buffer-string)))
                (should (string-match-p "PROGRESS_NARRATION" (buffer-string)))))))
        (should (equal (gethash "*" (opencode-ide-progress-state first-session))
                       (gethash "*" (opencode-ide-progress-state s))))))))

(ert-deftest opencode-ide-progress-view-off-masks-async-diffs-without-deleting-data ()
  (opencode-ide-progress-test
    (with-temp-buffer
      (opencode-ide-diff-mode)
      (let ((inhibit-read-only t)) (insert "@@ -1 +1 @@\n-old\n+new\n"))
      (opencode-ide-preferences-remember 'progress "off")
      (opencode-ide-progress-refresh)
      (should (invisible-p (point-min)))
      (should (string-match-p "old" (buffer-string)))
      (let ((inhibit-read-only t)) (goto-char (point-max)) (insert "+async result\n"))
      (should (invisible-p (1- (point-max))))
      (opencode-ide-preferences-remember 'progress "detailed")
      (opencode-ide-progress-refresh)
      (should-not (invisible-p (point-min)))
      (should (string-match-p "async result" (buffer-string))))))

(ert-deftest opencode-ide-progress-view-off-retains-historical-preview-edits ()
  (opencode-ide-progress-test
    (with-temp-buffer
      (setq-local opencode-ide-progress--preview t)
      (insert "An edited comparison draft")
      (set-buffer-modified-p t)
      (opencode-ide-preferences-remember 'progress "off")
      (opencode-ide-progress-refresh)
      (should (invisible-p (point-min)))
      (should (buffer-modified-p))
      (should (equal (buffer-string) "An edited comparison draft"))
      (opencode-ide-preferences-remember 'progress "minimal")
      (opencode-ide-progress-refresh)
      (should-not (invisible-p (point-min)))
      (should (buffer-modified-p)))))

(ert-deftest opencode-ide-progress-view-off-change-tree-retains-only-actionable-reviews ()
  (let ((opencode-ide-preferences-file nil)
        (opencode-ide-preferences--loaded t)
        (opencode-ide-preferences--settings nil))
    (opencode-ide-files-test
      (opencode-ide-files-record s "ses_test" "hidden-applied.cpp" "update" "applied")
      (opencode-ide-files-record s "ses_test" "hidden-running.cpp" "update" "running")
      (opencode-ide-files-record s "ses_test" "needs-approval.cpp" "update" "waiting")
      (opencode-ide-preferences-remember 'progress "off")
      (opencode-ide-files-render)
      (should-not (string-match-p "hidden-applied\\|hidden-running" (buffer-string)))
      (should (string-match-p "needs-approval.cpp" (buffer-string)))
      (should (= 3 (length (opencode-ide-files-records s))))
      (opencode-ide-preferences-remember 'progress "minimal")
      (opencode-ide-files-render)
      (should (string-match-p "hidden-applied.cpp" (buffer-string)))
      (should (string-match-p "hidden-running.cpp" (buffer-string))))))

(ert-deftest opencode-ide-progress-view-off-does-not-auto-open-activity-trees ()
  (opencode-ide-progress-test
    (let ((opencode-ide-files--stores (make-hash-table :test 'eq))
          (opencode-ide-files--views (make-hash-table :test 'eq))
          (opencode-ide-files-auto-show t) opened)
      (opencode-ide-preferences-remember 'progress "off")
      (cl-letf (((symbol-function 'opencode-ide-files-open) (lambda (&rest _) (setq opened t)))
                ((symbol-function 'opencode-ide-files-schedule) #'ignore))
        (opencode-ide-files-test-notice s "proposed")
        (should-not opened)
        (should (= 3 (length (opencode-ide-files-records s))))
        (opencode-ide-files-test-notice s "waiting")
        (should opened)))))

(ert-deftest opencode-ide-progress-view-off-follows-canonical-execution-events ()
  (opencode-ide-progress-test
    (opencode-ide-preferences-remember 'progress "off")
    (dolist (wire (opencode-ide-progress-view-test-messages))
      (opencode-ide-transcript-upsert s wire "ses_test"))
    (opencode-ide-native-render s)
    (should-not (string-match-p "FINAL_RESPONSE" (buffer-string)))
    (opencode-ide-session-dispatch s (make-opencode-ide-event
      :kind 'turn-finished :conversation-id "ses_test" :created 7
      :source-id "evt_finished" :data '(:outcome succeeded)) t)
    (let* ((model (opencode-ide-mcp-session-model s))
           (conversation (opencode-ide-header-conversation s))
           (count (hash-table-count (opencode-ide-conversation-state-messages conversation))))
      (opencode-ide-native-render s)
      (should (string-match-p "FINAL_RESPONSE" (buffer-string)))
      (opencode-ide-progress-view-test-assert-hidden)
      (should (eq model (opencode-ide-mcp-session-model s)))
      (should (= count (hash-table-count (opencode-ide-conversation-state-messages conversation))))
      (should (cl-find 'tool (opencode-ide-message-segments
                             (gethash "msg_work" (opencode-ide-conversation-state-messages conversation)))
                       :key #'opencode-ide-segment-kind)))))

(ert-deftest opencode-ide-progress-view-off-interrupted-turn-never-reveals-partial-prose ()
  (opencode-ide-progress-test
    (let* ((conversation (opencode-ide-state-new-conversation "ses_test"))
           (message (opencode-ide-event-normalize-message
                      '((id . "partial") (type . "assistant")
                        (content . (((type . "text") (text . "PARTIAL_NARRATION"))))) "ses_test")))
      (opencode-ide-state-store-message conversation message)
      (should-not (opencode-ide-progress-final-response conversation
                    '(:messages ("partial") :complete t :outcome interrupted)))
      (with-temp-buffer
        (opencode-ide-progress-render-turn conversation
          '(:messages ("partial") :complete t :outcome interrupted))
        (should (equal (buffer-string) "Task interrupted.\n\n"))))))

(provide 'opencode-ide-progress-view-tests)
