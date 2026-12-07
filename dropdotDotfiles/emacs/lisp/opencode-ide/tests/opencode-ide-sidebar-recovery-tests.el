;;; opencode-ide-sidebar-recovery-tests.el --- Recovery honors visibility -*- lexical-binding: t; -*-
(require 'opencode-ide-sidebar-tests)

(defmacro opencode-sidebar-recovery-test (&rest body)
  (declare (indent 0))
  `(opencode-ide-native-test
     (let ((saved (frame-parameter nil 'opencode-ide-sidebar))
           (opencode-ide-mcp--sessions (make-hash-table :test 'equal))
           (opencode-ide-persistent-sidebar-mode t)
           (opencode-ide-focus-on-open nil))
       (setf (opencode-ide-mcp-session-buffer s) buffer)
       (puthash (opencode-ide-mcp-session-session-id s) s opencode-ide-mcp--sessions)
       (unwind-protect (save-window-excursion ,@body)
         (set-frame-parameter nil 'opencode-ide-sidebar saved)))))

(ert-deftest opencode-sidebar-recovery-hidden-stays-hidden ()
  (opencode-sidebar-recovery-test
    (set-frame-parameter nil 'opencode-ide-sidebar (cons buffer nil))
    (cl-letf (((symbol-function 'opencode-ide--display-buffer-in-side-window)
               (lambda (&rest _) (ert-fail "Hidden sidebar was displayed"))))
      (opencode-ide-sidebar-recover s)
      (should-not (opencode-ide-sidebar-review-window s)))
    (should-not (cdr (frame-parameter nil 'opencode-ide-sidebar)))))

(ert-deftest opencode-sidebar-recovery-shown-stays-shown ()
  (opencode-sidebar-recovery-test
    (set-frame-parameter nil 'opencode-ide-sidebar (cons buffer t))
    (opencode-ide-sidebar-recover s)
    (let ((window (get-buffer-window buffer)))
      (should window)
      (should (eq window (opencode-ide-sidebar-review-window s)))
      (should (cdr (frame-parameter nil 'opencode-ide-sidebar))))))

(ert-deftest opencode-sidebar-recovery-dead-owner-retains-hidden-toggle ()
  (opencode-sidebar-recovery-test
    (let ((dead (generate-new-buffer " *old sidebar*")))
      (kill-buffer dead)
      (set-frame-parameter nil 'opencode-ide-sidebar (cons dead nil))
      (opencode-ide-sidebar-recover s)
      (should (equal (frame-parameter nil 'opencode-ide-sidebar) (cons buffer nil)))
      (should-not (get-buffer-window buffer)))))

(ert-deftest opencode-sidebar-recovery-with-no-previous-choice-does-not-open-chat ()
  (opencode-sidebar-recovery-test
    (set-frame-parameter nil 'opencode-ide-sidebar nil)
    (opencode-ide-sidebar-recover s)
    (should-not (opencode-ide-sidebar-review-window s))
    (should (equal (frame-parameter nil 'opencode-ide-sidebar) (cons buffer nil)))))

(ert-deftest opencode-sidebar-recovery-native-initialization-can-stay-hidden ()
  (opencode-sidebar-recovery-test
    (cl-letf (((symbol-function 'opencode-ide-protocol-connect) #'ignore)
              ((symbol-function 'opencode-ide-context-select) #'ignore)
              ((symbol-function 'opencode-ide-mcp-server-update-session-buffer) #'ignore)
              ((symbol-function 'opencode-ide--display-buffer-in-side-window)
               (lambda (&rest _) (ert-fail "Background initialization opened chat"))))
      (opencode-ide-open-native s t)
      (should (eq (opencode-ide-mcp-session-buffer s) buffer)))))

(ert-deftest opencode-sidebar-recovery-async-file-visit-keeps-latest-toggle ()
  (require 'opencode-ide-review-recovery)
  (opencode-sidebar-recovery-test
    (let* ((opencode-ide-review-recovery--opening (make-hash-table :test 'equal))
           (opencode-ide-review-recovery--operations (make-hash-table :test 'equal))
           (entry (list :session s :record '((id . "saved") (directory . "/tmp/")
                                             (sessionID . "ses_test") (status . "pending"))))
           callback resumed)
      (puthash "saved" entry opencode-ide-review-recovery--operations)
      (set-frame-parameter nil 'opencode-ide-sidebar (cons buffer t))
      (cl-letf (((symbol-function 'opencode-ide-session-recover)
                 (lambda (_owner cb) (setq callback cb)))
                ((symbol-function 'opencode-ide-browser-show-owner)
                 (lambda (&rest _) (ert-fail "File visit explicitly displayed chat")))
                ((symbol-function 'opencode-ide-review-recovery-resume)
                 (lambda (_owner) (setq resumed t))))
        (opencode-ide-review-recovery--open-conversation entry buffer)
        ;; A user toggle while the backend reconnects must win.
        (set-frame-parameter nil 'opencode-ide-sidebar (cons buffer nil))
        (funcall callback s nil)
        (should resumed)
        (should-not (get-buffer-window buffer))
        (should-not (cdr (frame-parameter nil 'opencode-ide-sidebar)))))))
