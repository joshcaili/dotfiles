;;; opencode-ide-layout-tests.el --- Restored view regressions -*- lexical-binding: t; -*-
(require 'ert)
(require 'opencode-ide-layout)

(ert-deftest opencode-ide-layout-recognizes-twelve-generations-of-placeholders ()
  (save-window-excursion
    (dolist (view `((conversation . "*opencode[layout-test]*")
                    (review . ,(format "*review-%s*" (make-string 64 ?a)))
                    (files . "*opencode files opencode-layout-test-1*")))
      (let ((name (cdr view)) placeholders)
        (unwind-protect
            (dotimes (_ 12)
              (tab-bar-select-restore-windows
               nil (list (list (selected-window) name 1 1)) nil)
              (let ((buffer (window-buffer (selected-window))))
                (push buffer placeholders)
                (should (equal (opencode-ide-layout-placeholder buffer) view))
                (setq name (buffer-name buffer))))
          (mapc #'kill-buffer placeholders))))))

(ert-deftest opencode-ide-layout-cleans-readable-desktop-through-twelve-restores ()
  (save-window-excursion
    (let ((editor (generate-new-buffer " *layout source*"))
          (foreign (generate-new-buffer " *layout foreign*"))
          (window-restore-killed-buffer-windows #'tab-bar-select-restore-windows)
          placeholders state)
      (unwind-protect
          (progn
            (delete-other-windows)
            (switch-to-buffer editor)
            (with-current-buffer editor (setq buffer-file-name "/tmp/opencode-layout-source"))
            (let* ((review (split-window-right))
                   (files (split-window (selected-window) 12 'left))
                   (other (split-window (selected-window) nil 'below)))
              (tab-bar-select-restore-windows
               nil (list (list review (format "*review-%s*" (make-string 64 ?b)) 1 1)
                         (list files "*opencode files opencode-layout-test-1*" 1 1)
                         (list other (buffer-name foreign) 1 1)) nil)
              (setq placeholders (mapcar #'window-buffer (list review files other)))
              (select-window review))
            (setq state (window-state-get (frame-root-window) t))
            (dotimes (cycle 12)
              (let ((ignore-window-parameters t)) (delete-other-windows))
              (switch-to-buffer editor)
              ;; A new process has no buffers for the saved dead panes.
              (mapc (lambda (buffer) (when (buffer-live-p buffer) (kill-buffer buffer))) placeholders)
              (window-state-put state (frame-root-window) 'safe)
              (setq placeholders (delq editor (mapcar #'window-buffer (window-list))))
              (when (zerop cycle)
                (should (= 2 (cl-count-if
                              (lambda (window) (opencode-ide-layout-placeholder (window-buffer window)))
                              (window-list)))))
              (opencode-ide-layout-cleanup)
              (should (get-buffer-window editor))
              (should-not (cl-some
                           (lambda (window) (opencode-ide-layout-placeholder (window-buffer window)))
                           (window-list)))
              ;; Keep another application's dead-buffer explanation.
              (should (= 2 (length (window-list))))
              (should (eq (window-buffer (selected-window)) editor))
              (setq state (window-state-get (frame-root-window) t))))
        (let ((ignore-window-parameters t)) (delete-other-windows))
        (switch-to-buffer (get-buffer-create "*scratch*"))
        (mapc (lambda (buffer) (when (buffer-live-p buffer) (kill-buffer buffer)))
              (append placeholders (list editor foreign)))))))

(ert-deftest opencode-ide-layout-reuses-live-view-and-preserves-similar-buffers ()
  (save-window-excursion
    (let* ((name (format "*review-%s*" (make-string 64 ?c)))
           (proposal (generate-new-buffer name))
           (similar (generate-new-buffer " *Old buffer *opencode files ordinary**"))
           placeholder)
      (unwind-protect
          (progn
            (delete-other-windows)
            (switch-to-buffer similar)
            (with-current-buffer similar (insert "ordinary buffer text") (special-mode))
            (let ((pane (split-window-right)))
              (tab-bar-select-restore-windows nil (list (list pane name 1 1)) nil)
              (setq placeholder (window-buffer pane))
              (with-current-buffer proposal (insert "unsaved proposal edits"))
              (opencode-ide-layout-cleanup)
              (should (eq (window-buffer pane) proposal))
              (should (get-buffer-window similar))
              (should (equal (with-current-buffer proposal (buffer-string)) "unsaved proposal edits"))))
        (mapc #'kill-buffer (list proposal similar placeholder))))))

(ert-deftest opencode-ide-layout-sole-dead-side-pane-becomes-an-editor ()
  (save-window-excursion
    (let (placeholder)
      (unwind-protect
          (progn
            (delete-other-windows)
            (tab-bar-select-restore-windows
             nil (list (list (selected-window) "*opencode files opencode-layout-test-1*" 1 1)) nil)
            (setq placeholder (window-buffer (selected-window)))
            (set-window-parameter nil 'window-side 'left)
            (set-window-parameter nil 'opencode-files t)
            (set-window-dedicated-p nil t)
            (opencode-ide-layout-cleanup)
            (should (= 1 (length (window-list))))
            (should-not (window-parameter nil 'window-side))
            (should-not (window-parameter nil 'opencode-files))
            (should-not (window-dedicated-p))
            (should-not (eq (window-buffer) placeholder)))
        (kill-buffer placeholder)))))

(provide 'opencode-ide-layout-tests)
;;; opencode-ide-layout-tests.el ends here
