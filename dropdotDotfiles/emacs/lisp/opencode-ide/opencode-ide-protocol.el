;;; opencode-ide-protocol.el --- Async HTTP and SSE -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'cl-lib)
(require 'json)
(require 'url)
(require 'url-http)
(defvar url-http-response-status)
(require 'opencode-ide-core)
(defvar opencode-ide-protocol-event-function nil)
(defvar opencode-ide-protocol-state-function nil)
(defun opencode-ide-protocol-state (session state &optional reason)
  "Notify transport STATE and REASON without knowing a frontend."
  (setf (opencode-ide-mcp-session-connection session) state)
  (when opencode-ide-protocol-state-function (funcall opencode-ide-protocol-state-function session state reason)))

(defun opencode-ide-protocol-data (response)
  "Unwrap a v2 data envelope, preserving empty lists instead of the envelope."
  (if (assq 'data response) (alist-get 'data response) response))

(defun opencode-ide-protocol-release-buffer (buffer)
  "Dispose an owned HTTP BUFFER and its process without an interactive query."
  (when (buffer-live-p buffer)
    (when-let* ((process (get-buffer-process buffer)))
      (set-process-query-on-exit-flag process nil)
      (when (process-live-p process) (delete-process process)))
    (let ((kill-buffer-query-functions nil)) (kill-buffer buffer))))

(defun opencode-ide-protocol-auth (session)
  "Return SESSION's private server Authorization value."
  (concat "Basic " (base64-encode-string
                    (concat "opencode:" (opencode-ide-mcp-session-token session)) t)))

(defvar opencode-ide-protocol-structured-errors nil
  "Dynamically enable structured errors for the new typed client.")

(defun opencode-ide-protocol-error (category message method &optional status code)
  "Describe a request failure with CATEGORY, MESSAGE, METHOD, STATUS and CODE."
  (make-opencode-ide-error :category category :message message :status status :code code
                          :retryable (and (memq category '(network timeout)) t)
                          :may-have-committed (and (not (equal method "GET"))
                                                   (or (memq category '(network timeout cancelled obsolete decode))
                                                       (and status (>= status 500))))))

(defun opencode-ide-protocol-cancel-request (request &optional obsolete)
  "Cancel only REQUEST; OBSOLETE invalidates its owning backend generation."
  (unless (opencode-ide-request-done request)
    (unwind-protect
        (funcall (opencode-ide-request-finish request) nil
                 (opencode-ide-protocol-error (if obsolete 'obsolete 'cancelled)
                                             "OpenCode request cancelled" (opencode-ide-request-method request)))
      (opencode-ide-protocol-release-buffer (opencode-ide-request-buffer request)))))

(defun opencode-ide-protocol-request (session method path body callback &optional timeout)
  "Asynchronously call METHOD PATH with BODY for SESSION.
Return an owned handle.  CALLBACK receives VALUE and ERROR once.  Legacy
callbacks suppress obsolete results and receive strings; typed clients receive
structured errors, including cancellation and invalidation."
  (let* ((generation (opencode-ide-mcp-session-generation session))
         (structured opencode-ide-protocol-structured-errors)
         (url-request-method method)
         (url-request-extra-headers (list '("Content-Type" . "application/json")
                                         (cons "Authorization" (opencode-ide-protocol-auth session))))
         (url-request-data (when body (encode-coding-string (json-encode body) 'utf-8)))
         (url-show-status nil) (url-proxy-services nil) (url-http-attempt-keepalives nil)
         (ticket (make-opencode-ide-request :method method :path path :generation generation
                                            :callback callback :structured structured)))
    (cl-labels ((finish (value failure)
                 (unless (opencode-ide-request-done ticket)
                   (setf (opencode-ide-request-done ticket) t (opencode-ide-request-error ticket) failure)
                   (when (timerp (opencode-ide-request-timer ticket)) (cancel-timer (opencode-ide-request-timer ticket)))
                   (setf (opencode-ide-mcp-session-requests session) (delq ticket (opencode-ide-mcp-session-requests session)))
                   (let ((current (equal generation (opencode-ide-mcp-session-generation session))))
                     (when (or current structured)
                       (funcall callback value
                                (if structured
                                    (if current failure (opencode-ide-protocol-error 'obsolete "Obsolete backend response" method))
                                  (when failure (opencode-ide-error-text failure)))))))))
      (setf (opencode-ide-request-finish ticket) #'finish)
      (condition-case err
          (let ((buffer
                 (url-retrieve
                  (concat (opencode-ide-mcp-session-v2-url session) path)
                  (lambda (status)
                    (let ((response-buffer (current-buffer)) value failure)
                      (unwind-protect
                          (progn
                            (condition-case parse-error
                                (progn
                                  (goto-char (point-min))
                                  (unless (re-search-forward "\r?\n\r?\n" nil t) (error "Incomplete HTTP response"))
                                  (let ((http (and (boundp 'url-http-response-status) url-http-response-status)))
                                    (cond
                                     ((not (numberp http))
                                      (setq failure (opencode-ide-protocol-error 'network (format "%s" (plist-get status :error)) method)))
                                     ((not (<= 200 http 299))
                                      (let* ((text (buffer-substring-no-properties (point) (min (+ (point) 1500) (point-max))))
                                             (decoded (ignore-errors (json-parse-string text :object-type 'alist))))
                                        (setq failure (opencode-ide-protocol-error
                                                       (if (memq http '(401 403)) 'authentication 'http)
                                                       (format "OpenCode returned HTTP %s: %s" http text) method http
                                                       (alist-get '_tag decoded)))))
                                     ((not (eobp)) (setq value (json-parse-buffer :object-type 'alist :array-type 'list
                                                                                :null-object nil :false-object :json-false))))))
                              (error (setq failure (opencode-ide-protocol-error 'decode (error-message-string parse-error) method))))
                            ;; Callback errors are not converted into HTTP/decode failures.
                            (finish value failure))
                        (opencode-ide-protocol-release-buffer response-buffer)))) nil t t)))
            (setf (opencode-ide-request-buffer ticket) buffer (opencode-ide-request-sent ticket) t)
            (unless (opencode-ide-request-done ticket)
              (push ticket (opencode-ide-mcp-session-requests session))
              (setf (opencode-ide-request-timer ticket)
                    (run-at-time (or timeout 30) nil
                                 (lambda () (finish nil (opencode-ide-protocol-error 'timeout "OpenCode request timed out" method))
                                   (opencode-ide-protocol-release-buffer buffer))))))
        (error (if (opencode-ide-request-done ticket) (signal (car err) (cdr err))
                 (finish nil (opencode-ide-protocol-error 'network (error-message-string err) method)))))
      ticket)))

(defun opencode-ide-protocol-sse-feed (process bytes)
  "Decode complete SSE frames from BYTES on PROCESS."
  (let ((pending (concat (or (process-get process 'sse) "") bytes)))
    (while (string-match "\r?\n\r?\n" pending)
      (let* ((end (match-end 0)) (frame (substring pending 0 (match-beginning 0))) data)
        (setq pending (substring pending end))
        (dolist (line (split-string frame "\r?\n"))
          (when (string-prefix-p "data:" line)
            (push (replace-regexp-in-string "\\` ?" "" (substring line 5)) data)))
        (when data
          (funcall (process-get process 'on-event)
                   (json-parse-string (decode-coding-string (mapconcat #'identity (nreverse data) "\n") 'utf-8)
                                      :object-type 'alist :array-type 'list :null-object nil :false-object :json-false)))))
    (when (> (length pending) (* 32 1024 1024)) (error "OpenCode SSE frame exceeded 32 MiB"))
    (process-put process 'sse pending)))

(defun opencode-ide-protocol-http-feed (process bytes)
  "Decode HTTP headers and transfer framing before SSE decoding."
  (process-put process 'activity (float-time))
  (let ((wire (concat (or (process-get process 'wire) "") bytes)))
    (when (> (length wire) (* 32 1024 1024)) (error "OpenCode HTTP frame exceeded 32 MiB"))
    (unless (process-get process 'headers)
      (when (string-match "\r\n\r\n" wire)
        (let* ((end (match-end 0)) (header (substring wire 0 (- end 4)))
               (case-fold-search t))
          (unless (string-match "\\`HTTP/[0-9.]+ 200\\b" header)
            (process-put process 'fatal (string-match-p "HTTP/[0-9.]+ \\(401\\|403\\)" header))
            (error "OpenCode event stream: %s" (car (split-string header "\r\n"))))
          (unless (string-match-p "content-type: *text/event-stream" header)
            (error "OpenCode event stream has an unexpected content type"))
          (process-put process 'headers t)
          (process-put process 'chunked (string-match-p "transfer-encoding: *chunked" header))
          (setq wire (substring wire end)))))
    (when (process-get process 'headers)
      (if (not (process-get process 'chunked))
          (progn (opencode-ide-protocol-sse-feed process wire) (setq wire ""))
        (let ((more t))
          (while more
            (unless (process-get process 'chunk-size)
              (if (string-match "\r\n" wire)
                  (let ((size (substring wire 0 (match-beginning 0))) (end (match-end 0)))
                    (unless (string-match-p "\\`[0-9a-fA-F]+\\(?:;.*\\)?\\'" size)
                      (error "Invalid HTTP chunk size"))
                    (process-put process 'chunk-size (string-to-number size 16))
                    (setq wire (substring wire end)))
                (setq more nil)))
            (when more
              (let ((size (process-get process 'chunk-size)))
                (cond
                 ((zerop size) (process-put process 'failure "OpenCode event stream ended")
                  (delete-process process) (setq more nil wire ""))
                 ((< (length wire) (+ size 2)) (setq more nil))
                 (t
                  (unless (equal (substring wire size (+ size 2)) "\r\n") (error "Invalid HTTP chunk boundary"))
                  (opencode-ide-protocol-sse-feed process (substring wire 0 size))
                  (setq wire (substring wire (+ size 2)))
                  (process-put process 'chunk-size nil)))))))))
    (process-put process 'wire wire)))

(defun opencode-ide-protocol-disconnect (session)
  "Release SESSION's SSE resources, preserving independent REST requests."
  (setf (opencode-ide-mcp-session-stream-generation session) (1+ (or (opencode-ide-mcp-session-stream-generation session) 0)))
  (when-let* ((stream (opencode-ide-mcp-session-stream session)))
    (set-process-sentinel stream #'ignore)
    (when (process-live-p stream) (delete-process stream)))
  (dolist (timer (list (opencode-ide-mcp-session-reconnect-timer session)
                       (opencode-ide-mcp-session-watchdog session)))
    (when (timerp timer) (cancel-timer timer)))
  (setf (opencode-ide-mcp-session-stream session) nil
        (opencode-ide-mcp-session-reconnect-timer session) nil
        (opencode-ide-mcp-session-watchdog session) nil))

(defun opencode-ide-protocol-stop (session)
  "Invalidate backend callbacks and release SESSION's transport resources."
  (setf (opencode-ide-mcp-session-generation session) (1+ (or (opencode-ide-mcp-session-generation session) 0)))
  (opencode-ide-protocol-disconnect session)
  (dolist (request (copy-sequence (opencode-ide-mcp-session-requests session)))
    (opencode-ide-protocol-cancel-request request t))
  (run-hook-with-args 'opencode-ide-session-lifecycle-hook session 'transport-stopped))

(defun opencode-ide-protocol-connect (session &optional attempt)
  "Connect SESSION's volatile event feed, retrying from ATTEMPT."
  (opencode-ide-protocol-disconnect session)
  (let* ((attempt (or attempt 0))
         (generation (opencode-ide-mcp-session-stream-generation session))
         (parsed (url-generic-parse-url (opencode-ide-mcp-session-v2-url session)))
         (state (if (zerop attempt) 'connecting 'reconnecting)) process)
    (opencode-ide-protocol-state session state)
    (run-hook-with-args 'opencode-ide-session-event-hook 'connection session state)
    (cl-labels
        ((lost (reason fatal)
           (when (equal generation (opencode-ide-mcp-session-stream-generation session))
             (opencode-ide-protocol-state session (if fatal 'failed 'reconnecting) reason)
             (run-hook-with-args 'opencode-ide-session-event-hook 'connection session reason)
             (unless (or fatal (opencode-ide-mcp-session-cleanup-done session)
                         (not (process-live-p (opencode-ide-mcp-session-v2-process session))))
               (setf (opencode-ide-mcp-session-reconnect-timer session)
                     (run-at-time (min 15 (expt 2 (min attempt 4))) nil
                                  #'opencode-ide-protocol-connect session (1+ attempt)))))))
      (condition-case err
          (progn
            (setq process
                  (make-network-process
                   :name "opencode-ide-events" :host (url-host parsed) :service (url-port parsed)
                   :family 'ipv4 :coding 'binary :noquery t
                   :filter (lambda (proc bytes)
                             (when (equal generation (opencode-ide-mcp-session-stream-generation session))
                               (condition-case err (opencode-ide-protocol-http-feed proc bytes)
                                 (error (process-put proc 'failure (error-message-string err)) (delete-process proc)))))
                   :sentinel (lambda (proc reason)
                               (unless (process-live-p proc) (lost (or (process-get proc 'failure) reason) (process-get proc 'fatal))))))
            (process-put process 'on-event
                         (lambda (event)
                           (when (equal (alist-get 'type event) "server.connected")
                             (setf (opencode-ide-mcp-session-connection session) 'connected))
                           (when opencode-ide-protocol-event-function
                             (funcall opencode-ide-protocol-event-function session event))))
            (setf (opencode-ide-mcp-session-stream session) process)
            (process-put process 'activity (float-time))
            (setf (opencode-ide-mcp-session-watchdog session)
                  (run-at-time 5 5 (lambda ()
                                    (when (and (process-live-p process)
                                               (> (- (float-time) (process-get process 'activity)) 45))
                                      (process-put process 'failure "OpenCode stream stalled")
                                      (delete-process process)))))
            (process-send-string process
                                 (format "GET /api/event HTTP/1.1\r\nHost: %s:%d\r\nAuthorization: %s\r\nAccept: text/event-stream\r\nConnection: keep-alive\r\n\r\n"
                                         (url-host parsed) (url-port parsed) (opencode-ide-protocol-auth session))))
        (error (lost (error-message-string err) nil))))))

(provide 'opencode-ide-protocol)
;;; opencode-ide-protocol.el ends here
