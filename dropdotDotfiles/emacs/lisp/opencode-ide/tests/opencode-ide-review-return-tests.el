;;; opencode-ide-review-return-tests.el --- Review controls and return layout -*- lexical-binding: t; -*-
(require 'opencode-ide-review-actions-tests)
(require 'opencode-ide-layout-tests)

(ert-deftest opencode-ide-actions-headers-distinguish-pane-and-control-shortcuts ()
  (opencode-ide-actions-test "old\n" "new\n"
    (setq-local opencode-ide-review-actions--key "active")
    (opencode-ide-review-actions--headers)
    (should (string-prefix-p " Control panel:" header-line-format))
    (should (string-match-p "Last decision finishes review" header-line-format))
    (with-current-buffer right
      (should (string-match-p "C-c C-a Accept" header-line-format))
      (should (string-match-p "C-c C-d Decline" header-line-format))
      (should (eq (lookup-key opencode-ide-review-actions-mode-map (kbd "C-c C-a"))
                  #'opencode-ide-review-accept-hunk))
      (should-not (lookup-key opencode-ide-review-actions-mode-map "a")))))

(ert-deftest opencode-ide-layout-review-finish-replaces-dead-minifiles-with-unsaved-source ()
  (save-window-excursion
    (let ((source (generate-new-buffer " *review return source*")) placeholder configuration)
      (unwind-protect
          (progn
            (delete-other-windows)
            (with-current-buffer source
              (setq buffer-file-name "/tmp/review-return-unsaved.cpp")
              (insert "unsaved source text"))
            (tab-bar-select-restore-windows
             nil (list (list (selected-window) "*minifiles: review-return-dead*" 1 1)) nil)
            (setq placeholder (window-buffer) configuration (current-window-configuration))
            (opencode-ide-actions-test "old\n" "new\n"
              (setq-local opencode-ide-review-actions--key "active")
              (setq-local ediff-quit-hook
                          (list (lambda () (opencode-ide-layout-restore-review
                                            configuration "/tmp/review-return-unsaved.cpp"))))
              (opencode-ide-review-accept-hunk)
              (should (opencode-ide-review-draft-finished draft))
              (should (eq (window-buffer) source))
              (should-not (get-buffer-window control))
              (should (equal (with-current-buffer source (buffer-string)) "unsaved source text"))
              (should (buffer-modified-p source))))
        (when (buffer-live-p source) (with-current-buffer source (set-buffer-modified-p nil)) (kill-buffer source))
        (when (buffer-live-p placeholder) (kill-buffer placeholder))))))

(ert-deftest opencode-ide-layout-review-return-reuses-surviving-buffer ()
  (save-window-excursion
    (let ((live (generate-new-buffer "*minifiles: review-return-live*")) placeholder)
      (unwind-protect
          (progn
            (delete-other-windows)
            (tab-bar-select-restore-windows nil
             (list (list (selected-window) (buffer-name live) 1 1)) nil)
            (setq placeholder (window-buffer))
            (opencode-ide-layout-repair-review nil)
            (should (eq (window-buffer) live)))
        (when (buffer-live-p placeholder) (kill-buffer placeholder))
        (when (buffer-live-p live) (kill-buffer live))))))

(provide 'opencode-ide-review-return-tests)
