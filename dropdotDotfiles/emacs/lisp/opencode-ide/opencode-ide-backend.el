;;; opencode-ide-session.el --- Backend lifecycle -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'cl-lib)
(require 'opencode-ide-core)
(require 'json)
(require 'url-util)
(defvar opencode-ide-cli-path)
(defvar opencode-ide-cli-debug)
(defvar opencode-ide-cli-extra-flags)
(defvar opencode-ide-frontend)
(declare-function opencode-ide-v2--request "opencode-ide-v2")
(declare-function opencode-ide-v2--plugin-config "opencode-ide-v2")
(declare-function opencode-ide-v2--json "opencode-ide-v2")
(declare-function opencode-ide--cleanup-session "opencode-ide")
(declare-function opencode-ide-native-server-exited "opencode-ide-native")

(defun opencode-ide-session--start-server (session)
  "Start a private OpenCode server for SESSION and wait for readiness."
  (let* ((default-directory (opencode-ide-mcp-session-project-dir session))
         (log (generate-new-buffer " *opencode-ide-server*"))
         (config (if-let* ((raw (getenv "OPENCODE_CONFIG_CONTENT")))
                     (json-parse-string raw :object-type 'alist :array-type 'list :null-object nil :false-object :json-false)
                   nil))
         (_config (setf (alist-get 'plugins config)
                        (vconcat (alist-get 'plugins config)
                                 (alist-get 'plugins (opencode-ide-v2--plugin-config session)))))
         (process-environment
          (append (list (concat "OPENCODE_CONFIG_CONTENT=" (opencode-ide-v2--json config))
                        (concat "OPENCODE_PASSWORD=" (opencode-ide-mcp-session-token session)))
                  process-environment))
         (proc (make-process :name "opencode-ide-server" :buffer log :noquery t
                             :command (list opencode-ide-cli-path "serve" "--hostname" "127.0.0.1" "--port" "0")
                             :connection-type 'pipe))
         (deadline (+ (float-time) 20)) url)
    (setf (opencode-ide-mcp-session-v2-process session) proc)
    (while (and (not url) (process-live-p proc) (< (float-time) deadline))
      (accept-process-output proc 0.1)
      (with-current-buffer log
        (goto-char (point-min))
        (when (re-search-forward "http://127\\.0\\.0\\.1:[0-9]+" nil t) (setq url (match-string 0)))))
    (unless url (error "OpenCode server failed to start: %s" (with-current-buffer log (buffer-string))))
    (setf (opencode-ide-mcp-session-v2-url session) url)
    (let ((info (opencode-ide-v2--request session "GET" "/api/info")))
      (unless (string-prefix-p "2." (or (alist-get 'version info) "")) (error "OpenCode v2 is required")))
    ;; Catalogs warm asynchronously. Require our adapter to be active before
    ;; allowing a terminal to submit prompts or execute mutations.
    (let ((path (concat "/api/plugin?location%5Bdirectory%5D="
                        (url-hexify-string (directory-file-name default-directory)))) active)
      (while (and (not active) (process-live-p proc) (< (float-time) deadline))
        (let* ((plugins (alist-get 'data (opencode-ide-v2--request session "GET" path)))
               (plugin (cl-find "emacs.ide.server" plugins :key (lambda (item) (alist-get 'id item)) :test #'equal))
               (state (alist-get 'state plugin)))
          (when (equal (alist-get 'status state) "failed") (error "Emacs plugin failed: %s" state))
          (setq active (equal (alist-get 'status state) "active")))
        (unless active (accept-process-output proc 0.1)))
      (unless active (error "Emacs IDE plugin did not become active; see the server log")))
    (set-process-sentinel proc (lambda (process _event)
                                 (unless (process-live-p process)
                                   (run-hook-with-args 'opencode-ide-session-lifecycle-hook session 'server-exited))))))


(defun opencode-ide-session-ensure-backend (session)
  "Prepare SESSION's server without constructing a frontend."
  (unless (and (process-live-p (opencode-ide-mcp-session-v2-process session))
               (opencode-ide-mcp-session-v2-url session))
    (when-let* ((old (opencode-ide-mcp-session-v2-process session)))
      (when (and (processp old) (buffer-live-p (process-buffer old)))
        (kill-buffer (process-buffer old))))
    (opencode-ide-session--start-server session))
  session)

(defalias 'opencode-ide-v2--start-server #'opencode-ide-session-ensure-backend)

(defun opencode-ide--build-opencode-command (&optional _continue _resume id)
  "Format the terminal command for already prepared editor instance ID."
  (let ((session (gethash id opencode-ide-mcp--sessions)))
    (unless (and session (opencode-ide-mcp-session-v2-url session) (opencode-ide-mcp-session-v2-id session))
      (error "Prepare the OpenCode backend and conversation before attaching a terminal"))
    (mapconcat #'shell-quote-argument
               (append (list opencode-ide-cli-path "--server" (opencode-ide-mcp-session-v2-url session)
                             "--session" (opencode-ide-mcp-session-v2-id session))
                       (when opencode-ide-cli-debug '("--log-level" "debug" "--print-logs"))
                       (split-string-and-unquote (or opencode-ide-cli-extra-flags ""))) " ")))

(provide 'opencode-ide-backend)
;;; opencode-ide-session.el ends here
