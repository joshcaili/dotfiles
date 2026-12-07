;;; opencode-ide-review-window-keys-tests.el --- Control-panel window commands -*- lexical-binding: t; -*-
(require 'opencode-ide-review-actions-tests)
(require 'evil)

(ert-deftest opencode-review-control-has-evil-window-prefix ()
  (opencode-ide-actions-test "original\n" "changed\n"
    (let ((evil-mode t))
      (opencode-ide-review-display-attach control t)
      (with-selected-window (get-buffer-window control t)
        (evil-local-mode 1) (evil-emacs-state)
        (dolist (entry '(("C-w h" . evil-window-left) ("C-w j" . evil-window-down)
                         ("C-w k" . evil-window-up) ("C-w l" . evil-window-right)))
          (should (eq (key-binding (kbd (car entry))) (cdr entry))))
        (should (eq (key-binding "a") #'opencode-ide-review-accept-hunk))
        (should (eq (key-binding "d") #'opencode-ide-review-decline-hunk))
        (let ((original (selected-window)))
          (call-interactively (key-binding (kbd "C-w k")))
          (should-not (eq original (selected-window)))
          (should (memq (window-buffer (selected-window)) (list left right)))))
      ;; Insert-state Ctrl-w in the editable pane must retain Evil's binding.
      (with-current-buffer right
        (evil-insert-state)
        (should (eq (key-binding (kbd "C-w")) #'evil-delete-backward-word))))))

(ert-deftest opencode-review-control-window-prefix-is-optional-and-scoped ()
  (opencode-ide-review-test "original\n" "changed\n"
    (let ((evil-mode t))
      (opencode-ide-review-display-attach control t)
      (should (buffer-local-value 'opencode-ide-review-display--control-window-keys-mode control)))
    (let ((evil-mode nil))
      (opencode-ide-review-display--enable-pane-evil)
      (should-not (buffer-local-value 'opencode-ide-review-display--control-window-keys-mode control)))
    (with-temp-buffer
      (should-not opencode-ide-review-display--control-window-keys-mode))))
