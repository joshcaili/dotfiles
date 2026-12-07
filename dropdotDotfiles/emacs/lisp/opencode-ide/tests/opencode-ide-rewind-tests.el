;;; opencode-ide-rewind-tests.el --- Prompt replacement regressions -*- lexical-binding: t; -*-
(require 'opencode-ide-native-tests)
(require 'opencode-ide-test-support)

(defmacro opencode-ide-rewind-test (&rest body)
  "Run BODY against the actual REST client with a scripted protocol."
  (declare (indent 0))
  `(opencode-ide-native-test
     (let* ((rewind-history
             '(((id . "msg_004") (type . "assistant") (time . ((created . 4)))
                (content . (((type . "text") (text . "old reply")))))
               ((id . "msg_003") (type . "user") (time . ((created . 3)))
                (text . "mistake plus materialized origin")
                (metadata . ((opencodeIde . ((displayText . "mistake") (origin . ((filePath . "/tmp/source.el")))))))
                (files . (((uri . "data:example") (name . "example"))))
                (agents . (((name . "explore")))) (skills . (((id . "skill")))))
               ((id . "msg_002") (type . "assistant") (time . ((created . 2))))
               ((id . "msg_001") (type . "user") (text . "first") (time . ((created . 1))))))
            rewind-inbox rewind-revert rewind-requests rewind-stage-error
            rewind-interrupt-error rewind-defer-stage rewind-stage-callback
            rewind-stage-response rewind-status rewind-page)
       (dolist (wire (reverse rewind-history)) (opencode-ide-transcript-upsert s wire))
       (setf (opencode-ide-state-connection (opencode-ide-mcp-session-model s)) 'connected
             (opencode-ide-mcp-session-connection s) 'connected)
       (cl-letf (((symbol-function 'opencode-ide-protocol-request)
                  (lambda (_ method path payload callback &rest _)
                    (push (list method path payload) rewind-requests)
                    (let (response error)
                      (cond
                       ((equal path "/api/session/ses_test")
                        (setq response (list (cons 'data
                          (append '((id . "ses_test") (location . ((directory . "/tmp"))))
                                  (when rewind-revert (list (cons 'revert rewind-revert))))))))
                       ((string-suffix-p "/interrupt?resume=false" path)
                        (setq error rewind-interrupt-error))
                       ((equal path "/api/session/active")
                        (setq response (list (cons 'data (when rewind-status '((ses_test . ((type . "running")))))))))
                       ((equal path "/api/session/ses_test/inbox")
                        (setq response (list (cons 'data rewind-inbox))))
                       ((string-match-p "/message?" path)
                        (setq response (or rewind-page (list (cons 'data rewind-history)))))
                       ((equal path "/api/session/ses_test/revert/stage")
                        (should (eq (alist-get 'files payload) :json-false))
                        (setq rewind-revert (list (cons 'messageID (alist-get 'messageID payload))))
                        (setq response (list (cons 'data rewind-revert)) error rewind-stage-error)
                        (when rewind-defer-stage
                          (setq rewind-stage-callback callback rewind-stage-response response)))
                       ((equal path "/api/session/ses_test/revert") (setq rewind-revert nil))
                       ((and (equal method "DELETE") (string-prefix-p "/api/session/ses_test/inbox/" path)))
                       (t (ert-fail (format "Unexpected request: %s %s" method path))))
                      (unless (and rewind-defer-stage (string-suffix-p "/revert/stage" path))
                        (funcall callback response error))))))
         ,@body))))

(ert-deftest opencode-ide-rewind-stages-before-editing-and-keeps-original-inputs ()
  (opencode-ide-rewind-test
    (opencode-ide-edit-previous-prompt)
    (should (equal "mistake" (opencode-ide-prompt-text)))
    (should (equal "msg_003" (alist-get 'messageID rewind-revert)))
    (should (equal '("msg_001" "msg_002")
                   (mapcar (lambda (m) (alist-get 'id m)) (opencode-ide-mcp-session-messages s))))
    (should (equal "/tmp/source.el" (opencode-ide-origin-path (opencode-ide-mcp-session-draft-origin s))))
    (should (equal "example" (alist-get 'name (car (opencode-ide-mcp-session-input-files s)))))
    (should (equal '(((name . "explore"))) (opencode-ide-mcp-session-input-agents s)))
    (should (equal '(((id . "skill"))) (opencode-ide-mcp-session-input-skills s)))
    (should-not (opencode-ide-rewind-pending-p s))
    (should-not (cl-find-if (lambda (r) (string-suffix-p "/prompt" (cadr r))) rewind-requests))
    (opencode-ide-native-render s)
    (should (string-match-p "Editing a previous prompt" (buffer-string)))
    (should (eq (lookup-key opencode-ide-session-mode-map (kbd "C-c C-e")) #'opencode-ide-edit-previous-prompt))))

(ert-deftest opencode-ide-rewind-redo-restores-conversation-and-preexisting-draft ()
  (opencode-ide-rewind-test
    (opencode-ide-prompt-replace "unfinished draft")
    (setf (opencode-ide-mcp-session-input-files s) '(((name . "draft attachment"))))
    (opencode-ide-edit-previous-prompt)
    (opencode-ide-prompt-replace "edited replacement")
    (opencode-ide-cancel-prompt-edit)
    (should-not rewind-revert)
    (should (equal "unfinished draft" (opencode-ide-prompt-text)))
    (should (= 4 (length (opencode-ide-mcp-session-messages s))))
    (should (equal "draft attachment" (alist-get 'name (car (opencode-ide-mcp-session-input-files s)))))))

(ert-deftest opencode-ide-rewind-repeat-moves-to-earlier-prompt ()
  (opencode-ide-rewind-test
    (opencode-ide-edit-previous-prompt)
    (opencode-ide-edit-previous-prompt)
    (should (equal "first" (opencode-ide-prompt-text)))
    (should (equal "msg_001" (alist-get 'messageID rewind-revert)))
    (should-not (opencode-ide-mcp-session-messages s))
    (opencode-ide-cancel-prompt-edit)
    (should (= 4 (length (opencode-ide-mcp-session-messages s))))))

(ert-deftest opencode-ide-rewind-submit-commits-replacement-and-does-not-resurrect-old-turn ()
  (opencode-ide-rewind-test
    (opencode-ide-edit-previous-prompt)
    (opencode-ide-prompt-replace "corrected")
    (let (submitted)
      (cl-letf (((symbol-function 'opencode-ide-session-submit)
                 (lambda (_ payload done) (setq submitted payload) (funcall done nil nil))))
        (opencode-ide-submit-prompt))
      (should (equal "corrected" (alist-get 'text submitted))))
    (should (string-empty-p (opencode-ide-prompt-text)))
    (should (= 2 (length (opencode-ide-mcp-session-messages s))))
    (let ((before (length (opencode-ide-mcp-session-messages s))))
      (opencode-ide-transcript-upsert s (car rewind-history))
      (should (= before (length (opencode-ide-mcp-session-messages s)))))
    (opencode-ide-transcript-upsert s '((id . "msg_005") (type . "user") (text . "corrected") (time . ((created . 5)))))
    ;; A delayed duplicate server commit cannot remove the replacement.
    (opencode-ide-session-dispatch s
      (make-opencode-ide-event :kind 'revert-committed :conversation-id "ses_test" :data '(:to "msg_003")) t)
    (should (opencode-ide-transcript-message s "msg_005"))
    (should-not (opencode-ide-transcript-message s "msg_003"))
    (should-not (opencode-ide-conversation-state-revert
                 (opencode-ide-state-conversation (opencode-ide-mcp-session-model s) "ses_test")))))

(ert-deftest opencode-ide-rewind-errors-preserve-draft-and-transcript ()
  (opencode-ide-rewind-test
    (setq rewind-stage-error "HTTP 409 busy")
    (opencode-ide-prompt-replace "keep draft")
    (opencode-ide-edit-previous-prompt)
    (should (equal "keep draft" (opencode-ide-prompt-text)))
    (should (= 4 (length (opencode-ide-mcp-session-messages s))))
    (should-not (opencode-ide-rewind-pending-p s))
    (should (string-match-p "409" (car (opencode-ide-mcp-session-notices s))))))

(ert-deftest opencode-ide-rewind-interrupt-failure-does-not-stage ()
  (opencode-ide-rewind-test
    (setq rewind-interrupt-error "HTTP 500 interrupt failed")
    (opencode-ide-prompt-replace "keep draft")
    (opencode-ide-edit-previous-prompt)
    (should-not rewind-revert)
    (should (equal "keep draft" (opencode-ide-prompt-text)))
    (should-not (opencode-ide-rewind-pending-p s))))

(ert-deftest opencode-ide-rewind-in-flight-edit-and-submit-races ()
  (opencode-ide-rewind-test
    (setq rewind-defer-stage t)
    (opencode-ide-edit-previous-prompt)
    (should (opencode-ide-rewind-pending-p s))
    (should-error (opencode-ide-submit-prompt) :type 'user-error)
    (opencode-ide-prompt-replace "newer draft")
    (funcall rewind-stage-callback rewind-stage-response nil)
    (should (equal "newer draft" (opencode-ide-prompt-text)))
    (should (equal "mistake" (car (opencode-ide-mcp-session-history s))))
    (should-not (opencode-ide-rewind-pending-p s))))

(ert-deftest opencode-ide-rewind-stale-binding-cannot-edit-new-conversation ()
  (opencode-ide-rewind-test
    (setq rewind-defer-stage t)
    (opencode-ide-edit-previous-prompt)
    (setf (opencode-ide-mcp-session-binding-generation s) 1)
    (opencode-ide-prompt-replace "new conversation draft")
    (funcall rewind-stage-callback rewind-stage-response nil)
    (should (equal "new conversation draft" (opencode-ide-prompt-text)))
    (should (= 4 (length (opencode-ide-mcp-session-messages s))))
    (should-not (opencode-ide-rewind-pending-p s))))

(ert-deftest opencode-ide-rewind-pending-input-is-cancelled-without-reverting-delivered-history ()
  (opencode-ide-rewind-test
    (setq rewind-inbox '(((id . "msg_005") (sessionID . "ses_test") (type . "user")
                         (delivery . "queue") (payload . ((text . "queued mistake"))))))
    (opencode-ide-edit-previous-prompt)
    (should (equal "queued mistake" (opencode-ide-prompt-text)))
    (should-not rewind-revert)
    (should (= 4 (length (opencode-ide-mcp-session-messages s))))
    (should (member '("DELETE" "/api/session/ses_test/inbox/msg_005" nil) rewind-requests))))

(ert-deftest opencode-ide-rewind-slash-undo-redo-never-submit-as-prompts ()
  (opencode-ide-rewind-test
    (opencode-ide-prompt-replace "/undo")
    (opencode-ide-submit-prompt)
    (should (equal "mistake" (opencode-ide-prompt-text)))
    (opencode-ide-prompt-replace "/redo")
    (opencode-ide-submit-prompt)
    (should-not rewind-revert)
    (should (string-empty-p (opencode-ide-prompt-text)))
    (should (= 4 (length (opencode-ide-mcp-session-messages s))))))

(ert-deftest opencode-ide-rewind-live-events-and-reconnect-snapshot ()
  (opencode-ide-rewind-test
    (opencode-ide-session-event s '((type . "session.revert.staged")
                                  (data . ((sessionID . "ses_test") (revert . ((messageID . "msg_003")))))))
    (should (= 2 (length (opencode-ide-mcp-session-messages s))))
    (opencode-ide-session-event s '((type . "session.revert.cleared") (data . ((sessionID . "ses_test")))))
    (should (= 4 (length (opencode-ide-mcp-session-messages s))))
    (opencode-ide-session-dispatch s
      (make-opencode-ide-event :kind 'session-updated :source 'snapshot :conversation-id "ses_test"
                              :data '(:id "ses_test" :revert ((messageID . "msg_003")))) t)
    (should (= 2 (length (opencode-ide-mcp-session-messages s))))
    (opencode-ide-session-event s '((type . "session.revert.committed")
                                  (data . ((sessionID . "ses_test") (to . "msg_003")))))
    (should (= 2 (length (opencode-ide-mcp-session-messages s))))))

(ert-deftest opencode-ide-rewind-refuses-file-restoring-reverts ()
  (opencode-ide-rewind-test
    (setq rewind-revert '((messageID . "msg_003") (files . (((file . "source.el"))))))
    (opencode-ide-prompt-replace "keep draft")
    (opencode-ide-edit-previous-prompt)
    (should (equal "keep draft" (opencode-ide-prompt-text)))
    (should (= 1 (length rewind-requests)))
    (should-not (opencode-ide-rewind-pending-p s))))

(ert-deftest opencode-ide-rewind-waits-for-idle-and-releases-owned-timers ()
  (opencode-ide-rewind-test
    (setq rewind-status t)
    (opencode-ide-edit-previous-prompt)
    (should (opencode-ide-rewind-pending-p s))
    (should-not rewind-revert)
    (setq rewind-status nil)
    (let ((deadline (+ (float-time) 1)))
      (while (and (opencode-ide-rewind-pending-p s) (< (float-time) deadline))
        (accept-process-output nil 0.05)))
    (should (equal "mistake" (opencode-ide-prompt-text)))
    (should-not (opencode-ide-mcp-session-controller-timers s))))

(ert-deftest opencode-ide-rewind-transport-stop-releases-pending-edit ()
  (opencode-ide-rewind-test
    (setq rewind-defer-stage t)
    (opencode-ide-edit-previous-prompt)
    (opencode-ide-protocol-stop s)
    (should-not (opencode-ide-rewind-pending-p s))
    (opencode-ide-prompt-replace "draft after reconnect")
    (funcall rewind-stage-callback rewind-stage-response nil)
    (should (equal "draft after reconnect" (opencode-ide-prompt-text)))))

(ert-deftest opencode-ide-rewind-follows-opaque-history-pages ()
  (opencode-ide-rewind-test
    (let (cursors)
      (cl-letf (((symbol-function 'opencode-ide-client-list-messages)
                 (cl-function
                  (lambda (_ _ callback &key cursor &allow-other-keys)
                    (push cursor cursors)
                    (funcall callback
                      (if cursor
                          (list :items (list (opencode-ide-event-normalize-message (cadr rewind-history) "ses_test")))
                        (list :items (list (opencode-ide-event-normalize-message (car rewind-history) "ses_test")) :next "opaque")) nil)))))
        (opencode-ide-edit-previous-prompt))
      (should (equal '("opaque" nil) cursors))
      (should (equal "mistake" (opencode-ide-prompt-text))))))

(provide 'opencode-ide-rewind-tests)
