;;; opencode-ide-header-tests.el --- Header metadata and context regressions -*- lexical-binding: t; -*-
(require 'opencode-ide-native-tests)

(defun opencode-ide-ux-info (instance &optional model)
  "Set INSTANCE's canonical conversation properties without backend requests."
  (opencode-ide-session-dispatch instance (make-opencode-ide-event :kind 'session-updated :source 'snapshot
    :conversation-id "ses_test" :data (list :model (or model '((id . "test-model") (providerID . "fixture")))
      :agent "build" :location '(:directory "/tmp/") :title "UX fixture" :cost 2 :tokens '((input . 90000)))) t)
  (setf (opencode-ide-mcp-session-model-catalog instance) (make-hash-table :test 'equal))
  (puthash (opencode-ide-session-model-catalog-key instance "/tmp/")
           '(:models ((:id "test-model" :provider-id "fixture" :limit (:context 200000))))
           (opencode-ide-mcp-session-model-catalog instance)))

(defun opencode-ide-ux-message (instance wire)
  "Import WIRE into INSTANCE's test conversation."
  (opencode-ide-transcript-upsert instance wire "ses_test"))

(ert-deftest opencode-ide-header-selected-model-and-last-step-not-session-total ()
  (opencode-ide-native-test
    (opencode-ide-ux-info s)
    (opencode-ide-ux-message s '((id . "msg_a") (type . "assistant") (time . ((created . 1) (completed . 2)))
      (model . ((providerID . "fixture") (id . "test-model")))
      (tokens . ((input . 100) (output . 20) (reasoning . 5) (cache . ((read . 10) (write . 2)))))))
    (let ((usage (opencode-ide-header-usage s)))
      (should (= 137 (plist-get usage :used))) (should (= 200000 (plist-get usage :capacity))))
    (should (string-match-p "Model: test-model" (opencode-ide-header-format s 120)))
    (should (string-match-p "137/200.0k last step" (opencode-ide-header-format s 120)))
    (opencode-ide-session-dispatch s (make-opencode-ide-event :kind 'session-updated :source 'live
      :conversation-id "ses_test" :data '(:model ((id . "different") (providerID . "fixture") (variant . "high")))) t)
    (should (string-match-p "different (high)" (opencode-ide-header-format s 160)))
    (should-not (plist-get (opencode-ide-header-usage s) :used))))

(ert-deftest opencode-ide-header-compaction-invalidates-context-measurement ()
  (opencode-ide-native-test
    (opencode-ide-ux-info s)
    (opencode-ide-ux-message s '((id . "msg_a") (type . "assistant") (time . ((created . 1) (completed . 2)))
      (model . ((id . "test-model") (providerID . "fixture"))) (tokens . ((input . 100)))))
    (opencode-ide-ux-message s '((id . "msg_b") (type . "compaction") (status . "completed")
      (time . ((created . 3))) (tokens . ((input . 99999)))))
    (should-not (plist-get (opencode-ide-header-usage s) :used))
    (opencode-ide-ux-message s '((id . "msg_c") (type . "assistant") (time . ((created . 4) (completed . 5)))
      (model . ((id . "test-model") (providerID . "fixture"))) (tokens . ((input . 50)))))
    (should (= 50 (plist-get (opencode-ide-header-usage s) :used)))))

(ert-deftest opencode-ide-header-frozen-origin-killed-source-and-unrelated-focus ()
  (opencode-ide-native-test
    (let ((source (generate-new-buffer "header-origin")) (directory default-directory))
      (unwind-protect
          (progn
            (with-current-buffer source (setq buffer-file-name "/another-project/pinned.el"))
            (setf (opencode-ide-mcp-session-draft-origin s)
                  (make-opencode-ide-origin :buffer source :context '((filePath . "/another-project/pinned.el") (text . "selected"))))
            (setf (opencode-ide-mcp-session-context s) '((filePath . "/tmp/ambient.el")))
            (should (string-match-p "pinned.el.*pinned, selection" (car (opencode-ide-header-focus s))))
            (kill-buffer source)
            (should (string-match-p "unavailable" (car (opencode-ide-header-focus s))))
            (opencode-ide-native-render s)
            (should (equal default-directory directory))
            (should (equal (opencode-ide-mcp-session-project-dir s) "/tmp/"))
            (setf (opencode-ide-mcp-session-draft-origin s) nil
                  (opencode-ide-mcp-session-context s) '((filePath . "/another-project/unrelated.el")))
            (should (equal "none" (car (opencode-ide-header-focus s)))))
        (when (buffer-live-p source) (kill-buffer source))))))

(ert-deftest opencode-ide-header-dismissal-missing-usage-and-no-redisplay-requests ()
  (opencode-ide-native-test
    (setf (opencode-ide-mcp-session-context s) '((filePath . "/tmp/nope.el"))
          (opencode-ide-mcp-session-dismissed-file s) "/tmp/nope.el")
    (should (string-match-p "none.*dismissed" (car (opencode-ide-header-focus s))))
    (cl-letf (((symbol-function 'opencode-ide-protocol-request) (lambda (&rest _) (ert-fail "Header made a request")))
              ((symbol-function 'opencode-ide-context-capture-origin) (lambda (&rest _) (ert-fail "Header captured an origin"))))
      (should (string-match-p "Focus: none \\[dismissed\\]" (opencode-ide-header-format s 60)))
      (should (string-match-p "Model: OpenCode default" (opencode-ide-header-format s 60)))
      (should (string-match-p "Context: —/— last step" (opencode-ide-header-format s 60))))))

(ert-deftest opencode-ide-header-percent-escaping-and-field-tooltips ()
  (opencode-ide-native-test
    (opencode-ide-ux-info s '((id . "model%25") (providerID . "fixture")))
    (let* ((full (opencode-ide-header-format s 150)) (narrow (opencode-ide-header-format s 60)))
      (should (string-match-p "model%%25" full))
      (should (equal (substring-no-properties narrow) (substring-no-properties full)))
      (should (text-property-not-all 0 (length narrow) 'help-echo nil narrow))
      (should (text-property-not-all 0 (length narrow) 'local-map nil narrow)))))

(ert-deftest opencode-ide-header-step-event-preserves-tokens-and-cost ()
  (opencode-ide-native-test
    (opencode-ide-ux-info s)
    (opencode-ide-session-dispatch s (make-opencode-ide-event :kind 'step-started :conversation-id "ses_test"
      :message-id "msg_live" :created 1 :data '(:started 1 :model ((id . "test-model") (providerID . "fixture")))) t)
    (opencode-ide-session-dispatch s (make-opencode-ide-event :kind 'step-finished :conversation-id "ses_test"
      :message-id "msg_live" :created 2 :data '(:tokens ((input . 12)) :cost 0.25)) t)
    (should (= 12 (plist-get (opencode-ide-header-usage s) :used)))
    (should (= 0.25 (plist-get (opencode-ide-header-usage s) :cost)))))

(ert-deftest opencode-ide-model-catalog-cache-is-backend-and-location-scoped ()
  (opencode-ide-native-test
    (let ((calls 0) callback)
      (cl-letf (((symbol-function 'opencode-ide-client-list-models)
                 (lambda (_ directory done) (should (equal directory "/tmp/")) (cl-incf calls) (setq callback done))))
        (opencode-ide-session-refresh-models s "ses_test")
        (opencode-ide-session-refresh-models s "ses_test")
        (should (= calls 1))
        (funcall callback '((:id "first")) nil)
        (should (equal (opencode-ide-session-models s "/tmp/") '((:id "first"))))
        (should-not (opencode-ide-session-models s "/other/"))
        (opencode-ide-session-refresh-models s "ses_test" t)
        (setf (opencode-ide-mcp-session-generation s) 1)
        (funcall callback '((:id "obsolete")) nil)
        (should-not (opencode-ide-session-models s "/tmp/"))
        (opencode-ide-session-refresh-models s "ses_test")
        (should (= calls 3))))))

(ert-deftest opencode-ide-header-is-stable-in-an-unselected-side-window ()
  (opencode-ide-native-test
    (opencode-ide-ux-info s)
    (setf (opencode-ide-mcp-session-context s) '((filePath . "/tmp/very-long-focused-file-name.el")))
    (cl-letf (((symbol-function 'window-body-width)
               (lambda (&rest _) (ert-fail "Header read a window width"))))
      (let ((header (opencode-ide-header-format s)))
        (should (string-match-p "Focus: .*very-long-focused-file-name.el" header))
        (should (string-match-p "Model: test-model" header))
        (should (string-match-p "Context: —/200.0k last step" header))
        (should (string-match-p "Session: UX fixture" header))))))

(ert-deftest opencode-ide-header-session-title-falls-back-for-untitled-conversation ()
  (opencode-ide-native-test
    (opencode-ide-ux-info s)
    (opencode-ide-session-dispatch s (make-opencode-ide-event :kind 'session-updated :source 'live
      :conversation-id "ses_test" :data '(:title nil)) t)
    (let ((header (opencode-ide-header-format s)))
      (should (string-match-p "Session: Untitled" header))
      (should-not (string-match-p "Status:" header)))))

(ert-deftest opencode-ide-header-composer-typing-keeps-focus-live ()
  (opencode-ide-native-test
    (goto-char opencode-ide-prompt-end)
    (insert "a draft")
    (should-not (opencode-ide-mcp-session-draft-origin s))
    (setf (opencode-ide-mcp-session-draft-origin s) (make-opencode-ide-origin)
          (opencode-ide-mcp-session-dismissed-file s) "/tmp/a.el")
    (let ((label (car (opencode-ide-header-focus s))))
      (should-not (string-match-p "pinned" label))
      (should-not (string-match-p "dismissed" label)))))

(ert-deftest opencode-ide-header-refresh-updates-all-visible-native-windows ()
  (opencode-ide-native-test
    (let ((buffer (opencode-ide-mcp-session-native-buffer s))
          (mode-line-updates 0) (window-updates nil))
      (save-window-excursion
        (set-window-buffer (selected-window) buffer)
        (let ((other (split-window-right)))
          (set-window-buffer other buffer)
          (cl-letf (((symbol-function 'force-mode-line-update)
                     (lambda (&optional all) (should all) (cl-incf mode-line-updates)))
                    ((symbol-function 'force-window-update)
                     (lambda (window) (push window window-updates))))
            (opencode-ide-header-refresh s)
            (should (= mode-line-updates 1))
            (let ((visible (get-buffer-window-list buffer nil t)))
              (should (= (length window-updates) (length visible)))
              (dolist (window visible) (should (memq window window-updates))))))))))

(provide 'opencode-ide-header-tests)
