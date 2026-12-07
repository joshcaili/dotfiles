;;; opencode-ide-review-pane-evil-tests.el --- Snapshot Evil activation -*- lexical-binding: t; -*-
(require 'opencode-ide-review-actions-tests)
(require 'evil)

(ert-deftest opencode-ide-review-left-pane-supports-visual-selection ()
  (opencode-ide-actions-test "original text\n" "proposed text\n"
    (let ((evil-mode t))
      ;; Reattachment must also repair already-open hidden snapshots.
      (with-current-buffer left (evil-local-mode -1))
      (opencode-ide-review-display-attach control t)
      (with-selected-window (get-buffer-window left t)
        (should evil-local-mode)
        (should buffer-read-only)
        (dolist (entry '(("v" . char) ("V" . line) ("\C-v" . block)))
          (evil-normal-state)
          (goto-char (point-min))
          (call-interactively (key-binding (car entry)))
          (should (evil-visual-state-p))
          (should (eq (cdr entry) evil-visual-selection)))
        (evil-normal-state)
        (goto-char (point-min))
        (call-interactively (key-binding "v"))
        (evil-forward-char 3)
        (should (use-region-p))
        (should-error (insert "no") :type 'buffer-read-only)
        (let ((inhibit-read-only t))
          (should-error (insert "no") :type 'user-error))
        (should (equal (buffer-string) "original text\n"))))))

(ert-deftest opencode-ide-review-pane-evil-respects-disabled-global-mode ()
  (opencode-ide-review-test "original\n" "changed\n"
    (let ((evil-mode nil))
      (with-current-buffer left (evil-local-mode -1))
      (opencode-ide-review-display-attach control t)
      (should-not (buffer-local-value 'evil-local-mode left)))))

(ert-deftest opencode-ide-review-pane-evil-preserves-existing-state ()
  (opencode-ide-review-test "original\n" "changed\n"
    (let ((evil-mode t))
      (with-current-buffer right (evil-local-mode 1) (evil-insert-state))
      (opencode-ide-review-display-attach control t)
      (should (eq 'insert (buffer-local-value 'evil-state right))))))
