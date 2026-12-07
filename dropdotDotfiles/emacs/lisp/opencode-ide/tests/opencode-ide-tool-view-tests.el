;;; opencode-ide-tool-view-tests.el --- Readable tool transcript regressions -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
(require 'opencode-ide-native-tests)

(defconst opencode-ide-tool-view-test-source
  "#include <iostream>\n\nint main() {\n    std::cout << \"Hello, World!\\n\";\n    return 0;\n}\n")

(defun opencode-ide-tool-view-test-read ()
  "Return the legacy editor response shape used by saved conversations."
  (copy-tree `((type . "tool") (id . "read") (name . "emacs-ide_get_buffer_text")
    (state . ((status . "completed") (input . ((target . "/tmp/hello.cpp")))
              (metadata . ((truncated . :json-false)))
              (content . (((type . "text")
                           (text . ,(concat "(name . hello.cpp)\n(file . /tmp/hello.cpp)\n(mode . c++-mode)\n"
                                            "(modified . :json-false)\n(revision . 48)\n(size . 86)\n"
                                            "(start . 1)\n(end . 87)\n(truncated . :json-false)\n(text . "
                                            opencode-ide-tool-view-test-source ")"))))))))))

(defun opencode-ide-tool-view-test-patch (&optional status)
  "Return an actual patch result, deliberately different from the request."
  (copy-tree `((type . "tool") (id . "patch") (name . "patch")
    (state . ((status . ,(or status "completed"))
              (input . ((patchText . "*** Begin Patch\n*** Update File: /tmp/hello.cpp\n@@\n-Hello\n+Requested\n*** End Patch")))
              (metadata . ((files . (((file . "hello.cpp") (status . "modified")
                                      (patch . "Index: /tmp/hello.cpp\n===================================================================\n--- /tmp/hello.cpp\n+++ /tmp/hello.cpp\n@@ -1 +1 @@\n-Hello\n+Reviewed\n"))))))
              (content . (((type . "text") (text . "Success. Updated the following files:\nM hello.cpp")))))))))

(defun opencode-ide-tool-view-test-message (part)
  `(((id . "message") (type . "assistant") (content . (,part)))))

(defun opencode-ide-tool-view-test-click (label)
  (goto-char (point-min))
  (search-forward label)
  (button-activate (button-at (1- (point)))))

(ert-deftest opencode-ide-tool-view-legacy-read-is-clean-and-raw-is-separate ()
  (opencode-ide-native-test
    (setf (opencode-ide-mcp-session-messages s)
          (opencode-ide-tool-view-test-message (opencode-ide-tool-view-test-read)))
    (opencode-ide-native-render s)
    (should (string-match-p "✓ Read hello.cpp" (buffer-string)))
    (should (string-match-p "Preview · 6 lines" (buffer-string)))
    (should-not (string-match-p "emacs-ide_\\|Progress:\\|revision\\|completed" (buffer-string)))
    (opencode-ide-tool-view-test-click "▸ Preview")
    (should (string-match-p (regexp-quote "std::cout << \"Hello, World!\\n\";") (buffer-string)))
    (should-not (string-match-p "(text \\.\\|(mode \\." (buffer-string)))
    (opencode-ide-tool-view-test-click "▸ Raw details")
    (should (string-match-p "Metadata\\|revision" (buffer-string)))
    (should (string-match-p "(revision \\. 48)" (buffer-string)))
    (opencode-ide-tool-view-test-click "▾ Raw details")
    (should-not (string-match-p "(revision \\. 48)" (buffer-string)))))

(ert-deftest opencode-ide-tool-view-applied-diff-opens-and-toggles-with-draft ()
  (opencode-ide-native-test
    (goto-char opencode-ide-prompt-start) (insert "keep draft") (undo-boundary)
    ;; Old raw-detail folds must not hide the new inline diff on upgrade.
    (puthash '(nil "message" tool "patch") t opencode-ide-native--folded)
    (setf (opencode-ide-mcp-session-messages s)
          (opencode-ide-tool-view-test-message (opencode-ide-tool-view-test-patch)))
    (opencode-ide-native-render s)
    (should (string-match-p "✓ Edited hello.cpp" (buffer-string)))
    (should (string-match-p (regexp-quote "-Hello\n    │ +Reviewed") (buffer-string)))
    (should-not (string-match-p "Requested\\|Index:\\|===\\|Success\\|completed" (buffer-string)))
    (goto-char (point-min)) (search-forward "+Reviewed")
    (should (eq (get-text-property (1- (point)) 'face) 'diff-added))
    (opencode-ide-tool-view-test-click "▾ Changes")
    (should-not (string-match-p (regexp-quote "+Reviewed") (buffer-string)))
    (opencode-ide-tool-view-test-click "▸ Changes")
    (should (string-match-p (regexp-quote "+Reviewed") (buffer-string)))
    (should (equal (opencode-ide-prompt-text) "keep draft"))))

(ert-deftest opencode-ide-tool-view-failed-and-pending-edits-show-no-applied-diff ()
  (dolist (status '("error" "pending" "running" "cancelled"))
    (opencode-ide-native-test
      (let ((part (opencode-ide-tool-view-test-patch status)))
        (when (equal status "error")
          (setf (alist-get 'error (alist-get 'state part)) '((message . "Review rejected"))))
        (setf (opencode-ide-mcp-session-messages s) (opencode-ide-tool-view-test-message part))
        (opencode-ide-native-render s)
        (should-not (string-match-p "Edited\\|Reviewed\\|Requested changes\\|▾ Changes" (buffer-string)))
        (when (equal status "error") (should (string-match-p "Review rejected" (buffer-string))))))))

(ert-deftest opencode-ide-tool-view-requested-fallback-never-claims-applied-diff ()
  (opencode-ide-native-test
    (let ((part (opencode-ide-tool-view-test-patch)))
      (setf (alist-get 'metadata (alist-get 'state part)) nil
            (opencode-ide-mcp-session-messages s) (opencode-ide-tool-view-test-message part))
      (opencode-ide-native-render s)
      (should (string-match-p "Requested changes (applied diff unavailable)" (buffer-string)))
      (should-not (string-match-p (regexp-quote "+Requested") (buffer-string)))
      (opencode-ide-tool-view-test-click "▸ Changes")
      (should (string-match-p (regexp-quote "+Requested") (buffer-string))))))

(ert-deftest opencode-ide-tool-view-no-change-review-is-not-labelled-edited ()
  (opencode-ide-native-test
    (let ((part (opencode-ide-tool-view-test-patch)))
      (setf (alist-get 'metadata (alist-get 'state part)) nil
            (alist-get 'content (alist-get 'state part)) '(((type . "text") (text . "No changes after Emacs review.")))
            (opencode-ide-mcp-session-messages s) (opencode-ide-tool-view-test-message part))
      (opencode-ide-native-render s)
      (should (string-match-p "✓ Reviewed hello.cpp · no changes" (buffer-string)))
      (should-not (string-match-p "Edited\\|Changes ·\\|Requested changes" (buffer-string))))))

(ert-deftest opencode-ide-tool-view-json-and-unrecognized-read-results-are-safe ()
  (should (equal (opencode-ide-tool-view-read-text (json-encode `((text . ,opencode-ide-tool-view-test-source))))
                 opencode-ide-tool-view-test-source))
  (dolist (text '("(text . ordinary source)" "#.(error \"never evaluate\")" "{not json}" "(name . partial)\n(text . missing revision)"))
    (should (equal (opencode-ide-tool-view-read-text text) text))))

(ert-deftest opencode-ide-tool-view-diff-cleanup-preserves-header-like-source-lines ()
  (should (equal (opencode-ide-tool-view-clean-diff
                  "Index: a.cpp\n===\n--- a.cpp\n+++ a.cpp\n@@ -1 +1 @@\n--- old source\n+++ new source\n")
                 "@@ -1 +1 @@\n--- old source\n+++ new source\n")))

(ert-deftest opencode-ide-tool-view-truncated-read-stays-explicit ()
  (opencode-ide-native-test
    (let ((part (opencode-ide-tool-view-test-read)))
      (setf (alist-get 'truncated (alist-get 'metadata (alist-get 'state part))) t
            (opencode-ide-mcp-session-messages s) (opencode-ide-tool-view-test-message part))
      (opencode-ide-native-render s)
      (should (string-match-p "Partial file contents returned by tool" (buffer-string))))))

(ert-deftest opencode-ide-tool-view-multiple-files-and-external-paths-stay-distinct ()
  (let ((default-directory "/tmp/project/"))
    (should (equal (opencode-ide-tool-view-summary
                    '((name . "patch") (state . ((status . "completed")
                      (input . ((patchText . "*** Begin Patch\n*** Update File: /tmp/project/a.cpp\n@@\n-x\n+y\n*** Add File: /tmp/project/sub/a.cpp\n+z\n*** End Patch")))))))
                   "Edited a.cpp, sub/a.cpp"))
    (should (equal (opencode-ide-tool-view-path "/elsewhere/a.cpp") "/elsewhere/a.cpp"))
    (should (equal (opencode-ide-tool-view-summary '((name . "custom_tool") (state . ((input . ((query . "x")))))))
                   "custom_tool"))))

(ert-deftest opencode-ide-tool-view-long-preview-is-bounded-and-expandable ()
  (opencode-ide-native-test
    (let ((part (opencode-ide-tool-view-test-read)))
      (setf (alist-get 'content (alist-get 'state part))
            `(((type . "text") (text . ,(mapconcat (lambda (n) (format "line-%d" n)) (number-sequence 1 30) "\n"))))
            (opencode-ide-mcp-session-messages s) (opencode-ide-tool-view-test-message part))
      (opencode-ide-native-render s)
      (opencode-ide-tool-view-test-click "▸ Preview")
      (should (string-match-p "line-12" (buffer-string)))
      (should-not (string-match-p "line-30" (buffer-string)))
      (opencode-ide-tool-view-test-click "[Show complete result]")
      (should (string-match-p "line-30" (buffer-string)))
      (opencode-ide-tool-view-test-click "[Show less]")
      (should-not (string-match-p "line-30" (buffer-string))))))

(provide 'opencode-ide-tool-view-tests)
