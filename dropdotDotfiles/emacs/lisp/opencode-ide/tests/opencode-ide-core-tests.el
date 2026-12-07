;;; opencode-ide-core-tests.el -*- lexical-binding: t; -*-
(require 'ert)
(require 'opencode-ide-core)
(ert-deftest opencode-ide-core-bufferless-instance ()
  (let* ((opencode-ide-mcp--sessions (make-hash-table :test 'equal))
         (s (make-opencode-ide-mcp-session :session-id "core" :project-dir "/tmp/")))
    (puthash "core" s opencode-ide-mcp--sessions)
    (should (opencode-ide-core-live-p s))
    (setf (opencode-ide-mcp-session-v2-id s) "ses_core")
    (should (equal (opencode-ide-mcp-session-v2-id s) "ses_core"))
    (setf (opencode-ide-mcp-session-cleanup-done s) t)
    (should-not (opencode-ide-core-live-p s))))
(ert-deftest opencode-ide-core-isolated-load ()
  (let ((default-directory temporary-file-directory))
    (should (= 0 (call-process invocation-name nil nil nil "-Q" "--batch"
      "-L" (file-name-directory (locate-library "opencode-ide-core"))
      "--eval" "(setq load-prefer-newer t)"
      "--eval" "(progn (require 'opencode-ide-protocol) (dolist (f '(opencode-ide-native opencode-ide-mcp-handlers vterm eat ghostel)) (when (featurep f) (error \"Loaded %s\" f))))")))))
(provide 'opencode-ide-core-tests)
