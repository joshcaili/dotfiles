;;; opencode-ide-tests.el --- Adapter tests -*- lexical-binding: t; -*-
(require 'ert)
(require 'display-line-numbers)
(require 'hl-line)
(require 'opencode-ide)

(ert-deftest opencode-ide-terminal-display-isolates-editor-decoration ()
  "Global editor settings must not add gutters, wrapping or row gaps."
  (let ((default-spacing (default-value 'line-spacing)))
    (with-temp-buffer
      (display-line-numbers-mode 1)
      (hl-line-mode 1)
      (visual-line-mode 1)
      (setq-local line-spacing 0.12)
      (opencode-ide--configure-terminal-display)
      (should-not display-line-numbers-mode)
      (should-not display-line-numbers)
      (should-not hl-line-mode)
      (should-not visual-line-mode)
      (should (= line-spacing 0))
      (should truncate-lines)
      (should-not word-wrap))
    (should (equal (default-value 'line-spacing) default-spacing))))

(ert-deftest opencode-ide-ghostel-resize-uses-native-grid ()
  "Resize Ghostel's renderer/PTY together, never its lifecycle pipe."
  (let ((buffer (generate-new-buffer " *opencode-ghostel-resize-test*"))
        resized)
    (unwind-protect
        (save-window-excursion
          (switch-to-buffer buffer)
          (setq-local major-mode 'ghostel-mode)
          (cl-letf (((symbol-function 'get-buffer-process) (lambda (_) 'event-pipe))
                    ((symbol-function 'ghostel--adjust-size)
                     (lambda (window force) (setq resized (list window force))))
                    ((symbol-function 'set-process-window-size)
                     (lambda (&rest _) (ert-fail "Resized Ghostel lifecycle pipe"))))
            ;; Choose by the buffer mode even if the user has since changed
            ;; the default for newly created sessions.
            (let ((opencode-ide-terminal-backend 'vterm))
              (opencode-ide--sync-terminal-dimensions buffer (selected-window)))
            (should (equal resized (list (selected-window) t)))))
      (kill-buffer buffer))))

(ert-deftest opencode-ide-standalone-compiled-adapter-retains-struct-setters ()
  "Compile independently, then exercise the resulting file in a fresh Emacs."
  (let* ((directory opencode-ide-v2--directory)
         (temporary (make-temp-file "opencode-compiled-adapter-" t))
         (source (expand-file-name "opencode-ide-v2.el" temporary))
         (compiled (concat source "c"))
         (emacs (expand-file-name invocation-name invocation-directory))
         (paths (cl-loop for path in load-path when (stringp path) append (list "-L" path))))
    (unwind-protect
        (progn
          (copy-file (expand-file-name "opencode-ide-v2.el" directory) source)
          ;; This subprocess must not load opencode-ide before compilation:
          ;; doing so hides a missing dependency on the session struct.
          (with-temp-buffer
            (let ((form `(progn
                           (setq load-prefer-newer t native-comp-jit-compilation nil
                                 byte-compile-error-on-warn t)
                           (require 'bytecomp)
                           (unless (byte-compile-file ,source)
                             (error "Standalone adapter compilation failed")))))
              (should (zerop (apply #'call-process emacs nil t nil
                                    (append '("-Q" "--batch") paths
                                            (list "--eval" (prin1-to-string form))))))))
          (with-temp-buffer
            (let ((form
                   `(progn
                      (setq load-prefer-newer t native-comp-jit-compilation nil)
                      (require 'opencode-ide)
                      (load ,compiled nil t t)
                      (let* ((opencode-ide-mcp--sessions (make-hash-table :test 'equal))
                             (opencode-ide-mcp-server--sessions (make-hash-table :test 'equal))
                             (opencode-ide-mcp--selection-timers (make-hash-table :test 'equal))
                             (opencode-ide-v2--reviews (make-hash-table :test 'equal))
                             (opencode-ide-mcp-server--server nil)
                             (session (make-opencode-ide-mcp-session
                                       :session-id "compiled-regression" :project-dir "/tmp/"
                                       :client t :deferred (make-hash-table :test 'equal)
                                       :active-diffs (make-hash-table :test 'equal))))
                        (puthash "compiled-regression" session opencode-ide-mcp--sessions)
                        (opencode-ide-mcp--send-notification
                         "selection_changed" '((filePath . "/tmp/example.el")) session)
                        (unless (equal (alist-get 'filePath (opencode-ide-mcp-session-context session))
                                       "/tmp/example.el")
                          (error "Compiled context setter failed"))
                        (opencode-ide-mcp--stop-session session)
                        (unless (and (null (opencode-ide-mcp-session-client session))
                                     (= 0 (hash-table-count opencode-ide-mcp--sessions)))
                          (error "Compiled cleanup setter failed")))
                      (princ "Compiled context and cleanup setters passed"))))
              (should (zerop (apply #'call-process emacs nil t nil
                                    (append '("-Q" "--batch") paths
                                            (list "--eval" (prin1-to-string form))))))
              (should (string-match-p "Compiled context and cleanup setters passed" (buffer-string))))))
      (delete-directory temporary t))))

(defmacro opencode-ide-test--isolated (&rest body)
  "Evaluate BODY with isolated session, review and timer registries."
  `(let ((opencode-ide-mcp--sessions (make-hash-table :test 'equal))
         (opencode-ide-mcp-server--sessions (make-hash-table :test 'equal))
         (opencode-ide-mcp--selection-timers (make-hash-table :test 'equal))
         (opencode-ide-v2--reviews (make-hash-table :test 'equal))
         (opencode-ide-v2--pending-reviews nil)
         (opencode-ide-v2--active-review nil)
         (opencode-ide-mcp-server--server nil)
         (opencode-ide-mcp-server--port nil)
         (opencode-ide--last-accessed-buffer nil))
     (unwind-protect (progn ,@body)
       (dolist (s (opencode-ide-mcp--active-sessions)) (opencode-ide--cleanup-session s))
       (when opencode-ide-mcp-server--server (opencode-ide-mcp-server--stop-server)))))

(defun opencode-ide-test--session (id root)
  "Make session ID in ROOT without listening on a socket."
  (let ((opencode-ide-mcp-server--server 'stub))
    (cl-letf (((symbol-function 'opencode-ide-mcp-server--server-alive-p) (lambda () t)))
      (let ((opencode-ide-mcp-server--port 10000))
        (let ((s (opencode-ide-mcp-create-session root id)))
          (opencode-ide-mcp-server-session-started id root nil)
          s)))))

(ert-deftest opencode-ide-project-fanout-and-context-dismissal ()
  (opencode-ide-test--isolated
   (let* ((root (make-temp-file "opencode-test-" t))
          (a (opencode-ide-test--session "a" root))
          (b (opencode-ide-test--session "b" root))
          (other (opencode-ide-test--session "other" "/different/")))
     (unwind-protect
         (with-temp-buffer
           (setq buffer-file-name (expand-file-name "a.el" root) default-directory (file-name-as-directory root))
           (insert "one\ntwo\n")
           (goto-char (point-min))
           (opencode-ide-mcp--send-selection-for-project root)
           (should (equal (opencode-ide-mcp-session-context a) (opencode-ide-mcp-session-context b)))
           (should-not (opencode-ide-mcp-session-context other))
           (opencode-ide-mcp-clear-selection a)
           (forward-char)
           (opencode-ide-mcp--send-selection-for-project root)
           (should-not (alist-get 'filePath (opencode-ide-mcp-session-context a)))
           (should (alist-get 'filePath (opencode-ide-mcp-session-context b)))
           (setq transient-mark-mode t)
           (goto-char (point-min)) (set-mark (point-max)) (setq mark-active t)
           (opencode-ide-mcp--send-selection-for-project root)
           (should (equal (alist-get 'text (opencode-ide-mcp-session-context a)) "one\ntwo\n")))
       (delete-directory root t)))))

(ert-deftest opencode-ide-region-only-drops-deactivated-region ()
  (opencode-ide-test--isolated
   (let* ((opencode-ide-share-opened-file nil)
          (s (opencode-ide-test--session "a" "/tmp/")))
     (with-temp-buffer
       (setq buffer-file-name "/tmp/example.el" transient-mark-mode t)
       (insert "selection") (set-mark (point-min)) (setq mark-active t)
       (opencode-ide-mcp--send-selection-for-project "/tmp/")
       (should (alist-get 'filePath (opencode-ide-mcp-session-context s)))
       (setq mark-active nil)
       (opencode-ide-mcp--send-selection-for-project "/tmp/")
       (should-not (alist-get 'filePath (opencode-ide-mcp-session-context s)))))))

(ert-deftest opencode-ide-no-project-tracks-default-directory ()
  (with-temp-buffer
    (setq default-directory "/tmp/")
    (cl-letf (((symbol-function 'project-current) (lambda (&rest _) nil)))
      (should (equal (opencode-ide-mcp--get-buffer-project) "/tmp/")))))

(ert-deftest opencode-ide-directory-sessions-share-subdirectory-context ()
  (opencode-ide-test--isolated
   (let* ((root (file-name-as-directory (make-temp-file "opencode-directory-test-" t)))
          (s (opencode-ide-test--session "root" root)))
     (unwind-protect
         (with-temp-buffer
           (setq default-directory (expand-file-name "lisp/" root)
                 buffer-file-name (expand-file-name "lisp/example.el" root))
           (cl-letf (((symbol-function 'project-current) (lambda (&rest _) nil)))
             (should (equal (opencode-ide-mcp--get-buffer-project) root))
             (should (eq (opencode-ide--resolve-session 'auto) s))
             (opencode-ide-mcp--send-selection-for-project root)
             (should (equal (alist-get 'filePath (opencode-ide-mcp-session-context s)) buffer-file-name))))
       (delete-directory root t)))))

(ert-deftest opencode-ide-terminal-backpointer-and-mru-routing ()
  (opencode-ide-test--isolated
   (let ((a (opencode-ide-test--session "a" "/tmp/"))
         (b (opencode-ide-test--session "b" "/tmp/")))
     (setf (opencode-ide-mcp-session-last-used a) 1 (opencode-ide-mcp-session-last-used b) 2)
     (with-temp-buffer
       (setq default-directory "/tmp/")
       (should (eq (opencode-ide-mcp--get-current-session) b))
       (setq-local opencode-ide--session a)
       (should (eq (opencode-ide-mcp--get-current-session) a))))))

(ert-deftest opencode-ide-multiline-terminal-paste ()
  (let ((opencode-ide-terminal-backend 'vterm) sent)
    (cl-letf (((symbol-function 'vterm-send-string) (lambda (text paste) (setq sent (list text paste)))))
      (opencode-ide--terminal-send-string "a\nb")
      (should (equal sent '("a\nb" t))))))

(ert-deftest opencode-ide-explicit-mention-targets-one-terminal ()
  (opencode-ide-test--isolated
   (let ((s (opencode-ide-test--session "a" "/tmp/")) (terminal (generate-new-buffer " *mention*")) sent)
     (setf (opencode-ide-mcp-session-buffer s) terminal)
     (with-temp-buffer
       (setq buffer-file-name "/tmp/a.el" transient-mark-mode t)
       (insert "one\ntwo\n") (goto-char (point-min)) (set-mark (point-max)) (setq mark-active t)
       (cl-letf (((symbol-function 'opencode-ide--terminal-send-string) (lambda (text) (setq sent text))))
         (opencode-ide-mcp-send-at-mentioned s))
       (should (equal sent "@/tmp/a.el#L1-3 "))))))

(ert-deftest opencode-ide-generated-ids-are-url-safe ()
  (should (string-match-p "\\`opencode-[a-f0-9]+-[0-9]+\\'" (opencode-ide--generate-session-id "/tmp/space and ünicode/"))))

(ert-deftest opencode-ide-unsaved-files-and-renamed-targets-conflict ()
  (let* ((root (make-temp-file "opencode-test-" t)) (file (expand-file-name "a" root)) (buffer (find-file-noselect file)))
    (unwind-protect
        (with-current-buffer buffer
          (insert "unsaved")
          (should-error (opencode-ide-v2--check-buffers `(((path . ,file)))))
          (set-buffer-modified-p nil)
          (should-not (opencode-ide-v2--check-buffers `(((path . ,file))))))
      (kill-buffer buffer) (delete-directory root t))))

(ert-deftest opencode-ide-ediff-captures-edited-proposal-and-cleans-state ()
  (opencode-ide-test--isolated
   (let* ((s (opencode-ide-test--session "a" "/tmp/"))
          (a (generate-new-buffer " *original*")) (b (generate-new-buffer " *proposal*"))
          (key "review-test") callback)
     (unwind-protect
         (progn
           (with-current-buffer b (insert "manually edited"))
           (puthash key (list :session s :result '((status . "pending"))) opencode-ide-v2--reviews)
           (puthash key `((buffer-A . ,a) (buffer-B . ,b) (file-exists . t)) (opencode-ide-mcp-session-active-diffs s))
           (puthash (concat "openDiff-" key) key (opencode-ide-mcp-session-deferred s))
           (setq opencode-ide-v2--active-review key)
           (cl-letf (((symbol-function 'y-or-n-p) (lambda (&rest _) t))
                     ((symbol-function 'run-at-time) (lambda (_time _repeat fn &rest args) (setq callback (cons fn args)))))
             (opencode-ide-mcp--handle-ediff-quit key s))
           (cl-letf (((symbol-function 'run-at-time) #'ignore)) (apply (car callback) (cdr callback)))
           (should (equal (alist-get 'content (plist-get (gethash key opencode-ide-v2--reviews) :result)) "manually edited"))
           (should-not opencode-ide-v2--active-review)
           (should (= 0 (hash-table-count (opencode-ide-mcp-session-active-diffs s))))
           (should (= 0 (hash-table-count (opencode-ide-mcp-session-deferred s))))
           (should-not (buffer-live-p b)))
       (when (buffer-live-p a) (kill-buffer a))
       (when (buffer-live-p b) (kill-buffer b))))))

(ert-deftest opencode-ide-ediff-both-panes-use-relative-numbers ()
  (opencode-ide-test--isolated
   (let* ((s (opencode-ide-test--session "numbers" "/tmp/"))
          (a (generate-new-buffer " *numbered-original*"))
          (b (generate-new-buffer " *unnumbered-proposal*"))
          (control (generate-new-buffer " *numbered-control*"))
          (foreign (generate-new-buffer " *foreign-proposal*"))
          attached
          (opencode-ide-show-opencode-window-in-ediff nil)
          (default-type (default-value 'display-line-numbers-type)))
     (unwind-protect
         (progn
           (with-current-buffer a
             (setq-local display-line-numbers-type t)
             (display-line-numbers-mode 1))
           (with-current-buffer b (display-line-numbers-mode -1))
           (puthash "numbers" `((buffer-A . ,a) (buffer-B . ,b))
                    (opencode-ide-mcp-session-active-diffs s))
           (with-current-buffer control (setq-local ediff-buffer-B foreign))
           (let ((ediff-control-buffer control))
             (cl-letf (((symbol-function 'ediff-next-difference) #'ignore)
                       ((symbol-function 'opencode-ide-review-display-attach)
                        (lambda (buffer) (setq attached buffer))))
               ;; A different review's startup must not configure these panes.
               (opencode-ide-mcp--handle-ediff-startup "numbers" s nil #'ignore)
               (should-not attached)
               (should-not (buffer-local-value 'display-line-numbers-mode b))
               (with-current-buffer control (setq-local ediff-buffer-B b))
               (opencode-ide-mcp--handle-ediff-startup "numbers" s nil #'ignore)
               (should (eq attached control))))
           (dolist (buffer (list a b))
             (should (buffer-local-value 'display-line-numbers-mode buffer))
             (should (eq (buffer-local-value 'display-line-numbers buffer) 'relative)))
           (should (equal default-type (default-value 'display-line-numbers-type))))
       (dolist (buffer (list a b control foreign))
         (when (buffer-live-p buffer) (kill-buffer buffer)))))))

(ert-deftest opencode-ide-cancelled-review-is-rejected ()
  (opencode-ide-test--isolated
   (let* ((s (opencode-ide-test--session "a" "/tmp/")) (key "review-test"))
     (puthash key (list :session s :result '((status . "pending"))) opencode-ide-v2--reviews)
     (setq opencode-ide-v2--pending-reviews (list key))
     (cl-letf (((symbol-function 'run-at-time) #'ignore)) (opencode-ide-v2--cancel-review key))
     (should (equal (alist-get 'status (plist-get (gethash key opencode-ide-v2--reviews) :result)) "rejected"))
     (should-not opencode-ide-v2--pending-reviews))))

(ert-deftest opencode-ide-stopping-one-instance-preserves-sibling ()
  (opencode-ide-test--isolated
   (let ((a (opencode-ide-test--session "a" "/tmp/")) (b (opencode-ide-test--session "b" "/tmp/")))
     (opencode-ide--cleanup-session a)
     (opencode-ide--cleanup-session a)
     (should (eq (gethash "b" opencode-ide-mcp--sessions) b))
     (should (= 1 (hash-table-count opencode-ide-mcp-server--sessions)))
     (should (memq #'opencode-ide-mcp--track-selection post-command-hook))
     (opencode-ide--cleanup-session b)
     (should-not (memq #'opencode-ide-mcp--track-selection post-command-hook)))))

(ert-deftest opencode-ide-side-windows-and-tab-panels ()
  (opencode-ide-test--isolated
   (save-window-excursion
     (let* ((s (opencode-ide-test--session "a" "/tmp/")) (buffer (generate-new-buffer "*opencode[test]*"))
            (opencode-ide-focus-on-open nil))
       (setf (opencode-ide-mcp-session-buffer s) buffer (opencode-ide-mcp-session-window-slot s) 0)
       (with-current-buffer buffer (setq-local opencode-ide--session s))
       (cl-letf (((symbol-function 'opencode-ide--sync-terminal-dimensions) #'ignore))
         (let ((window (opencode-ide--display-buffer-in-side-window buffer)))
           (should (eq (window-parameter window 'window-side) 'right))
           (should (window-dedicated-p window)))
         (let ((default-directory "/tmp/"))
           (opencode-ide-toggle)
           (should-not (get-buffer-window buffer))
           (opencode-ide-toggle)
           (should (get-buffer-window buffer))))))))

(ert-deftest opencode-ide-mcp-list-is-valid-json-and-keeps-emacs-tools ()
  (opencode-ide-test--isolated
   (let ((s (opencode-ide-test--session "a" "/tmp/")) (opencode-ide-mcp-server-tools nil))
     (opencode-ide-emacs-tools-setup)
     (let* ((result (opencode-ide-v2--mcp-dispatch s "tools/list" nil))
            (json (opencode-ide-v2--json result))
            (tools (alist-get 'tools (json-parse-string json :object-type 'alist :array-type 'list :null-object nil))))
       (should (cl-find "getDiagnostics" tools :key (lambda (tool) (alist-get 'name tool)) :test #'equal))
       (should-not (cl-find "executeCode" tools :key (lambda (tool) (alist-get 'name tool)) :test #'equal))
       (should (cl-find "opencode-ide-mcp-project-info" tools :key (lambda (tool) (alist-get 'name tool)) :test #'equal))
       (dolist (tool tools) (should (equal (alist-get 'type (alist-get 'inputSchema tool)) "object")))))))

(ert-deftest opencode-ide-mcp-review-policy-blocks-evaluation-including-cached-calls ()
  (let ((opencode-ide-enable-execute-code t) (opencode-ide-use-ide-diff t))
    (dolist (catalog (list (opencode-ide-mcp--build-tool-list)
                           (opencode-ide-mcp--build-tool-schemas)
                           (opencode-ide-mcp--build-tool-descriptions)))
      (should-not (assoc "executeCode" catalog)))
    (with-temp-buffer
      (insert "original unsaved text")
      (let* ((code (format "(with-current-buffer %S (erase-buffer) (insert \"bypassed\"))" (buffer-name)))
             (arguments `((code . ,code)))
             (error (should-error (opencode-ide-mcp-handle-execute-code arguments))))
        (should (string-match-p "IDE diff review is enabled" (error-message-string error)))
        (should-error (opencode-ide-v2--mcp-dispatch nil "tools/call"
                                                   `((name . "executeCode") (arguments . ,arguments))))
        (should (equal "original unsaved text" (buffer-string)))))))

(ert-deftest opencode-ide-mcp-optional-evaluation-requires-disabled-review ()
  (let ((opencode-ide-enable-execute-code t) (opencode-ide-use-ide-diff nil))
    (should (assoc "executeCode" (opencode-ide-mcp--build-tool-list)))
    (should (assoc "executeCode" (opencode-ide-mcp--build-tool-schemas)))
    (should (assoc "executeCode" (opencode-ide-mcp--build-tool-descriptions)))
    (let ((result (opencode-ide-v2--mcp-dispatch nil "tools/call"
                    '((name . "executeCode") (arguments . ((code . "(+ 1 2)")))))))
      (should (equal "3" (alist-get 'text (aref (alist-get 'content result) 0)))))
    (let ((opencode-ide-enable-execute-code nil))
      (should-not (assoc "executeCode" (opencode-ide-mcp--build-tool-list)))
      (should-error (opencode-ide-mcp-handle-execute-code '((code . "(+ 1 2)")))))))

(ert-deftest opencode-ide-cli-config-preserves-plugin-overlays ()
  (opencode-ide-test--isolated
   (let ((s (opencode-ide-test--session "a" "/tmp/"))
         (process-environment (copy-sequence process-environment)))
     (setenv "OPENCODE_CLI_CONFIG_CONTENT" "{\"plugins\":[\"existing\"],\"tabs\":{\"mode\":\"on\"}}")
     (let* ((env (opencode-ide-v2--terminal-environment "a"))
            (line (cl-find-if (lambda (value) (string-prefix-p "OPENCODE_CLI_CONFIG_CONTENT=" value)) env))
            (config (json-parse-string (substring line (length "OPENCODE_CLI_CONFIG_CONTENT=")) :object-type 'alist :array-type 'list :null-object nil)))
       (should (member "existing" (alist-get 'plugins config)))
       (should (equal (alist-get 'mode (alist-get 'tabs config)) "on"))
       (should (opencode-ide-mcp-session-token s))))))

(ert-deftest opencode-ide-cli-continue-and-resume-use-native-ids ()
  (opencode-ide-test--isolated
   (let ((s (opencode-ide-test--session "a" "/tmp/")))
     (setf (opencode-ide-mcp-session-v2-url s) "http://127.0.0.1:1234")
     (cl-letf (((symbol-function 'opencode-ide-v2--start-server) #'ignore)
               ((symbol-function 'opencode-ide-v2--request) (lambda (&rest _) '((data . (((id . "ses_latest") (title . "Latest")))))))
               ((symbol-function 'completing-read) (lambda (_prompt choices &rest _) (caar choices))))
       (opencode-ide-session-bind s 'continue)
       (should (string-match-p "ses_latest" (opencode-ide--build-opencode-command t nil "a")))
       (opencode-ide-session-bind s 'resume)
       (should (string-match-p "ses_latest" (opencode-ide--build-opencode-command nil t "a")))
       (should (equal (opencode-ide-mcp-session-v2-id s) "ses_latest"))))))

(provide 'opencode-ide-tests)
