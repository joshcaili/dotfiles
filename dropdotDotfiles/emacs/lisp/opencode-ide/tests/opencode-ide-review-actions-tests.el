;;; opencode-ide-review-actions-tests.el --- Hunk review regressions -*- lexical-binding: t; -*-
(require 'ert)
(require 'opencode-ide-review-actions)
(require 'opencode-ide-review-display-tests)

(defmacro opencode-ide-actions-test (before after &rest body)
  (declare (indent 2))
  `(let ((opencode-ide-review-actions--drafts (make-hash-table :test 'equal)))
     (opencode-ide-review-test ,before ,after
       (let ((draft (opencode-ide-review-actions-draft
                     nil `((path . "/tmp/review-actions.css") (before . ,,before) (after . ,,after)))))
         (opencode-ide-review-actions-attach control draft)
         (with-selected-window (get-buffer-window control t)
           ,@body)))))

(ert-deftest opencode-ide-actions-mixed-hunk-decisions-and-finish-guard ()
  (opencode-ide-actions-test "one\nsame\ntwo\nsame\nthree\n" "ONE\nsame\nTWO\nsame\nTHREE\n"
    (should (= 3 ediff-number-of-differences))
    (should (buffer-local-value 'buffer-read-only left))
    (should-not (buffer-local-value 'buffer-read-only right))
    (should-error (opencode-ide-review-finish) :type 'user-error)
    (opencode-ide-review-accept-hunk)
    (should (= 1 (length (opencode-ide-review-draft-accepted draft))))
    (opencode-ide-review-next-hunk)
    (opencode-ide-review-decline-hunk)
    (should (equal (with-current-buffer right (buffer-string)) "ONE\nsame\ntwo\nsame\nTHREE\n"))
    (should (= 1 (length (opencode-ide-review-actions--pending))))
    (opencode-ide-review-accept-all)
    (opencode-ide-review-finish)
    (should (opencode-ide-review-draft-finished draft))))

(ert-deftest opencode-ide-actions-decline-add-delete-and-eof-with-undo ()
  (dolist (pair '(("" "new\n") ("old\n" "") ("old" "new") ("a\n" "a\nb")))
    (opencode-ide-actions-test (car pair) (cadr pair)
      (with-current-buffer right (buffer-enable-undo) (undo-boundary))
      (opencode-ide-review-decline-all)
      (should (equal (with-current-buffer right (buffer-string)) (car pair)))
      (should-not (opencode-ide-review-actions--pending))
      (with-current-buffer right (undo-boundary) (undo 1))
      (opencode-ide-review-actions--flush)
      (should (equal (with-current-buffer right (buffer-string)) (cadr pair)))
      (should (opencode-ide-review-actions--pending)))))

(ert-deftest opencode-ide-actions-edit-reopens-only-touched-accepted-hunk ()
  (opencode-ide-actions-test "one\nsame\ntwo\n" "ONE\nsame\nTWO\n"
    (opencode-ide-review-accept-all)
    (should (= 2 (length (opencode-ide-review-draft-accepted draft))))
    (with-current-buffer right (goto-char (point-min)) (insert "edited "))
    (opencode-ide-review-actions--flush)
    (should (= 1 (length (opencode-ide-review-draft-accepted draft))))
    (should (= 1 (length (opencode-ide-review-actions--pending))))
    (should (equal (opencode-ide-review-draft-after draft) "edited ONE\nsame\nTWO\n"))))

(ert-deftest opencode-ide-actions-decline-all-preserves-accepted-hunks ()
  (opencode-ide-actions-test "one\nsame\ntwo\n" "ONE\nsame\nTWO\n"
    (opencode-ide-review-accept-hunk)
    (opencode-ide-review-decline-all)
    (should (equal (with-current-buffer right (buffer-string)) "ONE\nsame\ntwo\n"))
    (should-not (opencode-ide-review-actions--pending))))

(ert-deftest opencode-ide-actions-pane-target-and-hover-reflect-real-bindings ()
  (opencode-ide-actions-test "one\nsame\ntwo\n" "ONE\nsame\nTWO\n"
    (let* ((hunk (cadr opencode-ide-review-actions--hunks))
           (position (overlay-start (plist-get hunk :b))))
      (with-selected-window (get-buffer-window right t)
        (goto-char position)
        (should (string-match-p "Accept (C-c C-a)" (opencode-ide-review-actions--help (selected-window) right position)))
        (let ((map opencode-ide-review-actions-mode-map))
          (unwind-protect
              (progn
                (define-key map (kbd "C-c C-a") nil)
                (define-key map (kbd "C-c x") #'opencode-ide-review-accept-hunk)
                (should (string-match-p "Accept (C-c x)" (opencode-ide-review-actions--help (selected-window) right position))))
            (define-key map (kbd "C-c C-a") #'opencode-ide-review-accept-hunk)
            (define-key map (kbd "C-c x") nil)))
        (opencode-ide-review-accept-hunk))
      (should-not (member (plist-get (car opencode-ide-review-actions--hunks) :id)
                          (opencode-ide-review-draft-accepted draft)))
      (should (member (plist-get hunk :id) (opencode-ide-review-draft-accepted draft))))))

(ert-deftest opencode-ide-actions-survive-alignment-toggle-and-draft-recreation ()
  (opencode-ide-actions-test "one\nsame\ntwo\n" "ONE\nsame\nTWO\n"
    (opencode-ide-review-display-toggle)
    (should-not opencode-ide-review-display-mode)
    (opencode-ide-review-accept-hunk)
    (with-current-buffer right (goto-char (point-max)) (insert "manual\n"))
    (opencode-ide-review-actions--flush)
    (should (eq draft (opencode-ide-review-actions-draft
                       nil '((path . "/tmp/review-actions.css")
                             (before . "one\nsame\ntwo\n") (after . "ONE\nsame\nTWO\n")))))
    (should (= 1 (length (opencode-ide-review-draft-accepted draft))))
    (should (string-suffix-p "manual\n" (opencode-ide-review-draft-after draft)))))

(ert-deftest opencode-ide-actions-structural-decisions-are-explicit ()
  (opencode-ide-actions-test "" "new\n"
    (setf (opencode-ide-review-draft-kind draft) "add")
    (opencode-ide-review-accept-all)
    (should-error (opencode-ide-review-finish) :type 'user-error)
    (opencode-ide-review-decline-file)
    (opencode-ide-review-finish)
    (should (equal "declined" (opencode-ide-review-draft-file-decision draft)))
    (should (equal "" (opencode-ide-review-draft-after draft)))))

(ert-deftest opencode-ide-actions-history-save-and-conflict-retain-draft ()
  (let ((path (make-temp-file "review-history-" nil ".css" "applied\n")) file-buffer)
    (unwind-protect
        (opencode-ide-actions-test "before\n" "applied\n"
          (setf (opencode-ide-review-draft-path draft) path
                (opencode-ide-review-draft-historical draft) t
                (opencode-ide-review-draft-baseline draft) (opencode-ide-review-actions--disk path))
          (with-current-buffer right (goto-char (point-max)) (insert "manual\n"))
          (opencode-ide-review-actions--flush)
          (opencode-ide-review-accept-all)
          (cl-letf (((symbol-function 'ediff-really-quit) #'ignore))
            (opencode-ide-review-finish))
          (setq file-buffer (get-file-buffer path))
          (should (equal (nth 3 (opencode-ide-review-actions--disk path)) "applied\nmanual\n"))
          (with-temp-file path (insert "external\n"))
          (should-error (opencode-ide-review-actions--save-history draft) :type 'user-error)
          (should (equal (opencode-ide-review-draft-after draft) "applied\nmanual\n")))
      (when (buffer-live-p file-buffer) (kill-buffer file-buffer))
      (delete-file path))))

(ert-deftest opencode-ide-actions-history-refuses-old-snapshot-and-unsaved-source ()
  (let ((path (make-temp-file "review-history-" nil ".css" "current\n")) file-buffer)
    (unwind-protect
        (let* ((opencode-ide-review-actions--drafts (make-hash-table :test 'equal))
               (draft (opencode-ide-review-actions-draft nil `((path . ,path) (before . "old\n") (after . "historic\n")) t)))
          (should-error (opencode-ide-review-actions--save-history draft) :type 'user-error)
          (setf (opencode-ide-review-draft-initial-after draft) "current\n")
          (setq file-buffer (find-file-noselect path))
          (with-current-buffer file-buffer (goto-char (point-max)) (insert "unsaved\n"))
          (should-error (opencode-ide-review-actions--save-history draft) :type 'user-error)
          (should (equal (nth 3 (opencode-ide-review-actions--disk path)) "current\n")))
      (when (buffer-live-p file-buffer) (with-current-buffer file-buffer (set-buffer-modified-p nil)) (kill-buffer file-buffer))
      (delete-file path))))

(ert-deftest opencode-ide-actions-ordinary-ediff-has-no-hunk-review-keys ()
  (with-temp-buffer
    (should-not opencode-ide-review-actions-mode)
    (should-error (opencode-ide-review-accept-hunk) :type 'user-error)))

(ert-deftest opencode-ide-actions-before-rejects-ediff-copy-and-read-only-bypass ()
  (opencode-ide-actions-test "before\n" "after\n"
    (with-current-buffer left
      (let ((inhibit-read-only t))
        (should-error (insert "mutate") :type 'user-error)))
    (should (equal (with-current-buffer left (buffer-string)) "before\n"))))

(ert-deftest opencode-ide-actions-locked-draft-refuses-edits-and-decisions ()
  (opencode-ide-actions-test "before\n" "after\n"
    (setf (opencode-ide-review-draft-locked draft) t)
    (with-current-buffer right (should-error (insert "edit") :type 'user-error))
    (should-error (opencode-ide-review-accept-hunk) :type 'user-error)
    (should-error (opencode-ide-review-accept-file) :type 'user-error)
    (should-error (opencode-ide-review-finish) :type 'user-error)))

(ert-deftest opencode-ide-actions-history-save-failure-keeps-proposal ()
  (let ((path (make-temp-file "review-save-failure-" nil ".css" "applied\n")) source)
    (unwind-protect
        (opencode-ide-actions-test "before\n" "applied\n"
          (setf (opencode-ide-review-draft-path draft) path
                (opencode-ide-review-draft-historical draft) t
                (opencode-ide-review-draft-baseline draft) (opencode-ide-review-actions--disk path))
          (with-current-buffer right (goto-char (point-max)) (insert "manual\n"))
          (opencode-ide-review-accept-all)
          (cl-letf (((symbol-function 'save-buffer) (lambda (&rest _) (error "Save failed"))))
            (should-error (opencode-ide-review-finish)))
          (setq source (get-file-buffer path))
          (should-not (opencode-ide-review-draft-finished draft))
          (should (equal (opencode-ide-review-draft-after draft) "applied\nmanual\n"))
          (should (equal (nth 3 (opencode-ide-review-actions--disk path)) "applied\n")))
      (when (buffer-live-p source)
        (with-current-buffer source (set-buffer-modified-p nil)) (kill-buffer source))
      (delete-file path))))

(ert-deftest opencode-ide-actions-filler-hover-reports-accepted-status ()
  (opencode-ide-actions-test "old\n" "new\nmore\n"
    (opencode-ide-review-accept-all)
    (let* ((filler (car (opencode-ide-review-display-state-overlays state)))
           (text (overlay-get filler 'before-string))
           (window (overlay-get filler 'window)))
      (should filler)
      (should (string-prefix-p "Accepted" (opencode-ide-review-actions--help window text 0))))))

(ert-deftest opencode-ide-actions-hidden-refresh-defers-and-pane-finish-rechecks ()
  (opencode-ide-actions-test "one\nsame\n" "ONE\nsame\n"
    (opencode-ide-review-accept-all)
    (let ((other (generate-new-buffer " *hunk hidden control*"))
          (window (get-buffer-window control t)))
      (unwind-protect
          (progn
            (set-window-dedicated-p window nil)
            (set-window-buffer window other)
            (with-current-buffer right (goto-char (point-min)) (insert "changed proposal "))
            (with-current-buffer control
              (opencode-ide-review-actions--flush)
              (should opencode-ide-review-actions--dirty))
            (should (eq other (window-buffer window)))
            (with-selected-window (get-buffer-window right t)
              (should-error (opencode-ide-review-finish) :type 'user-error)))
        (when (window-live-p window) (set-window-buffer window control))
        (kill-buffer other)))))

(ert-deftest opencode-ide-actions-history-normal-saving-preserves-crlf ()
  (let ((path (make-temp-file "review-crlf-" nil ".css" "old\r\n")) source)
    (unwind-protect
        (let* ((opencode-ide-review-actions--drafts (make-hash-table :test 'equal))
               (draft (opencode-ide-review-actions-draft nil
                        `((path . ,path) (before . "before\r\n") (after . "old\r\n")) t)))
          (setf (opencode-ide-review-draft-after draft) "new\r\n")
          (opencode-ide-review-actions--save-history draft)
          (setq source (get-file-buffer path))
          (should (equal (with-temp-buffer (set-buffer-multibyte nil)
                                           (insert-file-contents-literally path) (buffer-string)) "new\r\n"))
          (opencode-ide-review-actions--save-history draft))
      (when (buffer-live-p source) (kill-buffer source))
      (delete-file path))))

(ert-deftest opencode-ide-actions-last-accept-finishes-active-review ()
  (dolist (command '(opencode-ide-review-accept-hunk opencode-ide-review-accept-all))
    (opencode-ide-actions-test "old\n" "new\n"
      (setq-local opencode-ide-review-actions--key "active-review")
      (let ((quit-count 0))
        (setq-local ediff-quit-hook
                    (list (lambda () (cl-incf quit-count)) #'ediff-cleanup-mess))
        (funcall command)
        (should (opencode-ide-review-draft-finished draft))
        (should (= 1 quit-count))
        (should-not (get-buffer-window control t))))))

(ert-deftest opencode-ide-actions-active-review-waits-for-last-hunk ()
  (opencode-ide-actions-test "one\nsame\ntwo\n" "ONE\nsame\nTWO\n"
    (setq-local opencode-ide-review-actions--key "active-review")
    (setq-local ediff-quit-hook '(ediff-cleanup-mess))
    (opencode-ide-review-accept-hunk)
    (should-not (opencode-ide-review-draft-finished draft))
    (should (get-buffer-window control t))
    (should (= 1 (length (opencode-ide-review-actions--pending))))
    (opencode-ide-review-next-hunk)
    (opencode-ide-review-accept-hunk)
    (should (opencode-ide-review-draft-finished draft))
    (should-not (get-buffer-window control t))))

(ert-deftest opencode-ide-actions-active-review-waits-for-file-decision ()
  (opencode-ide-actions-test "" "new\n"
    (setq-local opencode-ide-review-actions--key "active-review")
    (setq-local ediff-quit-hook '(ediff-cleanup-mess))
    (setf (opencode-ide-review-draft-kind draft) "add")
    (opencode-ide-review-accept-all)
    (should-not (opencode-ide-review-draft-finished draft))
    (should (get-buffer-window control t))
    (opencode-ide-review-accept-file)
    (should (opencode-ide-review-draft-finished draft))
    (should-not (get-buffer-window control t))))

(ert-deftest opencode-ide-actions-last-decline-finishes-active-review ()
  (opencode-ide-actions-test "old\n" "new\n"
    (setq-local opencode-ide-review-actions--key "active-review")
    (setq-local ediff-quit-hook '(ediff-cleanup-mess))
    (opencode-ide-review-decline-hunk)
    (should (opencode-ide-review-draft-finished draft))
    (should (equal "old\n" (opencode-ide-review-draft-after draft)))
    (should-not (get-buffer-window control t))))

(provide 'opencode-ide-review-actions-tests)

(ert-deftest opencode-ide-actions-manual-edits-stay-outside-agent-diff ()
  (opencode-ide-actions-test "head\none\nsame\ntwo\ntail\n" "head\nONE\nsame\nTWO\ntail\n"
    (opencode-ide-review-accept-hunk)
    (with-selected-window (get-buffer-window right t)
      (goto-char (point-min))
      (insert "my heading\n")
      (search-forward "same")
      (insert " personal")
      (goto-char (point-max))
      (insert "my footer\n")
      (let ((position (point)))
        (with-current-buffer control (opencode-ide-review-actions--flush))
        (should (= position (point)))
        (opencode-ide-review-display--run state (opencode-ide-review-display-state-generation state))
        (should (= position (point)))))
    (should (= 2 (length opencode-ide-review-actions--hunks)))
    (should (= 1 (length (opencode-ide-review-draft-accepted draft))))
    (should (= 1 (length (opencode-ide-review-actions--pending))))
    (opencode-ide-review-decline-all)
    (should (equal (with-current-buffer right (buffer-string))
                   "my heading\nhead\nONE\nsame personal\ntwo\ntail\nmy footer\n"))
    (should (equal (opencode-ide-review-draft-before draft) "head\none\nsame\ntwo\ntail\n"))))

(ert-deftest opencode-ide-actions-manual-edit-undo-keeps-proposals ()
  (opencode-ide-actions-test "head\nold\ntail\n" "head\nNEW\ntail\n"
    (with-current-buffer right
      (buffer-enable-undo) (undo-boundary)
      (goto-char (point-min)) (insert "mine\n") (undo-boundary)
      (undo 1))
    (opencode-ide-review-actions--flush)
    (should (= 1 (length opencode-ide-review-actions--hunks)))
    (should (equal (with-current-buffer left (buffer-string)) "head\nold\ntail\n"))
    (should (equal (with-current-buffer right (buffer-string)) "head\nNEW\ntail\n"))))

(ert-deftest opencode-ide-actions-manual-delete-and-replace-retain-decisions ()
  (opencode-ide-actions-test "heading\nold\ncommon\nend\n" "heading\nNEW\ncommon\nend\n"
    (opencode-ide-review-accept-all)
    (with-current-buffer right
      (goto-char (point-min)) (delete-region (point) (line-beginning-position 2))
      (search-forward "common") (replace-match "personal"))
    (opencode-ide-review-actions--flush)
    (should (= 1 (length opencode-ide-review-actions--hunks)))
    (should-not (opencode-ide-review-actions--pending))
    (should (equal (with-current-buffer left (buffer-string)) "heading\nold\ncommon\nend\n"))
    (let* ((saved (opencode-ide-review-actions-state draft))
           (opencode-ide-review-actions--drafts (make-hash-table :test 'equal))
           (restored (opencode-ide-review-actions-draft nil
                      `((path . "/tmp/restored.css") (before . "heading\nold\ncommon\nend\n")
                        (after . ,(opencode-ide-review-draft-after draft)) (reviewState . ,saved)))))
      (should (equal (opencode-ide-review-draft-proposal-state restored)
                     (opencode-ide-review-draft-proposal-state draft))))))

(ert-deftest opencode-ide-actions-manual-edit-adjacent-to-proposal ()
  (opencode-ide-actions-test "old\ntail\n" "NEW\ntail\n"
    (opencode-ide-review-accept-all)
    (with-current-buffer right
      (goto-char (point-min)) (forward-line 1) (insert "personal\n")
      (insert "another\n"))
    (opencode-ide-review-actions--flush)
    (should (= 1 (length opencode-ide-review-actions--hunks)))
    (should-not (opencode-ide-review-actions--pending))
    (should (equal (with-current-buffer left (buffer-string)) "old\ntail\n"))))

(ert-deftest opencode-ide-actions-decisions-keep-caret-at-current-hunk ()
  (dolist (accept '(t nil))
    (opencode-ide-actions-test "one\nsame\ntwo\n" "ONE\nsame\nTWO\n"
      (with-selected-window (get-buffer-window right t)
        (goto-char 2)
        (let ((window (selected-window)) (position (point)))
          (cl-letf (((symbol-function 'opencode-ide-review-actions--navigate)
                     (lambda (&rest _) (ert-fail "Decision must not navigate"))))
            (if accept (opencode-ide-review-accept-hunk)
              (opencode-ide-review-decline-hunk)))
          (should (eq window (selected-window)))
          (should (= position (point)))))
      (should (equal (with-current-buffer right (buffer-string))
                     (if accept "ONE\nsame\nTWO\n" "one\nsame\nTWO\n"))))))

(ert-deftest opencode-ide-actions-edit-behavior-toggle-is-global-and-not-retroactive ()
  (let ((opencode-ide-review-keep-updating t))
    (opencode-ide-actions-test "old\ntail\n" "NEW\ntail\n"
      (with-current-buffer right (goto-char 2) (insert "x"))
      (opencode-ide-review-actions--flush)
      (should (= 1 (length (opencode-ide-review-actions--pending))))
      (with-current-buffer right (opencode-ide-review-toggle-edit-behavior))
      (should-not opencode-ide-review-keep-updating)
      (should (= 1 (length (opencode-ide-review-actions--pending))))
      (with-current-buffer right (goto-char 2) (insert "y"))
      (opencode-ide-review-actions--flush)
      (should-not (opencode-ide-review-actions--pending))
      (opencode-ide-review-toggle-edit-behavior)
      (should-not (opencode-ide-review-actions--pending))
      (with-current-buffer right (goto-char 2) (insert "z"))
      (opencode-ide-review-actions--flush)
      (should (= 1 (length (opencode-ide-review-actions--pending))))
      (should (equal (with-current-buffer left (buffer-string)) "old\ntail\n")))))

(ert-deftest opencode-ide-actions-proposal-restoring-original-clears-diff ()
  (opencode-ide-actions-test "old\ntail\n" "NEW\ntail\n"
    (with-current-buffer right (goto-char 1) (delete-region 1 4) (insert "old"))
    (opencode-ide-review-actions--flush)
    (should-not (opencode-ide-review-actions--pending))
    (should-not opencode-ide-review-actions--hunks)))

(ert-deftest opencode-ide-actions-accept-on-edit-undo-and-redo ()
  (let ((opencode-ide-review-keep-updating nil))
    (opencode-ide-actions-test "old\ntail\n" "NEW\ntail\n"
      (with-current-buffer right
        (buffer-enable-undo) (undo-boundary) (goto-char 2) (insert "mine") (undo-boundary))
      (opencode-ide-review-actions--flush)
      (should-not (opencode-ide-review-actions--pending))
      (with-current-buffer right (undo-only 1))
      (opencode-ide-review-actions--flush)
      (should (= 1 (length (opencode-ide-review-actions--pending))))
      (with-current-buffer right (undo-redo 1))
      (opencode-ide-review-actions--flush)
      (should-not (opencode-ide-review-actions--pending))
      (should (equal (with-current-buffer left (buffer-string)) "old\ntail\n")))))

(ert-deftest opencode-ide-actions-recovery-ownership-excludes-manual-hunks ()
  (opencode-ide-actions-test "old\ntail\n" "NEW\ntail\n"
    (with-current-buffer right (goto-char (point-max)) (insert "manual\n"))
    (opencode-ide-review-actions--flush)
    (let* ((state (opencode-ide-review-actions-state draft))
           (opencode-ide-review-actions--drafts (make-hash-table :test 'equal))
           (restored (opencode-ide-review-actions-draft nil
                      `((path . "/tmp/reopen.css") (before . "old\ntail\n")
                        (after . ,(opencode-ide-review-draft-after draft)) (reviewState . ,state)))))
      (dolist (h opencode-ide-review-actions--proposals)
        (delete-overlay (plist-get h :a)) (delete-overlay (plist-get h :b)))
      (setq opencode-ide-review-actions--proposals nil)
      (opencode-ide-review-actions-attach control restored)
      (should (= 1 (length opencode-ide-review-actions--hunks)))
      (should (equal (plist-get (car opencode-ide-review-actions--hunks) :before) "old\n")))))

(ert-deftest opencode-ide-actions-edit-spanning-proposals-keeps-ranges-disjoint ()
  (opencode-ide-actions-test "one\ngap\ntwo\ntail\n" "ONE\ngap\nTWO\ntail\n"
    (with-current-buffer right (goto-char 1) (delete-region 1 13) (insert "mine\n"))
    (opencode-ide-review-actions--flush)
    (let ((first (plist-get (car opencode-ide-review-actions--proposals) :b))
          (second (plist-get (cadr opencode-ide-review-actions--proposals) :b)))
      (should (<= (overlay-end first) (overlay-start second))))
    (should (equal (with-current-buffer left (buffer-string)) "one\ngap\ntwo\ntail\n"))))

(ert-deftest opencode-ide-actions-manual-edits-highlight-both-panes-without-review ()
  (dolist (edit '(replace insert delete))
    (opencode-ide-actions-test "old\ncommon\ntail\n" "NEW\ncommon\ntail\n"
      (opencode-ide-review-accept-all)
      (with-selected-window (get-buffer-window right t)
        (goto-char 1) (forward-line 2)
        (pcase edit
          ('replace (delete-region (point) (line-end-position)) (insert "mine"))
          ('insert (insert "mine\n"))
          ('delete (delete-region (point) (point-max))))
        (let ((caret (point)))
          (with-current-buffer control (opencode-ide-review-actions--flush))
          (should (= caret (point)))))
      (should-not (opencode-ide-review-actions--pending))
      (dolist (buffer (list left right))
        (should (cl-some (lambda (overlay)
                           (and (eq (overlay-buffer overlay) buffer) (overlay-get overlay 'face)))
                         opencode-ide-review-actions--manual-overlays)))
      (should-not (overlay-get (plist-get (car opencode-ide-review-actions--proposals) :a) 'face))
      (should (equal (with-current-buffer left (buffer-string)) "old\ncommon\ntail\n"))
      (opencode-ide-review-decline-all)
      (should (equal (with-current-buffer right (buffer-string))
                     (pcase edit ('replace "NEW\ncommon\nmine\n")
                            ('insert "NEW\ncommon\nmine\ntail\n") ('delete "NEW\ncommon\n")))))))
