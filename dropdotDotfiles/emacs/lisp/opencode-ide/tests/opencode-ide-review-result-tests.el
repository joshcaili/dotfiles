;;; opencode-ide-review-result-tests.el --- Result visibility -*- lexical-binding: t; -*-
(require 'ert)
(require 'opencode-ide-v2)

(ert-deftest opencode-ide-review-result-replaces-blank-editor-preserving-focus ()
  (let ((path (make-temp-file "opencode-result-" nil ".txt" "accepted result\n"))
        (blank (generate-new-buffer " *result blank*"))
        (chat (generate-new-buffer " *result chat*")))
    (unwind-protect
        (save-window-excursion
          (delete-other-windows)
          (switch-to-buffer blank)
          (let* ((editor (selected-window))
                 (terminal (display-buffer-in-side-window chat '((side . right)))))
            (select-window terminal)
            (opencode-ide-v2--show-reviewed-file (list :item `((path . ,path))))
            (should (eq terminal (selected-window)))
            (should (eq chat (window-buffer terminal)))
            (should (equal path (buffer-file-name (window-buffer editor))))
            (should (equal "accepted result\n" (with-current-buffer (window-buffer editor) (buffer-string))))))
      (when-let* ((buffer (get-file-buffer path))) (kill-buffer buffer))
      (kill-buffer blank) (kill-buffer chat) (delete-file path))))

(ert-deftest opencode-ide-review-result-keeps-unsaved-edits ()
  (let ((path (make-temp-file "opencode-result-" nil ".txt" "saved\n")))
    (unwind-protect
        (save-window-excursion
          (let ((buffer (find-file-noselect path)))
            (with-current-buffer buffer (insert "local "))
            (opencode-ide-v2--show-reviewed-file (list :item `((path . ,path))))
            (should (buffer-modified-p buffer))
            (should (equal "local saved\n" (with-current-buffer buffer (buffer-string))))))
      (when-let* ((buffer (get-file-buffer path)))
        (with-current-buffer buffer (set-buffer-modified-p nil)) (kill-buffer buffer))
      (delete-file path))))

(ert-deftest opencode-ide-review-result-shown-after-layout-cleanup ()
  (let* ((path (make-temp-file "opencode-result-" nil ".txt" "result\n"))
         (blank (generate-new-buffer " *result old layout*"))
         (session (make-opencode-ide-mcp-session
                   :active-diffs (make-hash-table :test 'equal)
                   :deferred (make-hash-table :test 'equal)))
         (opencode-ide-v2--reviews (make-hash-table :test 'equal))
         (opencode-ide-v2--active-review "result")
         (opencode-ide-v2--pending-reviews nil)
         (opencode-ide-review-recovery--shutting-down nil))
    (unwind-protect
        (save-window-excursion
          (delete-other-windows)
          (puthash "result" (list :session session :item `((path . ,path))) opencode-ide-v2--reviews)
          (cl-letf (((symbol-function 'opencode-ide-review-recovery-review-finished) #'ignore)
                    ((symbol-function 'opencode-ide-v2--files-notify) #'ignore)
                    ((symbol-function 'opencode-ide-files-preview-notice) #'ignore)
                    ((symbol-function 'run-at-time) #'ignore)
                    ((symbol-function 'opencode-ide-mcp--cleanup-diff)
                     (lambda (&rest _) (switch-to-buffer blank))))
            (opencode-ide-v2--finish-review "result" "accepted" "result\n")
            (should (equal path (buffer-file-name (window-buffer (selected-window)))))))
      (when-let* ((buffer (get-file-buffer path))) (kill-buffer buffer))
      (kill-buffer blank) (delete-file path))))

(provide 'opencode-ide-review-result-tests)
