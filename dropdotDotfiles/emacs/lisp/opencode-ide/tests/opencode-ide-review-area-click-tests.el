;;; opencode-ide-review-area-click-tests.el --- Special-area mouse regressions -*- lexical-binding: t; -*-
(require 'opencode-ide-review-display-tests)

(ert-deftest opencode-ide-review-area-clicks-dispatch-from-control-to-pane ()
  (opencode-ide-review-test "top\ntail\n" "top\nadded\nmore\ntail\n"
    (let ((before (mapcar (lambda (b) (with-current-buffer b (buffer-string))) (list left right))))
      (dolist (area '(nil left-fringe right-fringe))
        (dolist (button '(down-mouse-1 mouse-1))
          (select-window (get-buffer-window control))
          (let* ((position (list (car windows) area '(10 . 10) 0 nil
                                 (and area 2)))
                 (event (list button position))
                 (command (key-binding (vector area button))))
            (should (eq command #'opencode-ide-review-display--click-filler))
            (cl-letf (((symbol-function 'mouse-set-point)
                       (lambda (&rest _) (ert-fail "Passed special area to text mouse handler"))))
              (funcall command event))
            (should (eq (selected-window) (car windows)))
            (when area (should (= (point) 2))))))
      (should (equal before (mapcar (lambda (b) (with-current-buffer b (buffer-string)))
                                   (list left right)))))))

(ert-deftest opencode-ide-review-area-click-on-padding-uses-anchor ()
  (opencode-ide-review-test "top\ntail\n" "top\nadded\nmore\ntail\n"
    (let* ((gap (car (opencode-ide-review-display-state-overlays state)))
           (text (overlay-get gap 'opencode-review-string))
           (window (overlay-get gap 'window))
           (event (list 'down-mouse-1 (list window nil '(10 . 10) 0 (cons text 0))))
           (map (get-text-property 0 'keymap text)))
      (select-window (get-buffer-window control))
      (should-not (posn-point (event-start event)))
      (funcall (lookup-key map [nil down-mouse-1]) event)
      (should (eq (selected-window) window))
      (should (= (point) (overlay-start gap))))))

(ert-deftest opencode-ide-review-area-click-without-position-preserves-pane-point ()
  (opencode-ide-review-test "top\ntail\n" "top\nnew\ntail\n"
    (set-window-point (car windows) 3)
    (select-window (get-buffer-window control))
    (opencode-ide-review-display--click-filler
     (list 'mouse-1 (list (car windows) nil '(10 . 10) 0)))
    (should (eq (selected-window) (car windows)))
    (should (= (point) 3))))

(ert-deftest opencode-ide-review-area-bindings-leave-normal-text-and-other-buffers-alone ()
  (opencode-ide-review-test "a\n" "b\n"
    (with-current-buffer left
      (should-not (lookup-key opencode-ide-review-display--keys-mode-map [down-mouse-1]))
      (should-not (lookup-key opencode-ide-review-display--keys-mode-map [mouse-1])))
    (let* ((other (generate-new-buffer " *unrelated area-click test*"))
           (selected (selected-window)))
      (unwind-protect
          (progn
            (set-window-buffer (cadr windows) other)
            (opencode-ide-review-display--click-filler
             (list 'mouse-1 (list (cadr windows) nil '(10 . 10) 0)))
            (should (eq selected (selected-window)))
            (with-current-buffer other
              (should-not opencode-ide-review-display--keys-mode)
              (should-not (memq opencode-ide-review-display--keys-mode-map (current-active-maps)))))
        (set-window-buffer (cadr windows) right)
        (kill-buffer other)))))

(ert-deftest opencode-ide-review-area-click-bindings-removed-after-quit ()
  (opencode-ide-review-test "a\n" "b\n"
    (with-current-buffer control (setq ediff-quit-hook nil) (ediff-really-quit nil))
    (dolist (buffer (list left right))
      (with-current-buffer buffer
        (should-not opencode-ide-review-display--keys-mode)
        (should-not (memq opencode-ide-review-display--keys-mode-map (current-active-maps)))))))

(ert-deftest opencode-ide-review-echo-click-does-not-open-messages-or-replace-panes ()
  (opencode-ide-review-test "before\n" "after\n"
    (select-window (get-buffer-window control))
    (let* ((this-command 'view-echo-area-messages)
           (last-input-event (list 'mouse-1 (list (minibuffer-window) 1 '(10 . 0) 0)))
           (selected (selected-window)))
      ;; Exercise the actual command that the inactive minibuffer binds.
      (dotimes (_ 10) (call-interactively #'view-echo-area-messages))
      (should (eq (selected-window) selected))
      (should (eq (window-buffer (car windows)) left))
      (should (eq (window-buffer (cadr windows)) right)))))

(ert-deftest opencode-ide-review-echo-guard-preserves-explicit-log-access ()
  (opencode-ide-review-test "before\n" "after\n"
    (let ((this-command 'view-echo-area-messages) (last-input-event ?e) called)
      (opencode-ide-review-display--echo-messages (lambda () (setq called t)))
      (should called))
    (let ((this-command 'other-command)
          (last-input-event (list 'mouse-1 (list (minibuffer-window) 1 '(10 . 0) 0))) called)
      (opencode-ide-review-display--echo-messages (lambda () (setq called t)))
      (should called))
    (let ((this-command 'view-echo-area-messages)
          (last-input-event (list 'mouse-1 (list (minibuffer-window) 1 '(10 . 0) 0))) called)
      ;; A hidden review must not change ordinary echo-area behavior.
      (set-window-dedicated-p (get-buffer-window control) nil)
      (set-window-buffer (get-buffer-window control) (get-buffer-create " *hidden control test*"))
      (unwind-protect
          (progn
            (opencode-ide-review-display--echo-messages (lambda () (setq called t)))
            (should called))
        (kill-buffer " *hidden control test*")))))

(ert-deftest opencode-ide-review-echo-guard-does-not-affect-ordinary-editor ()
  (let ((opencode-ide-review-display--reviews nil)
        (this-command 'view-echo-area-messages)
        (last-input-event (list 'mouse-1 (list (minibuffer-window) 1 '(10 . 0) 0))) called)
    (opencode-ide-review-display--echo-messages (lambda () (setq called t)))
    (should called)))

(provide 'opencode-ide-review-area-click-tests)
