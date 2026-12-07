;;; opencode-ide-v2.el --- OpenCode v2 transport adapter -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Commentary:
;; Local HTTP bridge and managed v2 server lifecycle.  The editor UI and
;; tool implementations are inherited from the upstream package (see UPSTREAM).
;;; Code:
(require 'json)
(require 'url)
(require 'subr-x)
;; Load the struct definition while byte-compiling this adapter independently.
;; Otherwise SETF compiles calls to nonexistent generic accessor setters.
(require 'opencode-ide-mcp)
(require 'opencode-ide-mcp-http-server)
;; These settings and UI commands belong to the main package.  Declare them
;; without loading it: the main package loads this adapter after its own UI.
(defvar opencode-ide--session-counter)
(defvar opencode-ide-use-ide-diff)
(defvar opencode-ide-system-prompt)
(defvar opencode-ide-cli-path)
(defvar opencode-ide-cli-debug)
(defvar opencode-ide-cli-extra-flags)
(defvar opencode-ide--cli-available)
(defvar opencode-ide-terminal-backend)
(defvar eat-terminal)
(declare-function opencode-ide--cleanup-all-sessions "opencode-ide" ())
(declare-function opencode-ide--cleanup-session "opencode-ide" (session &optional buffer-dying))
(declare-function opencode-ide--resolve-session "opencode-ide" (intent &optional prompt))
(declare-function vterm-send-string "vterm" (string &optional paste-p))
(declare-function eat-term-send-string "eat" (terminal string))
(declare-function ghostel-send-string "ghostel" (string))

(defconst opencode-ide-v2--directory
  (file-name-directory (or load-file-name buffer-file-name)))
(defvar opencode-ide-v2--reviews (make-hash-table :test 'equal))
(defvar opencode-ide-v2--connections nil)
(defvar opencode-ide-v2--pending-reviews nil)
(defvar opencode-ide-v2--active-review nil)

(defun opencode-ide-v2--token ()
  "Return a random bearer credential for the local bridge and private server."
  (secure-hash 'sha256
               (with-temp-buffer
                 (set-buffer-multibyte nil)
                 (insert-file-contents-literally "/dev/urandom" nil nil 32)
                 (buffer-string))))

(defun opencode-ide--generate-session-id (directory)
  "Generate a URL-safe instance ID for DIRECTORY."
  (format "opencode-%s-%d" (substring (secure-hash 'sha256 directory) 0 12)
          (cl-incf opencode-ide--session-counter)))

(defun opencode-ide-v2--json (value)
  "Encode VALUE as JSON."
  (let ((json-false :json-false)) (json-encode value)))

(defun opencode-ide-v2--http-reply (process status value)
  "Send one JSON VALUE with STATUS to PROCESS and close it."
  (when (and (process-live-p process) (not (process-get process 'replied)))
    (process-put process 'replied t)
    (let ((bytes (encode-coding-string (opencode-ide-v2--json value) 'utf-8 t)))
      (process-send-string process
                           (format "HTTP/1.1 %d %s\r\nContent-Type: application/json\r\nContent-Length: %d\r\nConnection: close\r\n\r\n"
                                   status (if (< status 400) "OK" "Error") (length bytes)))
      (process-send-string process bytes)
      (process-send-eof process))))

(defun opencode-ide-v2--http-filter (process bytes)
  "Accumulate an HTTP request from PROCESS, then dispatch its BYTES."
  (let ((data (concat (or (process-get process 'request) "") bytes)))
    (process-put process 'request data)
    (cond
     ((> (length data) (* 32 1024 1024))
      (opencode-ide-v2--http-reply process 413 '((error . "Request too large"))))
     ((string-match "\r\n\r\n" data)
      (let* ((end (match-end 0))
             (head (substring data 0 (- end 4)))
             (lines (split-string head "\r\n"))
             (request (split-string (car lines) " "))
             (headers (mapcar (lambda (line)
                                (when (string-match "\\`\\([^:]+\\):[ \t]*\\(.*\\)\\'" line)
                                  (cons (downcase (match-string 1 line)) (match-string 2 line))))
                              (cdr lines)))
             (length (string-to-number (or (cdr (assoc "content-length" headers)) "0"))))
        (when (and (>= (- (length data) end) length)
                   (not (process-get process 'dispatched)))
          (process-put process 'dispatched t)
          (condition-case err
              (opencode-ide-v2--route process (car request) (cadr request) headers
                                      (if (> length 0)
                                          (json-parse-string
                                           (decode-coding-string (substring data end (+ end length)) 'utf-8)
                                           :object-type 'alist :array-type 'list :false-object :json-false)
                                        nil))
            ((error quit)
             (opencode-ide-debug "HTTP bridge: %s" (error-message-string err))
             (opencode-ide-v2--http-reply process 400 `((error . ,(error-message-string err))))))))))))

(defun opencode-ide-mcp-http-server-start (&optional port)
  "Start a loopback HTTP server on PORT, or an ephemeral port."
  (let ((server (make-network-process
                 :name "opencode-ide-http" :host "127.0.0.1" :service (or port t)
                 :family 'ipv4 :server t :noquery t :coding 'binary
                 :filter #'opencode-ide-v2--http-filter
                 :log (lambda (_server client _message)
                        (push client opencode-ide-v2--connections)
                        (process-put client 'timeout
                                     (run-with-timer 30 nil
                                                     (lambda () (when (process-live-p client) (delete-process client)))))
                        (set-process-sentinel
                         client (lambda (proc _event)
                                  (unless (process-live-p proc)
                                    (when-let* ((timer (process-get proc 'timeout))) (cancel-timer timer))
                                    (setq opencode-ide-v2--connections
                                          (delq proc opencode-ide-v2--connections)))))))))
    (cons server (process-contact server :service))))

(defun opencode-ide-mcp-http-server-stop (server)
  "Stop SERVER and its owned client connections."
  (dolist (client opencode-ide-v2--connections)
    (when (process-live-p client) (delete-process client)))
  (setq opencode-ide-v2--connections nil)
  (when (process-live-p server) (delete-process server)))

(defun opencode-ide-mcp-server--server-alive-p ()
  "Whether the shared Emacs HTTP server is alive."
  (and (processp opencode-ide-mcp-server--server)
       (process-live-p opencode-ide-mcp-server--server)))

(defun opencode-ide-mcp-server--start-server ()
  "Start the built-in HTTP transport."
  (let ((pair (opencode-ide-mcp-http-server-start opencode-ide-mcp-server-port)))
    (setq opencode-ide-mcp-server--server (car pair)
          opencode-ide-mcp-server--port (cdr pair))))

(defun opencode-ide-v2--route (process method path headers body)
  "Dispatch authenticated requests using PROCESS METHOD PATH HEADERS BODY."
  (unless (string-match "\\`/\\(ide\\|mcp\\)/\\([^/]+\\)\\(?:/\\(.*\\)\\)?\\'" path)
    (error "Unknown endpoint"))
  (let* ((kind (match-string 1 path)) (id (match-string 2 path)) (action (match-string 3 path))
         (session (gethash id opencode-ide-mcp--sessions)))
    (unless (and session (equal (cdr (assoc "authorization" headers))
                               (concat "Bearer " (opencode-ide-mcp-session-token session))))
      (opencode-ide-v2--http-reply process 401 '((error . "Unknown session or invalid token")))
      (error "Unauthorized request"))
    (if (equal kind "mcp")
        (if (not (equal method "POST"))
            (opencode-ide-v2--http-reply process 405 '((error . "Use POST")))
          (let ((opencode-ide-mcp-server--current-session-id id)
                (request-id (alist-get 'id body)))
            (if (null request-id)
                (opencode-ide-v2--http-reply process 202 '((ok . t)))
              (condition-case err
                  (opencode-ide-v2--http-reply
                   process 200 `((jsonrpc . "2.0") (id . ,request-id)
                                 (result . ,(opencode-ide-v2--mcp-dispatch session (alist-get 'method body)
                                                                        (alist-get 'params body)))))
                (error
                 (opencode-ide-v2--http-reply
                  process 200 `((jsonrpc . "2.0") (id . ,request-id)
                                (error . ((code . -32603) (message . ,(error-message-string err)))))))))))
      (pcase (cons method action)
        (`("GET" . "state")
         (opencode-ide-v2--http-reply process 200
                                     `((context . ,(or (opencode-ide-mcp-session-context session) (make-hash-table)))
                                       (nativeID . ,(opencode-ide-mcp-session-v2-id session))
                                       (useDiff . ,(if opencode-ide-use-ide-diff t :json-false))
                                       (systemPrompt . ,(or opencode-ide-system-prompt "")))))
        (`("POST" . "native")
         (let ((native (alist-get 'id body)))
           (unless (and (stringp native) (string-prefix-p "ses_" native)) (error "Invalid native session"))
           (setf (opencode-ide-mcp-session-v2-id session) native)
           (opencode-ide-v2--http-reply process 200 '((ok . t)))))
        (`("POST" . "review")
         (opencode-ide-v2--http-reply process 200 (opencode-ide-v2--request-review session body)))
        (`("POST" . "check")
         (opencode-ide-v2--check-buffers body)
         (opencode-ide-v2--http-reply process 200 '((ok . t))))
        (`("POST" . "applied")
         (dolist (item body)
           (let ((path (alist-get 'path item)))
             (dolist (buffer (buffer-list))
               (when (and (buffer-file-name buffer) (file-exists-p path)
                          (equal (file-truename path) (file-truename (buffer-file-name buffer)))
                          (not (buffer-modified-p buffer)))
                 (with-current-buffer buffer (revert-buffer t t t))))))
         (opencode-ide-v2--http-reply process 200 '((ok . t))))
        (_
         (if (and action (string-prefix-p "review/" action))
             (let* ((key (substring action 7)) (review (gethash key opencode-ide-v2--reviews)))
               (unless (eq (plist-get review :session) session) (error "Unknown review"))
               (when (and (equal method "DELETE")
                          (equal (alist-get 'status (plist-get review :result)) "pending"))
                 (opencode-ide-v2--cancel-review key))
               (opencode-ide-v2--http-reply process 200 (plist-get (gethash key opencode-ide-v2--reviews) :result))
               (when (equal method "DELETE") (remhash key opencode-ide-v2--reviews)))
           (error "Unknown bridge action")))))))

(defun opencode-ide-v2--mcp-dispatch (session method params)
  "Dispatch METHOD and PARAMS with explicit SESSION context."
  (if (equal method "tools/list")
      (let ((custom (when opencode-ide-enable-mcp-server
                      (alist-get 'tools (opencode-ide-mcp-http-server--handle-tools-list nil)))))
        `((tools . ,(vconcat
                     custom
                     (cl-loop for (name . _fn) in (opencode-ide-mcp--build-tool-list)
                              unless (member name '("openDiff" "closeAllDiffTabs"))
                              collect `((name . ,name)
                                        (description . ,(cdr (assoc name (opencode-ide-mcp--build-tool-descriptions))))
                                        (inputSchema . ,(cdr (assoc name (opencode-ide-mcp--build-tool-schemas))))))))))
    (if (and (equal method "tools/call")
             (assoc (alist-get 'name params) (opencode-ide-mcp--build-tool-list)))
        (let* ((name (alist-get 'name params))
               (fn (cdr (assoc name (opencode-ide-mcp--build-tool-list)))))
          (when (member name '("openDiff" "closeAllDiffTabs")) (error "Use the IDE review bridge"))
          (let ((opencode-ide--session session))
            `((content . ,(vconcat (funcall fn (alist-get 'arguments params)))))))
      (opencode-ide-mcp-http-server--dispatch method params))))

(defun opencode-ide-v2--check-buffers (files)
  "Reject FILES that have unsaved Emacs changes."
  (dolist (item files)
    (let ((path (alist-get 'path item)))
      (dolist (buffer (buffer-list))
        (when (and (buffer-file-name buffer)
                   (equal (file-truename path) (file-truename (buffer-file-name buffer)))
                   (buffer-modified-p buffer))
          (error "Unsaved Emacs changes in %s; save or revert before retrying" path))))))

(defun opencode-ide-v2--request-review (session item)
  "Queue review ITEM belonging to SESSION."
  (opencode-ide-v2--check-buffers (list item))
  (let ((key (format "review-%s" (secure-hash 'sha256 (format "%s%s%s" (float-time) (random) item)))))
    (puthash key (list :session session :item item :result '((status . "pending"))) opencode-ide-v2--reviews)
    (setq opencode-ide-v2--pending-reviews (append opencode-ide-v2--pending-reviews (list key)))
    (run-at-time 0 nil #'opencode-ide-v2--next-review)
    `((id . ,key))))

(defun opencode-ide-v2--next-review ()
  "Display one queued review at a time."
  (unless opencode-ide-v2--active-review
    (when-let* ((key (pop opencode-ide-v2--pending-reviews))
                (review (gethash key opencode-ide-v2--reviews)))
      (setq opencode-ide-v2--active-review key)
      (condition-case err
          (let* ((item (plist-get review :item)) (session (plist-get review :session))
                 (path (alist-get 'path item)) (destination (or (alist-get 'destination item) path)))
            (puthash (concat "openDiff-" key) key (opencode-ide-mcp-session-deferred session))
            (opencode-ide-mcp-handle-open-diff
             `((old_file_path . ,path) (new_file_path . ,destination)
               (new_file_contents . ,(or (alist-get 'after item) "")) (tab_name . ,key)) session)
            (when-let* ((info (gethash key (opencode-ide-mcp-session-active-diffs session)))
                        (control (alist-get 'control-buffer info)))
              (with-current-buffer control
                (add-hook 'kill-buffer-hook
                          (lambda ()
                            (run-at-time 0 nil
                                         (lambda ()
                                           (when (equal (alist-get 'status
                                                                  (plist-get (gethash key opencode-ide-v2--reviews) :result))
                                                        "pending")
                                             (opencode-ide-v2--cancel-review key))))) nil t))))
        ((error quit)
         (opencode-ide-v2--finish-review key "rejected" nil (error-message-string err)))))))

(defun opencode-ide-v2--finish-review (key status content &optional reason)
  "Finish review KEY with STATUS, CONTENT and optional REASON."
  (when-let* ((review (gethash key opencode-ide-v2--reviews)))
    (setf (plist-get review :result) `((status . ,status) (content . ,content) (reason . ,reason)))
    (puthash key review opencode-ide-v2--reviews)
    (let ((session (plist-get review :session)))
      (remhash (concat "openDiff-" key) (opencode-ide-mcp-session-deferred session))
      (let ((kill-buffer-query-functions nil)) (opencode-ide-mcp--cleanup-diff key session)))
    (when (equal key opencode-ide-v2--active-review) (setq opencode-ide-v2--active-review nil))
    (setq opencode-ide-v2--pending-reviews (delete key opencode-ide-v2--pending-reviews))
    (run-at-time 0 nil #'opencode-ide-v2--next-review)))

(defun opencode-ide-v2--cancel-review (key)
  "Cancel review KEY without applying changes."
  (opencode-ide-v2--finish-review key "rejected" nil "Review cancelled"))

(defun opencode-ide-mcp-complete-deferred (_session _tool result &optional key)
  "Complete the upstream Ediff RESULT for review KEY."
  (opencode-ide-v2--finish-review key
                                (if (equal (alist-get 'text (car result)) "FILE_SAVED") "accepted" "rejected")
                                (alist-get 'text (cadr result))))

(defun opencode-ide-mcp--handle-ediff-quit (key session)
  "Capture SESSION's reviewed Buffer B for KEY before Ediff teardown."
  (when-let* ((info (gethash key (opencode-ide-mcp-session-active-diffs session))))
    (let* ((accepted (and (buffer-live-p (alist-get 'buffer-B info))
                          (condition-case nil (y-or-n-p "Accept the changes? ") (quit nil))))
           (content (when accepted
                      (with-current-buffer (alist-get 'buffer-B info)
                        (buffer-substring-no-properties (point-min) (point-max))))))
      (run-at-time 0 nil #'opencode-ide-v2--finish-review key
                   (if accepted "accepted" "rejected") content))))

(defun opencode-ide-mcp--send-notification (method params session)
  "Adapt upstream editor METHOD and PARAMS for SESSION."
  (pcase method
    ("selection_changed" (setf (opencode-ide-mcp-session-context session) params))
    ("at_mentioned"
     (when-let* ((buffer (opencode-ide-mcp-session-buffer session)))
       (let ((text (format "@%s#L%d-%d " (alist-get 'filePath params)
                           (1+ (alist-get 'lineStart params)) (1+ (alist-get 'lineEnd params)))))
         (with-current-buffer buffer (opencode-ide--terminal-send-string text)))))))

(defun opencode-ide-mcp-send-at-mentioned (session)
  "Insert a file and line reference from the current buffer into SESSION."
  (let* ((path (or (buffer-file-name) ""))
         (start (if (use-region-p) (region-beginning) (line-beginning-position)))
         (end (if (use-region-p) (region-end) (line-end-position))))
    (unless (buffer-file-name) (user-error "Select text in a file buffer first"))
    (opencode-ide-mcp--send-notification
     "at_mentioned" `((filePath . ,path)
                      (lineStart . ,(1- (line-number-at-pos start)))
                      (lineEnd . ,(1- (line-number-at-pos end)))) session)))

(defun opencode-ide-v2--request (session method path &optional body)
  "Call SESSION's v2 API using METHOD PATH and optional BODY."
  (let* ((url-request-method method)
         (url-request-extra-headers
          `(("Content-Type" . "application/json")
            ("Authorization" . ,(concat "Basic " (base64-encode-string
                                                 (concat "opencode:" (opencode-ide-mcp-session-token session)) t)))))
         (url-request-data (when body (encode-coding-string (opencode-ide-v2--json body) 'utf-8)))
         (url-show-status nil) (url-proxy-services nil)
         (buffer (url-retrieve-synchronously (concat (opencode-ide-mcp-session-v2-url session) path) t t 2)))
    (unless buffer (error "OpenCode server unavailable"))
    (unwind-protect
        (with-current-buffer buffer
          (unless (and (boundp 'url-http-response-status) (< url-http-response-status 300))
            (error "OpenCode API %s: %s" path (buffer-substring-no-properties (point-min) (point-max))))
          (goto-char (point-min)) (re-search-forward "\r?\n\r?\n")
          (unless (eobp) (json-parse-buffer :object-type 'alist :array-type 'list :false-object :json-false)))
      (kill-buffer buffer))))

(defun opencode-ide-mcp-create-session (project-dir session-id &optional instance-name)
  "Create an editor session for PROJECT-DIR, SESSION-ID and INSTANCE-NAME."
  (unless (opencode-ide-mcp-server--server-alive-p) (opencode-ide-mcp-server--start-server))
  (let ((session (make-opencode-ide-mcp-session
                  :session-id session-id :project-dir (file-name-as-directory (expand-file-name project-dir))
                  :instance-name instance-name :last-used (float-time)
                  :token (opencode-ide-v2--token)
                  :port opencode-ide-mcp-server--port :client t
                  :deferred (make-hash-table :test 'equal) :active-diffs (make-hash-table :test 'equal)
                  :original-tab (when (fboundp 'tab-bar--current-tab) (tab-bar--current-tab)))))
    (puthash session-id session opencode-ide-mcp--sessions)
    (dolist (buffer (buffer-list))
      (with-current-buffer buffer (setq opencode-ide-mcp--buffer-cache-valid nil)))
    (add-hook 'post-command-hook #'opencode-ide-mcp--track-selection)
    (add-hook 'post-command-hook #'opencode-ide-mcp--track-active-buffer)
    (opencode-ide-mcp--track-active-buffer)
    (opencode-ide-mcp--track-selection)
    session))

(defun opencode-ide-mcp--stop-session (session)
  "Stop SESSION's owned v2 server and reviews, preserving conversation data."
  (let ((id (opencode-ide-mcp-session-session-id session))
        (project (opencode-ide-mcp-session-project-dir session)) keys)
    (maphash (lambda (key review) (when (eq (plist-get review :session) session) (push key keys))) opencode-ide-v2--reviews)
    (dolist (key keys) (opencode-ide-v2--cancel-review key) (remhash key opencode-ide-v2--reviews))
    (when-let* ((process (opencode-ide-mcp-session-v2-process session)))
      (set-process-sentinel process #'ignore)
      (when (process-live-p process)
        (ignore-errors (signal-process process 'SIGTERM))
        (let ((deadline (+ (float-time) 1)))
          (while (and (process-live-p process) (< (float-time) deadline))
            (accept-process-output process 0.05)))
        (when (process-live-p process) (delete-process process)))
      (when (buffer-live-p (process-buffer process)) (kill-buffer (process-buffer process))))
    (when-let* ((dir (opencode-ide-mcp-session-runtime-dir session))) (delete-directory dir t))
    (setf (opencode-ide-mcp-session-client session) nil)
    (remhash id opencode-ide-mcp--sessions)
    (dolist (buffer (buffer-list))
      (with-current-buffer buffer (setq opencode-ide-mcp--buffer-cache-valid nil)))
    (unless (opencode-ide-mcp--sessions-for-project project)
      (when-let* ((timer (gethash project opencode-ide-mcp--selection-timers))) (cancel-timer timer))
      (remhash project opencode-ide-mcp--selection-timers))
    (when (= 0 (hash-table-count opencode-ide-mcp--sessions))
      (remove-hook 'post-command-hook #'opencode-ide-mcp--track-selection)
      (remove-hook 'post-command-hook #'opencode-ide-mcp--track-active-buffer))
    (opencode-ide-mcp-server-session-ended id)))

(defun opencode-ide-v2--plugin-config (session)
  "Return process-local plugin configuration for SESSION."
  `((plugins . [((package . ,(expand-file-name "plugin" opencode-ide-v2--directory))
                 (options . ((bridge . ,(format "http://127.0.0.1:%d/ide/%s"
                                               (opencode-ide-mcp-session-port session)
                                               (opencode-ide-mcp-session-session-id session)))
                             (token . ,(opencode-ide-mcp-session-token session))
                             (mcp . ,(format "http://127.0.0.1:%d/mcp/%s"
                                            (opencode-ide-mcp-session-port session)
                                            (opencode-ide-mcp-session-session-id session))))))])))

(defun opencode-ide-v2--terminal-environment (id)
  "Return CLI plugin environment variables for editor session ID."
  (let* ((session (gethash id opencode-ide-mcp--sessions))
         (overlay (opencode-ide-v2--plugin-config session))
         (existing (when-let* ((raw (getenv "OPENCODE_CLI_CONFIG_CONTENT")))
                     (json-parse-string raw :object-type 'alist :array-type 'list)))
         (plugins (append (alist-get 'plugins existing) (append (alist-get 'plugins overlay) nil))))
    ;; CLI arrays replace global arrays; include the global entries explicitly.
    (let ((file (expand-file-name "opencode/cli.json" (or (getenv "XDG_CONFIG_HOME") "~/.config/"))))
      (when (file-exists-p file)
        (with-temp-buffer
          (insert-file-contents file)
          (condition-case nil
              (setq plugins (append (alist-get 'plugins (json-parse-buffer :object-type 'alist :array-type 'list)) plugins))
            (error nil)))))
    (setf (alist-get 'plugins existing) (vconcat plugins))
    (list "TERM_PROGRAM=emacs"
          (concat "OPENCODE_PASSWORD=" (opencode-ide-mcp-session-token session))
          (concat "OPENCODE_CLI_CONFIG_CONTENT=" (opencode-ide-v2--json existing)))))

(defun opencode-ide-v2--start-server (session)
  "Start a private OpenCode server for SESSION and wait for readiness."
  (let* ((default-directory (opencode-ide-mcp-session-project-dir session))
         (log (generate-new-buffer " *opencode-ide-server*"))
         (config (if-let* ((raw (getenv "OPENCODE_CONFIG_CONTENT")))
                     (json-parse-string raw :object-type 'alist :array-type 'list)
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
                                   (message "OpenCode server exited; closing its IDE instance")
                                   (opencode-ide--cleanup-session session))))))

(defun opencode-ide--build-opencode-command (&optional continue resume id)
  "Build the CLI command for editor session ID, optionally CONTINUE or RESUME."
  (let ((session (gethash id opencode-ide-mcp--sessions)))
    (opencode-ide-v2--start-server session)
    (let* ((directory (opencode-ide-mcp-session-project-dir session))
           (previous (when (or continue resume)
                       (alist-get 'data (opencode-ide-v2--request
                                          session "GET" (concat "/api/session?order=desc&parentID=null&directory="
                                                                (url-hexify-string (directory-file-name directory)))))))
           (chosen (cond
                    (resume
                     (unless previous (user-error "No OpenCode conversations in this project"))
                     (let* ((choices (mapcar (lambda (item) (cons (format "%s [%s]" (alist-get 'title item) (alist-get 'id item)) item)) previous))
                            (name (completing-read "Resume OpenCode conversation: " choices nil t)))
                       (cdr (assoc name choices))))
                    (continue (car previous))))
           (native (or (alist-get 'id chosen)
                       (alist-get 'id (alist-get 'data (opencode-ide-v2--request
                                                       session "POST" "/api/session"
                                                       `((location . ((directory . ,(directory-file-name directory)))))))))))
      (setf (opencode-ide-mcp-session-v2-id session) native)
      (mapconcat #'shell-quote-argument
                 (append (list opencode-ide-cli-path "--server" (opencode-ide-mcp-session-v2-url session)
                               "--session" native)
                         (when opencode-ide-cli-debug '("--log-level" "debug" "--print-logs"))
                         (split-string-and-unquote (or opencode-ide-cli-extra-flags ""))) " "))))

(defun opencode-ide--detect-cli ()
  "Detect an executable OpenCode CLI without starting the service."
  (setq opencode-ide--cli-available (and (executable-find opencode-ide-cli-path) t)))

(defun opencode-ide-insert-newline ()
  "Insert a literal newline through terminal bracketed paste."
  (interactive)
  (when-let* ((session (opencode-ide--resolve-session 'auto))
              (buffer (opencode-ide-mcp-session-buffer session)))
    (with-current-buffer buffer (opencode-ide--terminal-send-string "\n"))))

(defun opencode-ide--terminal-send-string (text)
  "Insert TEXT with bracketed paste, preserving multiline prompts."
  (pcase opencode-ide-terminal-backend
    ('vterm (vterm-send-string text t))
    ('eat (eat-term-send-string eat-terminal (concat "\e[200~" text "\e[201~")))
    ('ghostel (ghostel-send-string (concat "\e[200~" text "\e[201~")))
    (_ (error "Unknown terminal backend"))))

(add-hook 'kill-emacs-hook #'opencode-ide--cleanup-all-sessions)
(provide 'opencode-ide-v2)
;;; opencode-ide-v2.el ends here
