;;; opencode-ide-review-actions-integration-tests.el -*- lexical-binding: t; -*-
(require 'opencode-ide-review-actions-tests)
(require 'opencode-ide-review-recovery-tests)
(require 'opencode-ide-files-preview-tests)

(ert-deftest opencode-ide-actions-recovery-roundtrip-preserves-decisions-and-text ()
  (opencode-ide-recovery-test
    (let ((opencode-ide-review-actions--drafts (make-hash-table :test 'equal)))
      (opencode-ide-review-recovery-register session record)
      (let* ((item (append '((operationID . "operation") (fileIndex . 0)) (car (alist-get 'changes record))))
             (draft (opencode-ide-review-actions-draft session item)))
        (setf (opencode-ide-review-draft-after draft) "manual\n"
              (opencode-ide-review-draft-accepted draft) '("hunk-one")
              (opencode-ide-review-draft-file-decision draft) "accepted")
        (opencode-ide-review-recovery-save)
        (let* ((saved-file (opencode-ide-review-recovery--file record))
               (loaded (with-temp-buffer (insert-file-contents saved-file)
                                         (json-parse-buffer :object-type 'alist :array-type 'list :false-object :json-false)))
               (opencode-ide-review-actions--drafts (make-hash-table :test 'equal)))
          (setf (plist-get (gethash "operation" opencode-ide-review-recovery--operations) :record) loaded)
          (let ((restored (opencode-ide-review-actions-draft session item)))
            (should (equal (opencode-ide-review-draft-after restored) "manual\n"))
            (should (equal (opencode-ide-review-draft-accepted restored) '("hunk-one")))
            (should (equal (opencode-ide-review-draft-file-decision restored) "accepted"))))))))

(ert-deftest opencode-ide-actions-finalization-requires-renewed-review-and-locks-drafts ()
  (opencode-ide-recovery-test
    (let ((opencode-ide-review-actions--drafts (make-hash-table :test 'equal)))
      (opencode-ide-review-recovery-register session record)
      (let* ((item (append '((operationID . "operation") (fileIndex . 0)) (car (alist-get 'changes record))))
             (draft (opencode-ide-review-actions-draft session item)))
        (should (eq :json-false (alist-get 'ready (opencode-ide-review-actions-finalize session "operation"))))
        (should (equal [0] (alist-get 'pending (opencode-ide-review-actions-finalize session "operation"))))
        (setf (opencode-ide-review-draft-after draft) "edited\n"
              (opencode-ide-review-draft-finished draft) t
              (opencode-ide-review-draft-file-decision draft) "accepted")
        (let ((result (opencode-ide-review-actions-finalize session "operation")))
          (should (eq t (alist-get 'ready result)))
          (should (equal ["edited\n"] (alist-get 'contents result)))
          (should (opencode-ide-review-draft-locked draft)))
        (opencode-ide-review-actions-status session '((operationID . "operation") (status . "conflicting")))
        (should-not (opencode-ide-review-draft-locked draft))
        (setf (opencode-ide-review-draft-finished draft) nil)
        (should (equal [0] (alist-get 'pending (opencode-ide-review-actions-finalize session "operation"))))))))

(ert-deftest opencode-ide-actions-owner-identity-survives-session-mutation ()
  (opencode-ide-recovery-test
    (let ((opencode-ide-review-actions--drafts (make-hash-table :test 'equal)))
      (let* ((item '((path . "/tmp/a.css") (before . "a") (after . "b")))
             (draft (opencode-ide-review-actions-draft session item)))
        (setf (opencode-ide-mcp-session-v2-id session) "ses_other")
        (should (eq draft (opencode-ide-review-actions-draft session item)))))))

(ert-deftest opencode-ide-actions-recovery-capture-isolates-operation-owner ()
  (opencode-ide-recovery-test
    (let ((opencode-ide-review-actions--drafts (make-hash-table :test 'equal)))
      (opencode-ide-review-recovery-register session record)
      (let ((foreign (opencode-ide-review-actions-draft 'foreign
                       `((operationID . "operation") (fileIndex . 0)
                         (path . ,(expand-file-name "a" root)) (before . "") (after . "foreign")))))
        (setf (opencode-ide-review-draft-after foreign) "foreign edit")
        (opencode-ide-review-actions-capture)
        (should-not (alist-get 'drafts record))))))

(ert-deftest opencode-ide-actions-before-snapshot-leaves-source-editable ()
  (let ((path (make-temp-file "review-source-" nil ".css" "original\n")) buffers source)
    (unwind-protect
        (progn
          (setq source (find-file-noselect path)
                buffers (opencode-ide-mcp--create-diff-buffers path "after\n" "test"))
          (should-not (eq source (car buffers)))
          (should (buffer-local-value 'buffer-read-only (car buffers)))
          (should-not (buffer-local-value 'buffer-read-only source))
          (should-not (buffer-local-value 'buffer-file-name (car buffers))))
      (dolist (buffer (append (list source) (list (car buffers) (cdr buffers))))
        (when (buffer-live-p buffer) (kill-buffer buffer)))
      (delete-file path))))

(ert-deftest opencode-ide-actions-evil-prefix-bindings-and-control-commands ()
  (skip-unless (require 'evil nil t))
  (opencode-ide-actions-test "before\n" "after\n"
    (dolist (buffer (list left right))
      (with-current-buffer buffer
        (evil-local-mode 1)
        (dolist (state '(normal insert motion))
          (evil-change-state state)
          (should (eq (key-binding (kbd "C-c C-a")) #'opencode-ide-review-accept-hunk))
          (should (eq (key-binding (kbd "C-c C-d")) #'opencode-ide-review-decline-hunk)))))
    (evil-local-mode 1)
    (should (eq (key-binding (kbd "a")) #'opencode-ide-review-accept-hunk))
    (should (eq (key-binding (kbd "q")) #'opencode-ide-review-finish))))

(ert-deftest opencode-ide-actions-preview-edits-promote-to-the-active-review ()
  (opencode-ide-files-test
    (let ((opencode-ide-v2--reviews (make-hash-table :test 'equal))
          (opencode-ide-review-actions--drafts (make-hash-table :test 'equal))
          (opencode-ide-v2--pending-reviews nil) (opencode-ide-v2--active-review nil)
          (opencode-ide-show-opencode-window-in-ediff nil) (opencode-ide-switch-tab-on-ediff nil)
          (opencode-ide-review-recovery-enabled nil)
          (item '((path . "/tmp/queued-actions.css") (before . "before\n") (after . "after\n")
                  (toolID . "tool_actions") (sessionID . "ses_test") (operationID . "op_actions") (fileIndex . 1)))
          tree key draft)
      (setf (opencode-ide-mcp-session-deferred s) (make-hash-table :test 'equal))
      (save-window-excursion
        (unwind-protect
            (cl-letf (((symbol-function 'run-at-time) (lambda (&rest _) nil)))
              (setq tree (current-buffer))
              (puthash s tree opencode-ide-files--views)
              (opencode-ide-files-preview-notice s
                `((sessionID . "ses_test") (toolID . "tool_actions") (status . "proposed") (previews . (,item))))
              (opencode-ide-files-show tree)
              (select-window (get-buffer-window tree t))
              (opencode-ide-files-preview--show tree 0
                '(:path "/tmp/queued-actions.css" :conversation "ses_test" :tool "tool_actions" :status "proposed")
                "before\n" "after\n")
              (with-current-buffer opencode-ide-files-preview--control
                (setq draft opencode-ide-review-actions--draft)
                (with-current-buffer ediff-buffer-B (goto-char (point-max)) (insert "manual\n")))
              (setq key (alist-get 'id (opencode-ide-v2--request-review s item)))
              (should (eq draft (plist-get (gethash key opencode-ide-v2--reviews) :draft)))
              (opencode-ide-v2--next-review)
              (let* ((info (gethash key (opencode-ide-mcp-session-active-diffs s)))
                     (proposal (alist-get 'buffer-B info)))
                (should (buffer-live-p proposal))
                (should (equal (with-current-buffer proposal (buffer-string)) "after\nmanual\n"))))
          (when key (opencode-ide-v2--cancel-review key))
          (when (buffer-live-p tree) (opencode-ide-files-preview-cancel) (kill-buffer tree)))))))

(provide 'opencode-ide-review-actions-integration-tests)
