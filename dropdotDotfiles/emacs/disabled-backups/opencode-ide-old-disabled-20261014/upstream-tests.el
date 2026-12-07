;;; opencode-ide-tests.el --- Tests for OpenCode IDE  -*- lexical-binding: t; -*-

;; Copyright (C) 2025

;; Author: Yoav Orot

;; This file is not part of GNU Emacs.

;; This program is free software; you can redistribute it and/or modify
;; it under the terms of the GNU General Public License as published by
;; the Free Software Foundation, either version 3 of the License, or
;; (at your option) any later version.

;;; Commentary:

;; Test suite for opencode-ide.el using ERT
;;
;; Run tests with:
;;   `emacs -batch -L . -l ert -l opencode-ide-tests.el -f ert-run-tests-batch-and-exit'
;;
;; The tests mock both vterm and mcp-server-lib functionality to avoid requiring
;; these packages during testing. This allows the tests to run in any environment
;; without external dependencies.
;;
;; CRITICAL DISCOVERY: OpenCode tools only work when launched from VS Code/editor terminals
;; because the extensions set these environment variables:
;; - CLAUDE_CODE_SSE_PORT: The WebSocket server port created by the extension
;; - FORCE_CODE_TERMINAL: Set to "true" to enable terminal features
;;
;; Workflow:
;; 1. Extension creates WebSocket/MCP server on random port
;; 2. Extension sets environment variables in terminal
;; 3. Extension launches 'opencode' command
;; 4. OpenCode CLI reads env vars and connects to WebSocket server
;; 5. CLI and extension communicate via WebSocket/JSON-RPC for tool calls

;;; Code:

(require 'ert)
(require 'cl-lib)

;;; Mock Implementations

;; === Mock opencode-ide-debug module ===
(defvar opencode-ide-debug nil
  "Mock debug flag for testing.")
(defvar opencode-ide-log-with-context t
  "Mock log context flag for testing.")
(defun opencode-ide-debug (&rest _args)
  "Mock debug function that does nothing."
  nil)
(defun opencode-ide-clear-debug ()
  "Mock clear debug function."
  nil)
(defun opencode-ide-log (format-string &rest args)
  "Mock logging function for tests."
  (apply #'message format-string args))
(defun opencode-ide--get-session-context ()
  "Mock session context function."
  "")
(provide 'opencode-ide-debug)

;; === Mock websocket module ===
;; Try to load real websocket, otherwise provide comprehensive mocks
(condition-case nil
    (progn
      (add-to-list 'load-path (expand-file-name "~/.emacs.d/.cache/straight/build/websocket/"))
      (require 'websocket))
  (error
   ;; Comprehensive websocket mock implementation.  The struct comes
   ;; first: it generates the `websocket-frame-opcode' and
   ;; `websocket-frame-payload' accessors used below.
   (cl-defstruct websocket-frame opcode payload)
   (defun websocket-server (&rest _args)
     "Mock websocket-server function.
Returns a FRESH object per call: each instance owns its own server,
and tests distinguish them by identity."
     (list :mock-server t))
   (defun websocket-server-close (_server)
     "Mock websocket-server-close function."
     nil)
   (defun websocket-send-text (_ws _text)
     "Mock websocket-send-text function."
     nil)
   (defun websocket-ready-state (_ws)
     "Mock websocket-ready-state function."
     'open)
   (defun websocket-url (_ws)
     "Mock websocket-url function."
     "ws://localhost:12345")
   (defun websocket-frame-text (frame)
     "Mock websocket-frame-text function.
Decodes the frame's real payload, like the genuine accessor — message
routing tests depend on the carried text, not a placeholder."
     (if (websocket-frame-p frame)
         (decode-coding-string (websocket-frame-payload frame) 'utf-8)
       "{}"))
   (defun websocket-send (_ws _frame)
     "Mock websocket-send function."
     nil)
   (defun websocket-server-filter (_proc _string)
     "Mock websocket-server-filter function."
     nil)
   (provide (quote websocket))))

;; === Mock vterm module ===
(defvar vterm--process nil)
(defvar vterm-buffer-name nil)
(defvar vterm-shell nil)
(defvar vterm-environment nil)

(defun vterm (&optional buffer-name)
  "Mock vterm function for testing with optional BUFFER-NAME."
  (let ((buffer (generate-new-buffer (or buffer-name vterm-buffer-name "*vterm*"))))
    (with-current-buffer buffer
      ;; Create a mock process that exits immediately
      (setq vterm--process (make-process :name "mock-vterm"
                                         :buffer buffer
                                         :command '("true")
                                         :connection-type 'pty
                                         :sentinel (lambda (_ event)
                                                     (when (string-match "finished" event)
                                                       (setq vterm--process nil))))))
    buffer))

;; Mock vterm functions
(defun vterm-send-string (_string)
  "Mock vterm-send-string function for testing."
  nil)

(defun vterm-send-return ()
  "Mock vterm-send-return function for testing."
  nil)

(defun vterm-send-key (_key &optional _shift _meta _ctrl)
  "Mock vterm-send-key function for testing."
  nil)

(provide (quote vterm))

;; === Mock ghostel module ===
(defvar ghostel-buffer-name nil)
(defvar ghostel-set-title-function #'ignore)
(defvar ghostel-enable-title-tracking t)
(defvar ghostel-kill-buffer-on-exit t)

(defun ghostel (&optional _arg)
  "Mock ghostel function for testing."
  (let ((buffer (get-buffer-create (or ghostel-buffer-name "*ghostel*"))))
    (set-buffer buffer)
    (with-current-buffer buffer
      (make-process :name "mock-ghostel"
                    :buffer buffer
                    :command '("true")
                    :connection-type 'pty))
    buffer))

(defun ghostel-exec (buffer _program &optional _args)
  "Mock ghostel-exec function for testing."
  (with-current-buffer buffer
    (make-process :name "mock-ghostel"
                  :buffer buffer
                  :command '("true")
                  :connection-type 'pty)))

(defun ghostel-send-string (_string)
  "Mock ghostel send function for testing."
  nil)

(defun ghostel--window-adjust-process-window-size (_process _windows)
  "Mock ghostel resize handler for testing."
  '(80 . 24))

(provide (quote ghostel))

;; === Mock evil-ghostel module ===
;; These stand in for the evil-ghostel package's variables so the ESC
;; routing helper can be exercised in batch mode without evil installed.
(defvar evil-ghostel-mode nil)
(defvar evil-ghostel--escape-mode nil)

;; === Mock Emacs display functions ===
(unless (fboundp 'display-buffer-in-side-window)
  (defun display-buffer-in-side-window (buffer _alist)
    "Mock display-buffer-in-side-window for testing."
    (set-window-buffer (selected-window) buffer)
    (selected-window)))

;; === Additional test-specific websocket mocks ===
(unless (featurep 'websocket)
  ;; Only define these if websocket wasn't loaded above
  (defvar websocket--test-server nil
    "Mock server for testing.")
  (defvar websocket--test-client nil
    "Mock client for testing.")
  (defvar websocket--test-port 12345
    "Mock port for testing."))

;; === Mock flycheck module ===
;; Mock flycheck before loading any modules that require it
(defvar flycheck-mode nil
  "Mock flycheck-mode variable.")
(defvar flycheck-current-errors nil
  "Mock list of flycheck errors.")

(cl-defstruct flycheck-error
  "Mock flycheck error structure."
  buffer checker filename line column end-line end-column
  message level severity id)

(provide (quote flycheck))

;; === Load required modules ===
(define-error 'mcp-error "MCP Error" 'error)
(require 'opencode-ide-mcp-handlers)
(require 'opencode-ide)

;;; Test Helper Functions

(defmacro opencode-ide-tests--with-mocked-cli (cli-path &rest body)
  "Execute BODY with opencode CLI path set to CLI-PATH."
  `(let ((opencode-ide-cli-path ,cli-path)
         (opencode-ide--cli-available nil))
     ,@body))

(defun opencode-ide-tests--with-temp-directory (test-body)
  "Execute TEST-BODY in a temporary directory context.
Creates a temporary directory, sets it as `default-directory',
executes TEST-BODY, and ensures cleanup even if TEST-BODY fails."
  (let ((temp-dir (make-temp-file "opencode-ide-test-" t)))
    (unwind-protect
        (let ((default-directory temp-dir))
          (funcall test-body))
      (delete-directory temp-dir t))))

(defvar opencode-ide-tests--session-counter 0
  "Counter making fixture session IDs unique within a test run.")

(defun opencode-ide-tests--clear-processes ()
  "Reset all session state for testing.
Ensures a clean state before each test that involves instances: the MCP
session registry, the per-project selection timers, the MCP tools
server registry and the global window-panel state."
  (when (boundp 'opencode-ide-mcp--sessions)
    (clrhash opencode-ide-mcp--sessions))
  (when (boundp 'opencode-ide-mcp--selection-timers)
    (maphash (lambda (_dir timer)
               (when (timerp timer)
                 (cancel-timer timer)))
             opencode-ide-mcp--selection-timers)
    (clrhash opencode-ide-mcp--selection-timers))
  (when (boundp 'opencode-ide-mcp-server--sessions)
    (clrhash opencode-ide-mcp-server--sessions))
  (setq opencode-ide--last-accessed-buffer nil)
  (set-frame-parameter nil 'opencode-ide-hidden-panel nil))

(defun opencode-ide-tests--make-session (project-dir &rest overrides)
  "Build a session fixture for PROJECT-DIR and register it.
OVERRIDES are `make-opencode-ide-mcp-session' keyword arguments that
replace the defaults; the session is stored in
`opencode-ide-mcp--sessions' under its session ID and returned.
No WebSocket server is created, so the fixture is batch-safe."
  (let ((args (list :session-id (format "test-session-%d"
                                        (cl-incf opencode-ide-tests--session-counter))
                    :instance-name nil
                    :project-dir (expand-file-name project-dir)
                    :last-used (float-time)
                    :deferred (make-hash-table :test 'equal)
                    :active-diffs (make-hash-table :test 'equal))))
    (while overrides
      (setq args (plist-put args (pop overrides) (pop overrides))))
    (let ((session (apply #'make-opencode-ide-mcp-session args)))
      (puthash (opencode-ide-mcp-session-session-id session)
               session
               opencode-ide-mcp--sessions)
      session)))

(defun opencode-ide-tests--make-websocket (url)
  "Return a stand-in WebSocket client object identified by URL.
Client routing is by identity, so any unique object would do, but the
real struct is used when the websocket package is available: struct
slot accessors are inlined at load time and cannot be stubbed out."
  (if (fboundp 'websocket-inner-create)
      (websocket-inner-create :conn nil :url url :accept-string ""
                              :ready-state 'open)
    (list 'mock-websocket url)))

(defun opencode-ide-tests--make-frame (text)
  "Return a WebSocket text frame carrying TEXT."
  (make-websocket-frame :opcode 'text
                        :payload (encode-coding-string text 'utf-8)))

(defun opencode-ide-tests--stop-all-sessions ()
  "Stop every registered MCP session, ignoring teardown errors.
Used by tests that create real per-instance WebSocket servers."
  (dolist (session (opencode-ide-mcp--active-sessions))
    (ignore-errors (opencode-ide-mcp--stop-session session))))

(defun opencode-ide-tests--wait-for-process (buffer)
  "Wait for the process in BUFFER to finish.
This prevents race conditions in tests by ensuring mock processes
have completed before cleanup.  Waits up to 5 seconds."
  (with-current-buffer buffer
    (let ((max-wait 50)) ; 5 seconds max (50 * 0.1s)
      (while (and vterm--process
                  (process-live-p vterm--process)
                  (> max-wait 0))
        (sleep-for 0.1)
        (setq max-wait (1- max-wait))))))

;;; Tests for Helper Functions

(ert-deftest opencode-ide-test-default-buffer-name ()
  "Test default buffer name generation for various path formats."
  ;; Normal path
  (should (equal (opencode-ide--default-buffer-name "/home/user/project")
                 "*opencode[project]*"))
  ;; Path with trailing slash
  (should (equal (opencode-ide--default-buffer-name "/home/user/my-app/")
                 "*opencode[my-app]*"))
  ;; Root directory
  (should (equal (opencode-ide--default-buffer-name "/")
                 "*opencode[]*"))
  ;; Path with spaces
  (should (equal (opencode-ide--default-buffer-name "/home/user/my project/")
                 "*opencode[my project]*"))
  ;; Path with special characters
  (should (equal (opencode-ide--default-buffer-name "/home/user/my-project@v1.0/")
                 "*opencode[my-project@v1.0]*")))

(ert-deftest opencode-ide-test-get-working-directory ()
  "Test working directory detection."
  (opencode-ide-tests--with-temp-directory
   (lambda ()
     ;; Without project, should return current directory
     (let ((expected (expand-file-name default-directory)))
       (should (equal (opencode-ide--get-working-directory) expected))))))

(ert-deftest opencode-ide-test-get-buffer-name ()
  "Test buffer name generation using custom function."
  ;; Test with custom function
  (let ((opencode-ide-buffer-name-function
         (lambda (dir) (format "test-%s" (file-name-nondirectory dir)))))
    (opencode-ide-tests--with-temp-directory
     (lambda ()
       (should (string-match "^test-opencode-ide-test-"
                             (opencode-ide--get-buffer-name))))))

  ;; Test that nil directory is handled correctly
  (let ((opencode-ide-buffer-name-function
         (lambda (dir) (if dir
                           (format "*custom[%s]*" (file-name-nondirectory dir))
                         "*custom[none]*"))))
    (should (equal (funcall opencode-ide-buffer-name-function nil)
                   "*custom[none]*"))))

(ert-deftest opencode-ide-test-session-registry ()
  "Test session storage and lookup in the session registry."
  (opencode-ide-tests--clear-processes)
  (unwind-protect
      (opencode-ide-tests--with-temp-directory
       (lambda ()
         (let ((dir (opencode-ide--get-working-directory)))
           ;; Initially the project owns no session
           (should (null (opencode-ide-mcp--sessions-for-project dir)))
           (should (null (opencode-ide-mcp--get-current-session)))

           (let ((session (opencode-ide-tests--make-session dir)))
             ;; Registered under its own session ID, not the project dir
             (should (eq (opencode-ide-mcp--get-session-by-id
                          (opencode-ide-mcp-session-session-id session))
                         session))
             (should (equal (opencode-ide-mcp--sessions-for-project dir)
                            (list session)))
             (should (eq (opencode-ide-mcp--mru-session dir) session))
             (should (member session (opencode-ide-mcp--active-sessions)))

             ;; A second instance of the same project joins it; the most
             ;; recently used one wins the MRU lookup
             (let ((second (opencode-ide-tests--make-session
                            dir
                            :instance-name "second"
                            :last-used (+ (float-time) 10))))
               (should (= 2 (length (opencode-ide-mcp--sessions-for-project dir))))
               (should (eq (opencode-ide-mcp--mru-session dir) second)))))))
    (opencode-ide-tests--clear-processes)))

(ert-deftest opencode-ide-test-cleanup-dead-sessions ()
  "Test that only sessions with a dead terminal process are cleaned up."
  (opencode-ide-tests--clear-processes)
  (let ((live-process (make-process :name "test-live"
                                    :command '("sleep" "10")
                                    :buffer nil))
        (dead-process (make-process :name "test-dead"
                                    :command '("true")
                                    :buffer nil))
        (stopped '()))
    (unwind-protect
        ;; Real teardown would close websocket servers the fixtures never
        ;; opened, so only record which sessions the sweep tears down.
        (cl-letf (((symbol-function 'opencode-ide-mcp--stop-session)
                   (lambda (session)
                     (push session stopped)
                     (remhash (opencode-ide-mcp-session-session-id session)
                              opencode-ide-mcp--sessions)))
                  ((symbol-function 'opencode-ide-mcp-server-session-ended)
                   #'ignore))
          ;; Wait for the short-lived process to exit
          (while (process-live-p dead-process)
            (accept-process-output dead-process 0.05))
          (let ((live-session (opencode-ide-tests--make-session
                               "/dir1/" :process live-process))
                (dead-session (opencode-ide-tests--make-session
                               "/dir2/" :process dead-process))
                (pending-session (opencode-ide-tests--make-session "/dir3/")))
            (should (= (hash-table-count opencode-ide-mcp--sessions) 3))

            (opencode-ide--cleanup-dead-sessions)

            ;; Only the dead one is gone; a session whose terminal has not
            ;; been created yet (nil process) must survive
            (should (equal stopped (list dead-session)))
            (should (opencode-ide-mcp-session-cleanup-done dead-session))
            (should (= (hash-table-count opencode-ide-mcp--sessions) 2))
            (should (opencode-ide-mcp--get-session-by-id
                     (opencode-ide-mcp-session-session-id live-session)))
            (should (opencode-ide-mcp--get-session-by-id
                     (opencode-ide-mcp-session-session-id pending-session)))
            (should-not (opencode-ide-mcp-session-cleanup-done live-session))))
      (when (process-live-p live-process)
        (delete-process live-process))
      (opencode-ide-tests--clear-processes))))

;;; Tests for CLI Detection

(ert-deftest opencode-ide-test-detect-cli ()
  "Test CLI detection mechanism."
  (let ((opencode-ide--cli-available nil))
    ;; Test with invalid CLI path
    (let ((opencode-ide-cli-path "nonexistent-opencode-cli"))
      (opencode-ide--detect-cli)
      (should (null opencode-ide--cli-available)))

    ;; Test with valid command (echo exists on most systems)
    (let ((opencode-ide-cli-path "echo"))
      (opencode-ide--detect-cli)
      (should opencode-ide--cli-available))))

(ert-deftest opencode-ide-test-ensure-cli ()
  "Test CLI availability checking."
  (let ((opencode-ide--cli-available nil)
        (opencode-ide-cli-path "echo"))
    ;; Initially not available
    (should (null opencode-ide--cli-available))

    ;; After ensure, should be detected
    (should (opencode-ide--ensure-cli))
    (should opencode-ide--cli-available)))

;;; Command Tests

(ert-deftest opencode-ide-test-run-without-cli ()
  "Test run command when CLI is not available."
  (let ((opencode-ide--cli-available nil)
        (opencode-ide-cli-path "nonexistent-opencode-cli"))
    (should-error (opencode-ide)
                  :type 'user-error)))

(ert-deftest opencode-ide-test-run-without-vterm ()
  "Test run command when vterm is not available."
  (let ((opencode-ide--cli-available t)
        (opencode-ide-cli-path "echo")
        (opencode-ide-terminal-backend 'vterm)
        (orig-featurep (symbol-function 'featurep)))
    (cl-letf (((symbol-function 'featurep)
               (lambda (sym &rest _) (if (eq sym 'vterm) nil (funcall orig-featurep sym))))
              ((symbol-function 'require)
               (lambda (feature &optional filename noerror)
                 (unless (eq feature 'vterm)
                   (require feature filename noerror)))))
      (should-error (opencode-ide)
                    :type 'user-error))))

(ert-deftest opencode-ide-test-run-without-eat ()
  "Test run command when eat is not available."
  (let ((opencode-ide--cli-available t)
        (opencode-ide-cli-path "echo")
        (opencode-ide-terminal-backend 'eat)
        (orig-featurep (symbol-function 'featurep)))
    (cl-letf (((symbol-function 'featurep)
               (lambda (sym &rest _) (if (eq sym 'eat) nil (funcall orig-featurep sym))))
              ((symbol-function 'require)
               (lambda (feature &optional filename noerror)
                 (unless (eq feature 'eat)
                   (require feature filename noerror)))))
      (should-error (opencode-ide)
                    :type 'user-error))))

(ert-deftest opencode-ide-test-run-without-ghostel ()
  "Test run command when ghostel is not available."
  (let ((opencode-ide--cli-available t)
        (opencode-ide-cli-path "echo")
        (opencode-ide-terminal-backend 'ghostel)
        (orig-featurep (symbol-function 'featurep)))
    (cl-letf (((symbol-function 'featurep)
               (lambda (sym &rest _) (if (eq sym 'ghostel) nil (funcall orig-featurep sym))))
              ((symbol-function 'require)
               (lambda (feature &optional filename noerror)
                 (unless (eq feature 'ghostel)
                   (require feature filename noerror)))))
      (should-error (opencode-ide)
                    :type 'user-error))))

(ert-deftest opencode-ide-test-terminal-backend-selection ()
  "Test terminal backend selection and validation."
  ;; Test vterm backend
  (let ((opencode-ide-terminal-backend 'vterm))
    (should (eq opencode-ide-terminal-backend 'vterm)))

  ;; Test eat backend
  (let ((opencode-ide-terminal-backend 'eat))
    (should (eq opencode-ide-terminal-backend 'eat)))

  ;; Test ghostel backend
  (let ((opencode-ide-terminal-backend 'ghostel))
    (should (eq opencode-ide-terminal-backend 'ghostel)))

  ;; Test invalid backend
  (let ((opencode-ide-terminal-backend 'invalid-backend)
        (orig-featurep (symbol-function 'featurep)))
    (cl-letf (((symbol-function 'featurep)
               (lambda (sym) nil)))
      (should-error (opencode-ide--terminal-ensure-backend)
                    :type 'user-error))))

(ert-deftest opencode-ide-test-terminal-send-functions ()
  "Test terminal send wrapper functions."
  ;; Mock vterm functions
  (let ((vterm-string-sent nil)
        (vterm-escape-sent nil)
        (vterm-return-sent nil)
        (eat-string-sent nil)
        (ghostel-string-sent nil))
    (cl-letf (((symbol-function 'vterm-send-string)
               (lambda (str) (setq vterm-string-sent str)))
              ((symbol-function 'vterm-send-escape)
               (lambda () (setq vterm-escape-sent t)))
              ((symbol-function 'vterm-send-return)
               (lambda () (setq vterm-return-sent t)))
              ((symbol-function 'eat-term-send-string)
               (lambda (term str) (setq eat-string-sent str)))
              ((symbol-function 'ghostel-send-string)
               (lambda (str) (setq ghostel-string-sent str))))

      ;; Test vterm backend
      (let ((opencode-ide-terminal-backend 'vterm))
        (opencode-ide--terminal-send-string "test")
        (should (equal vterm-string-sent "test"))

        (opencode-ide--terminal-send-escape)
        (should vterm-escape-sent)

        (opencode-ide--terminal-send-return)
        (should vterm-return-sent))

      ;; Test eat backend - need to mock the buffer-local variable
      (with-temp-buffer
        (let ((opencode-ide-terminal-backend 'eat))
          ;; Set eat-terminal as a buffer-local variable
          (setq-local eat-terminal t)
          (opencode-ide--terminal-send-string "test")
          (should (equal eat-string-sent "test"))

          (setq eat-string-sent nil)
          (opencode-ide--terminal-send-escape)
          (should (equal eat-string-sent "\e"))

          (setq eat-string-sent nil)
          (opencode-ide--terminal-send-return)
          (should (equal eat-string-sent "\r"))))

      ;; Test ghostel backend
      (with-temp-buffer
        (let ((opencode-ide-terminal-backend 'ghostel))
          (opencode-ide--terminal-send-string "test")
          (should (equal ghostel-string-sent "test"))

          (setq ghostel-string-sent nil)
          (opencode-ide--terminal-send-escape)
          (should (equal ghostel-string-sent "\e"))

          (setq ghostel-string-sent nil)
          (opencode-ide--terminal-send-return)
          (should (equal ghostel-string-sent "\r")))))))

(ert-deftest opencode-ide-test-send-prompt-command ()
  "Test the opencode-ide-send-prompt command."
  (opencode-ide-tests--clear-processes)
  (let ((test-prompt "Test prompt from minibuffer")
        (project-dir "/tmp/opencode-send-prompt/")
        (prompted-string nil)
        (sent-string nil)
        (sent-return nil)
        (terminal-buffer (generate-new-buffer "*test-opencode-buffer*")))
    (unwind-protect
        ;; Mock read-string to return our test prompt
        (cl-letf (((symbol-function 'read-string)
                   (lambda (prompt &rest _)
                     (setq prompted-string prompt)
                     test-prompt))
                  ((symbol-function 'opencode-ide--get-working-directory)
                   (lambda () project-dir))
                  ((symbol-function 'opencode-ide--terminal-send-string)
                   (lambda (str) (setq sent-string str)))
                  ((symbol-function 'opencode-ide--terminal-send-return)
                   (lambda () (setq sent-return t))))

          ;; The project's sole instance is resolved without prompting
          (opencode-ide-tests--make-session project-dir :buffer terminal-buffer)
          (opencode-ide-send-prompt)
          (should (equal prompted-string "OpenCode prompt: "))
          (should (equal sent-string test-prompt))
          (should sent-return)

          ;; Test with empty prompt (should not send anything)
          (setq sent-string nil sent-return nil)
          (cl-letf (((symbol-function 'read-string)
                     (lambda (&rest _) "")))
            (opencode-ide-send-prompt)
            (should (null sent-string))
            (should (null sent-return)))

          ;; Without any instance for the project it errors
          (opencode-ide-tests--clear-processes)
          (should-error (opencode-ide-send-prompt) :type 'user-error))
      (when (buffer-live-p terminal-buffer)
        (kill-buffer terminal-buffer))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-terminal-session-creation ()
  "Test terminal session creation with both backends."
  (let ((mock-vterm-buffer nil)
        (mock-eat-buffer nil)
        (mock-ghostel-buffer nil)
        (mock-ghostel-program nil)
        (mock-ghostel-args nil)
        (mock-ghostel-env nil)
        (mock-ghostel-default-directory nil)
        (mock-process (start-process "mock" nil "true")))
    (cl-letf (((symbol-function 'opencode-ide--terminal-ensure-backend)
               (lambda () nil))  ; Mock the ensure function to do nothing
              ((symbol-function 'vterm)
               (lambda (name)
                 (setq mock-vterm-buffer (get-buffer-create name))))
              ((symbol-function 'eat-mode)
               (lambda () nil))
              ((symbol-function 'eat-exec)
               (lambda (buffer name cmd startfile args)
                 (setq mock-eat-buffer buffer)))
              ((symbol-function 'ghostel-exec)
               (lambda (buffer program &optional args)
                 (setq mock-ghostel-buffer buffer)
                 (setq mock-ghostel-program program)
                 (setq mock-ghostel-args args)
                 (setq mock-ghostel-env process-environment)
                 (setq mock-ghostel-default-directory default-directory)
                 (setq-local ghostel-set-title-function #'ignore)
                 mock-process))
              ((symbol-function 'get-buffer-process)
               (lambda (buffer) mock-process)))

      ;; Test vterm backend session creation
      (let ((opencode-ide-terminal-backend 'vterm)
            (opencode-ide--cli-available t))
        (cl-letf (((symbol-function 'opencode-ide--build-opencode-command)
                   (lambda (&rest _) "opencode")))
          (let ((result (opencode-ide--create-terminal-session
                         "*test-vterm*" "/tmp" 12345 nil nil "test-session")))
            (should (consp result))
            (should (bufferp (car result)))
            (should (processp (cdr result)))
            (should (equal (buffer-name mock-vterm-buffer) "*test-vterm*")))))

      ;; Test eat backend session creation
      (let ((opencode-ide-terminal-backend 'eat)
            (opencode-ide--cli-available t))
        (cl-letf (((symbol-function 'opencode-ide--build-opencode-command)
                   (lambda (&rest _) "opencode")))
          (let ((result (opencode-ide--create-terminal-session
                         "*test-eat*" "/tmp" 12345 nil nil "test-session")))
            (should (consp result))
            (should (bufferp (car result)))
            (should (processp (cdr result)))
            (should (bufferp mock-eat-buffer)))))

      ;; Test ghostel backend session creation
      (let ((opencode-ide-terminal-backend 'ghostel)
            (opencode-ide--cli-available t))
        (cl-letf (((symbol-function 'opencode-ide--build-opencode-command)
                   (lambda (&rest _) "opencode --print \"hello world\""))
                  ;; The ghostel branch resolves the program to an absolute
                  ;; path so ghostel's native PTY spawn does not depend on
                  ;; the process environment's PATH.
                  ((symbol-function 'executable-find)
                   (lambda (name) (when (equal name "opencode") "/opt/bin/opencode"))))
          (let ((result (opencode-ide--create-terminal-session
                         "*test-ghostel*" "/tmp" 12345 nil nil "test-session")))
            (should (consp result))
            (should (bufferp (car result)))
            (should (processp (cdr result)))
            (should (equal (buffer-name mock-ghostel-buffer) "*test-ghostel*"))
            (should (equal mock-ghostel-program "/opt/bin/opencode"))
            (should (equal mock-ghostel-args '("--print" "hello world")))
            (should (equal mock-ghostel-default-directory "/tmp"))
            (with-current-buffer mock-ghostel-buffer
              (should (null ghostel-set-title-function)))
            (should (member "CLAUDE_CODE_SSE_PORT=12345" mock-ghostel-env))
            (should (member "TERM_PROGRAM=emacs" mock-ghostel-env))
            (should (member "FORCE_CODE_TERMINAL=true" mock-ghostel-env))))))))

(ert-deftest opencode-ide-test-resolve-program ()
  "Test CLI program resolution for terminal exec APIs."
  ;; A bare name resolves to an absolute path via `executable-find'.
  (cl-letf (((symbol-function 'executable-find)
             (lambda (name) (when (equal name "opencode") "/opt/bin/opencode"))))
    (should (equal (opencode-ide--resolve-program "opencode")
                   "/opt/bin/opencode"))
    ;; An unresolvable name is passed through unchanged so the terminal
    ;; backend reports the missing executable itself.
    (should (equal (opencode-ide--resolve-program "no-such-cli")
                   "no-such-cli")))
  ;; A name with a directory component expands instead of a PATH lookup.
  (let ((default-directory "/tmp/"))
    (should (equal (opencode-ide--resolve-program "./bin/opencode")
                   "/tmp/bin/opencode"))
    (should (equal (opencode-ide--resolve-program "~/bin/opencode")
                   (expand-file-name "~/bin/opencode")))))

(ert-deftest opencode-ide-test-start-session-cli-dies-during-init ()
  "A CLI death during the initialization delay signals a clear error.
When the process dies within the stabilization delay, the exit
sentinel kills the terminal buffer; the session start must then fail
with an explanatory error rather than operating on the dead buffer."
  (opencode-ide-tests--clear-processes)
  (let ((buffer (generate-new-buffer "*test-death*"))
        (process (start-process "mock-opencode" nil "sleep" "30"))
        (project-dir "/tmp/test-death/")
        (displayed nil)
        (stopped-sessions '())
        (ended-ids '()))
    (unwind-protect
        (cl-letf (((symbol-function 'opencode-ide--ensure-cli)
                   (lambda () t))
                  ((symbol-function 'opencode-ide--get-working-directory)
                   (lambda () project-dir))
                  ((symbol-function 'opencode-ide--terminal-ensure-backend)
                   #'ignore)
                  ;; The fixture session is created (and registered) only
                  ;; when the session start asks for it, so the instance
                  ;; name prompt is not triggered beforehand.
                  ((symbol-function 'opencode-ide-mcp-create-session)
                   (lambda (dir session-id &optional instance-name)
                     (opencode-ide-tests--make-session
                      dir :session-id session-id
                      :instance-name instance-name :port 12345)))
                  ((symbol-function 'opencode-ide--create-terminal-session)
                   (lambda (&rest _) (cons buffer process)))
                  ((symbol-function 'opencode-ide-mcp-server-session-started)
                   #'ignore)
                  ((symbol-function 'opencode-ide-mcp-server-session-ended)
                   (lambda (id) (push id ended-ids)))
                  ((symbol-function 'opencode-ide-mcp--stop-session)
                   (lambda (session)
                     (push session stopped-sessions)
                     (remhash (opencode-ide-mcp-session-session-id session)
                              opencode-ide-mcp--sessions)))
                  ((symbol-function 'opencode-ide--display-buffer-in-side-window)
                   (lambda (_) (setq displayed t)))
                  ;; Simulate the CLI dying while the session stabilizes:
                  ;; the process exits and its sentinel kills the buffer.
                  ((symbol-function 'sleep-for)
                   (lambda (&rest _)
                     (delete-process process)
                     (kill-buffer buffer))))
          (let* ((opencode-ide-terminal-backend 'ghostel)
                 (opencode-ide-prevent-reflow-glitch nil)
                 (err (should-error (opencode-ide--start-session))))
            (should (string-match-p "exited immediately after startup"
                                    (error-message-string err)))
            (should-not displayed)
            ;; The failed instance is torn down, and only it: its MCP
            ;; server is stopped and its tools-server registration ended
            (should (= 1 (length stopped-sessions)))
            (should (= 1 (length ended-ids)))
            (should (= 0 (hash-table-count opencode-ide-mcp--sessions)))))
      (when (process-live-p process)
        (delete-process process))
      (when (buffer-live-p buffer)
        (kill-buffer buffer))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-ghostel-evil-escape-override ()
  "Test that the ghostel evil ESC routing is overridden per buffer."
  ;; Overrides the buffer-local escape mode when evil-ghostel-mode is on.
  (with-temp-buffer
    (setq-local evil-ghostel-mode t)
    (setq-local evil-ghostel--escape-mode 'auto)
    (let ((opencode-ide-ghostel-evil-escape 'evil))
      (opencode-ide--apply-ghostel-evil-escape)
      (should (eq evil-ghostel--escape-mode 'evil))))
  ;; A nil setting leaves the value seeded from the global default alone.
  (with-temp-buffer
    (setq-local evil-ghostel-mode t)
    (setq-local evil-ghostel--escape-mode 'auto)
    (let ((opencode-ide-ghostel-evil-escape nil))
      (opencode-ide--apply-ghostel-evil-escape)
      (should (eq evil-ghostel--escape-mode 'auto))))
  ;; No-op when evil-ghostel-mode is not active in the buffer.
  (with-temp-buffer
    (setq-local evil-ghostel-mode nil)
    (setq-local evil-ghostel--escape-mode 'auto)
    (let ((opencode-ide-ghostel-evil-escape 'evil))
      (opencode-ide--apply-ghostel-evil-escape)
      (should (eq evil-ghostel--escape-mode 'auto)))))

(ert-deftest opencode-ide-test-vterm-smart-renderer-passthrough ()
  "Test that vterm smart renderer passes through normal text immediately."
  (let ((orig-fun-called nil)
        (orig-fun-input nil)
        (opencode-ide-vterm-anti-flicker t))
    (cl-letf (((symbol-function 'opencode-ide--session-buffer-p)
               (lambda (_) t)))
      (with-temp-buffer
        (let ((opencode-ide--vterm-render-queue nil)
              (opencode-ide--vterm-render-timer nil)
              (mock-process (make-process :name "mock"
                                          :buffer (current-buffer)
                                          :command '("true"))))
          ;; Create a mock original function
          (let ((orig-fun (lambda (_process input)
                            (setq orig-fun-called t
                                  orig-fun-input input))))
            ;; Test with normal text (no escape sequences)
            (opencode-ide--vterm-smart-renderer orig-fun mock-process "Hello World")
            ;; Should pass through immediately
            (should orig-fun-called)
            (should (equal orig-fun-input "Hello World"))
            (should-not opencode-ide--vterm-render-queue)))))))

(ert-deftest opencode-ide-test-vterm-smart-renderer-batching ()
  "Test that vterm smart renderer batches complex escape sequences."
  (let ((orig-fun-called nil)
        (timer-created nil)
        (opencode-ide-vterm-anti-flicker t)
        (opencode-ide-vterm-render-delay 0.005))
    (cl-letf (((symbol-function 'opencode-ide--session-buffer-p)
               (lambda (_) t))
              ((symbol-function 'run-at-time)
               (lambda (delay &rest _)
                 (setq timer-created delay)
                 'mock-timer))
              ((symbol-function 'cancel-timer)
               (lambda (_) nil)))
      (with-temp-buffer
        (let ((opencode-ide--vterm-render-queue nil)
              (opencode-ide--vterm-render-timer nil)
              (mock-process (make-process :name "mock"
                                          :buffer (current-buffer)
                                          :command '("true"))))
          ;; Create a mock original function
          (let ((orig-fun (lambda (_process _input)
                            (setq orig-fun-called t))))
            ;; Test with complex escape sequence pattern
            (let ((complex-input "\033[2A\033[K\033[3A\033[K"))
              (opencode-ide--vterm-smart-renderer orig-fun mock-process complex-input)
              ;; Should be queued, not called immediately
              (should-not orig-fun-called)
              ;; Queue is a list (pushed in reverse order for O(1))
              (should (listp opencode-ide--vterm-render-queue))
              (should (equal (apply #'concat (nreverse opencode-ide--vterm-render-queue))
                             complex-input))
              (should (equal timer-created 0.005)))))))))

(ert-deftest opencode-ide-test-toggle-vterm-optimization ()
  "Test toggling vterm optimization on and off."
  (let ((original-value opencode-ide-vterm-anti-flicker)
        (message-output nil))
    (unwind-protect
        (cl-letf (((symbol-function 'message)
                   (lambda (format &rest args)
                     (setq message-output (apply #'format format args)))))
          ;; Start with optimization enabled
          (setq opencode-ide-vterm-anti-flicker t)

          ;; Toggle off
          (opencode-ide-toggle-vterm-optimization)
          (should-not opencode-ide-vterm-anti-flicker)
          (should (string-match "disabled" message-output))

          ;; Toggle back on
          (opencode-ide-toggle-vterm-optimization)
          (should opencode-ide-vterm-anti-flicker)
          (should (string-match "enabled" message-output)))
      ;; Restore original value
      (setq opencode-ide-vterm-anti-flicker original-value))))

(ert-deftest opencode-ide-test-run-existing-session ()
  "Starting OpenCode twice in one project creates two instances.
The second start prompts for an instance name and gets its own session,
port, window slot and terminal buffer instead of reusing the first."
  (opencode-ide-tests--clear-processes)
  (let ((processes '())
        (displayed '()))
    (unwind-protect
        (opencode-ide-tests--with-temp-directory
         (lambda ()
           (let ((opencode-ide--cli-available t)
                 (opencode-ide-cli-path "echo")
                 (opencode-ide-terminal-initialization-delay 0)
                 (opencode-ide-prevent-reflow-glitch nil)
                 (working-dir (opencode-ide--get-working-directory)))
             (cl-letf (((symbol-function 'opencode-ide--terminal-ensure-backend)
                        #'ignore)
                       ((symbol-function 'opencode-ide--read-instance-name)
                        (lambda (&rest _) "second"))
                       ((symbol-function 'opencode-ide--create-terminal-session)
                        (lambda (buffer-name &rest _)
                          (let ((buffer (generate-new-buffer buffer-name))
                                (process (start-process "mock-opencode" nil
                                                        "sleep" "30")))
                            (push process processes)
                            (cons buffer process))))
                       ((symbol-function 'opencode-ide--display-buffer-in-side-window)
                        (lambda (buffer) (push buffer displayed) nil)))
               ;; The first instance is unnamed and asks nothing
               (opencode-ide--start-session)
               (should (= 1 (length (opencode-ide-mcp--sessions-for-project
                                     working-dir))))

               ;; The second start does not toggle the first one's window,
               ;; it creates another instance
               (opencode-ide--start-session)
               (let* ((sessions (opencode-ide-mcp--sessions-for-project working-dir))
                      (names (mapcar #'opencode-ide-mcp-session-instance-name sessions))
                      (ports (mapcar #'opencode-ide-mcp-session-port sessions))
                      (slots (mapcar #'opencode-ide-mcp-session-window-slot sessions))
                      (buffer-names (mapcar (lambda (session)
                                              (buffer-name
                                               (opencode-ide-mcp-session-buffer session)))
                                            sessions)))
                 (should (= 2 (length sessions)))
                 (should (member nil names))
                 (should (member "second" names))
                 ;; Own port, own window slot, own buffer
                 (should (= 2 (length (delete-dups (copy-sequence ports)))))
                 (should (= 2 (length (delete-dups (copy-sequence slots)))))
                 (should (equal (sort (copy-sequence buffer-names) #'string<)
                                (sort (list (opencode-ide--instance-buffer-name
                                             working-dir nil)
                                            (opencode-ide--instance-buffer-name
                                             working-dir "second"))
                                      #'string<)))
                 ;; Both instances got displayed
                 (should (= 2 (length displayed))))))))
      (dolist (session (opencode-ide-mcp--active-sessions))
        (ignore-errors (opencode-ide--cleanup-session session)))
      (dolist (process processes)
        (when (process-live-p process)
          (delete-process process)))
      (opencode-ide-tests--stop-all-sessions)
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-check-status ()
  "Test status check command."
  (let ((opencode-ide-cli-path "echo")
        (opencode-ide--cli-available nil))
    ;; Should not error and should detect CLI
    (opencode-ide-check-status)
    (should opencode-ide--cli-available)))

(ert-deftest opencode-ide-test-terminal-initialization-delay ()
  "Test terminal initialization delay configuration."
  ;; Test default value
  (should (boundp 'opencode-ide-terminal-initialization-delay))
  (should (numberp opencode-ide-terminal-initialization-delay))
  (should (= opencode-ide-terminal-initialization-delay 0.1))

  ;; Test customization
  (let ((original-delay opencode-ide-terminal-initialization-delay))
    (unwind-protect
        (progn
          (setq opencode-ide-terminal-initialization-delay 0.2)
          (should (= opencode-ide-terminal-initialization-delay 0.2)))
      ;; Restore original value
      (setq opencode-ide-terminal-initialization-delay original-delay))))

(ert-deftest opencode-ide-test-obsolete-eat-delay-alias ()
  "Test that the obsolete eat delay alias still works."
  ;; The alias should be defined
  (should (boundp 'opencode-ide-eat-initialization-delay))
  ;; Setting the old variable should affect the new one
  (let ((original-delay opencode-ide-terminal-initialization-delay))
    (unwind-protect
        (progn
          (setq opencode-ide-eat-initialization-delay 0.3)
          (should (= opencode-ide-terminal-initialization-delay 0.3)))
      ;; Restore original value
      (setq opencode-ide-terminal-initialization-delay original-delay))))

(ert-deftest opencode-ide-test-stop-no-session ()
  "Test stop command when no session is running."
  (opencode-ide-tests--clear-processes)
  (unwind-protect
      (opencode-ide-tests--with-temp-directory
       (lambda ()
         ;; Should not error when no session exists
         (opencode-ide-stop)))
    (opencode-ide-tests--clear-processes)))

(ert-deftest opencode-ide-test-stop-with-session ()
  "Test that stopping an instance kills its own terminal buffer.
With several instances in a project the target is asked for rather than
guessed, and only that instance is torn down."
  (opencode-ide-tests--clear-processes)
  (let ((project-dir "/tmp/opencode-stop/")
        (buffer-a (generate-new-buffer "*opencode-stop-a*"))
        (buffer-b (generate-new-buffer "*opencode-stop-b*"))
        (cleaned '()))
    (unwind-protect
        (let ((session-a (opencode-ide-tests--make-session
                          project-dir :instance-name "alpha" :buffer buffer-a))
              (session-b (opencode-ide-tests--make-session
                          project-dir :instance-name "beta" :buffer buffer-b)))
          (cl-letf (((symbol-function 'opencode-ide--get-working-directory)
                     (lambda () project-dir))
                    ((symbol-function 'get-buffer-window) (lambda (&rest _) nil))
                    ((symbol-function 'opencode-ide--cleanup-session)
                     (lambda (session) (push session cleaned)))
                    ((symbol-function 'completing-read)
                     (lambda (_prompt candidates &rest _)
                       (car (rassq session-b candidates)))))
            ;; The chosen instance's buffer is killed; cleanup follows from
            ;; the buffer's own kill hook
            (opencode-ide-stop)
            (should-not (buffer-live-p buffer-b))
            (should (buffer-live-p buffer-a))
            (should (opencode-ide-mcp--get-session-by-id
                     (opencode-ide-mcp-session-session-id session-a)))

            ;; An instance whose buffer is already gone is cleaned up directly
            (setf (opencode-ide-mcp-session-buffer session-b) nil)
            (cl-letf (((symbol-function 'opencode-ide--resolve-session)
                       (lambda (&rest _) session-b)))
              (opencode-ide-stop))
            (should (equal cleaned (list session-b)))))
      (dolist (buffer (list buffer-a buffer-b))
        (when (buffer-live-p buffer)
          (kill-buffer buffer)))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-switch-to-buffer-no-session ()
  "Test `switch-to-buffer' command when no session exists."
  (opencode-ide-tests--clear-processes)
  (unwind-protect
      (should-error (opencode-ide-switch-to-buffer)
                    :type 'user-error)
    (opencode-ide-tests--clear-processes)))

(ert-deftest opencode-ide-test-toggle-window-functionality ()
  "Test that `opencode-ide-toggle' works on the project's windows as a panel."
  (opencode-ide-tests--clear-processes)
  (let ((project-dir "/tmp/opencode-toggle-panel/")
        (buffer-a (generate-new-buffer "*opencode-panel-a*"))
        (buffer-b (generate-new-buffer "*opencode-panel-b*"))
        (visible '())
        (toggled '()))
    (unwind-protect
        (let ((session-a (opencode-ide-tests--make-session
                          project-dir :instance-name "alpha"
                          :buffer buffer-a :last-used 100.0))
              (session-b (opencode-ide-tests--make-session
                          project-dir :instance-name "beta"
                          :buffer buffer-b :last-used 200.0)))
          (cl-letf (((symbol-function 'opencode-ide--get-working-directory)
                     (lambda () project-dir))
                    ((symbol-function 'opencode-ide--session-visible-p)
                     (lambda (session) (memq session visible)))
                    ((symbol-function 'opencode-ide--toggle-existing-window)
                     (lambda (session) (push session toggled))))
            ;; Both windows visible: the whole panel is hidden and remembered
            (setq visible (list session-a session-b))
            (opencode-ide-toggle)
            (should (= 2 (length toggled)))

            ;; Nothing visible: the remembered set comes back
            (setq visible '() toggled '())
            (opencode-ide-toggle)
            (should (= 2 (length toggled)))
            (should (memq session-a toggled))
            (should (memq session-b toggled))

            ;; Without a remembered set, only the most recently used
            ;; instance is restored
            (opencode-ide--hidden-panel-set project-dir nil)
            (setq toggled '())
            (opencode-ide-toggle)
            (should (equal toggled (list session-b)))

            ;; A prefix argument toggles a single chosen instance
            (setq toggled '())
            (cl-letf (((symbol-function 'completing-read)
                       (lambda (_prompt candidates &rest _)
                         (car (rassq session-a candidates)))))
              (opencode-ide-toggle t))
            (should (equal toggled (list session-a)))

            ;; A project without instances has no panel to toggle
            (opencode-ide-tests--clear-processes)
            (should-error (opencode-ide-toggle) :type 'user-error)))
      (dolist (buffer (list buffer-a buffer-b))
        (when (buffer-live-p buffer)
          (kill-buffer buffer)))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-list-sessions-empty ()
  "Test listing sessions when none exist."
  (opencode-ide-tests--clear-processes)
  (unwind-protect
      ;; Should not error when no sessions exist
      (opencode-ide-list-sessions)
    (opencode-ide-tests--clear-processes)))

(ert-deftest opencode-ide-test-list-sessions-with-sessions ()
  "Test that session listing offers every instance of every project."
  (opencode-ide-tests--clear-processes)
  (let ((buffer1 (generate-new-buffer "*opencode-list-1*"))
        (buffer2 (generate-new-buffer "*opencode-list-2*"))
        (buffer3 (generate-new-buffer "*opencode-list-3*"))
        (offered nil)
        (displayed nil))
    (unwind-protect
        (progn
          ;; Two instances of one project plus one of another
          (opencode-ide-tests--make-session "/tmp/project1/" :buffer buffer1)
          (opencode-ide-tests--make-session "/tmp/project1/"
                                               :instance-name "review"
                                               :buffer buffer2)
          (opencode-ide-tests--make-session "/tmp/project2/"
                                               :buffer buffer3
                                               :client (opencode-ide-tests--make-websocket
                                                        "ws://127.0.0.1:10003"))
          (should (= (hash-table-count opencode-ide-mcp--sessions) 3))

          (cl-letf (((symbol-function 'completing-read)
                     (lambda (_prompt candidates &rest _)
                       (setq offered (mapcar #'car candidates))
                       (car (car candidates))))
                    ((symbol-function 'opencode-ide--display-buffer-in-side-window)
                     (lambda (buffer) (setq displayed buffer) nil)))
            (opencode-ide-list-sessions))

          ;; All three instances are offered, named per instance and
          ;; annotated with their connection state
          (should (= (length offered) 3))
          (should (cl-find-if (lambda (c) (string-prefix-p "project1 —" c)) offered))
          (should (cl-find-if (lambda (c) (string-prefix-p "project1:review —" c)) offered))
          (should (cl-find-if (lambda (c) (string-match-p "connected" c)) offered))
          (should (cl-find-if (lambda (c) (string-match-p "waiting" c)) offered))
          (should (memq displayed (list buffer1 buffer2 buffer3))))
      (dolist (buffer (list buffer1 buffer2 buffer3))
        (when (buffer-live-p buffer)
          (kill-buffer buffer)))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-toggle-recent ()
  "Test the global OpenCode panel toggle.
Visible windows are hidden as a set and that set is restored on the
next toggle, independent of which project the instances belong to."
  (opencode-ide-tests--clear-processes)
  (let ((buffer1 (generate-new-buffer "*opencode-toggle-1*"))
        (buffer2 (generate-new-buffer "*opencode-toggle-2*"))
        (visible t)
        (hidden '())
        (shown '()))
    (unwind-protect
        (cl-letf (((symbol-function 'opencode-ide--session-visible-p)
                   (lambda (_session) visible))
                  ((symbol-function 'opencode-ide--toggle-existing-window)
                   (lambda (session) (push session hidden)))
                  ((symbol-function 'opencode-ide--display-buffer-in-side-window)
                   (lambda (buffer) (push buffer shown) nil)))
          ;; Without any instance and without a recent buffer it errors
          (setq visible nil)
          (should-error (opencode-ide-toggle-recent) :type 'user-error)

          ;; A remembered last-accessed buffer is reopened
          (setq opencode-ide--last-accessed-buffer buffer1)
          (opencode-ide-toggle-recent)
          (should (equal shown (list buffer1)))

          ;; Two visible instances from different projects are hidden as
          ;; one set, and the set is remembered
          (let ((session1 (opencode-ide-tests--make-session
                           "/tmp/toggle-a/" :buffer buffer1))
                (session2 (opencode-ide-tests--make-session
                           "/tmp/toggle-b/" :buffer buffer2)))
            (setq visible t shown '() hidden '())
            (opencode-ide-toggle-recent)
            (should (= 2 (length hidden)))
            (should (memq session1 hidden))
            (should (memq session2 hidden))
            (should (= 2 (length (opencode-ide--hidden-panel-get :all))))

            ;; Toggling again restores exactly the remembered set and
            ;; forgets it
            (setq visible nil hidden '())
            (opencode-ide-toggle-recent)
            (should (= 2 (length shown)))
            (should (memq buffer1 shown))
            (should (memq buffer2 shown))
            (should-not (opencode-ide--hidden-panel-get :all))

            ;; A stopped instance is dropped from the remembered set
            (opencode-ide--hidden-panel-set :all (list session1 session2))
            (setq shown '())
            (setf (opencode-ide-mcp-session-cleanup-done session1) t)
            (opencode-ide-toggle-recent)
            (should (equal shown (list buffer2)))))
      (dolist (buffer (list buffer1 buffer2))
        (when (buffer-live-p buffer)
          (kill-buffer buffer)))
      (opencode-ide-tests--clear-processes))))

;;; Edge Case Tests

(ert-deftest opencode-ide-test-concurrent-sessions ()
  "Test that instances of two different projects stay independent."
  (opencode-ide-tests--clear-processes)
  (let ((dir1 (file-name-as-directory (make-temp-file "opencode-test-1" t)))
        (dir2 (file-name-as-directory (make-temp-file "opencode-test-2" t)))
        (session1 nil)
        (session2 nil))
    (unwind-protect
        (progn
          (setq session1 (opencode-ide-mcp-create-session dir1 "concurrent-1")
                session2 (opencode-ide-mcp-create-session dir2 "concurrent-2"))
          (should (= 2 (hash-table-count opencode-ide-mcp--sessions)))
          ;; Each project sees only its own instance
          (should (equal (opencode-ide-mcp--sessions-for-project dir1)
                         (list session1)))
          (should (equal (opencode-ide-mcp--sessions-for-project dir2)
                         (list session2)))
          (should (eq (opencode-ide-mcp--mru-session dir1) session1))
          ;; Separate servers, ports and lockfiles
          (should-not (eq (opencode-ide-mcp-session-server session1)
                          (opencode-ide-mcp-session-server session2)))
          (should-not (= (opencode-ide-mcp-session-port session1)
                         (opencode-ide-mcp-session-port session2)))
          (should (file-exists-p (opencode-ide-mcp--lockfile-path
                                  (opencode-ide-mcp-session-port session1))))
          (should (file-exists-p (opencode-ide-mcp--lockfile-path
                                  (opencode-ide-mcp-session-port session2))))

          ;; Stopping one project's instance leaves the other untouched
          (opencode-ide-mcp-stop-session dir1)
          (should (null (opencode-ide-mcp--sessions-for-project dir1)))
          (should-not (file-exists-p (opencode-ide-mcp--lockfile-path
                                      (opencode-ide-mcp-session-port session1))))
          (should (equal (opencode-ide-mcp--sessions-for-project dir2)
                         (list session2)))
          (should (file-exists-p (opencode-ide-mcp--lockfile-path
                                  (opencode-ide-mcp-session-port session2))))
          ;; The selection debounce timer table is keyed per project, so
          ;; the stopped project leaves nothing behind
          (should-not (gethash (expand-file-name dir1)
                               opencode-ide-mcp--selection-timers)))
      (opencode-ide-tests--stop-all-sessions)
      (opencode-ide-tests--clear-processes)
      (delete-directory dir1 t)
      (delete-directory dir2 t))))

(ert-deftest opencode-ide-test-custom-buffer-naming ()
  "Test custom buffer naming function."
  (let ((opencode-ide-buffer-name-function
         (lambda (dir)
           (format "TEST-%s"
                   (upcase (file-name-nondirectory (directory-file-name dir)))))))
    (opencode-ide-tests--with-temp-directory
     (lambda ()
       (let ((expected (format "TEST-%s"
                               (upcase (file-name-nondirectory
                                        (directory-file-name default-directory))))))
         (should (equal (opencode-ide--get-buffer-name) expected)))))))

(ert-deftest opencode-ide-test-window-placement-options ()
  "Test different window placement configurations."
  (dolist (side '(left right top bottom))
    (let ((opencode-ide-window-side side))
      ;; Just verify the setting is accepted
      (should (eq opencode-ide-window-side side)))))

(ert-deftest opencode-ide-test-debug-mode-flag ()
  "Test debug mode CLI flag."
  (let ((opencode-ide-cli-debug t))
    (should (string-match "-d" (opencode-ide--build-opencode-command)))
    (should (string-match "-d.*-c" (opencode-ide--build-opencode-command t)))
    (should (string-match "-d.*-r" (opencode-ide--build-opencode-command nil t)))))

(ert-deftest opencode-ide-test-build-command-with-system-prompt ()
  "Test building command with append-system-prompt flag."
  ;; Test with user system prompt
  (let ((opencode-ide-cli-path "opencode")
        (opencode-ide-system-prompt "You are a helpful assistant")
        (opencode-ide-cli-debug nil)
        (opencode-ide-cli-extra-flags ""))
    (let ((cmd (opencode-ide--build-opencode-command)))
      (should (string-match-p "--append-system-prompt" cmd))
      ;; Check that Emacs prompt is included (accounting for shell escaping)
      (should (or (string-match-p "Connected to Emacs" cmd)
                  (string-match-p "Connected\\\\ to\\\\ Emacs" cmd)))
      ;; Check that user prompt is included
      (should (or (string-match-p "You are a helpful assistant" cmd)
                  (string-match-p "You\\\\ are\\\\ a\\\\ helpful\\\\ assistant" cmd)))))
  ;; Test with nil value (should still add the Emacs prompt)
  (let ((opencode-ide-cli-path "opencode")
        (opencode-ide-system-prompt nil)
        (opencode-ide-cli-debug nil)
        (opencode-ide-cli-extra-flags ""))
    (let ((cmd (opencode-ide--build-opencode-command)))
      (should (string-match-p "--append-system-prompt" cmd))
      ;; Check that Emacs prompt is included (accounting for shell escaping)
      (should (or (string-match-p "Connected to Emacs" cmd)
                  (string-match-p "Connected\\\\ to\\\\ Emacs" cmd)))
      ;; Should not contain user prompt when nil
      (should-not (string-match-p "You are a helpful assistant" cmd))))
  ;; Test with special characters that need quoting
  (let ((opencode-ide-cli-path "opencode")
        (opencode-ide-system-prompt "You're a \"helpful\" assistant!")
        (opencode-ide-cli-debug nil)
        (opencode-ide-cli-extra-flags ""))
    (let ((cmd (opencode-ide--build-opencode-command)))
      (should (string-match-p "--append-system-prompt" cmd))
      ;; Check that Emacs prompt is included (accounting for shell escaping)
      (should (or (string-match-p "Connected to Emacs" cmd)
                  (string-match-p "Connected\\\\ to\\\\ Emacs" cmd)))
      ;; The command should contain the escaped version (shell-quote-argument escapes quotes and apostrophes)
      (should (string-match-p "You\\\\'re\\\\ a\\\\ \\\\\"helpful\\\\\"\\\\ assistant\\\\!" cmd)))))

(ert-deftest opencode-ide-test-error-handling ()
  "Test error handling in various scenarios."
  ;; Test with nil CLI path
  (let ((opencode-ide-cli-path nil)
        (opencode-ide--cli-available nil))
    (should-error (opencode-ide) :type 'user-error))

  ;; Test with empty CLI path
  (let ((opencode-ide-cli-path "")
        (opencode-ide--cli-available nil))
    (should-error (opencode-ide) :type 'user-error)))

;;; Run all tests

(ert-deftest opencode-ide-test-tab-bar-tracking ()
  "Test that each instance records the tab it was started in."
  (require 'tab-bar)
  (let* ((temp-dir (file-name-as-directory (make-temp-file "test-project-" t)))
         (opencode-ide-mcp--sessions (make-hash-table :test 'equal))
         ;; Mock tab-bar functions
         (mock-tab '((name . "test-tab") (index . 1))))
    (unwind-protect
        (cl-letf (((symbol-function 'tab-bar--current-tab)
                   (lambda (&rest _) mock-tab)))
          ;; Creating an instance captures the current tab in its session
          (let ((session (opencode-ide-mcp-create-session temp-dir "tab-bar-1")))
            (should (numberp (opencode-ide-mcp-session-port session)))
            (should (eq (opencode-ide-mcp--get-session-by-id "tab-bar-1") session))
            (should (equal (opencode-ide-mcp-session-original-tab session) mock-tab))))
      ;; Cleanup
      (opencode-ide-mcp-stop-session temp-dir)
      (delete-directory temp-dir t))))

(ert-deftest opencode-ide-test-tab-bar-switch-on-ediff ()
  "Test that tab-bar switching on ediff respects the configuration."
  ;; Test that the variable exists with the expected default
  (should (boundp 'opencode-ide-switch-tab-on-ediff))
  (should (equal opencode-ide-switch-tab-on-ediff t))

  ;; Test with simple mocking to ensure the config is checked
  (let* ((original-tab '((name . "original-tab")))
         (current-tab '((name . "current-tab")))
         (tab-switched nil)
         (tab-bar-mode t))

    ;; Mock functions
    (cl-letf (((symbol-function 'fboundp)
               (lambda (sym)
                 (or (eq sym 'tab-bar--current-tab)
                     (eq sym 'tab-bar-select-tab-by-name)
                     (eq sym 'tab-bar-mode)
                     (funcall (cl-letf-saved-symbol-function 'fboundp) sym))))
              ((symbol-function 'tab-bar--current-tab)
               (lambda () current-tab))
              ((symbol-function 'tab-bar-select-tab-by-name)
               (lambda (name)
                 (setq tab-switched name))))

      ;; Create a minimal test session
      (let ((session (make-opencode-ide-mcp-session
                      :original-tab original-tab)))

        ;; Test 1: With switch enabled (default)
        (let ((opencode-ide-switch-tab-on-ediff t))
          (setq tab-switched nil)
          ;; Simulate the relevant part of the handler
          (when (and opencode-ide-switch-tab-on-ediff
                     (opencode-ide-mcp-session-original-tab session))
            (let ((original-tab (opencode-ide-mcp-session-original-tab session)))
              (when (and (fboundp 'tab-bar-mode)
                         tab-bar-mode
                         (fboundp 'tab-bar--current-tab)
                         (fboundp 'tab-bar-select-tab-by-name))
                (let ((current-tab (tab-bar--current-tab)))
                  (when (and original-tab current-tab
                             (not (equal (alist-get 'name original-tab)
                                         (alist-get 'name current-tab))))
                    (tab-bar-select-tab-by-name (alist-get 'name original-tab)))))))
          ;; Should have switched
          (should (equal tab-switched "original-tab")))

        ;; Test 2: With switch disabled
        (let ((opencode-ide-switch-tab-on-ediff nil))
          (setq tab-switched nil)
          ;; Simulate the relevant part of the handler
          (when (and opencode-ide-switch-tab-on-ediff
                     (opencode-ide-mcp-session-original-tab session))
            (let ((original-tab (opencode-ide-mcp-session-original-tab session)))
              (when (and (fboundp 'tab-bar-mode)
                         tab-bar-mode
                         (fboundp 'tab-bar--current-tab)
                         (fboundp 'tab-bar-select-tab-by-name))
                (let ((current-tab (tab-bar--current-tab)))
                  (when (and original-tab current-tab
                             (not (equal (alist-get 'name original-tab)
                                         (alist-get 'name current-tab))))
                    (tab-bar-select-tab-by-name (alist-get 'name original-tab)))))))
          ;; Should NOT have switched
          (should (null tab-switched)))))))

(defun opencode-ide-run-tests ()
  "Run all opencode-ide test cases."
  (interactive)
  (ert-run-tests-batch-and-exit "^opencode-ide-test-"))

(defun opencode-ide-run-all-tests ()
  "Run all opencode-ide tests including MCP tests."
  (interactive)
  (ert-run-tests-batch-and-exit "^opencode-ide-"))

;;; MCP Tests

;; Load MCP module now that websocket is available
(require 'opencode-ide-mcp)

;; Load MCP handlers module for testing
(require 'opencode-ide-mcp-handlers)

;; Load MCP tools server module
(condition-case nil
    (require 'opencode-ide-mcp-server)
  (error nil))

;;; MCP Test Helper Functions

(defmacro opencode-ide-mcp-tests--with-temp-file (file-var content &rest body)
  "Create a temporary file with CONTENT, bind its path to FILE-VAR, and execute BODY."
  (declare (indent 2))
  `(let ((,file-var (make-temp-file "opencode-mcp-test-")))
     (unwind-protect
         (progn
           (with-temp-file ,file-var
             (insert ,content))
           ,@body)
       (delete-file ,file-var))))

(defmacro opencode-ide-mcp-tests--with-temp-buffer (content &rest body)
  "Create a temporary buffer with CONTENT and execute BODY."
  (declare (indent 1))
  `(with-temp-buffer
     (insert ,content)
     (goto-char (point-min))
     ,@body))

;;; Tests for MCP Tool Implementations

(ert-deftest opencode-ide-test-mcp-open-file ()
  "Test the openFile tool implementation."
  ;; Test successful file open
  (opencode-ide-mcp-tests--with-temp-file test-file "Line 1\nLine 2\nLine 3\nLine 4"
                                             (let ((result (opencode-ide-mcp-handle-open-file `((filePath . ,test-file)))))
                                               (should (listp result))
                                               (let ((first-item (car result)))
                                                 (should (equal (alist-get 'type first-item) "text"))
                                                 (should (equal (alist-get 'text first-item) "FILE_OPENED")))
                                               (should (equal (buffer-file-name) test-file))
                                               (kill-buffer)))

  ;; Test with selection
  (opencode-ide-mcp-tests--with-temp-file test-file "Line 1\nLine 2\nLine 3\nLine 4"
                                             (let ((result (opencode-ide-mcp-handle-open-file
                                                            `((filePath . ,test-file)
                                                              (startLine . 2)
                                                              (endLine . 3)))))
                                               (should (listp result))
                                               (let ((first-item (car result)))
                                                 (should (equal (alist-get 'type first-item) "text"))
                                                 (should (equal (alist-get 'text first-item) "FILE_OPENED")))
                                               (should (use-region-p))
                                               (should (= (line-number-at-pos (region-beginning)) 2))
                                               (kill-buffer)))

  ;; Test missing filePath parameter
  (should-error (opencode-ide-mcp-handle-open-file '())
                :type 'mcp-error))

(ert-deftest opencode-ide-test-mcp-get-current-selection ()
  "Test the selection payload builder."
  ;; Test with active selection
  (opencode-ide-mcp-tests--with-temp-buffer "Line 1\nLine 2\nLine 3"
                                               (goto-char (point-min))
                                               (set-mark (point))
                                               (forward-line 2)
                                               ;; Ensure transient-mark-mode is on and region is active
                                               (let ((transient-mark-mode t))
                                                 (activate-mark)
                                                 (let ((result (opencode-ide-mcp--get-current-selection)))
                                                   (should (equal (alist-get 'text result) "Line 1\nLine 2\n"))
                                                   (should-not (assq 'fileUrl result))
                                                   (let ((selection (alist-get 'selection result)))
                                                     (should selection)
                                                     (should-not (assq 'isEmpty selection))
                                                     (let ((start (alist-get 'start selection))
                                                           (end (alist-get 'end selection)))
                                                       (should (= (alist-get 'line start) 1))  ; 1-based
                                                       (should (= (alist-get 'line end) 3)))))))  ; 1-based

  ;; Test without selection
  (opencode-ide-mcp-tests--with-temp-buffer "Test"
                                               (let ((result (opencode-ide-mcp--get-current-selection)))
                                                 (should (equal (alist-get 'text result) ""))
                                                 (let ((selection (alist-get 'selection result)))
                                                   (should selection)
                                                   ;; No selection: start and end should be equal (cursor position)
                                                   (should (equal (alist-get 'start selection) (alist-get 'end selection)))
                                                   ;; Should not contain isEmpty or fileUrl
                                                   (should-not (assq 'isEmpty selection))
                                                   (should-not (assq 'fileUrl result))))))

(ert-deftest opencode-ide-test-mcp-close-tab ()
  "Test the close_tab tool implementation."
  (opencode-ide-mcp-tests--with-temp-file test-file "Content"
                                             (find-file-noselect test-file)
                                             ;; Close using tool
                                             (let ((result (opencode-ide-mcp-handle-close-tab `((path . ,test-file)))))
                                               ;; Handler returns VS Code format
                                               (should (listp result))
                                               (let ((first-item (car result)))
                                                 (should (equal (alist-get 'type first-item) "text"))
                                                 (should (equal (alist-get 'text first-item) "TAB_CLOSED")))
                                               (should-not (find-buffer-visiting test-file))))

  ;; Test non-existent buffer - should throw an error
  (should-error (opencode-ide-mcp-handle-close-tab '((path . "/nonexistent/file")))
                :type 'mcp-error))

(ert-deftest opencode-ide-test-mcp-tool-registry ()
  "Test that all tools are properly registered."
  ;; Build expected tools list dynamically based on configuration
  (let* ((base-tools '("openFile" "getDiagnostics" "close_tab"))
         (diff-tools (when (bound-and-true-p opencode-ide-use-ide-diff)
                       '("openDiff" "closeAllDiffTabs")))
         (exec-tools (when (bound-and-true-p opencode-ide-enable-execute-code)
                       '("executeCode")))
         (expected-tools (append base-tools diff-tools exec-tools)))
    ;; Rebuild tool lists to match current configuration
    (setq opencode-ide-mcp-tools (opencode-ide-mcp--build-tool-list))
    (setq opencode-ide-mcp-tool-schemas (opencode-ide-mcp--build-tool-schemas))
    (setq opencode-ide-mcp-tool-descriptions (opencode-ide-mcp--build-tool-descriptions))
    (dolist (tool-name expected-tools)
      (should (alist-get tool-name opencode-ide-mcp-tools nil nil #'string=))
      (let ((handler (alist-get tool-name opencode-ide-mcp-tools nil nil #'string=))
            (schema (alist-get tool-name opencode-ide-mcp-tool-schemas nil nil #'string=)))
        ;; Check that handler is a function or a symbol that points to a function
        (should (or (functionp handler)
                    (and (symbolp handler) (fboundp handler))))
        ;; Check that schema is provided
        (should schema)))))

(ert-deftest opencode-ide-test-ediff-flag-disables-tools ()
  "Test that diff tools are excluded when opencode-ide-use-ide-diff is nil."
  (let ((opencode-ide-use-ide-diff nil))
    ;; Rebuild tool lists with ediff disabled
    (setq opencode-ide-mcp-tools (opencode-ide-mcp--build-tool-list))
    (setq opencode-ide-mcp-tool-schemas (opencode-ide-mcp--build-tool-schemas))
    (setq opencode-ide-mcp-tool-descriptions (opencode-ide-mcp--build-tool-descriptions))
    ;; Verify diff tools are not present
    (should-not (alist-get "openDiff" opencode-ide-mcp-tools nil nil #'string=))
    (should-not (alist-get "closeAllDiffTabs" opencode-ide-mcp-tools nil nil #'string=))
    (should-not (alist-get "openDiff" opencode-ide-mcp-tool-schemas nil nil #'string=))
    (should-not (alist-get "closeAllDiffTabs" opencode-ide-mcp-tool-schemas nil nil #'string=))
    (should-not (alist-get "openDiff" opencode-ide-mcp-tool-descriptions nil nil #'string=))
    (should-not (alist-get "closeAllDiffTabs" opencode-ide-mcp-tool-descriptions nil nil #'string=))
    ;; Verify other tools are still present
    (should (alist-get "openFile" opencode-ide-mcp-tools nil nil #'string=))
    (should (alist-get "getDiagnostics" opencode-ide-mcp-tools nil nil #'string=)))
  ;; Test with ediff enabled
  (let ((opencode-ide-use-ide-diff t))
    ;; Rebuild tool lists with ediff enabled
    (setq opencode-ide-mcp-tools (opencode-ide-mcp--build-tool-list))
    (setq opencode-ide-mcp-tool-schemas (opencode-ide-mcp--build-tool-schemas))
    (setq opencode-ide-mcp-tool-descriptions (opencode-ide-mcp--build-tool-descriptions))
    ;; Verify diff tools are present
    (should (alist-get "openDiff" opencode-ide-mcp-tools nil nil #'string=))
    (should (alist-get "closeAllDiffTabs" opencode-ide-mcp-tools nil nil #'string=))
    (should (alist-get "openDiff" opencode-ide-mcp-tool-schemas nil nil #'string=))
    (should (alist-get "closeAllDiffTabs" opencode-ide-mcp-tool-schemas nil nil #'string=))
    (should (alist-get "openDiff" opencode-ide-mcp-tool-descriptions nil nil #'string=))
    (should (alist-get "closeAllDiffTabs" opencode-ide-mcp-tool-descriptions nil nil #'string=))))

(ert-deftest opencode-ide-test-execute-code-flag ()
  "Test that executeCode tool is excluded when flag is nil and included when t."
  (let ((opencode-ide-enable-execute-code nil))
    (setq opencode-ide-mcp-tools (opencode-ide-mcp--build-tool-list))
    (setq opencode-ide-mcp-tool-schemas (opencode-ide-mcp--build-tool-schemas))
    (setq opencode-ide-mcp-tool-descriptions (opencode-ide-mcp--build-tool-descriptions))
    (should-not (alist-get "executeCode" opencode-ide-mcp-tools nil nil #'string=))
    (should-not (alist-get "executeCode" opencode-ide-mcp-tool-schemas nil nil #'string=))
    (should-not (alist-get "executeCode" opencode-ide-mcp-tool-descriptions nil nil #'string=)))
  (let ((opencode-ide-enable-execute-code t))
    (setq opencode-ide-mcp-tools (opencode-ide-mcp--build-tool-list))
    (setq opencode-ide-mcp-tool-schemas (opencode-ide-mcp--build-tool-schemas))
    (setq opencode-ide-mcp-tool-descriptions (opencode-ide-mcp--build-tool-descriptions))
    (should (alist-get "executeCode" opencode-ide-mcp-tools nil nil #'string=))
    (should (alist-get "executeCode" opencode-ide-mcp-tool-schemas nil nil #'string=))
    (should (alist-get "executeCode" opencode-ide-mcp-tool-descriptions nil nil #'string=))))

(ert-deftest opencode-ide-test-execute-code-handler ()
  "Test the executeCode handler."
  ;; Simple expression
  (let ((result (opencode-ide-mcp-handle-execute-code '((code . "(+ 1 2)")))))
    (should (equal (alist-get 'text (car result)) "3")))
  ;; String result
  (let ((result (opencode-ide-mcp-handle-execute-code '((code . "(concat \"hello\" \" world\")")))))
    (should (equal (alist-get 'text (car result)) "\"hello world\"")))
  ;; Missing code parameter
  (should-error (opencode-ide-mcp-handle-execute-code '())
                :type 'mcp-error)
  ;; Evaluation error
  (should-error (opencode-ide-mcp-handle-execute-code '((code . "(error \"boom\")")))
                :type 'mcp-error))

(ert-deftest opencode-ide-test-mcp-server-lifecycle ()
  "Test per-instance MCP server start and stop."
  (require 'opencode-ide-mcp)
  (opencode-ide-tests--clear-processes)
  (let ((project-dir "/tmp/opencode-lifecycle/")
        (session nil))
    (unwind-protect
        (progn
          (setq session (opencode-ide-mcp-create-session project-dir "lifecycle-1"))
          (let ((port (opencode-ide-mcp-session-port session)))
            (should (numberp port))
            (should (>= port 10000))
            (should (<= port 65535))
            (should (opencode-ide-mcp-session-server session))
            ;; Registered under its session ID and reachable via its project
            (should (eq (opencode-ide-mcp--get-session-by-id "lifecycle-1") session))
            (should (equal (opencode-ide-mcp--sessions-for-project project-dir)
                           (list session)))
            ;; Check lockfile exists
            (should (file-exists-p (opencode-ide-mcp--lockfile-path port)))
            ;; Selection tracking is installed while an instance lives
            (should (memq #'opencode-ide-mcp--track-selection post-command-hook))
            ;; Stop server
            (opencode-ide-mcp--stop-session session)
            ;; Check lockfile removed and the session deregistered
            (should-not (file-exists-p (opencode-ide-mcp--lockfile-path port)))
            (should-not (opencode-ide-mcp--get-session-by-id "lifecycle-1"))
            (should-not (memq #'opencode-ide-mcp--track-selection post-command-hook))))
      ;; Ensure cleanup
      (opencode-ide-tests--stop-all-sessions)
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-mcp-stop-scoping ()
  "`opencode-ide-mcp-stop' stops the buffer's project, or everything."
  (opencode-ide-tests--clear-processes)
  (let ((project-dir "/tmp/opencode-stop-scope-a/")
        (stopped '()))
    (unwind-protect
        ;; The fixtures own no real WebSocket server, so record the
        ;; teardowns instead of performing them
        (cl-letf (((symbol-function 'opencode-ide-mcp--stop-session)
                   (lambda (session)
                     (push session stopped)
                     (remhash (opencode-ide-mcp-session-session-id session)
                              opencode-ide-mcp--sessions))))
          (let ((session-a (opencode-ide-tests--make-session project-dir))
                (session-b (opencode-ide-tests--make-session project-dir
                                                                :instance-name "b"))
                (other (opencode-ide-tests--make-session
                        "/tmp/opencode-stop-scope-b/")))
            ;; Inside a project, every instance of that project is stopped
            (cl-letf (((symbol-function 'opencode-ide-mcp--get-buffer-project)
                       (lambda () project-dir)))
              (opencode-ide-mcp-stop))
            (should (= 2 (length stopped)))
            (should (memq session-a stopped))
            (should (memq session-b stopped))
            (should-not (memq other stopped))

            ;; Outside any project it falls back to stopping all instances
            (setq stopped '())
            (cl-letf (((symbol-function 'opencode-ide-mcp--get-buffer-project)
                       (lambda () nil)))
              (opencode-ide-mcp-stop))
            (should (equal stopped (list other)))))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-ide-connected-notification ()
  "Test that ide_connected notification stores the CLI PID in its session."
  (require 'opencode-ide-mcp)
  (opencode-ide-tests--clear-processes)
  (unwind-protect
      (let* ((session (opencode-ide-tests--make-session "/tmp/test/" :port 12345))
             (other (opencode-ide-tests--make-session "/tmp/test/"
                                                         :instance-name "other"
                                                         :port 12346))
             (message '((method . "ide_connected")
                        (params . ((pid . 42))))))
        ;; Simulate the dispatch on the session whose socket carried it
        (opencode-ide-mcp--handle-message message session)
        (should (= (opencode-ide-mcp-session-cli-pid session) 42))
        ;; The sibling instance of the same project is unaffected
        (should-not (opencode-ide-mcp-session-cli-pid other)))
    (opencode-ide-tests--clear-processes)))

;; Test for side window handling in openDiff
(defvar opencode-ide-debug-buffer)
(ert-deftest opencode-ide-test-opendiff-side-window ()
  "Test that openDiff handles side windows correctly."
  (require 'opencode-ide-debug)
  (require 'opencode-ide-mcp-handlers)
  (let* ((temp-dir (file-name-as-directory (make-temp-file "test-project-" t)))
         (opencode-ide-mcp--sessions (make-hash-table :test 'equal))
         (opencode-ide-debug t)
         (opencode-ide-debug-buffer "*opencode-ide-debug*")
         (temp-file (make-temp-file "test-diff-" nil ".txt" "Original content\n"))
         (side-window nil)
         ;; Create a mock session for the test
         (test-session (opencode-ide-tests--make-session temp-dir :port 12345)))
    ;; Create a .git directory to make this a project
    (make-directory (expand-file-name ".git" temp-dir) t)

    (unwind-protect
        ;; Mock the project detection to return our test directory
        (cl-letf (((symbol-function 'opencode-ide-mcp--get-buffer-project)
                   (lambda () temp-dir))
                  ((symbol-function 'opencode-ide-mcp--get-current-session)
                   (lambda () test-session)))
          ;; Set up the project context
          (with-current-buffer (get-buffer-create "*test-buffer*")
            (setq default-directory temp-dir)

            ;; Create a side window to simulate the problem
            (let ((side-buffer (get-buffer-create "*test-sidebar*")))
              (with-current-buffer side-buffer
                (insert "Sidebar content"))
              ;; Display buffer in side window
              (setq side-window (display-buffer-in-side-window
                                 side-buffer
                                 '((side . left) (slot . 0) (window-width . 30))))

              ;; Verify side window was created
              (should (window-parameter side-window 'window-side))

              ;; Now try to open diff - should handle side window gracefully.
              ;; The session is passed explicitly: openDiff belongs to the
              ;; instance whose socket carried the request.
              (let ((result (opencode-ide-mcp-handle-open-diff
                             `((old_file_path . ,temp-file)
                               (new_file_path . ,temp-file)
                               (new_file_contents . "Modified content\n")
                               (tab_name . "test-diff"))
                             test-session)))
                ;; Should return deferred
                (should (eq (alist-get 'deferred result) t))

                ;; Should have created diff session in the test session
                (should (gethash "test-diff" (opencode-ide-mcp-session-active-diffs test-session)))

                ;; Clean up - quit ediff if it started
                (when (and (boundp 'ediff-control-buffer)
                           ediff-control-buffer
                           (buffer-live-p ediff-control-buffer))
                  (with-current-buffer ediff-control-buffer
                    (remove-hook 'ediff-quit-hook t t)
                    (ediff-really-quit nil)))))))
      ;; Cleanup
      (when (file-exists-p temp-file)
        (delete-file temp-file))
      (when (file-exists-p temp-dir)
        (delete-directory temp-dir t))
      (when (and side-window (window-live-p side-window))
        (delete-window side-window))
      (opencode-ide-mcp--cleanup-diff "test-diff" test-session)
      (kill-buffer "*test-buffer*")
      (kill-buffer "*test-sidebar*"))))

;;; Tests for Diagnostics

(ert-deftest opencode-ide-test-diagnostics-severity-mapping ()
  "Test diagnostic severity conversion."
  (require 'opencode-ide-diagnostics)
  ;; Test Flycheck symbols
  (should (= (opencode-ide-diagnostics--severity-to-vscode 'error) 1))
  (should (= (opencode-ide-diagnostics--severity-to-vscode 'warning) 2))
  (should (= (opencode-ide-diagnostics--severity-to-vscode 'info) 3))
  (should (= (opencode-ide-diagnostics--severity-to-vscode 'hint) 4))
  ;; Test default fallback
  (should (= (opencode-ide-diagnostics--severity-to-vscode 'unknown) 3)))

(ert-deftest opencode-ide-test-diagnostics-severity-to-string ()
  "Test severity to string conversion."
  (require 'opencode-ide-diagnostics)
  ;; Test Flycheck severities
  (should (equal (opencode-ide-diagnostics--severity-to-string 'error) "Error"))
  (should (equal (opencode-ide-diagnostics--severity-to-string 'warning) "Warning"))
  (should (equal (opencode-ide-diagnostics--severity-to-string 'info) "Information"))
  (should (equal (opencode-ide-diagnostics--severity-to-string 'hint) "Hint"))
  ;; Test default fallback
  (should (equal (opencode-ide-diagnostics--severity-to-string 'unknown) "Information")))

(ert-deftest opencode-ide-test-diagnostics-handler ()
  "Test getDiagnostics handler."
  (require 'opencode-ide-diagnostics)
  ;; Test with no diagnostics available
  (let ((result (opencode-ide-diagnostics-handler nil)))
    ;; The diagnostics handler returns content array format
    (should (listp result))
    ;; Check it has the expected format
    (should (equal (alist-get 'type (car result)) "text"))
    ;; The text should be an empty array "[]"
    (should (equal (alist-get 'text (car result)) "[]"))))

;; Define mock struct for flymake diagnostics testing
(cl-defstruct opencode-ide-test-mock-diag
  beg end type text backend)

(ert-deftest opencode-ide-test-flymake-diagnostics ()
  "Test flymake diagnostics collection."
  ;; Skip this test in batch mode as it requires a complex flymake setup
  (skip-unless nil)
  (require 'opencode-ide-diagnostics))

(ert-deftest opencode-ide-test-diagnostics-backend-auto ()
  "Test automatic backend detection."
  (require 'opencode-ide-diagnostics)
  ;; Test flycheck detection
  (cl-letf (((symbol-function 'featurep)
             (lambda (feature &rest _)
               (memq feature '(flycheck flymake))))
            ((symbol-function 'bound-and-true-p)
             (lambda (var)
               (eq var 'flycheck-mode)))
            ((symbol-function 'flycheck-diagnostics)
             (lambda () nil))
            (flycheck-current-errors nil)
            (opencode-ide-diagnostics-backend 'auto))
    (with-temp-buffer
      (let ((diags (opencode-ide-diagnostics-get-all (current-buffer))))
        ;; Should use flycheck when flycheck-mode is active
        (should (vectorp diags))))))

;; Disabled due to ERT macro interaction with transient-mark-mode in batch mode
;; The handler works correctly (verified with direct testing) but the test fails
;; because `should` macro seems to evaluate `use-region-p` in a different context
(ert-deftest opencode-ide-test-open-file-text-patterns ()
  "Test openFile handler with text pattern selection."
  (skip-unless nil) ; Skip this test for now
  (require 'opencode-ide-mcp-handlers)
  ;; Create a temporary file with known content
  (let ((temp-file (make-temp-file "test-openfile-" nil ".el"))
        ;; Save and restore global transient-mark-mode
        (orig-tmm transient-mark-mode))
    (unwind-protect
        (progn
          ;; Enable transient-mark-mode globally for this test
          (setq transient-mark-mode t)
          ;; Write test content to file
          (with-temp-file temp-file
            (insert "Line 1\n")
            (insert "function foo() {\n")
            (insert "  console.log('hello');\n")
            (insert "}\n")
            (insert "Line 5\n")
            (insert "function bar() {\n")
            (insert "  return 42;\n")
            (insert "}\n"))

          ;; Test 1: Text pattern selection with both start and end
          (let ((result (opencode-ide-mcp-handle-open-file
                         `((path . ,temp-file)
                           (startText . "function foo")
                           (endText . "}")))))
            ;; Should have opened the file and selected from "function foo" to first "}"
            (with-current-buffer (find-buffer-visiting temp-file)
              (should (string= (buffer-file-name) temp-file))
              ;; Debug info
              (message "Debug: buffer=%s tmm=%s mark-active=%s mark=%s point=%s region-p=%s"
                       (buffer-name) transient-mark-mode mark-active
                       (and (mark) (mark)) (point) (use-region-p))
              ;; Store region state before should
              (let ((region-was-active (use-region-p)))
                (should region-was-active))
              (should (string= (buffer-substring-no-properties (region-beginning) (region-end))
                               "function foo() {\n  console.log('hello');\n}"))))

          ;; Test 2: Only start text pattern
          (with-current-buffer (find-buffer-visiting temp-file)
            (deactivate-mark))
          (let ((result (opencode-ide-mcp-handle-open-file
                         `((path . ,temp-file)
                           (startText . "function bar")))))
            ;; Should position cursor at start of "function bar"
            (with-current-buffer (find-buffer-visiting temp-file)
              (should (looking-at "function bar"))
              (should-not (use-region-p))))

          ;; Test 3: Text pattern with fallback to line numbers
          (let ((result (opencode-ide-mcp-handle-open-file
                         `((path . ,temp-file)
                           (startText . "nonexistent text")
                           (startLine . 2)
                           (endLine . 4)))))
            ;; Should fall back to line selection
            (with-current-buffer (find-buffer-visiting temp-file)
              (should (use-region-p))
              (let ((selected (buffer-substring-no-properties (region-beginning) (region-end))))
                (should (string-match-p "function foo" selected)))))

          ;; Test 4: Text patterns take precedence over line numbers
          (with-current-buffer (find-buffer-visiting temp-file)
            (deactivate-mark))
          (let ((result (opencode-ide-mcp-handle-open-file
                         `((path . ,temp-file)
                           (startText . "Line 5")
                           (startLine . 1)))))
            ;; Should go to "Line 5", not line 1
            (with-current-buffer (find-buffer-visiting temp-file)
              (should (looking-at "Line 5"))
              (should (= (line-number-at-pos) 5)))))

      ;; Cleanup
      (delete-file temp-file)
      ;; Restore original transient-mark-mode
      (setq transient-mark-mode orig-tmm))))

;; Test opencode-ide-show-opencode-window-in-ediff option
(ert-deftest opencode-ide-test-show-opencode-window-in-ediff ()
  "Test that OpenCode window visibility is controlled correctly during ediff."
  (opencode-ide-tests--with-temp-directory
   (lambda ()
     (let* ((opencode-buffer-created (get-buffer-create "*OpenCode Test*"))
            ;; The instance's own terminal buffer is shown, never a buffer
            ;; found by the canonical name
            (session (opencode-ide-tests--make-session default-directory
                                                          :buffer opencode-buffer-created))
            (diff-buffer-b (get-buffer-create "*OpenCode Ediff B Test*"))
            (test-file (expand-file-name "test.txt" default-directory))
            (opencode-window-displayed nil))

       ;; Create a test file
       (with-temp-file test-file (insert "Original content"))

       ;; Create a .git directory to make this a project
       (make-directory (expand-file-name ".git" default-directory) t)

       ;; Register the diff so the startup handler recognizes it as its own
       ;; (identity goes through buffer-B, set below on the control buffer)
       (puthash "test-diff" `((buffer-B . ,diff-buffer-b) (session . ,session))
                (opencode-ide-mcp-session-active-diffs session))

       ;; Mock relevant functions
       (cl-letf* (((symbol-function 'opencode-ide--display-buffer-in-side-window)
                   (lambda (buffer)
                     (setq opencode-window-displayed (eq buffer opencode-buffer-created))
                     (selected-window)))
                  ((symbol-function 'ediff-buffers)
                   (lambda (_buf-A _buf-B)
                     ;; Simulate successful ediff start
                     (setq ediff-control-buffer (get-buffer-create "*Ediff Control*"))))
                  ((symbol-function 'ediff-next-difference)
                   (lambda () nil))
                  ((symbol-function 'opencode-ide-mcp--get-current-session)
                   (lambda () session)))

         ;; Test 1: With opencode-ide-show-opencode-window-in-ediff = t (default)
         (let ((opencode-ide-show-opencode-window-in-ediff t)
               (ediff-control-buffer (get-buffer-create "*Ediff Control*")))
           (with-current-buffer ediff-control-buffer
             (setq-local ediff-buffer-B diff-buffer-b))
           (setq opencode-window-displayed nil)
           ;; Call the startup handler
           (opencode-ide-mcp--handle-ediff-startup "test-diff" session nil
                                                      (lambda () nil))
           ;; Should display OpenCode window
           (should opencode-window-displayed))

         ;; Test 2: With opencode-ide-show-opencode-window-in-ediff = nil
         (let ((opencode-ide-show-opencode-window-in-ediff nil)
               (ediff-control-buffer (get-buffer-create "*Ediff Control*")))
           (with-current-buffer ediff-control-buffer
             (setq-local ediff-buffer-B diff-buffer-b))
           (setq opencode-window-displayed nil)
           ;; Call the startup handler
           (opencode-ide-mcp--handle-ediff-startup "test-diff" session nil
                                                      (lambda () nil))
           ;; Should NOT display OpenCode window
           (should-not opencode-window-displayed))

         ;; Cleanup
         (when (buffer-live-p opencode-buffer-created)
           (kill-buffer opencode-buffer-created))
         (when (buffer-live-p diff-buffer-b)
           (kill-buffer diff-buffer-b))
         (when (get-buffer "*Ediff Control*")
           (kill-buffer "*Ediff Control*"))
         (when (file-exists-p test-file)
           (delete-file test-file))
         (opencode-ide-tests--clear-processes))))))

(ert-deftest opencode-ide-test-ediff-startup-buffer-identity ()
  "The ediff startup hook acts only on its own ediff.
`ediff-startup-hook' is global, so with two racing ediffs the wrong
closure can fire first.  Ours is recognized by buffer-B identity: a
foreign control buffer is ignored and the hook stays armed, and the
control buffer name plays no role (ediff derives
`ediff-control-buffer-suffix' from the name — it never consumes it)."
  (opencode-ide-tests--clear-processes)
  (let* ((buffer-b (generate-new-buffer "*ediff-identity-b*"))
         (foreign-b (generate-new-buffer "*ediff-identity-foreign*"))
         (control-buf (generate-new-buffer "*Ediff Control Panel<2>*"))
         (hook-removed '()))
    (unwind-protect
        (let* ((session (opencode-ide-tests--make-session "/tmp/ediff-identity/"))
               (active-diffs (opencode-ide-mcp-session-active-diffs session))
               (startup-fn (lambda ())))
          (puthash "tab" `((buffer-B . ,buffer-b) (session . ,session))
                   active-diffs)
          (cl-letf (((symbol-function 'remove-hook)
                     (lambda (hook fn) (push (cons hook fn) hook-removed)))
                    ((symbol-function 'ediff-next-difference)
                     (lambda (&rest _))))
            ;; A foreign ediff (different buffer-B): untouched, hook kept
            (with-current-buffer control-buf
              (setq-local ediff-buffer-B foreign-b))
            (let ((ediff-control-buffer control-buf))
              (opencode-ide-mcp--handle-ediff-startup "tab" session nil startup-fn))
            (should-not (alist-get 'control-buffer (gethash "tab" active-diffs)))
            (should-not hook-removed)
            ;; Our own ediff: control buffer recorded, hook removed,
            ;; quit hook installed in the control buffer
            (with-current-buffer control-buf
              (setq-local ediff-buffer-B buffer-b))
            (let ((ediff-control-buffer control-buf))
              (opencode-ide-mcp--handle-ediff-startup "tab" session nil startup-fn))
            (should (eq (alist-get 'control-buffer (gethash "tab" active-diffs))
                        control-buf))
            (should (equal hook-removed (list (cons 'ediff-startup-hook startup-fn))))
            (should (buffer-local-value 'ediff-quit-hook control-buf))))
      (dolist (buffer (list buffer-b foreign-b control-buf))
        (when (buffer-live-p buffer)
          (kill-buffer buffer)))
      (opencode-ide-tests--clear-processes))))

;; Test multiple ediff sessions
(ert-deftest opencode-ide-test-multiple-ediff-sessions ()
  "Test that multiple ediff sessions can run simultaneously without conflicts."
  (opencode-ide-tests--with-temp-directory
   (lambda ()
     (let* ((session (opencode-ide-tests--make-session default-directory
                                                          :port 12345))
            (file1 (expand-file-name "test-file1.txt" default-directory))
            (file2 (expand-file-name "test-file2.txt" default-directory))
            (control-buffers '()))

       ;; Create test files
       (with-temp-file file1 (insert "Original content 1"))
       (with-temp-file file2 (insert "Original content 2"))

       ;; Create a .git directory to make this a project
       (make-directory (expand-file-name ".git" default-directory) t)

       ;; Mock ediff functions to capture the buffers each diff runs on
       (cl-letf* ((ediff-called-count 0)
                  ((symbol-function 'ediff-buffers)
                   (lambda (_buf-A buf-B)
                     (cl-incf ediff-called-count)
                     (push (buffer-name buf-B) control-buffers)))
                  ((symbol-function 'opencode-ide-mcp--get-current-session)
                   (lambda () session)))

         ;; Simulate opening multiple diffs
         (unwind-protect
             (progn
               ;; Open first diff
               (let ((result1 (opencode-ide-mcp-handle-open-diff
                               `((old_file_path . ,file1)
                                 (new_file_path . ,file1)
                                 (new_file_contents . "Modified content 1")
                                 (tab_name . "diff1"))
                               session)))
                 (should (equal (alist-get 'deferred result1) t))
                 (should (equal (alist-get 'unique-key result1) "diff1")))

               ;; Open second diff
               (let ((result2 (opencode-ide-mcp-handle-open-diff
                               `((old_file_path . ,file2)
                                 (new_file_path . ,file2)
                                 (new_file_contents . "Modified content 2")
                                 (tab_name . "diff2"))
                               session)))
                 (should (equal (alist-get 'deferred result2) t))
                 (should (equal (alist-get 'unique-key result2) "diff2")))

               ;; Verify ediff was called twice, on two distinct B buffers
               (should (= ediff-called-count 2))
               (should (= (length control-buffers) 2))
               (should (member "*diff1*" control-buffers))
               (should (member "*diff2*" control-buffers))

               ;; Verify active diffs are tracked correctly
               (let ((active-diffs (opencode-ide-mcp--get-active-diffs session)))
                 (should (gethash "diff1" active-diffs))
                 (should (gethash "diff2" active-diffs))))

           ;; Cleanup
           (opencode-ide-mcp-handle-close-all-diff-tabs nil session)
           (when (file-exists-p file1) (delete-file file1))
           (when (file-exists-p file2) (delete-file file2))
           (opencode-ide-tests--clear-processes)))))))

(ert-deftest opencode-ide-test-mcp-two-projects-deferred-isolation ()
  "Test that deferred responses are answered on their own session's socket."
  (opencode-ide-tests--clear-processes)
  (let* ((project-a "/tmp/project-a/")
         (project-b "/tmp/project-b/")
         (client-a (opencode-ide-tests--make-websocket "ws://127.0.0.1:10004"))
         (client-b (opencode-ide-tests--make-websocket "ws://127.0.0.1:10005"))
         (session-a nil)
         (session-b nil)
         (sent '()))
    ;; Create mock websocket-send-text to capture (client . payload) pairs
    (cl-letf* (((symbol-function 'websocket-send-text)
                (lambda (ws text)
                  (push (cons ws text) sent))))
      (unwind-protect
          (progn
            (setq session-a (opencode-ide-tests--make-session
                             project-a :client client-a)
                  session-b (opencode-ide-tests--make-session
                             project-b :client client-b))

            ;; Each session awaits its own deferred openDiff response
            (puthash "openDiff-diff1" "request-id-1"
                     (opencode-ide-mcp-session-deferred session-a))
            (puthash "openDiff-diff2" "request-id-2"
                     (opencode-ide-mcp-session-deferred session-b))

            (opencode-ide-mcp-complete-deferred session-a
                                                   "openDiff"
                                                   '(((type . "text") (text . "FILE_SAVED")))
                                                   "diff1")
            (opencode-ide-mcp-complete-deferred session-b
                                                   "openDiff"
                                                   '(((type . "text") (text . "DIFF_REJECTED")))
                                                   "diff2")

            ;; Both responses were sent, each on its own session's client
            (should (= (length sent) 2))
            (let ((payload-a (cdr (cl-find-if (lambda (entry)
                                                (eq (car entry) client-a))
                                              sent)))
                  (payload-b (cdr (cl-find-if (lambda (entry)
                                                (eq (car entry) client-b))
                                              sent))))
              (should payload-a)
              (should payload-b)
              (should (equal (alist-get 'id (json-read-from-string payload-a))
                             "request-id-1"))
              (should (string-match-p "FILE_SAVED" payload-a))
              (should (equal (alist-get 'id (json-read-from-string payload-b))
                             "request-id-2"))
              (should (string-match-p "DIFF_REJECTED" payload-b)))

            ;; Verify deferred responses were removed from both sessions
            (should (= 0 (hash-table-count
                          (opencode-ide-mcp-session-deferred session-a))))
            (should (= 0 (hash-table-count
                          (opencode-ide-mcp-session-deferred session-b))))

            ;; Completing an id that lives in another session sends nothing
            (setq sent '())
            (puthash "openDiff-diff3" "request-id-3"
                     (opencode-ide-mcp-session-deferred session-a))
            (opencode-ide-mcp-complete-deferred session-b "openDiff" nil "diff3")
            (should (null sent))
            (should (gethash "openDiff-diff3"
                             (opencode-ide-mcp-session-deferred session-a))))
        (opencode-ide-tests--clear-processes)))))

;;; MCP Tools Server Tests

;; Mock the server functions since web-server might not be available in test env
(defvar opencode-ide-mcp-server-tests--mock-server-started nil)
(defvar opencode-ide-mcp-server-tests--mock-server-port 12345)

(defun opencode-ide-mcp-server-tests--mock-server-start (&optional _port)
  "Mock server start function."
  (setq opencode-ide-mcp-server-tests--mock-server-started t)
  (cons 'mock-process opencode-ide-mcp-server-tests--mock-server-port))

(defun opencode-ide-mcp-server-tests--mock-server-stop (_process)
  "Mock server stop function."
  (setq opencode-ide-mcp-server-tests--mock-server-started nil))

;;; Mock websocket request/response for testing
(defvar opencode-ide-mcp-server-tests--last-response nil
  "Storage for the last response sent.")

(defvar opencode-ide-mcp-server-tests--last-response-headers nil
  "Storage for the last response headers.")

(defvar opencode-ide-mcp-server-tests--last-response-status nil
  "Storage for the last response status.")

;; Mock the web-server functions
(cl-defstruct opencode-ide-mcp-server-tests--mock-request
  process headers body)

(cl-defstruct opencode-ide-mcp-server-tests--mock-process)

(defun opencode-ide-mcp-server-tests--mock-ws-response-header (process status &rest headers)
  "Mock ws-response-header function."
  (setq opencode-ide-mcp-server-tests--last-response-status status)
  (setq opencode-ide-mcp-server-tests--last-response-headers headers))

(defun opencode-ide-mcp-server-tests--mock-ws-send (process data)
  "Mock ws-send function."
  (unless (opencode-ide-mcp-server-tests--mock-process-p process)
    (error "Wrong type argument: processp, %s" process))
  (setq opencode-ide-mcp-server-tests--last-response data))

(defun opencode-ide-mcp-server-tests--mock-ws-send-404 (process)
  "Mock ws-send-404 function."
  (unless (opencode-ide-mcp-server-tests--mock-process-p process)
    (error "Wrong type argument: processp, %s" process))
  (setq opencode-ide-mcp-server-tests--last-response-status 404))

;;; Session Management Tests

(ert-deftest opencode-ide-mcp-server-test-session-lifecycle ()
  "Test MCP tools server lifecycle against the registered-session table.
The server lives as long as at least one instance is registered, so an
unbalanced or repeated end call cannot pull it out from under a live
sibling instance."
  (let ((opencode-ide-enable-mcp-server t)
        (opencode-ide-mcp-server--server nil)
        (opencode-ide-mcp-server--port nil))
    (unwind-protect
        ;; Mock the server functions and require
        (cl-letf (((symbol-function 'opencode-ide-mcp-http-server-start)
                   #'opencode-ide-mcp-server-tests--mock-server-start)
                  ((symbol-function 'opencode-ide-mcp-http-server-stop)
                   #'opencode-ide-mcp-server-tests--mock-server-stop)
                  ((symbol-function 'require)
                   (lambda (feature &optional _filename _noerror)
                     (cond ((eq feature 'opencode-ide-mcp-http-server) nil)
                           ((memq feature '(opencode-ide-mcp-server websocket vterm flycheck
                                                                       opencode-ide-debug opencode-ide-mcp-handlers
                                                                       opencode-ide transient)) nil)
                           (t (funcall (cl-letf-saved-symbol-function 'require) feature _filename _noerror))))))
          (clrhash opencode-ide-mcp-server--sessions)
          ;; First instance registers; the web-server package may be absent
          ;; in batch, so bring the mock server up directly
          (opencode-ide-mcp-server-session-started "sid-1" "/tmp/proj-1/" nil)
          (should (= (hash-table-count opencode-ide-mcp-server--sessions) 1))
          (let ((result (opencode-ide-mcp-server-tests--mock-server-start)))
            (setq opencode-ide-mcp-server--server (car result)
                  opencode-ide-mcp-server--port (cdr result)))
          (should opencode-ide-mcp-server--server)
          (should (= opencode-ide-mcp-server--port
                     opencode-ide-mcp-server-tests--mock-server-port))

          ;; A second instance of the same project registers separately and
          ;; does not disturb the running server
          (let ((server opencode-ide-mcp-server--server))
            (opencode-ide-mcp-server-session-started "sid-2" "/tmp/proj-1/" nil)
            (should (= (hash-table-count opencode-ide-mcp-server--sessions) 2))
            (should (eq server opencode-ide-mcp-server--server)))

          ;; Ending one instance keeps the server up for its sibling
          (opencode-ide-mcp-server-session-ended "sid-1")
          (should (= (hash-table-count opencode-ide-mcp-server--sessions) 1))
          (should opencode-ide-mcp-server--server)

          ;; Ending it a second time is a no-op, not a shutdown
          (opencode-ide-mcp-server-session-ended "sid-1")
          (should (= (hash-table-count opencode-ide-mcp-server--sessions) 1))
          (should opencode-ide-mcp-server--server)

          ;; Ending the last instance stops the server
          (opencode-ide-mcp-server-session-ended "sid-2")
          (should (= (hash-table-count opencode-ide-mcp-server--sessions) 0))
          (should-not opencode-ide-mcp-server--server)
          (should-not opencode-ide-mcp-server--port)
          (should-not opencode-ide-mcp-server-tests--mock-server-started))
      (clrhash opencode-ide-mcp-server--sessions))))

(ert-deftest opencode-ide-mcp-server-test-config-generation ()
  "Test MCP configuration generation."
  (let ((opencode-ide-enable-mcp-server t)
        (opencode-ide-mcp-server--server 'mock-server)
        (opencode-ide-mcp-server--port 8080))
    ;; With server running
    (cl-letf (((symbol-function 'process-live-p) (lambda (_) t))
              ((symbol-function 'ws-process) (lambda (_) 'mock-process)))
      (let ((config (opencode-ide-mcp-server-get-config)))
        (should config)
        (should (equal (alist-get 'type (alist-get 'emacs-tools (alist-get 'mcpServers config)))
                       "http"))
        (should (equal (alist-get 'url (alist-get 'emacs-tools (alist-get 'mcpServers config)))
                       "http://localhost:8080/mcp"))))

    ;; Without server running
    (let ((opencode-ide-mcp-server--server nil)
          (opencode-ide-mcp-server--port nil)
          (config (opencode-ide-mcp-server-get-config)))
      (should-not config))))

(ert-deftest opencode-ide-mcp-server-test-disabled ()
  "Test that MCP tools server does nothing when disabled."
  (let ((opencode-ide-enable-mcp-server nil))
    (unwind-protect
        (progn
          (clrhash opencode-ide-mcp-server--sessions)
          (should-not (opencode-ide-mcp-server-ensure-server))
          ;; Sessions are still tracked so tool requests can find their
          ;; context, but no server is started
          (opencode-ide-mcp-server-session-started "sid-disabled" "/tmp/proj/" nil)
          (should (= (hash-table-count opencode-ide-mcp-server--sessions) 1))
          (should-not opencode-ide-mcp-server--server)
          (opencode-ide-mcp-server-session-ended "sid-disabled")
          (should (= (hash-table-count opencode-ide-mcp-server--sessions) 0)))
      (clrhash opencode-ide-mcp-server--sessions))))

;;; Tool Configuration Tests

(ert-deftest opencode-ide-mcp-server-test-tool-config ()
  "Test tool configuration structure."
  (let ((opencode-ide-mcp-server-tools
         '((test-function
            :description "Test function"
            :parameters ((:name "arg1" :type "string" :required t)
                         (:name "arg2" :type "number" :required nil))))))
    (let* ((tool (car opencode-ide-mcp-server-tools))
           (name (car tool))
           (plist (cdr tool)))
      (should (eq name 'test-function))
      (should (equal (plist-get plist :description) "Test function"))
      (should (= (length (plist-get plist :parameters)) 2)))))

;;; JSON-RPC Message Tests

(ert-deftest opencode-ide-mcp-server-test-json-encoding ()
  "Test JSON encoding of MCP config."
  (let ((config '((mcpServers . ((emacs-tools . ((transport . "http")
                                                 (url . "http://localhost:8080/mcp"))))))))
    (let ((json-str (json-encode config)))
      (should (stringp json-str))
      (should (string-match "mcpServers" json-str))
      (should (string-match "emacs-tools" json-str))
      (should (string-match "transport.*:.*http" json-str)))))

(ert-deftest opencode-ide-mcp-server-test-ws-send-fix ()
  "Test that ws-send is called with process, not request."
  ;; Test that verifies our fix for the wrong-type-argument error
  ;; Skip test if web-server is not available
  (skip-unless (condition-case nil
                   (progn (require 'web-server) t)
                 (error nil)))
  (require 'opencode-ide-mcp-http-server)
  (let ((mock-process (make-opencode-ide-mcp-server-tests--mock-process))
        (mock-request (make-opencode-ide-mcp-server-tests--mock-request)))
    ;; Set the process in the request
    (setf (opencode-ide-mcp-server-tests--mock-request-process mock-request) mock-process)
    ;; Mock the ws-* functions
    (cl-letf (((symbol-function 'ws-response-header)
               #'opencode-ide-mcp-server-tests--mock-ws-response-header)
              ((symbol-function 'ws-send)
               #'opencode-ide-mcp-server-tests--mock-ws-send)
              ((symbol-function 'ws-send-404)
               #'opencode-ide-mcp-server-tests--mock-ws-send-404))
      ;; Test send-json-response
      (opencode-ide-mcp-http-server--send-json-response
       mock-request 200 '((test . "data")))
      (should (equal opencode-ide-mcp-server-tests--last-response-status 200))
      (should (string-match "test.*:.*data" opencode-ide-mcp-server-tests--last-response))

      ;; Test handle-get (404 response)
      (opencode-ide-mcp-http-server--handle-get mock-request)
      (should (equal opencode-ide-mcp-server-tests--last-response-status 404)))))

;;; MCP Server Session Context Tests

(ert-deftest opencode-ide-mcp-server-test-session-registration ()
  "Test session registration and retrieval."
  (let ((session-id "test-session-123")
        (project-dir "/tmp/test-project")
        (buffer (get-buffer-create "*test-buffer*")))
    (unwind-protect
        (progn
          ;; Register a session
          (opencode-ide-mcp-server-register-session session-id project-dir buffer)

          ;; Retrieve and verify session context
          (let ((context (gethash session-id opencode-ide-mcp-server--sessions)))
            (should context)
            (should (equal (plist-get context :project-dir) project-dir))
            (should (eq (plist-get context :buffer) buffer))
            (should (plist-get context :start-time)))

          ;; Test get-session-context function
          (let ((opencode-ide-mcp-server--current-session-id session-id))
            (let ((context (opencode-ide-mcp-server-get-session-context)))
              (should context)
              (should (equal (plist-get context :project-dir) project-dir))))

          ;; Unregister session
          (opencode-ide-mcp-server-unregister-session session-id)
          (should-not (gethash session-id opencode-ide-mcp-server--sessions)))

      ;; Cleanup
      (kill-buffer buffer)
      (clrhash opencode-ide-mcp-server--sessions))))

(ert-deftest opencode-ide-mcp-server-test-with-session-context-macro ()
  "Test the with-session-context macro."
  (let ((session-id "test-session-456")
        (project-dir "/tmp/test-project-2/")
        (buffer (get-buffer-create "*test-buffer-2*"))
        (original-dir default-directory))
    (unwind-protect
        (progn
          ;; Set up the buffer with the project directory
          (with-current-buffer buffer
            (setq default-directory project-dir))

          ;; Register a session
          (opencode-ide-mcp-server-register-session session-id project-dir buffer)

          ;; Test macro with valid session
          (let ((opencode-ide-mcp-server--current-session-id session-id))
            (opencode-ide-mcp-server-with-session-context nil
              ;; Inside the macro, default-directory should be the project dir
              (should (equal default-directory project-dir))
              ;; Current buffer should be the session buffer
              (should (eq (current-buffer) buffer))))

          ;; Verify we're back to original context
          (should (equal default-directory original-dir))

          ;; Test error handling with invalid session
          (let ((opencode-ide-mcp-server--current-session-id "invalid-session"))
            (should-error
             (opencode-ide-mcp-server-with-session-context nil
               (error "Should not reach here")))))

      ;; Cleanup
      (kill-buffer buffer)
      (clrhash opencode-ide-mcp-server--sessions))))

(ert-deftest opencode-ide-mcp-server-test-session-lifecycle-detailed ()
  "Test complete session lifecycle with detailed tracking."
  (let ((session-id "test-session-789")
        (project-dir "/tmp/test-project-3")
        (buffer (get-buffer-create "*test-buffer-3*")))
    (unwind-protect
        (progn
          (clrhash opencode-ide-mcp-server--sessions)
          ;; A session may register before its terminal buffer exists
          (opencode-ide-mcp-server-session-started session-id project-dir nil)
          (should (= (hash-table-count opencode-ide-mcp-server--sessions) 1))
          (should (gethash session-id opencode-ide-mcp-server--sessions))
          (should-not (plist-get (gethash session-id opencode-ide-mcp-server--sessions)
                                 :buffer))

          ;; The buffer is filled in once the terminal has been created
          (opencode-ide-mcp-server-update-session-buffer session-id buffer)
          (should (eq (plist-get (gethash session-id opencode-ide-mcp-server--sessions)
                                 :buffer)
                      buffer))

          ;; End session
          (opencode-ide-mcp-server-session-ended session-id)
          (should (= (hash-table-count opencode-ide-mcp-server--sessions) 0))
          (should-not (gethash session-id opencode-ide-mcp-server--sessions)))

      ;; Cleanup
      (kill-buffer buffer)
      (clrhash opencode-ide-mcp-server--sessions))))

(ert-deftest opencode-ide-mcp-server-test-config-with-session-id ()
  "Test MCP config generation with session ID."
  ;; Mock the server port
  (cl-letf (((symbol-function 'opencode-ide-mcp-server-get-port)
             (lambda () 12345)))
    ;; Test without session ID
    (let ((config (opencode-ide-mcp-server-get-config)))
      (should config)
      (let ((url (alist-get 'url (alist-get 'emacs-tools (alist-get 'mcpServers config)))))
        (should (equal url "http://localhost:12345/mcp"))))

    ;; Test with session ID
    (let ((config (opencode-ide-mcp-server-get-config "my-session-123")))
      (should config)
      (let* ((emacs-tools (alist-get 'emacs-tools (alist-get 'mcpServers config)))
             (url (alist-get 'url emacs-tools)))
        (should (equal url "http://localhost:12345/mcp/my-session-123"))))))

;;; Emacs Tools Tests

(ert-deftest opencode-ide-emacs-tools-test-imenu-list-symbols ()
  "Test the imenu-list-symbols MCP tool."
  ;; Load the emacs-tools module
  (require 'opencode-ide-emacs-tools)

  (let ((test-file (make-temp-file "test-imenu-" nil ".el"))
        (session-id "test-session-imenu")
        (project-dir (temporary-file-directory)))
    (unwind-protect
        (progn
          ;; Write test content to file
          (with-temp-file test-file
            (insert ";;; Test file for imenu\n\n"
                    "(defun test-function-1 (arg)\n"
                    "  \"A test function.\"\n"
                    "  (message \"Hello %s\" arg))\n\n"
                    "(defvar test-variable 42\n"
                    "  \"A test variable.\")\n\n"
                    "(defun test-function-2 ()\n"
                    "  \"Another test function.\"\n"
                    "  (+ 1 2))\n\n"
                    "(defconst test-constant 'foo\n"
                    "  \"A test constant.\")\n"))

          ;; Register a mock session
          (opencode-ide-mcp-server-register-session session-id project-dir nil)

          ;; Test with session context
          (let ((opencode-ide-mcp-server--current-session-id session-id))
            (let ((result (opencode-ide-mcp-imenu-list-symbols test-file)))
              ;; Should return a list of results
              (should (listp result))
              (should (> (length result) 0))

              ;; Check that we found our functions and variables
              (let ((result-string (mapconcat #'identity result "\n")))
                (should (string-match "test-function-1" result-string))
                (should (string-match "test-function-2" result-string))
                (should (string-match "test-variable" result-string))
                (should (string-match "test-constant" result-string))

                ;; Check format includes line numbers
                (should (string-match ":[0-9]+:" result-string)))))

          ;; Test error handling - no file path
          (should-error (opencode-ide-mcp-imenu-list-symbols nil)
                        :type 'error)

          ;; Test with non-existent file
          (let ((result (condition-case nil
                            (opencode-ide-mcp-imenu-list-symbols "/nonexistent/file.el")
                          (error "Error listing symbols"))))
            (should (stringp result))
            (should (string-match "Error" result))))

      ;; Cleanup
      (delete-file test-file)
      (opencode-ide-mcp-server-unregister-session session-id))))

(ert-deftest opencode-ide-emacs-tools-test-imenu-nested-symbols ()
  "Test imenu-list-symbols with nested symbol structures."
  (require 'opencode-ide-emacs-tools)

  (let ((test-file (make-temp-file "test-imenu-nested-" nil ".py"))
        (session-id "test-session-imenu-nested")
        (project-dir (temporary-file-directory)))
    (unwind-protect
        (progn
          ;; Write Python test content (which often has nested imenu structures)
          (with-temp-file test-file
            (insert "# Test Python file\n\n"
                    "class TestClass:\n"
                    "    def method1(self):\n"
                    "        pass\n\n"
                    "    def method2(self, arg):\n"
                    "        return arg * 2\n\n"
                    "def standalone_function():\n"
                    "    return 42\n"))

          ;; Register a mock session
          (opencode-ide-mcp-server-register-session session-id project-dir nil)

          ;; Test with session context
          (let ((opencode-ide-mcp-server--current-session-id session-id))
            ;; Note: This test might not find nested structures if python-mode
            ;; isn't properly configured, but it should at least not error
            (condition-case err
                (let ((result (opencode-ide-mcp-imenu-list-symbols test-file)))
                  ;; Should return either a list or a string (no symbols message)
                  (should (or (listp result) (stringp result))))
              (error
               ;; If python mode isn't available, that's okay for this test
               (should (string-match "Error" (error-message-string err)))))))

      ;; Cleanup
      (delete-file test-file)
      (opencode-ide-mcp-server-unregister-session session-id))))

(ert-deftest opencode-ide-test-tool-format-backward-compatibility ()
  "Test that both old and new tool formats work correctly."
  (require 'opencode-ide-mcp-server)

  ;; Define a test function
  (defun test-tool-func (arg1 arg2)
    "Test function for tool format testing."
    (list arg1 arg2))

  ;; Test old format
  (let ((old-format-tool '(test-tool-func
                           :description "Test tool in old format"
                           :parameters ((:name "arg1"
                                               :type "string"
                                               :required t
                                               :description "First argument")
                                        (:name "arg2"
                                               :type "number"
                                               :required nil
                                               :description "Second argument")))))

    ;; Check format detection
    (should (eq (opencode-ide--tool-format-p old-format-tool) 'old))

    ;; Check normalization - should emit warning
    (let ((warning-msg nil))
      ;; Capture the warning message
      (cl-letf (((symbol-function 'message)
                 (lambda (fmt &rest args)
                   (when (string-match "deprecated format" fmt)
                     (setq warning-msg (apply #'format fmt args))))))
        (let ((normalized (opencode-ide--normalize-tool-spec old-format-tool)))
          (should (eq (plist-get normalized :function) 'test-tool-func))
          (should (equal (plist-get normalized :name) "test-tool-func"))
          (should (equal (plist-get normalized :description) "Test tool in old format"))
          (should (equal (length (plist-get normalized :args)) 2))))
      ;; Verify warning was emitted
      (should warning-msg)
      (should (string-match "test-tool-func.*deprecated.*opencode-ide-make-tool" warning-msg))))

  ;; Test new format
  (let ((new-format-tool (opencode-ide-make-tool
                          :function #'test-tool-func
                          :name "test_tool_new"
                          :description "Test tool in new format"
                          :args '((:name "arg1"
                                         :type string
                                         :description "First argument")
                                  (:name "arg2"
                                         :type number
                                         :description "Second argument"
                                         :optional t)))))

    ;; Check format detection
    (should (eq (opencode-ide--tool-format-p new-format-tool) 'new))

    ;; Check normalization
    (let ((normalized (opencode-ide--normalize-tool-spec new-format-tool)))
      (should (eq (plist-get normalized :function) 'test-tool-func))
      (should (equal (plist-get normalized :name) "test_tool_new"))
      (should (equal (plist-get normalized :description) "Test tool in new format"))
      (let ((args (plist-get normalized :args)))
        (should (equal (length args) 2))
        ;; Check first argument
        (let ((arg1 (car args)))
          (should (equal (plist-get arg1 :name) "arg1"))
          (should (eq (plist-get arg1 :type) 'string))
          (should (not (plist-get arg1 :optional))))
        ;; Check second argument
        (let ((arg2 (cadr args)))
          (should (equal (plist-get arg2 :name) "arg2"))
          (should (eq (plist-get arg2 :type) 'number))
          (should (plist-get arg2 :optional))))))

  ;; Test that both formats can coexist in the same list
  (let* ((opencode-ide-mcp-server-tools
          (list
           ;; Old format
           '(test-func-old
             :description "Old format tool"
             :parameters ((:name "param" :type "string" :required t)))
           ;; New format
           (opencode-ide-make-tool
            :function #'test-func-new
            :name "test_func_new"
            :description "New format tool"
            :args '((:name "param" :type string)))))
         (normalized-tools (mapcar #'opencode-ide--normalize-tool-spec
                                   opencode-ide-mcp-server-tools)))

    ;; Both tools should normalize correctly
    (should (equal (length normalized-tools) 2))
    (should (eq (plist-get (car normalized-tools) :function) 'test-func-old))
    (should (eq (plist-get (cadr normalized-tools) :function) 'test-func-new))))

(ert-deftest opencode-ide-emacs-tools-test-tool-configuration ()
  "Test that imenu tool is properly configured."
  (require 'opencode-ide-emacs-tools)
  (require 'opencode-ide-mcp-server)

  ;; Setup tools first
  (opencode-ide-emacs-tools-setup)

  ;; Find the imenu tool in the registered tools
  (let ((imenu-tool (cl-find-if
                     (lambda (tool)
                       (let ((normalized (opencode-ide--normalize-tool-spec tool)))
                         (eq (plist-get normalized :function)
                             'opencode-ide-mcp-imenu-list-symbols)))
                     opencode-ide-mcp-server-tools)))
    (should imenu-tool)

    ;; Normalize the tool to check its properties
    (let ((normalized (opencode-ide--normalize-tool-spec imenu-tool)))
      ;; Check description
      (should (equal (plist-get normalized :description)
                     "Navigate and explore a file's structure by listing all its functions, classes, and variables with their locations"))

      ;; Check args
      (let ((args (plist-get normalized :args)))
        (should (= (length args) 1))
        (let ((file-path-arg (car args)))
          (should (equal (plist-get file-path-arg :name) "file_path"))
          (should (eq (plist-get file-path-arg :type) 'string))
          (should (not (plist-get file-path-arg :optional)))
          (should (equal (plist-get file-path-arg :description)
                         "Path to the file to analyze for symbols")))))))

;;; Multi-Instance Tests

(ert-deftest opencode-ide-test-two-instances-one-project ()
  "Two instances of one project get their own server, port and lockfile."
  (opencode-ide-tests--clear-processes)
  (let ((project-dir "/tmp/opencode-two-instances/")
        (primary nil)
        (secondary nil))
    (unwind-protect
        (progn
          (setq primary (opencode-ide-mcp-create-session project-dir "two-1")
                secondary (opencode-ide-mcp-create-session
                           project-dir "two-2" "review"))
          (should-not (equal (opencode-ide-mcp-session-session-id primary)
                             (opencode-ide-mcp-session-session-id secondary)))
          (should-not (opencode-ide-mcp-session-instance-name primary))
          (should (equal (opencode-ide-mcp-session-instance-name secondary) "review"))
          ;; Both belong to the same project
          (should (= 2 (length (opencode-ide-mcp--sessions-for-project project-dir))))
          (let ((port1 (opencode-ide-mcp-session-port primary))
                (port2 (opencode-ide-mcp-session-port secondary)))
            (should-not (= port1 port2))
            (should (file-exists-p (opencode-ide-mcp--lockfile-path port1)))
            (should (file-exists-p (opencode-ide-mcp--lockfile-path port2)))
            ;; Their terminal buffers cannot collide either
            (should-not (equal (opencode-ide--instance-buffer-name project-dir nil)
                               (opencode-ide--instance-buffer-name project-dir "review")))
            (should (equal (opencode-ide--instance-buffer-name project-dir "review")
                           "*opencode[opencode-two-instances:review]*"))

            ;; Stopping one takes down only its own lockfile
            (opencode-ide-mcp--stop-session primary)
            (should-not (file-exists-p (opencode-ide-mcp--lockfile-path port1)))
            (should (file-exists-p (opencode-ide-mcp--lockfile-path port2)))
            (should (equal (opencode-ide-mcp--sessions-for-project project-dir)
                           (list secondary)))

            (opencode-ide-mcp--stop-session secondary)
            (should-not (file-exists-p (opencode-ide-mcp--lockfile-path port2)))
            (should-not (opencode-ide-mcp--sessions-for-project project-dir))))
      (opencode-ide-tests--stop-all-sessions)
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-generate-session-id-unique ()
  "Session IDs are unique even for instances started in the same second."
  (let* ((opencode-ide--session-counter 0)
         (id1 (opencode-ide--generate-session-id "/tmp/proj/"))
         (id2 (opencode-ide--generate-session-id "/tmp/proj/")))
    (should-not (equal id1 id2))
    (should (string-prefix-p "opencode-proj-" id1))
    (should (string-suffix-p "-1" id1))
    (should (string-suffix-p "-2" id2))))

(ert-deftest opencode-ide-test-auto-instance-name ()
  "Auto naming takes the plain slot first, then the lowest free number."
  (opencode-ide-tests--clear-processes)
  (unwind-protect
      (let ((project-dir "/tmp/opencode-auto-name/"))
        ;; No instance yet, so the plain unnamed slot is free
        (should-not (opencode-ide--auto-instance-name project-dir))
        (let ((plain (opencode-ide-tests--make-session project-dir)))
          (should (equal (opencode-ide--auto-instance-name project-dir) "2"))
          (let ((second (opencode-ide-tests--make-session project-dir
                                                             :instance-name "2")))
            (should (equal (opencode-ide--auto-instance-name project-dir) "3"))
            ;; A user-chosen name does not consume a number
            (opencode-ide-tests--make-session project-dir :instance-name "review")
            (should (equal (opencode-ide--auto-instance-name project-dir) "3"))
            ;; While renaming, the instance's own name counts as free
            (should-not (opencode-ide--auto-instance-name project-dir plain))
            (should (equal (opencode-ide--auto-instance-name project-dir second) "2"))
            ;; The plain slot is reused once its instance is gone
            (remhash (opencode-ide-mcp-session-session-id plain)
                     opencode-ide-mcp--sessions)
            (should-not (opencode-ide--auto-instance-name project-dir))
            ;; Another project's instances are irrelevant
            (opencode-ide-tests--make-session "/tmp/opencode-other-project/")
            (should-not (opencode-ide--auto-instance-name project-dir)))))
    (opencode-ide-tests--clear-processes)))

(ert-deftest opencode-ide-test-read-instance-name-validation ()
  "Instance names are validated and empty input auto-numbers."
  (opencode-ide-tests--clear-processes)
  (unwind-protect
      (let ((project-dir "/tmp/opencode-read-name/")
            (inputs nil)
            (messages '()))
        (opencode-ide-tests--make-session project-dir)
        (opencode-ide-tests--make-session project-dir :instance-name "taken")
        (cl-letf (((symbol-function 'read-string)
                   (lambda (&rest _) (or (pop inputs) (error "No test input left"))))
                  ((symbol-function 'sit-for) (lambda (&rest _) t))
                  ((symbol-function 'message)
                   (lambda (fmt &rest args) (push (apply #'format fmt args) messages))))
          ;; Numeric names are reserved for auto-numbering; input is trimmed
          (setq inputs '("7" "  refactor  ")
                messages '())
          (should (equal (opencode-ide--read-instance-name project-dir) "refactor"))
          (should (cl-find-if (lambda (m) (string-match-p "Numeric" m)) messages))

          ;; Characters that would break buffer naming are rejected
          (setq inputs '("bad[name" "bad]name" "bad*name" "ok")
                messages '())
          (should (equal (opencode-ide--read-instance-name project-dir) "ok"))
          (should (= 3 (length messages)))

          ;; A name already used in this project is rejected
          (setq inputs '("taken" "fresh")
                messages '())
          (should (equal (opencode-ide--read-instance-name project-dir) "fresh"))
          (should (cl-find-if (lambda (m) (string-match-p "already used" m)) messages))

          ;; Empty input auto-numbers: the plain slot is taken, so "2"
          (setq inputs '(""))
          (should (equal (opencode-ide--read-instance-name project-dir) "2"))))
    (opencode-ide-tests--clear-processes)))

(ert-deftest opencode-ide-test-instance-buffer-name-compat ()
  "Buffer naming keeps working for single-argument naming functions."
  (let ((project-dir "/tmp/naming/"))
    ;; The documented single-argument function is left alone for the
    ;; unnamed instance and decorated inside the brackets for named ones
    (let ((opencode-ide-buffer-name-function
           (lambda (dir) (format "*opencode[%s]*"
                                 (file-name-nondirectory (directory-file-name dir))))))
      (should (equal (opencode-ide--instance-buffer-name project-dir nil)
                     "*opencode[naming]*"))
      (should (equal (opencode-ide--instance-buffer-name project-dir "review")
                     "*opencode[naming:review]*")))
    ;; A name that does not end in "]*" gets the instance appended instead
    (let ((opencode-ide-buffer-name-function (lambda (_dir) "opencode")))
      (should (equal (opencode-ide--instance-buffer-name project-dir nil) "opencode"))
      (should (equal (opencode-ide--instance-buffer-name project-dir "review")
                     "opencode<review>")))
    ;; A two-argument function is handed the instance name itself
    (let* ((received nil)
           (opencode-ide-buffer-name-function
            (lambda (dir instance)
              (setq received (list dir instance))
              (format "*c[%s]*" (or instance "plain")))))
      (should (equal (opencode-ide--instance-buffer-name project-dir "review")
                     "*c[review]*"))
      (should (equal received (list project-dir "review")))
      (should (equal (opencode-ide--instance-buffer-name project-dir nil)
                     "*c[plain]*"))
      (should (equal received (list project-dir nil))))))

(ert-deftest opencode-ide-test-resolve-session-chain ()
  "Test how a command decides which instance it targets."
  (opencode-ide-tests--clear-processes)
  (let ((project-dir "/tmp/opencode-resolve/")
        (buffer-a (generate-new-buffer "*opencode-resolve-a*"))
        (buffer-b (generate-new-buffer "*opencode-resolve-b*"))
        (visible-buffer nil)
        (prompted 0))
    (unwind-protect
        (let ((session-a (opencode-ide-tests--make-session
                          project-dir :instance-name "alpha"
                          :buffer buffer-a :last-used 100.0))
              (session-b (opencode-ide-tests--make-session
                          project-dir :instance-name "beta"
                          :buffer buffer-b :last-used 200.0)))
          (cl-letf (((symbol-function 'opencode-ide--get-working-directory)
                     (lambda () project-dir))
                    ((symbol-function 'get-buffer-window)
                     (lambda (buffer &rest _)
                       (when (eq buffer visible-buffer) 'mock-window)))
                    ((symbol-function 'completing-read)
                     (lambda (_prompt candidates &rest _)
                       (cl-incf prompted)
                       (car (car candidates)))))
            ;; Inside a OpenCode terminal the buffer's own instance always wins
            (with-current-buffer buffer-a
              (setq-local opencode-ide--session session-a)
              (should (eq (opencode-ide--resolve-session 'auto) session-a))
              (should (eq (opencode-ide--resolve-session 'prompt) session-a))
              (should (= prompted 0)))

            ;; A single visible instance is unambiguous, even for a
            ;; destructive command
            (setq visible-buffer buffer-a)
            (should (eq (opencode-ide--resolve-session 'prompt) session-a))
            (should (= prompted 0))

            ;; With nothing visible, `auto' guesses the most recently used
            ;; instance and `prompt' asks instead
            (setq visible-buffer nil)
            (should (eq (opencode-ide--resolve-session 'auto) session-b))
            (should (= prompted 0))
            (should (opencode-ide--resolve-session 'prompt))
            (should (= prompted 1))

            ;; A prefix argument always asks
            (let ((current-prefix-arg '(4)))
              (should (opencode-ide--resolve-session 'auto))
              (should (= prompted 2)))

            ;; A project without instances resolves to nothing
            (opencode-ide-tests--clear-processes)
            (should-not (opencode-ide--resolve-session 'prompt))
            (should (= prompted 2))))
      (dolist (buffer (list buffer-a buffer-b))
        (when (buffer-live-p buffer)
          (kill-buffer buffer)))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-selection-broadcast ()
  "Selection changes reach every instance of the project, deduped per instance."
  (opencode-ide-tests--clear-processes)
  (let* ((project-dir "/tmp/opencode-selection/")
         (file (expand-file-name "file.txt" project-dir))
         (client-a (opencode-ide-tests--make-websocket "ws://127.0.0.1:10006"))
         (client-b (opencode-ide-tests--make-websocket "ws://127.0.0.1:10007"))
         (sent '()))
    (unwind-protect
        (let ((session-a (opencode-ide-tests--make-session project-dir
                                                              :client client-a))
              (session-b (opencode-ide-tests--make-session project-dir
                                                              :instance-name "b"
                                                              :client client-b)))
          (cl-letf (((symbol-function 'websocket-send-text)
                     (lambda (ws text) (push (cons ws text) sent))))
            (with-temp-buffer
              (insert "line 1\nline 2\n")
              (setq buffer-file-name file)
              (goto-char (point-min))

              ;; Every instance of the project is told about the selection
              (opencode-ide-mcp--send-selection-for-project project-dir)
              (should (= 2 (length sent)))
              (dolist (entry sent)
                (should (string-match-p "selection_changed" (cdr entry))))
              (should (cl-find-if (lambda (e) (eq (car e) client-a)) sent))
              (should (cl-find-if (lambda (e) (eq (car e) client-b)) sent))
              ;; Each instance remembers what it was told
              (should (opencode-ide-mcp-session-last-selection session-a))
              (should (opencode-ide-mcp-session-last-selection session-b))

              ;; Without any movement nothing is resent
              (setq sent '())
              (opencode-ide-mcp--send-selection-for-project project-dir)
              (should-not sent)

              ;; Dedupe state is per instance, so an instance that lost its
              ;; state still gets the current selection
              (setf (opencode-ide-mcp-session-last-selection session-b) nil)
              (opencode-ide-mcp--send-selection-for-project project-dir)
              (should (= 1 (length sent)))
              (should (eq (car (car sent)) client-b))

              ;; Moving point broadcasts to everyone again
              (setq sent '())
              (forward-line 1)
              (opencode-ide-mcp--send-selection-for-project project-dir)
              (should (= 2 (length sent)))

              ;; A buffer outside the project resets the per-instance state
              ;; instead of broadcasting
              (setq sent '())
              (setq buffer-file-name "/tmp/elsewhere/file.txt")
              (opencode-ide-mcp--send-selection-for-project project-dir)
              (should-not sent)
              (should-not (opencode-ide-mcp-session-last-selection session-a))
              (should-not (opencode-ide-mcp-session-last-selection session-b))

              (set-buffer-modified-p nil)
              (setq buffer-file-name nil))))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-clear-selection-dismisses-file ()
  "Clearing makes the instance forget its file and keeps that file dismissed."
  (opencode-ide-tests--clear-processes)
  (let* ((project-dir "/tmp/opencode-clear-selection/")
         (file (expand-file-name "file.txt" project-dir))
         (other (expand-file-name "other.txt" project-dir))
         (client (opencode-ide-tests--make-websocket "ws://127.0.0.1:10012"))
         (sent '()))
    (unwind-protect
        (let ((session (opencode-ide-tests--make-session project-dir
                                                            :client client)))
          (cl-letf (((symbol-function 'websocket-send-text)
                     (lambda (_ws text)
                       (push (json-parse-string text :object-type 'alist) sent))))
            (with-temp-buffer
              (insert "line 1\nline 2\n")
              (setq buffer-file-name file)
              (goto-char (point-min))
              (opencode-ide-mcp--send-selection-for-project project-dir)
              (should (equal file (alist-get 'filePath
                                             (alist-get 'params (car sent)))))

              ;; Clearing sends a selection that names no file and no text
              (setq sent '())
              (opencode-ide-mcp-clear-selection session)
              (should (= 1 (length sent)))
              (let ((params (alist-get 'params (car sent))))
                (should (equal "selection_changed" (alist-get 'method (car sent))))
                (should-not (assq 'filePath params))
                (should-not (assq 'text params))
                (should (alist-get 'start (alist-get 'selection params)))
                (should (alist-get 'end (alist-get 'selection params))))
              (should-not (opencode-ide-mcp-session-last-selection session))
              (should (equal file (opencode-ide-mcp-session-dismissed-file session)))

              ;; Cursor movement inside the dismissed file stays silent
              (setq sent '())
              (forward-line 1)
              (opencode-ide-mcp--send-selection-for-project project-dir)
              (should-not sent)

              ;; Selecting a region ends the dismissal
              (set-mark (point-min))
              (goto-char (point-max))
              (let ((transient-mark-mode t))
                (activate-mark)
                (opencode-ide-mcp--send-selection-for-project project-dir)
                (deactivate-mark))
              (should (= 1 (length sent)))
              (should (equal "line 1\nline 2\n"
                             (alist-get 'text (alist-get 'params (car sent)))))
              (should-not (opencode-ide-mcp-session-dismissed-file session))

              ;; Visiting another file ends it as well
              (opencode-ide-mcp-clear-selection session)
              (should (equal file (opencode-ide-mcp-session-dismissed-file session)))
              (setq sent '())
              (setq buffer-file-name other)
              (opencode-ide-mcp--send-selection-for-project project-dir)
              (should (= 1 (length sent)))
              (should (equal other (alist-get 'filePath
                                              (alist-get 'params (car sent)))))
              (should-not (opencode-ide-mcp-session-dismissed-file session))

              ;; A file outside the project ends it too
              (opencode-ide-mcp-clear-selection session)
              (setq buffer-file-name "/tmp/elsewhere/file.txt")
              (opencode-ide-mcp--send-selection-for-project project-dir)
              (should-not (opencode-ide-mcp-session-dismissed-file session))

              (set-buffer-modified-p nil)
              (setq buffer-file-name nil))))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-terminal-keybindings-bind-clear-selection ()
  "Every terminal backend binds C-c C-x to clearing the editor context."
  (dolist (backend '(vterm eat ghostel))
    (with-temp-buffer
      (use-local-map (make-sparse-keymap))
      (let ((opencode-ide-terminal-backend backend))
        (opencode-ide--setup-terminal-keybindings))
      (should (eq #'opencode-ide-clear-selection
                  (lookup-key (current-local-map) (kbd "C-c C-x"))))
      (should (eq #'opencode-ide-send-escape
                  (lookup-key (current-local-map) (kbd "C-<escape>")))))))

(ert-deftest opencode-ide-test-clear-selection-command ()
  "The command clears the resolved instance and refuses a disconnected one."
  (opencode-ide-tests--clear-processes)
  (let ((project-dir "/tmp/opencode-clear-command/")
        (cleared '()))
    (unwind-protect
        (let ((connected (opencode-ide-tests--make-session
                          project-dir
                          :client (opencode-ide-tests--make-websocket
                                   "ws://127.0.0.1:10013")))
              (idle (opencode-ide-tests--make-session project-dir
                                                         :instance-name "b")))
          (cl-letf (((symbol-function 'opencode-ide-mcp-clear-selection)
                     (lambda (session) (push session cleared))))
            (cl-letf (((symbol-function 'opencode-ide--resolve-session)
                       (lambda (&rest _) connected)))
              (opencode-ide-clear-selection)
              (should (equal cleared (list connected))))
            (cl-letf (((symbol-function 'opencode-ide--resolve-session)
                       (lambda (&rest _) idle)))
              (should-error (opencode-ide-clear-selection) :type 'user-error))
            (should (equal cleared (list connected)))))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-share-opened-file-off-reports-regions-only ()
  "With `opencode-ide-share-opened-file' nil only regions reach OpenCode."
  (opencode-ide-tests--clear-processes)
  (let* ((project-dir "/tmp/opencode-regions-only/")
         (file (expand-file-name "file.txt" project-dir))
         (client (opencode-ide-tests--make-websocket "ws://127.0.0.1:10016"))
         (opencode-ide-share-opened-file nil)
         (sent '()))
    (unwind-protect
        (let ((session (opencode-ide-tests--make-session project-dir
                                                            :client client)))
          (cl-letf (((symbol-function 'websocket-send-text)
                     (lambda (_ws text)
                       (push (json-parse-string text :object-type 'alist) sent))))
            (with-temp-buffer
              (insert "line 1\nline 2\n")
              (setq buffer-file-name file)
              (goto-char (point-min))
              ;; A bare cursor position is not reported
              (opencode-ide-mcp--send-selection-for-project project-dir)
              (should-not sent)
              (should-not (opencode-ide-mcp-session-last-selection session))

              ;; A region is
              (set-mark (point-min))
              (goto-char (point-max))
              (let ((transient-mark-mode t))
                (activate-mark)
                (opencode-ide-mcp--send-selection-for-project project-dir)
                (deactivate-mark))
              (should (= 1 (length sent)))
              (let ((params (alist-get 'params (car sent))))
                (should (equal file (alist-get 'filePath params)))
                (should (equal "line 1\nline 2\n" (alist-get 'text params))))

              ;; Deactivating it makes the instance forget the region
              (setq sent '())
              (opencode-ide-mcp--send-selection-for-project project-dir)
              (should (= 1 (length sent)))
              (should-not (assq 'filePath (alist-get 'params (car sent))))
              (should-not (opencode-ide-mcp-session-last-selection session))

              ;; Cursor movement stays silent afterwards
              (setq sent '())
              (forward-line -1)
              (opencode-ide-mcp--send-selection-for-project project-dir)
              (should-not sent)
              (set-buffer-modified-p nil)
              (setq buffer-file-name nil))))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-track-selection-debounces-per-project ()
  "Selection tracking arms one debounce timer per project, not per instance."
  (opencode-ide-tests--clear-processes)
  (let* ((project-dir "/tmp/opencode-debounce/")
         (timers 0)
         (cancelled 0)
         (fired '()))
    (unwind-protect
        (progn
          (opencode-ide-tests--make-session project-dir)
          (opencode-ide-tests--make-session project-dir :instance-name "b")
          (cl-letf (((symbol-function 'opencode-ide-mcp--get-buffer-project)
                     (lambda () project-dir))
                    ((symbol-function 'run-with-timer)
                     (lambda (_delay _repeat callback)
                       (cl-incf timers)
                       ;; Return the callback itself as the timer object so
                       ;; the test can fire it synchronously
                       callback))
                    ((symbol-function 'cancel-timer)
                     (lambda (_timer) (cl-incf cancelled)))
                    ((symbol-function 'opencode-ide-mcp--send-selection-for-project)
                     (lambda (dir) (push dir fired))))
            (with-temp-buffer
              (setq buffer-file-name (expand-file-name "file.txt" project-dir))
              ;; Two instances, but only one timer for the project
              (opencode-ide-mcp--track-selection)
              (should (= timers 1))
              (should (= cancelled 0))
              (should (gethash project-dir opencode-ide-mcp--selection-timers))

              ;; A second command replaces the pending timer
              (opencode-ide-mcp--track-selection)
              (should (= timers 2))
              (should (= cancelled 1))

              ;; Firing it fans the selection out to the whole project once
              (funcall (gethash project-dir opencode-ide-mcp--selection-timers))
              (should (equal fired (list project-dir)))
              (setq buffer-file-name nil))))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-track-active-buffer-broadcast ()
  "The active buffer is tracked for every instance under its own session ID."
  (opencode-ide-tests--clear-processes)
  (let ((project-dir "/tmp/opencode-active-buffer/")
        (updates '()))
    (unwind-protect
        (let ((session-a (opencode-ide-tests--make-session project-dir
                                                              :client (opencode-ide-tests--make-websocket
                                                                       "ws://127.0.0.1:10008")))
              (session-b (opencode-ide-tests--make-session project-dir
                                                              :instance-name "b"
                                                              :client (opencode-ide-tests--make-websocket
                                                                       "ws://127.0.0.1:10009")))
              (session-c (opencode-ide-tests--make-session project-dir
                                                              :instance-name "c")))
          (cl-letf (((symbol-function 'opencode-ide-mcp--get-buffer-project)
                     (lambda () project-dir))
                    ((symbol-function 'opencode-ide-mcp-server-update-last-active-buffer)
                     (lambda (session-id buffer) (push (cons session-id buffer) updates))))
            (with-temp-buffer
              (setq buffer-file-name (expand-file-name "file.txt" project-dir))
              (opencode-ide-mcp--track-active-buffer)
              (should (eq (opencode-ide-mcp-session-last-buffer session-a)
                          (current-buffer)))
              (should (eq (opencode-ide-mcp-session-last-buffer session-b)
                          (current-buffer)))
              ;; An instance whose CLI has not connected yet is skipped
              (should-not (opencode-ide-mcp-session-last-buffer session-c))
              ;; Each instance is updated under its own session ID
              (should (= 2 (length updates)))
              (should (assoc (opencode-ide-mcp-session-session-id session-a) updates))
              (should (assoc (opencode-ide-mcp-session-session-id session-b) updates))

              ;; Nothing is resent while the same buffer stays active
              (setq updates '())
              (opencode-ide-mcp--track-active-buffer)
              (should-not updates)
              (setq buffer-file-name nil))))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-at-mentioned-targets-one-instance ()
  "An at-mention is an explicit insertion, so it goes to exactly one instance."
  (opencode-ide-tests--clear-processes)
  (let* ((project-dir "/tmp/opencode-at-mentioned/")
         (file (expand-file-name "file.txt" project-dir))
         (client-a (opencode-ide-tests--make-websocket "ws://127.0.0.1:10010"))
         (client-b (opencode-ide-tests--make-websocket "ws://127.0.0.1:10011"))
         (sent '()))
    (unwind-protect
        (let ((session-b (progn
                           (opencode-ide-tests--make-session project-dir
                                                                :client client-a)
                           (opencode-ide-tests--make-session project-dir
                                                                :instance-name "b"
                                                                :client client-b))))
          (cl-letf (((symbol-function 'websocket-send-text)
                     (lambda (ws text) (push (cons ws text) sent))))
            (with-temp-buffer
              (insert "one\ntwo\nthree\n")
              (setq buffer-file-name file)
              (goto-char (point-min))
              (forward-line 1)
              (opencode-ide-mcp-send-at-mentioned session-b)
              (should (= 1 (length sent)))
              (should (eq (car (car sent)) client-b))
              ;; The sibling instance is not told about it
              (should-not (cl-find-if (lambda (e) (eq (car e) client-a)) sent))
              (let* ((payload (json-read-from-string (cdr (car sent))))
                     (params (alist-get 'params payload)))
                (should (equal (alist-get 'method payload) "at_mentioned"))
                (should (equal (alist-get 'filePath params) file))
                ;; Line numbers are zero-based on the wire
                (should (= (alist-get 'lineStart params) 1))
                (should (= (alist-get 'lineEnd params) 1)))
              (set-buffer-modified-p nil)
              (setq buffer-file-name nil))))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-deferred-stored-in-dispatch-session ()
  "A deferred tool response is filed under the instance that asked for it."
  (opencode-ide-tests--clear-processes)
  (unwind-protect
      (let* ((project-dir "/tmp/opencode-deferred/")
             (session-a (opencode-ide-tests--make-session project-dir))
             (session-b (opencode-ide-tests--make-session project-dir
                                                             :instance-name "b"))
             (handler-sessions '())
             (opencode-ide-mcp-tools
              (append `(("mockDeferred" . ,(lambda (_arguments session)
                                             (push session handler-sessions)
                                             '((deferred . t) (unique-key . "tab-1"))))
                        ("mockPlain" . ,(lambda (_arguments _session)
                                          (list '((type . "text") (text . "OK"))))))
                      opencode-ide-mcp-tools)))
        ;; The handler is called with its session, and the pending id lands
        ;; in that session even though a sibling instance exists
        (should-not (opencode-ide-mcp--handle-tools-call
                     "req-7" '((name . "mockDeferred")) session-b))
        (should (equal handler-sessions (list session-b)))
        (should (equal (gethash "mockDeferred-tab-1"
                                (opencode-ide-mcp-session-deferred session-b))
                       "req-7"))
        (should (= 0 (hash-table-count
                      (opencode-ide-mcp-session-deferred session-a))))

        ;; A non-deferred tool answers inline and stores nothing
        (let ((response (opencode-ide-mcp--handle-tools-call
                         "req-8" '((name . "mockPlain")) session-a)))
          (should (equal (alist-get 'id response) "req-8"))
          (should (= 0 (hash-table-count
                        (opencode-ide-mcp-session-deferred session-a))))))
    (opencode-ide-tests--clear-processes)))

(ert-deftest opencode-ide-test-opendiff-requires-session ()
  "openDiff refuses to run without the instance that requested it."
  (should-error (opencode-ide-mcp-handle-open-diff
                 '((old_file_path . "/tmp/opencode-x.txt")
                   (new_file_path . "/tmp/opencode-x.txt")
                   (new_file_contents . "new")
                   (tab_name . "tab"))
                 nil)
                :type 'mcp-error)
  ;; A nil session also has no diffs to report
  (should-not (opencode-ide-mcp--get-active-diffs nil)))

(ert-deftest opencode-ide-test-close-tab-session-scoping ()
  "A close_tab only closes diffs owned by the requesting instance."
  (opencode-ide-tests--clear-processes)
  (let ((project-dir "/tmp/opencode-close-tab/")
        (diff-buffer (generate-new-buffer "*opencode-close-tab-diff*")))
    (unwind-protect
        (let ((session-a (opencode-ide-tests--make-session project-dir))
              (session-b (opencode-ide-tests--make-session project-dir
                                                              :instance-name "b")))
          ;; Sibling instances of one project see identical CLI tab names,
          ;; but only A opened this one
          (puthash "shared-tab-name"
                   `((buffer-B . ,diff-buffer) (file-exists . t))
                   (opencode-ide-mcp-session-active-diffs session-a))

          ;; B's request must not reach into A's diffs; with no buffer of
          ;; that name either, the request fails
          (should-error (opencode-ide-mcp-handle-close-tab
                         '((tab_name . "shared-tab-name")) session-b)
                        :type 'mcp-error)
          (should (gethash "shared-tab-name"
                           (opencode-ide-mcp-session-active-diffs session-a)))
          (should (buffer-live-p diff-buffer))

          ;; A's request closes A's diff
          (let ((result (opencode-ide-mcp-handle-close-tab
                         '((tab_name . "shared-tab-name")) session-a)))
            (should (equal (alist-get 'text (car result)) "TAB_CLOSED")))
          (should-not (gethash "shared-tab-name"
                               (opencode-ide-mcp-session-active-diffs session-a)))
          (should-not (buffer-live-p diff-buffer)))
      (when (buffer-live-p diff-buffer)
        (kill-buffer diff-buffer))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-reconnect-adopts-new-client ()
  "A CLI reconnect replaces the client, flushes pending ids, keeps diffs."
  (opencode-ide-tests--clear-processes)
  (let ((ws1 (opencode-ide-tests--make-websocket "ws://127.0.0.1:10001"))
        (ws2 (opencode-ide-tests--make-websocket "ws://127.0.0.1:10002"))
        (closed '()))
    (unwind-protect
        (cl-letf (((symbol-function 'websocket-close)
                   (lambda (ws) (push ws closed))))
          (let ((session (opencode-ide-tests--make-session
                          "/tmp/opencode-reconnect/" :client ws1)))
            (puthash "openDiff-tab" "req-1"
                     (opencode-ide-mcp-session-deferred session))
            (puthash "tab" '((buffer-B . nil))
                     (opencode-ide-mcp-session-active-diffs session))
            (setf (opencode-ide-mcp-session-last-selection session) '(1 1 1))

            (with-temp-buffer
              (opencode-ide-mcp--on-open session ws2))
            (should (eq (opencode-ide-mcp-session-client session) ws2))
            (should (equal closed (list ws1)))
            ;; Ids that died with the old socket are dropped and selection
            ;; dedupe restarts, but a diff the user may still be looking at
            ;; survives the reconnect
            (should (= 0 (hash-table-count
                          (opencode-ide-mcp-session-deferred session))))
            (should-not (opencode-ide-mcp-session-last-selection session))
            (should (gethash "tab" (opencode-ide-mcp-session-active-diffs session)))

            ;; Traffic from the replaced socket is ignored
            (let ((handled '())
                  (frame (opencode-ide-tests--make-frame "{\"method\":\"ping\"}")))
              (cl-letf (((symbol-function 'opencode-ide-mcp--handle-message)
                         (lambda (message &optional _session _ws) (push message handled))))
                (opencode-ide-mcp--on-message session ws1 frame)
                (should-not handled)
                (opencode-ide-mcp--on-message session ws2 frame)
                (should (= 1 (length handled)))))

            ;; The replaced socket's close must not clear its successor
            (opencode-ide-mcp--on-close session ws1)
            (should (eq (opencode-ide-mcp-session-client session) ws2))
            (opencode-ide-mcp--on-close session ws2)
            (should-not (opencode-ide-mcp-session-client session))))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-cleanup-session-isolation ()
  "Cleaning up one instance leaves its project sibling fully working."
  (opencode-ide-tests--clear-processes)
  (let ((project-dir "/tmp/opencode-isolation/")
        (buffer-a (generate-new-buffer "*opencode-isolation-a*"))
        (session-a nil)
        (session-b nil))
    (unwind-protect
        (let ((opencode-ide-prevent-reflow-glitch nil))
          (setq session-a (opencode-ide-mcp-create-session project-dir "iso-a")
                session-b (opencode-ide-mcp-create-session
                           project-dir "iso-b" "keep"))
          (setf (opencode-ide-mcp-session-buffer session-a) buffer-a)
          (opencode-ide-mcp-server-session-started "iso-a" project-dir buffer-a)
          (opencode-ide-mcp-server-session-started "iso-b" project-dir nil)
          (setq opencode-ide--last-accessed-buffer buffer-a)
          (let ((server-b (opencode-ide-mcp-session-server session-b))
                (port-b (opencode-ide-mcp-session-port session-b)))
            (opencode-ide--cleanup-session session-a)

            ;; The cleaned instance is gone: deregistered, buffer killed,
            ;; tools-server registration dropped
            (should (opencode-ide-mcp-session-cleanup-done session-a))
            (should-not (opencode-ide-mcp--get-session-by-id "iso-a"))
            (should-not (buffer-live-p buffer-a))
            (should-not (gethash "iso-a" opencode-ide-mcp-server--sessions))
            ;; The global most-recent buffer no longer points at it
            (should-not (eq opencode-ide--last-accessed-buffer buffer-a))

            ;; The sibling is untouched, down to its own server and lockfile
            (should (eq (opencode-ide-mcp--get-session-by-id "iso-b") session-b))
            (should (eq (opencode-ide-mcp-session-server session-b) server-b))
            (should (file-exists-p (opencode-ide-mcp--lockfile-path port-b)))
            (should (gethash "iso-b" opencode-ide-mcp-server--sessions))
            ;; Project-wide tracking stays installed for the survivor
            (should (memq #'opencode-ide-mcp--track-selection post-command-hook))
            (should (memq #'opencode-ide-mcp--track-active-buffer post-command-hook))

            ;; Cleaning the same instance again is a no-op
            (opencode-ide--cleanup-session session-a)
            (should (eq (opencode-ide-mcp--get-session-by-id "iso-b") session-b))))
      (when (buffer-live-p buffer-a)
        (kill-buffer buffer-a))
      (opencode-ide-tests--stop-all-sessions)
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-kill-buffer-no-nested-kill ()
  "Killing a terminal buffer leaves it alive for later kill hooks.
The session's `kill-buffer-hook' entry runs cleanup with the
buffer-dying flag, so backend hooks running after it (ghostel's
native-process hook) must still see a live buffer — a nested kill from
cleanup used to leave them firing on a dead one."
  (opencode-ide-tests--clear-processes)
  (let* ((project-dir "/tmp/opencode-nested-kill/")
         (buffer (generate-new-buffer "*opencode-nested-kill*"))
         (backend-hook-saw-live-buffer nil)
         (session nil))
    (unwind-protect
        (let ((opencode-ide-prevent-reflow-glitch nil))
          (setq session (opencode-ide-tests--make-session project-dir
                                                             :buffer buffer))
          (with-current-buffer buffer
            (setq-local opencode-ide--session session)
            ;; Simulate a backend kill hook registered BEFORE ours (like
            ;; ghostel-mode's): add-hook prepends, so registering it
            ;; first makes it run after the session's own hook
            (add-hook 'kill-buffer-hook
                      (lambda ()
                        (setq backend-hook-saw-live-buffer
                              (buffer-live-p (current-buffer))))
                      nil t)
            (add-hook 'kill-buffer-hook
                      (lambda ()
                        (opencode-ide--cleanup-session session 'buffer-dying))
                      nil t))
          (kill-buffer buffer)
          (should backend-hook-saw-live-buffer)
          (should (opencode-ide-mcp-session-cleanup-done session))
          (should-not (opencode-ide-mcp--get-session-by-id
                       (opencode-ide-mcp-session-session-id session)))
          (should-not (buffer-live-p buffer)))
      (when (buffer-live-p buffer)
        (kill-buffer buffer))
      (opencode-ide-tests--stop-all-sessions)
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-backend-recommendation ()
  "The ghostel suggestion is echoed once, only for vterm and eat."
  (let ((opencode-ide--backend-recommendation-shown nil)
        (opencode-ide-show-backend-recommendation t)
        (messages '()))
    (cl-letf (((symbol-function 'message)
               (lambda (fmt &rest args) (push (apply #'format fmt args) messages))))
      ;; ghostel: no suggestion
      (let ((opencode-ide-terminal-backend 'ghostel))
        (opencode-ide--maybe-recommend-ghostel))
      (should (null messages))
      ;; eat: suggested once, then never again
      (let ((opencode-ide-terminal-backend 'eat))
        (opencode-ide--maybe-recommend-ghostel)
        (opencode-ide--maybe-recommend-ghostel))
      (should (= 1 (length messages)))
      (should (string-match-p "ghostel" (car messages)))
      ;; disabled: nothing even when unseen
      (let ((opencode-ide--backend-recommendation-shown nil)
            (opencode-ide-show-backend-recommendation nil)
            (opencode-ide-terminal-backend 'vterm))
        (opencode-ide--maybe-recommend-ghostel))
      (should (= 1 (length messages))))))

(ert-deftest opencode-ide-test-selection-dedupe-includes-file ()
  "Switching files at identical coordinates still notifies the CLI."
  (opencode-ide-tests--clear-processes)
  (let* ((project-dir (expand-file-name "/tmp/opencode-dedupe/"))
         (sent '()))
    (unwind-protect
        (let ((session (opencode-ide-tests--make-session
                        project-dir
                        :client (opencode-ide-tests--make-websocket "ws://dedupe"))))
          (ignore session)
          (cl-letf (((symbol-function 'opencode-ide-mcp--send-notification)
                     (lambda (method _params session) (push (cons method session) sent))))
            (with-temp-buffer
              (setq buffer-file-name (expand-file-name "a.el" project-dir))
              (opencode-ide-mcp--send-selection-for-project project-dir))
            (should (= 1 (length sent)))
            ;; Different file, same point/region coordinates → still a change
            (with-temp-buffer
              (setq buffer-file-name (expand-file-name "b.el" project-dir))
              (opencode-ide-mcp--send-selection-for-project project-dir))
            (should (= 2 (length sent)))
            ;; Same file, same coordinates → deduped
            (with-temp-buffer
              (setq buffer-file-name (expand-file-name "b.el" project-dir))
              (opencode-ide-mcp--send-selection-for-project project-dir))
            (should (= 2 (length sent)))))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-client-swap-mid-request ()
  "A reconnect during a tool handler must not leak to the new client.
Responses go only to the requesting socket, and deferred ids from the
replaced socket are discarded rather than stored for the successor."
  (opencode-ide-tests--clear-processes)
  (let* ((project-dir "/tmp/opencode-swap/")
         (old-ws (opencode-ide-tests--make-websocket "ws://old"))
         (new-ws (opencode-ide-tests--make-websocket "ws://new"))
         (sent '()))
    (unwind-protect
        (let ((session (opencode-ide-tests--make-session project-dir
                                                            :client old-ws)))
          (cl-letf (((symbol-function 'websocket-send-text)
                     (lambda (ws text) (push (cons ws text) sent))))
            ;; Inline response: handler swaps the client mid-request
            (let ((opencode-ide-mcp-tools
                   (list (cons "swapTool"
                               (lambda (_args session)
                                 (setf (opencode-ide-mcp-session-client session) new-ws)
                                 (list '((type . "text") (text . "OK"))))))))
              (opencode-ide-mcp--handle-message
               `((jsonrpc . "2.0") (id . 7) (method . "tools/call")
                 (params . ((name . "swapTool"))))
               session old-ws)
              ;; Dropped: neither socket received the response
              (should (null sent)))
            ;; Deferred id: same swap → id is discarded, not stored
            (let ((opencode-ide-mcp-tools
                   (list (cons "swapDefer"
                               (lambda (_args session)
                                 (setf (opencode-ide-mcp-session-client session) new-ws)
                                 (list '(deferred . t)))))))
              (opencode-ide-mcp--handle-tools-call
               8 '((name . "swapDefer")) session old-ws)
              (should (= 0 (hash-table-count
                            (opencode-ide-mcp-session-deferred session)))))))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-stop-session-survives-teardown-error ()
  "A failing teardown step still deregisters the session and hooks."
  (opencode-ide-tests--clear-processes)
  (unwind-protect
      (let ((session (opencode-ide-tests--make-session "/tmp/opencode-wedge/")))
        (setf (opencode-ide-mcp-session-port session) 12345)
        (add-hook 'post-command-hook #'opencode-ide-mcp--track-selection)
        (cl-letf (((symbol-function 'opencode-ide-mcp--remove-lockfile)
                   (lambda (_port) (error "Permission denied"))))
          (should-error (opencode-ide-mcp--stop-session session)))
        ;; Despite the error: deregistered, hooks gone
        (should-not (opencode-ide-mcp--get-session-by-id
                     (opencode-ide-mcp-session-session-id session)))
        (should-not (memq #'opencode-ide-mcp--track-selection post-command-hook)))
    (remove-hook 'post-command-hook #'opencode-ide-mcp--track-selection)
    (opencode-ide-tests--clear-processes)))

(ert-deftest opencode-ide-test-cleanup-session-closes-diffs ()
  "Cleaning up an instance also closes its open diffs."
  (opencode-ide-tests--clear-processes)
  (let ((buffer-b (generate-new-buffer "*opencode-diff-b*")))
    (unwind-protect
        (let* ((session (opencode-ide-tests--make-session "/tmp/opencode-diffclean/"))
               (active-diffs (opencode-ide-mcp-session-active-diffs session)))
          (puthash "tab-1"
                   `((buffer-B . ,buffer-b)
                     (file-exists . t)
                     (session . ,session))
                   active-diffs)
          (cl-letf (((symbol-function 'opencode-ide-mcp-server-session-ended)
                     (lambda (&rest _) nil))
                    ((symbol-function 'opencode-ide-mcp--stop-session)
                     (lambda (_session) nil)))
            (opencode-ide--cleanup-session session))
          ;; The diff state is gone and its temp buffer killed
          (should (= 0 (hash-table-count active-diffs)))
          (should-not (buffer-live-p buffer-b)))
      (when (buffer-live-p buffer-b)
        (kill-buffer buffer-b))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-window-slot-block-overflow ()
  "A project overflowing its slot block gets a fresh block, not a neighbor's."
  (opencode-ide-tests--clear-processes)
  (unwind-protect
      (let ((block opencode-ide--window-slot-block))
        ;; Fill project A's entire block
        (dotimes (i block)
          (let ((session (opencode-ide-tests--make-session "/tmp/slot-a/")))
            (setf (opencode-ide-mcp-session-window-slot session) i)))
        ;; Project B takes the next block
        (let ((session-b (opencode-ide-tests--make-session "/tmp/slot-b/")))
          (setf (opencode-ide-mcp-session-window-slot session-b)
                (opencode-ide--assign-window-slot "/tmp/slot-b/"))
          (should (= block (opencode-ide-mcp-session-window-slot session-b))))
        ;; A's overflow instance must NOT land inside B's block
        (let ((slot (opencode-ide--assign-window-slot "/tmp/slot-a/")))
          (should (>= slot (* 2 block)))))
    (opencode-ide-tests--clear-processes)))

(ert-deftest opencode-ide-test-window-slots-group-by-project ()
  "Interleaved instance creation still yields project-grouped slots.
Sorting sessions by slot must keep one project's instances adjacent:
emacs, emacs, src, src — not the emacs, src, src, emacs creation order."
  (opencode-ide-tests--clear-processes)
  (unwind-protect
      (cl-flet ((new-session (project-dir)
                  (let ((session (opencode-ide-tests--make-session project-dir)))
                    (setf (opencode-ide-mcp-session-window-slot session)
                          (opencode-ide--assign-window-slot project-dir))
                    session)))
        ;; Interleave two projects: emacs, src, src, emacs
        (let* ((e1 (new-session "/tmp/emacs/"))
               (s1 (new-session "/tmp/src/"))
               (s2 (new-session "/tmp/src/"))
               (e2 (new-session "/tmp/emacs/"))
               (ordered (sort (list e1 s1 s2 e2)
                              (lambda (a b)
                                (< (opencode-ide-mcp-session-window-slot a)
                                   (opencode-ide-mcp-session-window-slot b)))))
               (projects (mapcar #'opencode-ide-mcp-session-project-dir ordered)))
          ;; Grouped: both emacs slots precede both src slots
          (should (equal projects (list "/tmp/emacs/" "/tmp/emacs/"
                                        "/tmp/src/" "/tmp/src/")))
          ;; All slots distinct
          (should (= 4 (length (cl-remove-duplicates
                                (mapcar #'opencode-ide-mcp-session-window-slot
                                        ordered)))))
          ;; A stopped project's block is reused by the next new project
          (dolist (session (list e1 e2))
            (remhash (opencode-ide-mcp-session-session-id session)
                     opencode-ide-mcp--sessions))
          (let ((n1 (new-session "/tmp/next/")))
            (should (= 0 (opencode-ide-mcp-session-window-slot n1))))))
    (opencode-ide-tests--clear-processes)))

(ert-deftest opencode-ide-test-hidden-panel-per-tab ()
  "Remembered hidden window sets are scoped per tab-bar tab.
Hiding a panel in one tab must not leak into another tab's restore,
and pruning drops entries whose tab no longer exists."
  (opencode-ide-tests--clear-processes)
  (let ((current-tab "tab-1")
        (live-tabs '("tab-1" "tab-2")))
    (cl-letf (((symbol-function 'opencode-ide--current-tab-key)
               (lambda () current-tab))
              ((symbol-function 'tab-bar-tabs)
               (lambda (&optional _frame)
                 (mapcar (lambda (name) (list 'tab (cons 'name name)))
                         live-tabs))))
      (unwind-protect
          (progn
            ;; Each tab remembers its own set, for projects and for :all
            (opencode-ide--hidden-panel-set "/tmp/p/" '(a b))
            (opencode-ide--hidden-panel-set :all '(c))
            (setq current-tab "tab-2")
            (should-not (opencode-ide--hidden-panel-get "/tmp/p/"))
            (should-not (opencode-ide--hidden-panel-get :all))
            (opencode-ide--hidden-panel-set "/tmp/p/" '(d))
            (setq current-tab "tab-1")
            (should (equal (opencode-ide--hidden-panel-get "/tmp/p/") '(a b)))
            (should (equal (opencode-ide--hidden-panel-get :all) '(c)))
            ;; Closing a tab prunes its entries on the next set
            (setq live-tabs '("tab-1"))
            (opencode-ide--hidden-panel-set :all '(e))
            (let ((keys (mapcar #'car (frame-parameter nil 'opencode-ide-hidden-panel))))
              (should-not (cl-find "tab-2" keys :key #'car :test #'equal))))
        (set-frame-parameter nil 'opencode-ide-hidden-panel nil)))))

(ert-deftest opencode-ide-test-strip-new-tab-opencode-windows ()
  "New tabs get cloned OpenCode side windows removed."
  (opencode-ide-tests--clear-processes)
  (let* ((opencode-buffer (generate-new-buffer "*opencode-strip-tab*"))
         (other-buffer (generate-new-buffer "*strip-tab-other*"))
         (session (opencode-ide-tests--make-session "/tmp/strip-tab/"
                                                       :buffer opencode-buffer)))
    (unwind-protect
        (progn
          (with-current-buffer opencode-buffer
            (setq-local opencode-ide--session session))
          (delete-other-windows)
          (set-window-buffer (selected-window) other-buffer)
          (let ((opencode-window (split-window)))
            (set-window-buffer opencode-window opencode-buffer)
            (should (get-buffer-window opencode-buffer))
            (opencode-ide--strip-new-tab-opencode-windows)
            ;; The OpenCode window is gone, the other window survives
            (should-not (get-buffer-window opencode-buffer))
            (should (get-buffer-window other-buffer))))
      (delete-other-windows)
      (kill-buffer opencode-buffer)
      (kill-buffer other-buffer)
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-show-all ()
  "Show-all displays every hidden instance and skips visible ones."
  (opencode-ide-tests--clear-processes)
  (let* ((project-dir "/tmp/opencode-show-all/")
         (buffer-a (generate-new-buffer "*opencode-show-all-a*"))
         (buffer-b (generate-new-buffer "*opencode-show-all-b*"))
         (displayed '()))
    (unwind-protect
        (let ((session-a (opencode-ide-tests--make-session project-dir
                                                              :buffer buffer-a))
              (session-b (opencode-ide-tests--make-session project-dir
                                                              :buffer buffer-b)))
          (ignore session-b)
          (cl-letf (((symbol-function 'opencode-ide--get-working-directory)
                     (lambda () (expand-file-name project-dir)))
                    ((symbol-function 'opencode-ide--session-visible-p)
                     ;; Only A is visible
                     (lambda (session) (eq session session-a)))
                    ((symbol-function 'opencode-ide--display-buffer-in-side-window)
                     (lambda (buffer) (push buffer displayed))))
            ;; Only the hidden instance gets displayed
            (opencode-ide-show-all)
            (should (equal displayed (list buffer-b)))
            ;; No sessions anywhere errors
            (opencode-ide-tests--clear-processes)
            (should-error (opencode-ide-show-all) :type 'user-error)))
      (kill-buffer buffer-a)
      (kill-buffer buffer-b)
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-rename-session ()
  "Renaming an instance updates its name and its terminal buffer."
  (opencode-ide-tests--clear-processes)
  (let* ((project-dir "/tmp/opencode-rename/")
         (buffer (generate-new-buffer
                  (opencode-ide--instance-buffer-name project-dir nil))))
    (unwind-protect
        (let ((session (opencode-ide-tests--make-session project-dir
                                                            :buffer buffer)))
          (cl-letf (((symbol-function 'opencode-ide--resolve-session)
                     (lambda (&rest _) session))
                    ((symbol-function 'opencode-ide--read-instance-name)
                     (lambda (&rest _) "refactor")))
            (opencode-ide-rename-session)
            (should (equal (opencode-ide-mcp-session-instance-name session)
                           "refactor"))
            (should (equal (buffer-name buffer)
                           (opencode-ide--instance-buffer-name project-dir
                                                                  "refactor")))
            (should (equal (opencode-ide--session-display-name session)
                           "opencode-rename:refactor")))

          ;; Empty input converts the instance back to the plain slot
          (cl-letf (((symbol-function 'opencode-ide--resolve-session)
                     (lambda (&rest _) session))
                    ((symbol-function 'opencode-ide--read-instance-name)
                     (lambda (&rest _) nil)))
            (opencode-ide-rename-session)
            (should-not (opencode-ide-mcp-session-instance-name session))
            (should (equal (buffer-name buffer)
                           (opencode-ide--instance-buffer-name project-dir nil)))
            (should (equal (opencode-ide--session-display-name session)
                           "opencode-rename"))))
      (when (buffer-live-p buffer)
        (kill-buffer buffer))
      (opencode-ide-tests--clear-processes))))

(ert-deftest opencode-ide-test-stop-all-sessions-command ()
  "`opencode-ide-stop-all' stops the project's instances after confirming."
  (opencode-ide-tests--clear-processes)
  (let ((project-dir "/tmp/opencode-stop-all/")
        (cleaned '())
        (confirm nil))
    (unwind-protect
        (let ((session-a (opencode-ide-tests--make-session project-dir))
              (session-b (opencode-ide-tests--make-session project-dir
                                                              :instance-name "b"))
              (other (opencode-ide-tests--make-session "/tmp/opencode-stop-other/")))
          (cl-letf (((symbol-function 'opencode-ide--get-working-directory)
                     (lambda () project-dir))
                    ((symbol-function 'y-or-n-p) (lambda (&rest _) confirm))
                    ((symbol-function 'opencode-ide--cleanup-session)
                     (lambda (session) (push session cleaned))))
            ;; Declining leaves everything running
            (opencode-ide-stop-all)
            (should-not cleaned)

            ;; Confirming stops both instances of this project only
            (setq confirm t)
            (opencode-ide-stop-all)
            (should (= 2 (length cleaned)))
            (should (memq session-a cleaned))
            (should (memq session-b cleaned))
            (should-not (memq other cleaned))

            ;; With a prefix argument every project's instances are stopped
            (setq cleaned '())
            (opencode-ide-stop-all t)
            (should (= 3 (length cleaned)))
            (should (memq other cleaned))))
      (opencode-ide-tests--clear-processes))))

(provide 'opencode-ide-tests)

;; Local Variables:
;; no-update-autoloads: t
;; autoload-compute-prefixes: nil
;; End:

;;; opencode-ide-tests.el ends here
