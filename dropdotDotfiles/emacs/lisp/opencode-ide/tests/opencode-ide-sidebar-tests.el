;;; opencode-ide-sidebar-tests.el --- Persistent sidebar regressions -*- lexical-binding: t; -*-
(require 'opencode-ide-native-tests)
(defvar codex-ide-new-session-split)

(ert-deftest opencode-ide-sidebar-toggle-preserves-explorer-and-ediff ()
  "Hide/show only the conversation, including after readable layout restore."
  (require 'opencode-ide-files)
  (require 'ediff)
  (opencode-ide-native-test
    (let ((saved (frame-parameter nil 'opencode-ide-sidebar))
          (opencode-ide-mcp--sessions (make-hash-table :test 'equal))
          (opencode-ide-focus-on-open nil) (opencode-ide-use-side-window t)
          (opencode-ide-window-width 12) (opencode-ide-files-width 12)
          (ediff-window-setup-function 'ediff-setup-windows-plain)
          (ediff-split-window-function 'split-window-horizontally)
          (ediff-grab-mouse nil) (ediff-startup-hook nil) (ediff-before-setup-hook nil)
          (tree (generate-new-buffer " *sidebar explorer*"))
          (left (generate-new-buffer " *sidebar diff A*"))
          (right (generate-new-buffer " *sidebar diff B*")) control)
      (setf (opencode-ide-mcp-session-buffer s) buffer)
      (puthash (opencode-ide-mcp-session-session-id s) s opencode-ide-mcp--sessions)
      (unwind-protect
          (save-window-excursion
            (delete-other-windows)
            (with-current-buffer left (insert "before\n"))
            (with-current-buffer right (insert "after\n"))
            (setq control (ediff-buffers left right))
            (with-current-buffer tree
              (opencode-ide-files-mode)
              (setq-local opencode-ide--session s))
            (opencode-ide-files-show tree)
            (opencode-ide--display-buffer-in-side-window buffer)
            (opencode-ide-sidebar--displayed tree)
            (should (eq (car (frame-parameter nil 'opencode-ide-sidebar)) buffer))
            (should-not (window-parameter (get-buffer-window tree) 'opencode-ide-sidebar))
            (dolist (readable '(nil t))
              (when readable
                ;; Reproduce a persisted layout from the old broad ownership
                ;; tagging, then reconcile it using the current sidebar code.
                (set-window-parameter (get-buffer-window tree) 'opencode-ide-sidebar t)
                (let ((state (window-state-get (frame-root-window) t)))
                  (select-window (get-buffer-window buffer))
                  (window-state-put state (frame-root-window) 'safe))
                (opencode-ide-sidebar--restore))
              (let ((tree-window (get-buffer-window tree))
                    (left-window (get-buffer-window left))
                    (right-window (get-buffer-window right))
                    (control-window (get-buffer-window control)))
                (should tree-window) (should left-window) (should right-window) (should control-window)
                (dotimes (_ 2)
                  (opencode-ide--toggle-existing-window s)
                  (should-not (get-buffer-window buffer))
                  (dolist (pair (list (cons tree tree-window) (cons left left-window)
                                     (cons right right-window) (cons control control-window)))
                    (should (window-live-p (cdr pair)))
                    (should (eq (get-buffer-window (car pair)) (cdr pair))))
                  (opencode-ide--toggle-existing-window s)
                  (should (get-buffer-window buffer))
                  (dolist (pair (list (cons tree tree-window) (cons left left-window)
                                     (cons right right-window) (cons control control-window)))
                    (should (window-live-p (cdr pair)))
                    (should (eq (get-buffer-window (car pair)) (cdr pair)))))
                (should (buffer-live-p control)))))
        (when (buffer-live-p control)
          (with-current-buffer control
            (setq ediff-quit-hook nil)
            (ignore-errors (ediff-really-quit nil))))
        (dolist (candidate (list tree left right control))
          (when (buffer-live-p candidate) (kill-buffer candidate)))
        (set-frame-parameter nil 'opencode-ide-sidebar saved)))))

(ert-deftest opencode-ide-sidebar-codex-split-does-not-split-agent-side ()
  (skip-unless (require 'codex-ide-window nil t))
  (opencode-ide-native-test
    (let ((codex-ide-new-session-split 'vertical)
          (opencode-ide-focus-on-open nil) (opencode-ide-use-side-window t)
          (opencode-ide-window-width 20)
          (target (generate-new-buffer " *Codex split target*"))
          (saved (frame-parameter nil 'opencode-ide-sidebar)))
      (unwind-protect
          (save-window-excursion
            (delete-other-windows)
            (switch-to-buffer (get-buffer-create "*scratch*"))
            (let ((agent (opencode-ide--display-buffer-in-side-window buffer)))
              (select-window agent)
              (funcall 'codex-ide--display-buffer-new-session-split target nil)
              (should (get-buffer-window target))
              (should-not (window-parameter (get-buffer-window target) 'window-side))
              (should (eq (window-buffer agent) buffer))))
        (set-frame-parameter nil 'opencode-ide-sidebar saved)
        (kill-buffer target)))))

(ert-deftest opencode-ide-sidebar-split-from-agent-uses-editor ()
  (opencode-ide-native-test
    (save-window-excursion
      (let ((opencode-ide-focus-on-open nil) (opencode-ide-use-side-window t)
            (opencode-ide-window-width 24)
            (saved (frame-parameter nil 'opencode-ide-sidebar)))
        (unwind-protect
            (progn
              (delete-other-windows)
              (switch-to-buffer (get-buffer-create "*scratch*"))
              (let ((agent (opencode-ide--display-buffer-in-side-window buffer)))
                (select-window agent)
                (let ((split (split-window nil nil 'below)))
                  (should (window-live-p split))
                  (should-not (window-parameter split 'window-side))
                  (should (eq (window-buffer agent) buffer))
                  (should (eq (window-parameter agent 'window-side) 'right)))))
          (set-frame-parameter nil 'opencode-ide-sidebar saved))))))

(ert-deftest opencode-ide-sidebar-new-tab-from-focused-agent-keeps-editor ()
  (opencode-ide-native-test
    (let ((saved-tabs (frame-parameter nil 'tabs))
          (saved (frame-parameter nil 'opencode-ide-sidebar))
          (opencode-ide-focus-on-open nil) (opencode-ide-use-side-window t)
          (opencode-ide-window-width 24) (tab-bar-new-tab-choice t))
      (puthash (opencode-ide-mcp-session-session-id s) s opencode-ide-mcp--sessions)
      (setf (opencode-ide-mcp-session-buffer s) buffer)
      (unwind-protect
          (save-window-excursion
            (delete-other-windows)
            (switch-to-buffer (get-buffer-create "*scratch*"))
            (select-window (opencode-ide--display-buffer-in-side-window buffer))
            (tab-bar-new-tab)
            (should-not (window-parameter (selected-window) 'window-side))
            (should-not (eq (window-buffer (selected-window)) buffer))
            (let ((agent (get-buffer-window buffer)))
              (should agent) (should (eq (window-parameter agent 'window-side) 'right))))
        (set-frame-parameter nil 'tabs saved-tabs)
        (set-frame-parameter nil 'opencode-ide-sidebar saved)))))

(ert-deftest opencode-ide-sidebar-follows-tabs-and-global-hide ()
  (opencode-ide-native-test
    (let ((saved-tabs (frame-parameter nil 'tabs))
          (saved-sidebar (frame-parameter nil 'opencode-ide-sidebar))
          (opencode-ide-focus-on-open nil)
          (opencode-ide-window-width 24)
          (opencode-ide-use-side-window t)
          (editor (generate-new-buffer " *sidebar editor*")))
      (puthash (opencode-ide-mcp-session-session-id s) s opencode-ide-mcp--sessions)
      (setf (opencode-ide-mcp-session-buffer s) buffer)
      (unwind-protect
          (save-window-excursion
            (delete-other-windows)
            (switch-to-buffer editor)
            (let ((selected (selected-window)))
              (with-current-buffer buffer
                (goto-char opencode-ide-prompt-end) (insert "keep my draft"))
              (opencode-ide--display-buffer-in-side-window buffer)
              (tab-bar-new-tab)
              (should (get-buffer-window buffer))
              (should (eq (window-buffer (selected-window)) editor))
              (tab-bar-select-tab 1)
              (should (get-buffer-window buffer))
              (should (eq selected (selected-window)))
              (opencode-ide--toggle-existing-window s)
              (should-not (get-buffer-window buffer))
              (tab-bar-select-tab 2)
              (should-not (get-buffer-window buffer))
              (opencode-ide--toggle-existing-window s)
              (tab-bar-select-tab 1)
              (should (get-buffer-window buffer))
              (should (with-current-buffer buffer
                        (equal "keep my draft" (opencode-ide-prompt-text))))
              (should (equal (opencode-ide-mcp-session-project-dir s) "/tmp/"))))
        (set-frame-parameter nil 'tabs saved-tabs)
        (set-frame-parameter nil 'opencode-ide-sidebar saved-sidebar)
        (kill-buffer editor)))))

(ert-deftest opencode-ide-sidebar-stopped-session-does-not-return ()
  (opencode-ide-native-test
    (let ((saved (frame-parameter nil 'opencode-ide-sidebar)))
      (unwind-protect
          (progn
            (set-frame-parameter nil 'opencode-ide-sidebar (cons buffer t))
            (setf (opencode-ide-mcp-session-cleanup-done s) t)
            (cl-letf (((symbol-function 'opencode-ide--display-buffer-in-side-window)
                       (lambda (&rest _) (ert-fail "Restored stopped instance"))))
              (opencode-ide-sidebar--restore)))
        (setf (opencode-ide-mcp-session-cleanup-done s) nil)
        (set-frame-parameter nil 'opencode-ide-sidebar saved)))))
(ert-deftest opencode-ide-sidebar-desktop-tabs-switch-from-focused-agent ()
  "Desktop restores readable states rather than live window configurations."
  (opencode-ide-native-test
    (let ((saved-tabs (frame-parameter nil 'tabs))
          (saved-sidebar (frame-parameter nil 'opencode-ide-sidebar))
          (opencode-ide-focus-on-open nil) (opencode-ide-use-side-window t)
          (opencode-ide-window-width 24))
      (puthash (opencode-ide-mcp-session-session-id s) s opencode-ide-mcp--sessions)
      (setf (opencode-ide-mcp-session-buffer s) buffer)
      (goto-char opencode-ide-prompt-end) (insert "draft survives Desktop tab restoration")
      (unwind-protect
          (save-window-excursion
            (set-frame-parameter nil 'tabs nil)
            (delete-other-windows)
            (switch-to-buffer (get-buffer-create "*scratch*"))
            (set-frame-parameter nil 'opencode-ide-sidebar nil)
            (tab-bar-new-tab)
            (opencode-ide--display-buffer-in-side-window buffer)
            (dotimes (index 6)
              (select-window (get-buffer-window buffer))
              ;; Force precisely the fallback used after Desktop restoration.
              (dolist (tab (frame-parameter nil 'tabs))
                (unless (eq (car tab) 'current-tab)
                  (setf (alist-get 'wc (cdr tab)) nil)))
              (if (cl-evenp index) (tab-previous) (tab-next))
              (should (get-buffer-window buffer))
              (should (= 1 (cl-count-if
                            (lambda (w) (window-parameter w 'window-side)) (window-list))))
              (should (cl-some (lambda (w) (not (window-parameter w 'window-side))) (window-list))))
            (should (with-current-buffer buffer
                      (equal (opencode-ide-prompt-text) "draft survives Desktop tab restoration")))
            (should (equal (opencode-ide-mcp-session-v2-id s) "ses_test")))
        (set-frame-parameter nil 'tabs saved-tabs)
        (set-frame-parameter nil 'opencode-ide-sidebar saved-sidebar)))))

(ert-deftest opencode-ide-sidebar-restoration-keeps-internal-split-targets ()
  "Layout/side-window internals must not inherit interactive split routing."
  (dolist (context '(restore parameters side))
    (let ((opencode-ide-sidebar--putting-state (eq context 'restore))
          (ignore-window-parameters (eq context 'parameters))
          (window-combination-resize (and (eq context 'side) 'side)))
      (cl-letf (((symbol-function 'opencode-ide-sidebar--editor-window)
                 (lambda (&rest _) (ert-fail "Redirected an internal split"))))
        (should (equal (opencode-ide-sidebar--split #'list 'target 20 'right t)
                       '(target 20 right t)))))))

(ert-deftest opencode-ide-sidebar-restoration-error-restores-focus ()
  (opencode-ide-native-test
    (let ((saved (frame-parameter nil 'opencode-ide-sidebar))
          (opencode-ide-focus-on-open nil) (opencode-ide-window-width 24))
      (unwind-protect
          (save-window-excursion
            (delete-other-windows)
            (switch-to-buffer (get-buffer-create "*scratch*"))
            (let ((editor (selected-window))
                  (agent (opencode-ide--display-buffer-in-side-window buffer)))
              (select-window agent)
              (should-error
               (opencode-ide-sidebar--put-state
                (lambda (&rest _)
                  (should (eq (selected-window) editor))
                  (should opencode-ide-sidebar--putting-state)
                  (error "fixture restoration failure")) nil))
              (should (eq (selected-window) agent))
              (should-not opencode-ide-sidebar--putting-state)))
        (set-frame-parameter nil 'opencode-ide-sidebar saved)))))

(ert-deftest opencode-ide-sidebar-global-hide-removes-restored-placeholders ()
  "Hidden sidebars must disappear from live and Desktop-restored tab layouts."
  (dolist (readable '(nil t))
    (dolist (legacy '(nil t))
      (opencode-ide-native-test
        (let ((saved-tabs (frame-parameter nil 'tabs))
              (saved-sidebar (frame-parameter nil 'opencode-ide-sidebar))
              (opencode-ide-focus-on-open nil) (opencode-ide-use-side-window t)
              (opencode-ide-window-width 20) (tab-bar-new-tab-choice t)
              (tab-bar-select-restore-windows #'tab-bar-select-restore-windows)
              (editor (generate-new-buffer " *sidebar placeholder editor*"))
              (foreign (generate-new-buffer " *sidebar foreign*")) placeholders)
          (puthash (opencode-ide-mcp-session-session-id s) s opencode-ide-mcp--sessions)
          (setf (opencode-ide-mcp-session-buffer s) buffer)
          (unwind-protect
              (save-window-excursion
                (set-frame-parameter nil 'tabs nil)
                (delete-other-windows)
                (switch-to-buffer editor)
                (let ((agent (opencode-ide--display-buffer-in-side-window buffer)))
                  (should (window-parameter agent 'opencode-ide-sidebar))
                  (set-window-dedicated-p agent nil)
                  (when legacy (set-window-parameter agent 'opencode-ide-sidebar nil))
                  ;; Reproduce the exact placeholder produced by a restored
                  ;; layout, without stopping the fixture's live backend.
                  (tab-bar-select-restore-windows nil (list (list agent (buffer-name buffer) 1 1)) nil)
                  (push (window-buffer agent) placeholders))
                (let ((other (display-buffer-in-side-window foreign '((side . left) (slot . 5) (window-width . 12)))))
                  (tab-bar-select-restore-windows nil (list (list other (buffer-name foreign) 1 1)) nil)
                  (push (window-buffer other) placeholders))
                (tab-bar-new-tab)
                ;; Hide from a different tab while the first tab's saved
                ;; layout retains the placeholder window.
                (opencode-ide--toggle-existing-window s)
                (should-not (get-buffer-window buffer))
                (when readable
                  (dolist (tab (frame-parameter nil 'tabs))
                    (unless (eq (car tab) 'current-tab)
                      (setf (alist-get 'wc (cdr tab)) nil))))
                (tab-bar-select-tab 1)
                (should (get-buffer-window editor))
                (should-not (cl-some (lambda (window)
                                      (or (window-parameter window 'opencode-ide-sidebar)
                                          (opencode-ide-sidebar--placeholder-p (window-buffer window))))
                                    (window-list)))
                ;; The fix must preserve placeholders belonging to other apps.
                (should (cl-some (lambda (window)
                                  (string-prefix-p " *Old buffer  *sidebar foreign*" (buffer-name (window-buffer window))))
                                (window-list)))
                (tab-bar-select-tab 2)
                (should-not (get-buffer-window buffer))
                (should (buffer-live-p buffer)))
            (set-frame-parameter nil 'tabs saved-tabs)
            (set-frame-parameter nil 'opencode-ide-sidebar saved-sidebar)
            (when (buffer-live-p editor) (kill-buffer editor))
            (when (buffer-live-p foreign) (kill-buffer foreign))
            (dolist (candidate placeholders)
              (when (buffer-live-p candidate) (kill-buffer candidate)))))))))

(ert-deftest opencode-ide-sidebar-sole-placeholder-becomes-an-editor ()
  (opencode-ide-native-test
    (save-window-excursion
      (let ((saved (frame-parameter nil 'opencode-ide-sidebar))
            (placeholder (generate-new-buffer " *Old buffer *opencode[sidebar-test]**")))
        (unwind-protect
            (progn
              (delete-other-windows)
              (switch-to-buffer placeholder)
              (insert "This window displayed the buffer ‘*opencode[sidebar-test]*’.\n")
              (special-mode)
              (set-frame-parameter nil 'opencode-ide-sidebar (cons buffer nil))
              (opencode-ide-sidebar--restore)
              (should (= 1 (length (window-list))))
              (should-not (eq placeholder (window-buffer (selected-window)))))
          (set-frame-parameter nil 'opencode-ide-sidebar saved)
          (kill-buffer placeholder))))))

(ert-deftest opencode-ide-sidebar-nested-auxiliary-placeholder-is-not-a-conversation ()
  (dolist (name (list "*opencode files opencode-sidebar-test-1*"
                     (format "*review-%s*" (make-string 64 ?a))))
    (with-temp-buffer
      (insert (format "This window displayed the buffer ‘ *Old buffer  *Old buffer %s**’.\n" name))
      (special-mode)
      (should (opencode-ide-layout-placeholder (current-buffer)))
      (should-not (opencode-ide-sidebar--placeholder-p (current-buffer)))
      (should-not (opencode-ide-sidebar--placeholder-p (current-buffer) t)))))

(ert-deftest opencode-ide-sidebar-project-toggle-closes-restored-pane-without-session ()
  "A restarted sidebar is closable without starting a backend or a session."
  (dolist (sole '(nil t))
    (let ((opencode-ide-mcp--sessions (make-hash-table :test 'equal))
          (saved (frame-parameter nil 'opencode-ide-sidebar))
          (editor (generate-new-buffer " *toggle restored editor*"))
          placeholders)
      (unwind-protect
          (save-window-excursion
            (delete-other-windows)
            (switch-to-buffer editor)
            (set-frame-parameter nil 'opencode-ide-sidebar nil)
            (let ((agent (if sole (selected-window)
                           (display-buffer-in-side-window
                            (get-buffer-create "*scratch*")
                            '((side . right) (window-width . 20))))))
              (tab-bar-select-restore-windows
               nil (list (list agent "*opencode[restored-toggle]*" 1 1)) nil)
              (push (window-buffer agent) placeholders)
              (set-window-parameter agent 'opencode-ide-sidebar t)
              (when sole
                (set-window-parameter agent 'window-side 'right)
                (set-window-dedicated-p agent t))
              (select-window agent))
            (unless sole
              (let ((other (split-window (get-buffer-window editor) nil 'below)))
                (tab-bar-select-restore-windows
                 nil (list (list other "*another-app*" 1 1)) nil)
                (push (window-buffer other) placeholders)))
            (cl-letf (((symbol-function 'opencode-ide--start-session)
                       (lambda (&rest _) (ert-fail "Toggle started a session"))))
              (should-error (opencode-ide-toggle t) :type 'user-error)
              (opencode-ide-toggle))
            (should-not (cl-some
                         (lambda (window) (opencode-ide-sidebar--placeholder-p (window-buffer window)))
                         (window-list)))
            (should-not (window-parameter nil 'window-side))
            (if sole
                (should (= 1 (length (window-list))))
              (should (get-buffer-window editor))
              (should (get-buffer-window (car placeholders))))
            ;; An empty panel retains the ordinary no-session error.
            (should-error (opencode-ide-toggle) :type 'user-error))
        (set-frame-parameter nil 'opencode-ide-sidebar saved)
        (dolist (candidate (cons editor placeholders))
          (when (buffer-live-p candidate) (kill-buffer candidate)))))))

(ert-deftest opencode-ide-sidebar-project-toggle-follows-agent-across-projects ()
  "A visible followed agent can be hidden and reopened from another project."
  (opencode-ide-native-test
    (let ((opencode-ide-mcp--sessions (make-hash-table :test 'equal))
          (saved (frame-parameter nil 'opencode-ide-sidebar))
          (opencode-ide-focus-on-open nil) (opencode-ide-use-side-window t)
          (opencode-ide-window-width 20)
          (editor (generate-new-buffer " *toggle other project*")))
      (puthash (opencode-ide-mcp-session-session-id s) s opencode-ide-mcp--sessions)
      (setf (opencode-ide-mcp-session-buffer s) buffer)
      (unwind-protect
          (save-window-excursion
            (delete-other-windows)
            (switch-to-buffer editor)
            (opencode-ide--display-buffer-in-side-window buffer)
            (cl-letf (((symbol-function 'opencode-ide--get-working-directory)
                       (lambda () "/tmp/another-project/")))
              (dotimes (_ 2)
                (opencode-ide-toggle)
                (should-not (get-buffer-window buffer))
                (should-not (cdr (frame-parameter nil 'opencode-ide-sidebar)))
                (opencode-ide-toggle)
                (should (get-buffer-window buffer)))
              ;; Explicit project selection still reports a missing instance.
              (should-error (opencode-ide-toggle t) :type 'user-error)
              (should (get-buffer-window buffer)))
            (should (equal (opencode-ide-mcp-session-project-dir s) "/tmp/"))
            (should (buffer-live-p buffer)))
        (set-frame-parameter nil 'opencode-ide-sidebar saved)
        (kill-buffer editor)))))

(provide 'opencode-ide-sidebar-tests)
