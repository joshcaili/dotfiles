;;; opencode-ide-timing-tests.el --- Bridge diagnostic tests -*- lexical-binding: t; -*-
(require 'ert)
(require 'cl-lib)
(require 'opencode-ide-v2)
(defvar opencode-ide-use-ide-diff nil)
(defvar opencode-ide-system-prompt nil)

(ert-deftest opencode-ide-timing-heartbeat-identifies-stall-interval ()
  (let ((opencode-ide-timing--heartbeat-at 100)
        (opencode-ide-timing--last-lag nil) records)
    (cl-letf (((symbol-function 'float-time) (lambda (&rest _) 107))
              ((symbol-function 'opencode-ide-timing-log)
               (lambda (event &rest fields) (push (cons event fields) records))))
      (opencode-ide-timing-heartbeat)
      (should (equal opencode-ide-timing--last-lag '(100 . 107)))
      (should (equal (caar records) "emacs.loop-lag"))
      (should (= (alist-get 'lag_ms (cdar records)) 6000))
      (should (= opencode-ide-timing--heartbeat-at 107)))))

(ert-deftest opencode-ide-timing-log-is-bounded-and-does-not-disturb-caller ()
  (let ((opencode-ide-timing-buffer " *timing test*"))
    (unwind-protect
        (with-temp-buffer
          (insert "draft") (goto-char 3)
          (string-match "ra" "draft")
          (let ((before (match-data)))
            (dotimes (_ 400) (opencode-ide-timing-log "test" `(size . ,(make-string 1000 ?x))))
            (should (equal before (match-data)))
            (should (= (point) 3)) (should (equal (buffer-string) "draft")))
          (with-current-buffer opencode-ide-timing-buffer
            (should (<= (buffer-size) (* 256 1024)))))
      (when (get-buffer opencode-ide-timing-buffer) (kill-buffer opencode-ide-timing-buffer)))))

(ert-deftest opencode-ide-timing-context-request-correlation ()
  ;; Feed fragmented wire bytes through the real parser and context handler;
  ;; stub only socket I/O so this also runs where loopback binds are denied.
  (let* ((opencode-ide-timing-buffer " *timing HTTP test*")
         (opencode-ide-mcp--sessions (make-hash-table :test 'equal))
         (opencode-ide-use-ide-diff t) (opencode-ide-system-prompt "PRIVATE")
         (s (make-opencode-ide-mcp-session :session-id "timing" :token "SECRET"))
         (properties (make-hash-table)) response)
    (puthash "timing" s opencode-ide-mcp--sessions)
    (puthash 'timing-accepted (float-time) properties)
    (unwind-protect
        (cl-letf (((symbol-function 'process-get) (lambda (_ key) (gethash key properties)))
                  ((symbol-function 'process-put) (lambda (_ key value) (puthash key value properties)))
                  ((symbol-function 'process-name) (lambda (_) "fixture-connection"))
                  ((symbol-function 'process-live-p) (lambda (_) t))
                  ((symbol-function 'process-send-string) (lambda (_ bytes) (push bytes response)))
                  ((symbol-function 'process-send-eof) #'ignore))
          (opencode-ide-v2--http-filter 'fixture "GET /ide/timing/state HTTP/1.1\r\nHost: localhost\r\n")
          (should-not (gethash 'dispatched properties))
          (opencode-ide-v2--http-filter 'fixture
            (concat "Authorization: Bearer SECRET\r\nX-Opencode-Ide-Request-Id: request-one\r\n"
                    "X-Opencode-Ide-Hook-Id: hook-one\r\n\r\n"))
          (should (string-match-p "HTTP/1.1 200" (apply #'concat (reverse response))))
          (with-current-buffer opencode-ide-timing-buffer
            (let* ((lines (split-string (buffer-string) "\n" t))
                   (records (mapcar (lambda (line) (json-parse-string line :object-type 'alist)) lines))
                   (correlated (cl-remove-if-not
                                (lambda (r) (equal (alist-get 'request_id r) "request-one")) records)))
              (dolist (event '("emacs.request" "emacs.context.start" "emacs.encode.start"
                               "emacs.send.start" "emacs.send.end" "emacs.context.end"))
                (should (cl-find event correlated :key (lambda (r) (alist-get 'event r)) :test #'equal)))
              (should (cl-every (lambda (r) (equal (alist-get 'hook_id r) "hook-one")) correlated))
              (should-not (string-match-p "SECRET\\|PRIVATE" (buffer-string))))))
      (when (get-buffer opencode-ide-timing-buffer) (kill-buffer opencode-ide-timing-buffer)))))

(ert-deftest opencode-ide-timing-server-owns-heartbeat-cleanup ()
  (let ((properties (make-hash-table)) callback cancelled
        (opencode-ide-v2--connections nil))
    (cl-letf (((symbol-function 'make-network-process) (lambda (&rest _) 'server))
              ((symbol-function 'process-get) (lambda (_ key) (gethash key properties)))
              ((symbol-function 'process-put) (lambda (_ key value) (puthash key value properties)))
              ((symbol-function 'process-contact) (lambda (&rest _) 12345))
              ((symbol-function 'processp) (lambda (_) t))
              ((symbol-function 'process-live-p) (lambda (_) nil))
              ((symbol-function 'set-process-sentinel) (lambda (_ fn) (setq callback fn)))
              ((symbol-function 'run-with-timer) (lambda (&rest _) 'heartbeat))
              ((symbol-function 'cancel-timer) (lambda (timer) (push timer cancelled)))
              ((symbol-function 'opencode-ide-timing-log) #'ignore))
      (should (equal (opencode-ide-mcp-http-server-start) '(server . 12345)))
      (should (eq (gethash 'timing-heartbeat properties) 'heartbeat))
      (funcall callback 'server "closed")
      (should (memq 'heartbeat cancelled))
      (setq cancelled nil)
      (opencode-ide-mcp-http-server-stop 'server)
      (should (equal cancelled '(heartbeat)))
      (should-not (gethash 'timing-heartbeat properties)))))

(provide 'opencode-ide-timing-tests)
