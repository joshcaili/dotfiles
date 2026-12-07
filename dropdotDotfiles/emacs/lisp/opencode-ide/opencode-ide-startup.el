;;; opencode-ide-startup.el --- Cancellable asynchronous backend readiness -*- lexical-binding: t; -*-
;;; Code:
(require 'opencode-ide-protocol)
(require 'opencode-ide-backend)
(defvar opencode-ide-startup-pending (make-hash-table :test 'eq))
(defun opencode-ide-session-prepare-async (session callback)
  "Share backend readiness work and return this caller's cancellation function."
  (let* ((entry (gethash session opencode-ide-startup-pending)) (consumer (list callback)))
    (if entry (setf (plist-get entry :consumers) (append (plist-get entry :consumers) (list consumer)))
      (setq entry (list :consumers (list consumer)))
      (puthash session entry opencode-ide-startup-pending)
      (setf (plist-get entry :cancel)
            (opencode-ide-startup-start session
             (lambda (instance error)
               (remhash session opencode-ide-startup-pending)
               (dolist (listener (plist-get entry :consumers)) (funcall (car listener) instance error))
               (setf (plist-get entry :consumers) nil)))))
    (lambda ()
      (when (memq consumer (plist-get entry :consumers))
        (setf (plist-get entry :consumers) (delq consumer (plist-get entry :consumers)))
        (funcall callback nil "Backend preparation cancelled")
        (unless (plist-get entry :consumers) (funcall (plist-get entry :cancel)))))))
(defun opencode-ide-startup-lifecycle (instance kind)
  "Cancel owned readiness when INSTANCE stops."
  (when (memq kind '(transport-stopped server-exited))
    (when-let* ((entry (gethash instance opencode-ide-startup-pending)) (cancel (plist-get entry :cancel))) (funcall cancel))))
(add-hook 'opencode-ide-session-lifecycle-hook #'opencode-ide-startup-lifecycle)
(defun opencode-ide-startup-start (session callback)
  "Prepare SESSION without blocking Emacs; CALLBACK receives INSTANCE and ERROR.
Return a cancellation function.  Require the mutation-review plugin to be ready."
  (if (and (process-live-p (opencode-ide-mcp-session-v2-process session))
           (opencode-ide-mcp-session-v2-url session))
      (progn (funcall callback session nil) #'ignore)
    (let* ((default-directory (opencode-ide-mcp-session-project-dir session))
           (directory default-directory)
           (config (when-let* ((raw (getenv "OPENCODE_CONFIG_CONTENT")))
                     (json-parse-string raw :object-type 'alist :array-type 'list :null-object nil :false-object :json-false)))
           (plugins (alist-get 'plugins (opencode-ide-v2--plugin-config session)))
           (log (generate-new-buffer " *opencode-ide-server*"))
           (deadline (+ (float-time) 20))
           (generation (opencode-ide-mcp-session-generation session))
           process timer request done)
      (when-let* ((old (opencode-ide-mcp-session-v2-process session)))
        (when (and (processp old) (not (process-live-p old)) (buffer-live-p (process-buffer old)))
          (kill-buffer (process-buffer old))))
      (setf (opencode-ide-mcp-session-v2-url session) nil)
      (setf (alist-get 'plugins config) (vconcat (alist-get 'plugins config) plugins))
      (cl-labels
          ((finish (error)
             (unless done
               (setq done t)
               (when timer (cancel-timer timer))
               (setf (opencode-ide-mcp-session-controller-timers session)
                     (delq timer (opencode-ide-mcp-session-controller-timers session)))
               (when error
                 (when (process-live-p process) (set-process-sentinel process #'ignore) (delete-process process))
                 (setf (opencode-ide-mcp-session-v2-url session) nil))
               (funcall callback (unless error session) error)))
           (poll ()
             (cond
              ((not (equal generation (opencode-ide-mcp-session-generation session))) (finish "Backend preparation invalidated"))
              ((not (process-live-p process)) (finish "OpenCode exited during startup; see the server log"))
              ((> (float-time) deadline) (finish "OpenCode plugin readiness timed out"))
              (t
               (unless (opencode-ide-mcp-session-v2-url session)
                 (with-current-buffer log
                   (save-excursion (goto-char (point-min))
                     (when (re-search-forward "http://127\\.0\\.0\\.1:[0-9]+" nil t)
                       (setf (opencode-ide-mcp-session-v2-url session) (match-string 0))))))
               (when (and (opencode-ide-mcp-session-v2-url session) (not request))
                 (setq request t)
                 (opencode-ide-protocol-request session "GET"
                  (concat "/api/plugin?location%5Bdirectory%5D=" (url-hexify-string (directory-file-name directory))) nil
                  (lambda (response error)
                    (setq request nil)
                    (unless done
                      (let* ((plugin (cl-find "emacs.ide.server" (alist-get 'data response)
                                      :key (lambda (item) (alist-get 'id item)) :test #'equal))
                             (status (alist-get 'status (alist-get 'state plugin))))
                        (cond ((equal status "active") (finish nil))
                              ((equal status "failed") (finish "Emacs IDE plugin failed"))
                              ((and error (string-match-p "HTTP 401" (format "%s" error))) (finish error))))))))))))
        (let ((process-environment
               (append (list (concat "OPENCODE_CONFIG_CONTENT=" (opencode-ide-v2--json config))
                             (concat "OPENCODE_PASSWORD=" (opencode-ide-mcp-session-token session))) process-environment)))
          (condition-case error
              (setq process (make-process :name "opencode-ide-server" :buffer log :noquery t :connection-type 'pipe
                               :command (list opencode-ide-cli-path "serve" "--hostname" "127.0.0.1" "--port" "0")))
            (error (finish (error-message-string error)))))
        (unless done
          (setf (opencode-ide-mcp-session-v2-process session) process)
          (set-process-sentinel process (lambda (proc _event)
            (unless (process-live-p proc)
              (if done (run-hook-with-args 'opencode-ide-session-lifecycle-hook session 'server-exited)
                (finish "OpenCode exited during startup")))))
          (setq timer (run-at-time 0 0.15 #'poll))
          (push timer (opencode-ide-mcp-session-controller-timers session)))
        (lambda () (finish "Backend preparation cancelled"))))))
(provide 'opencode-ide-startup)
