;;; opencode-ide-section-tests.el --- Turns, queues and stable editing -*- lexical-binding: t; -*-
(require 'opencode-ide-header-tests)

(defun opencode-ide-ux-admit (instance id delivery &optional text)
  "Import confirmed pending prompt ID with DELIVERY and TEXT."
  (let ((item (opencode-ide-client-admission (list (cons 'id id) '(sessionID . "ses_test") '(type . "user")
    (cons 'delivery delivery) '(time . ((created . 100)))
    (cons 'payload (list (cons 'text (or text id)) '(metadata . ((opencodeIde . ((origin . ((filePath . "/tmp/origin.el") (text . "selection")))))))))))))
    (opencode-ide-session-record-admission instance "ses_test" item) item))

(defun opencode-ide-ux-completed-turn (instance &optional outcome)
  "Import a two-step fixture turn in INSTANCE."
  (opencode-ide-ux-message instance '((id . "msg_user") (type . "user") (text . "original prompt") (time . ((created . 1)))))
  (opencode-ide-ux-message instance '((id . "msg_assistant") (type . "assistant") (time . ((created . 2) (completed . 3)))
    (content . (((type . "text") (text . "first answer\nsecond line"))
                ((type . "tool") (id . "tool_1") (name . "read") (state . ((status . "completed") (input . ((filePath . "/tmp/a")))
                  (content . (((type . "text") (text . "hidden result")))))))))))
  (opencode-ide-ux-message instance '((id . "msg_steer") (type . "user") (text . "steered prompt") (time . ((created . 4)))))
  (opencode-ide-ux-message instance '((id . "msg_second") (type . "assistant") (time . ((created . 5) (completed . 6)))
    (content . (((type . "text") (text . "final answer"))))))
  (opencode-ide-ux-message instance (list '(id . "msg_idle") '(type . "idle") '(time . ((created . 7))) (cons 'outcome (or outcome "succeeded")))))

(ert-deftest opencode-ide-queue-order-dedup-delivery-and-stale-admission ()
  (opencode-ide-native-test
    (let ((first (opencode-ide-ux-admit s "msg_z" "queue" "first")))
      (opencode-ide-ux-admit s "msg_a" "queue" "second")
      (opencode-ide-session-record-admission s "ses_test" first)
      (should (equal (opencode-ide-conversation-state-inbox-order (opencode-ide-header-conversation s)) '("msg_z" "msg_a")))
      (should-not (opencode-ide-conversation-state-turns (opencode-ide-header-conversation s)))
      (opencode-ide-native-render s)
      (should (string-match-p "Queued prompts (2)" (buffer-string)))
      (goto-char (point-min)) (search-forward "1. first") (search-forward "2. second")
      (opencode-ide-session-dispatch s (make-opencode-ide-event :kind 'prompt-delivered :created 200
        :conversation-id "ses_test" :message-id "msg_z") t)
      (should (gethash "msg_z" (opencode-ide-conversation-state-messages (opencode-ide-header-conversation s))))
      (opencode-ide-session-record-admission s "ses_test" first)
      (should (equal (opencode-ide-conversation-state-inbox-order (opencode-ide-header-conversation s)) '("msg_a"))))))

(ert-deftest opencode-ide-queue-snapshot-order-authority-and-newer-live-item ()
  (opencode-ide-native-test
    (let* ((a (opencode-ide-ux-admit s "msg_a" "queue")) (b (opencode-ide-ux-admit s "msg_b" "queue"))
           (barrier (opencode-ide-conversation-state-revision (opencode-ide-header-conversation s))))
      (opencode-ide-ux-admit s "msg_c" "steer")
      (opencode-ide-session-dispatch s (make-opencode-ide-event :kind 'snapshot-loaded :conversation-id "ses_test"
        :data (list :kind 'inbox :revision barrier :value (list b a))) t)
      (should (equal (opencode-ide-conversation-state-inbox-order (opencode-ide-header-conversation s)) '("msg_b" "msg_a" "msg_c")))
      (opencode-ide-session-dispatch s (make-opencode-ide-event :kind 'snapshot-loaded :conversation-id "ses_test"
        :data (list :kind 'inbox :revision 999 :value nil)) t)
      (opencode-ide-session-record-admission s "ses_test" a)
      (should-not (opencode-ide-conversation-state-inbox-order (opencode-ide-header-conversation s))))))

(ert-deftest opencode-ide-queue-separates-steering-expands-and-keeps-draft-undo ()
  (opencode-ide-native-test
    (opencode-ide-ux-admit s "msg_q" "queue" "queued first\nqueued second")
    (opencode-ide-ux-admit s "msg_s" "steer" "steering")
    (opencode-ide-native-render s)
    (goto-char opencode-ide-prompt-start) (insert "draft") (undo-boundary)
    (goto-char (point-min)) (search-forward "[Show prompt]") (button-activate (button-at (1- (point))))
    (should (string-match-p "Queued prompts (1)" (buffer-string)))
    (should (string-match-p "Pending steering (1)" (buffer-string)))
    (should (string-match-p "queued first\nqueued second" (buffer-string)))
    (should (equal "draft" (opencode-ide-prompt-text)))
    (goto-char opencode-ide-prompt-end) (let ((last-command nil)) (undo-only 1))
    (should (string-empty-p (opencode-ide-prompt-text)))))

(ert-deftest opencode-ide-queue-cancellation-failure-keeps-item-and-admission-status ()
  (opencode-ide-native-test
    (let ((item (opencode-ide-ux-admit s "msg_q" "queue")))
      (cl-letf (((symbol-function 'opencode-ide-client-cancel-input)
                 (lambda (_ conversation id callback)
                   (should (equal conversation "ses_test")) (should (equal id "msg_q"))
                   (funcall callback nil (make-opencode-ide-error :message "cancel failed")))))
        (opencode-ide-cancel-pending-prompt s (opencode-ide-transcript-wire-interaction item)))
      (should (gethash "msg_q" (opencode-ide-conversation-state-inbox (opencode-ide-header-conversation s))))
      (setf (opencode-ide-mcp-session-submitting s) '(:id "msg_unsure" :text "draft")
            (opencode-ide-mcp-session-uncertain s) '("msg_unsure"))
      (opencode-ide-native-render s)
      (should (string-match-p "cancel failed" (buffer-string)))
      (should (string-match-p "Submission uncertain" (buffer-string))))))

(ert-deftest opencode-ide-turns-completed-collapse-and-steering-shares-boundary ()
  (opencode-ide-native-test
    (opencode-ide-ux-completed-turn s)
    (opencode-ide-native-render s)
    (should (= 1 (length opencode-ide-section--records)))
    (let ((record (car opencode-ide-section--records)))
      (should (plist-get record :hidden))
      (should (invisible-p (plist-get record :body)))
      (goto-char (plist-get record :start)) (opencode-ide-section-toggle)
      (should-not (invisible-p (plist-get record :body)))
      (should (equal (plist-get (car (opencode-ide-conversation-state-turns (opencode-ide-header-conversation s))) :inputs)
                     '("msg_user" "msg_steer")))
      (should (string-match-p "1 tools" (buffer-string)))
      (opencode-ide-native-render s)
      (should-not (plist-get (car opencode-ide-section--records) :hidden)))))

(ert-deftest opencode-ide-turn-active-completion-preserves-explicit-choice ()
  (opencode-ide-native-test
    (opencode-ide-ux-message s '((id . "msg_user") (type . "user") (text . "active") (time . ((created . 1)))))
    (opencode-ide-native-render s)
    (should-not (plist-get (car opencode-ide-section--records) :hidden))
    (goto-char (plist-get (car opencode-ide-section--records) :start))
    (opencode-ide-section-toggle) (opencode-ide-section-toggle)
    (opencode-ide-ux-message s '((id . "msg_idle") (type . "idle") (outcome . "succeeded") (time . ((created . 2)))))
    (opencode-ide-native-render s)
    (should-not (plist-get (car opencode-ide-section--records) :hidden))))

(ert-deftest opencode-ide-turn-automatic-completion-collapses-and-moves-hidden-point ()
  (opencode-ide-native-test
    (opencode-ide-ux-message s '((id . "msg_user") (type . "user") (text . "active") (time . ((created . 1)))))
    (opencode-ide-native-render s)
    (goto-char (point-min)) (search-forward "> active")
    (opencode-ide-ux-message s '((id . "msg_idle") (type . "idle") (outcome . "interrupted") (time . ((created . 2)))))
    (opencode-ide-native-render s)
    (should (plist-get (car opencode-ide-section--records) :hidden))
    (should (= (point) (plist-get (car opencode-ide-section--records) :start)))))

(ert-deftest opencode-ide-turn-folding-does-not-hide-permissions-or-reviews ()
  (opencode-ide-native-test
    (opencode-ide-ux-completed-turn s "failed")
    (opencode-ide-session-dispatch s (make-opencode-ide-event :kind 'permission-requested :conversation-id "ses_test"
      :interaction-id "per_test" :data '(:id "per_test" :conversation-id "ses_test" :action "bash")) t)
    (puthash "review" '((path . "/tmp/a") (status . "waiting")) (opencode-ide-mcp-session-reviews s))
    (opencode-ide-native-render s)
    (goto-char (point-min)) (search-forward "Approval required") (should-not (invisible-p (1- (point))))
    (search-forward "Review ·") (should-not (invisible-p (1- (point))))))

(ert-deftest opencode-ide-turn-search-reveals-and-pagination-keeps-fold-choice ()
  (opencode-ide-native-test
    (opencode-ide-ux-completed-turn s)
    (opencode-ide-native-render s)
    (opencode-ide-section-reveal (car opencode-ide-section--overlays))
    (opencode-ide-ux-message s '((id . "msg_old") (type . "user") (text . "older page") (time . ((created . 0)))))
    (opencode-ide-native-render s)
    (should-not (plist-get (car opencode-ide-section--records) :hidden))
    (goto-char (point-min)) (search-forward "second line")
    (let ((offset (- (point) (opencode-ide-section-find-message '("ses_test" "msg_assistant") (marker-position opencode-ide-prompt-start)))))
      (opencode-ide-native-render s)
      (should (= offset (- (point) (opencode-ide-section-find-message '("ses_test" "msg_assistant") (marker-position opencode-ide-prompt-start))))))))

(ert-deftest opencode-ide-turn-child-timeline-and-queue-are-isolated ()
  (opencode-ide-native-test
    (opencode-ide-ux-completed-turn s)
    (puthash "ses_child" 'member (opencode-ide-mcp-session-family-cache s))
    (opencode-ide-transcript-upsert s '((id . "msg_child") (type . "user") (text . "child activity") (time . ((created . 1)))) "ses_child")
    (opencode-ide-session-record-admission s "ses_child"
      (opencode-ide-client-admission '((id . "msg_child_queue") (sessionID . "ses_child") (type . "user")
        (delivery . "queue") (payload . ((text . "child pending"))))))
    (opencode-ide-native-render s)
    (should (string-match-p "Child session ses_child" (buffer-string)))
    (should-not (string-match-p "child pending" (buffer-string)))
    (should (= 1 (length (opencode-ide-conversation-state-turns (opencode-ide-header-conversation s)))))))

(ert-deftest opencode-ide-turn-shutdown-keeps-incomplete-turn-expanded ()
  (opencode-ide-native-test
    (opencode-ide-ux-message s '((id . "msg_active") (type . "user") (text . "continue") (time . ((created . 1)))))
    (opencode-ide-session-dispatch s (make-opencode-ide-event :kind 'execution-ended :conversation-id "ses_test"
      :data '(:reason "shutdown" :outcome interrupted)) t)
    (opencode-ide-native-render s)
    (should-not (plist-get (car opencode-ide-section--records) :hidden))
    (should (string-match-p "resumable" (buffer-string)))))

(provide 'opencode-ide-section-tests)
(ert-deftest opencode-ide-queue-delivery-mode-race-and-uncertainty-reconcile ()
  (opencode-ide-native-test
    (let* ((item (opencode-ide-ux-admit s "msg_q" "queue" "first payload"))
           (barrier (opencode-ide-conversation-state-revision (opencode-ide-header-conversation s))))
      (opencode-ide-session-dispatch s (make-opencode-ide-event :kind 'admission-uncertain
        :conversation-id "ses_test" :message-id "msg_q") t)
      (opencode-ide-session-dispatch s (make-opencode-ide-event :kind 'inbox-updated
        :conversation-id "ses_test" :message-id "msg_q" :data '(:delivery "steer")) t)
      (opencode-ide-session-dispatch s (make-opencode-ide-event :kind 'snapshot-loaded :conversation-id "ses_test"
        :data (list :kind 'inbox :value (list item) :revision barrier)) t)
      (opencode-ide-session-record-admission s "ses_test" item)
      (let ((current (gethash "msg_q" (opencode-ide-conversation-state-inbox (opencode-ide-header-conversation s)))))
        (should (equal (plist-get current :delivery) "steer"))
        (should (equal (opencode-ide-message-text (plist-get current :message)) "first payload")))
      (should-not (member "msg_q" (opencode-ide-mcp-session-uncertain s))))))

(ert-deftest opencode-ide-turn-evil-fold-navigation-streaming-and-undo ()
  (skip-unless (require 'evil nil t))
  (opencode-ide-native-test
    (save-window-excursion
      (switch-to-buffer buffer) (evil-local-mode 1) (evil-set-undo-system 'undo-redo)
      (setq-local evil-undo-system 'undo-redo)
      (opencode-ide-ux-completed-turn s)
      (opencode-ide-native-render s)
      (opencode-ide-focus-prompt) (evil-insert-state)
      (execute-kbd-macro (kbd "one SPC two <escape> g g 0 d w"))
      (should (equal "two" (opencode-ide-prompt-text)))
      (execute-kbd-macro (kbd "C-c C-p"))
      (should (< (point) opencode-ide-prompt-start))
      (execute-kbd-macro (kbd "RET"))
      (should-not (plist-get (car opencode-ide-section--records) :hidden))
      (opencode-ide-ux-message s '((id . "msg_later") (type . "assistant") (time . ((created . 8)))
        (content . (((type . "text") (text . "streaming"))))))
      (opencode-ide-native-render s)
      (opencode-ide-focus-prompt) (evil-normal-state)
      (execute-kbd-macro (kbd "u")) (should (equal "one two" (opencode-ide-prompt-text)))
      (execute-kbd-macro (kbd "C-r")) (should (equal "two" (opencode-ide-prompt-text))))))

(ert-deftest opencode-ide-turn-render-preserves-multiple-windows-and-selection ()
  (opencode-ide-native-test
    (save-window-excursion
      (switch-to-buffer buffer)
      (opencode-ide-ux-completed-turn s) (opencode-ide-native-render s)
      (goto-char (plist-get (car opencode-ide-section--records) :start)) (opencode-ide-section-toggle)
      (let ((other (split-window-below)))
        (set-window-buffer other buffer)
        (goto-char (point-min)) (search-forward "second line") (set-mark (- (point) 4)) (setq mark-active t)
        (set-window-point other (marker-position opencode-ide-prompt-start))
        (let ((point-before (opencode-ide-section-capture-anchor (point)))
              (mark-before (opencode-ide-section-capture-anchor (mark))))
          (opencode-ide-native-render s)
          (should (= (point) (opencode-ide-section-restore-anchor point-before (marker-position opencode-ide-prompt-start))))
          (should (= (mark) (opencode-ide-section-restore-anchor mark-before (marker-position opencode-ide-prompt-start))))
          (should mark-active)
          (should (= (window-point other) (marker-position opencode-ide-prompt-start))))))))

(ert-deftest opencode-ide-queue-confirmed-submit-enters-inbox-before-event ()
  (opencode-ide-native-test
    (cl-letf (((symbol-function 'opencode-ide-client-submit-prompt)
               (lambda (_ conversation payload callback)
                 (funcall callback (opencode-ide-client-admission (list (cons 'id (alist-get 'id payload))
                   (cons 'sessionID conversation) '(type . "user") '(delivery . "queue")
                   '(time . ((created . 100))) (cons 'payload payload))) nil))))
      (opencode-ide-session-submit s '((id . "msg_rest") (text . "frozen") (delivery . "queue"))
        (lambda (_ error)
          (should-not error)
          (should (gethash "msg_rest" (opencode-ide-conversation-state-inbox (opencode-ide-header-conversation s)))))))))

(ert-deftest opencode-ide-turn-changes-targets-child-conversation ()
  (opencode-ide-native-test
    (let (target)
      (cl-letf (((symbol-function 'opencode-ide-client-get-diff)
                 (lambda (_ conversation callback &rest _)
                   (setq target conversation) (funcall callback nil nil))))
        (let ((diff (opencode-ide-session-diff s "msg_child_user" "msg_child_steer" "ses_child")))
          (unwind-protect (should (equal target "ses_child")) (kill-buffer diff)))))))
