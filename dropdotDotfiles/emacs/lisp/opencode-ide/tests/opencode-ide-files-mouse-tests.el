;;; opencode-ide-files-mouse-tests.el --- Tree mouse semantics -*- lexical-binding: t; -*-
(require 'opencode-ide-files-preview-tests)

(defun opencode-ide-files-mouse-test-event (type window position)
  "Build a mouse event of TYPE at POSITION in WINDOW."
  (list type (list window position '(0 . 0) 0)))

(defun opencode-ide-files-mouse-test-row (text)
  (save-excursion (goto-char (point-min)) (search-forward text) (line-beginning-position)))

(ert-deftest opencode-ide-files-mouse-selects-first-click-activates-second-once ()
  (opencode-ide-files-test
    (save-window-excursion
      (switch-to-buffer (current-buffer))
      (opencode-ide-files-record s "ses_test" "src/deep/file.el" "update" "applied")
      (opencode-ide-files-render)
      (let ((w (selected-window)) (files 0)
            (folder (opencode-ide-files-mouse-test-row "src/deep/")))
        (cl-letf (((symbol-function 'opencode-ide-files-visit) (lambda () (ert-fail "Mouse visited source")))
                  ((symbol-function 'opencode-ide-files-preview-select) (lambda () (cl-incf files))))
          (opencode-ide-files-mouse (opencode-ide-files-mouse-test-event 'mouse-1 w (+ folder 5)))
          (should-not (get-text-property (point) 'opencode-files-folded))
          (opencode-ide-files-mouse (opencode-ide-files-mouse-test-event 'double-mouse-1 w (+ folder 5)))
          (should (get-text-property (point) 'opencode-files-folded))
          (should (= files 0))
          (opencode-ide-files-mouse (opencode-ide-files-mouse-test-event 'mouse-1 w folder))
          (should (get-text-property (point) 'opencode-files-folded))
          (opencode-ide-files-mouse (opencode-ide-files-mouse-test-event 'double-mouse-1 w folder))
          (should-not (get-text-property (point) 'opencode-files-folded))
          ;; Status column, icon/name, and end-of-row all select the same file.
          (let ((row (opencode-ide-files-mouse-test-row "file.el")))
            (dolist (offset '(0 5 12))
              (opencode-ide-files-mouse (opencode-ide-files-mouse-test-event 'mouse-1 w (+ row offset)))
              (should (= (point) row)))
            (should (= files 0))
            (opencode-ide-files-mouse (opencode-ide-files-mouse-test-event 'double-mouse-1 w row))
            (should (= files 1))
            (should (eq (selected-window) w))))))))

(ert-deftest opencode-ide-files-mouse-headers-blank-space-buttons-and-foreign-windows ()
  (opencode-ide-files-test
    (save-window-excursion
      (switch-to-buffer (current-buffer))
      (opencode-ide-files-render)
      (let ((w (selected-window)) (refreshes 0))
        (cl-letf (((symbol-function 'opencode-ide-files-preview-select) (lambda () (ert-fail "Activated blank row")))
                  ((symbol-function 'opencode-ide-files-visit) (lambda () (ert-fail "Visited blank row")))
                  ((symbol-function 'opencode-ide-files-refresh) (lambda () (cl-incf refreshes))))
          (dolist (p (list (point-min) (point-max) (save-excursion (goto-char 1) (forward-line 1) (point))))
            (opencode-ide-files-mouse (opencode-ide-files-mouse-test-event 'mouse-1 w p))
            (opencode-ide-files-mouse (opencode-ide-files-mouse-test-event 'double-mouse-1 w p)))
          (goto-char 1) (search-forward "↻")
          (let ((p (1- (point))))
            (opencode-ide-files-mouse (opencode-ide-files-mouse-test-event 'mouse-1 w p))
            (opencode-ide-files-mouse (opencode-ide-files-mouse-test-event 'double-mouse-1 w p)))
          (should (= refreshes 1))
          (let ((foreign (split-window-below)))
            (set-window-buffer foreign (get-buffer-create " *mouse foreign*"))
            (unwind-protect
                (progn
                  (opencode-ide-files-mouse (opencode-ide-files-mouse-test-event 'double-mouse-1 foreign 1))
                  (should (eq w (selected-window))))
              (kill-buffer (window-buffer foreign)))))))))

(ert-deftest opencode-ide-files-mouse-double-opens-real-preview-with-follow-disabled ()
  (opencode-ide-files-test
    (save-window-excursion
      (switch-to-buffer (current-buffer))
      (let ((tree (current-buffer)) (opencode-ide-files-follow-cursor nil)
            (path "/tmp/mouse-preview.el")
            (opencode-ide-files-preview--snapshots (make-hash-table :test 'eq)))
        (opencode-ide-files-record s "ses_test" path "update" "applied" nil "tool")
        (opencode-ide-files-preview-notice s
          `((sessionID . "ses_test") (toolID . "tool") (status . "applied")
            (previews . (((path . ,path) (before . "before\n") (after . "after\n"))))))
        (opencode-ide-files-render)
        (let* ((w (selected-window)) (row (opencode-ide-files-mouse-test-row "mouse-preview.el")))
          (unwind-protect
              (progn
                (let ((other (split-window-below)))
                  (set-window-buffer other buffer)
                  (select-window other))
                (opencode-ide-files-mouse (opencode-ide-files-mouse-test-event 'mouse-1 w row))
                (should (eq w (selected-window)))
                (opencode-ide-files-preview-at-point)
                (should-not opencode-ide-files-preview--control)
                (opencode-ide-files-mouse (opencode-ide-files-mouse-test-event 'double-mouse-1 w row))
                (opencode-ide-files-preview-at-point)
                (let ((control opencode-ide-files-preview--control))
                  (should (buffer-live-p control))
                  (should (eq (window-buffer (selected-window)) tree))
                  (with-current-buffer control
                    (should (equal (with-current-buffer ediff-buffer-B (buffer-string)) "after\n"))
                    (should (buffer-local-value 'buffer-read-only ediff-buffer-B)))
                  (opencode-ide-files-mouse (opencode-ide-files-mouse-test-event 'double-mouse-1 (selected-window) (point)))
                  (should (eq control opencode-ide-files-preview--control)))
                (should-not opencode-ide-files-preview--timer)
                ;; Moving away invalidates an explicit selection without enabling follow.
                (goto-char (point-min)) (opencode-ide-files-preview-at-point)
                (should-not opencode-ide-files-preview--explicit)
                (should-not opencode-ide-files-follow-cursor))
            (with-current-buffer tree (opencode-ide-files-preview-cancel))))))))

(ert-deftest opencode-ide-files-mouse-rapid-double-clicks-discard-stale-results ()
  (opencode-ide-files-test
    (save-window-excursion
      (switch-to-buffer (current-buffer))
      (let ((tree (current-buffer)) (opencode-ide-files-follow-cursor nil)
            callbacks shown)
        (opencode-ide-files-record s "ses_test" "one.el" "update" "applied")
        (opencode-ide-files-record s "ses_test" "two.el" "update" "applied")
        (opencode-ide-files-render)
        (unwind-protect
            (cl-letf (((symbol-function 'opencode-ide-client-get-diff)
                       (lambda (_s _c callback &rest _) (push callback callbacks) nil))
                      ((symbol-function 'opencode-ide-files-preview--show)
                       (lambda (_tree _generation record _before after)
                         (push (list (plist-get record :path) after) shown))))
              (dolist (file '("one.el" "two.el"))
                (opencode-ide-files-mouse
                 (opencode-ide-files-mouse-test-event 'double-mouse-1 (selected-window)
                                                      (opencode-ide-files-mouse-test-row file)))
                ;; The ordinary post-command hook must retain an explicit
                ;; request even though automatic cursor following is off.
                (opencode-ide-files-preview-at-point))
              (should (= 2 (length callbacks)))
              (funcall (cadr callbacks) '((:file "one.el" :before "old" :after "stale")) nil)
              (should-not shown)
              (funcall (car callbacks) '((:file "two.el" :before "old" :after "latest")) nil)
              (should (equal shown '(("/tmp/two.el" "latest")))))
          (with-current-buffer tree (opencode-ide-files-preview-cancel)))))))

(ert-deftest opencode-ide-files-mouse-bindings-override-evil-drag-selection ()
  (require 'evil)
  (with-temp-buffer
    (opencode-ide-files-mode)
    (evil-local-mode 1)
    (dolist (state '(normal motion))
      (evil-change-state state)
      (should (eq (key-binding [down-mouse-1]) #'mouse-set-point))
      (should (eq (key-binding [mouse-1]) #'opencode-ide-files-mouse))
      (should (eq (key-binding [double-mouse-1]) #'opencode-ide-files-mouse))
      (should (eq (key-binding [double-down-mouse-1]) #'ignore))
      (should (eq (key-binding [triple-mouse-1]) #'ignore)))))

(provide 'opencode-ide-files-mouse-tests)
