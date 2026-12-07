;;; opencode-ide-review-highlight-tests.el --- Resolved hunk display -*- lexical-binding: t; -*-
(require 'opencode-ide-review-actions-tests)

(defun opencode-review-highlight-test-faces (hunk)
  "Return the visible diff faces for HUNK on both sides."
  (mapcar (lambda (side) (overlay-get (plist-get hunk side) 'face)) '(:a :b)))

(defmacro opencode-review-highlight-test (before after &rest body)
  (declare (indent 2))
  `(let ((ediff-force-faces t))
     (opencode-ide-actions-test ,before ,after ,@body)))

(ert-deftest opencode-review-highlight-accept-clears-faces-and-survives-repainting ()
  (opencode-review-highlight-test "one\nsame\ntwo\n" "ONE\nsame\nTWO\n"
    (let ((first (car opencode-ide-review-actions--hunks)))
      (should (cl-some #'identity (opencode-review-highlight-test-faces first)))
      (opencode-ide-review-accept-hunk)
      (should-not (cl-some #'identity (opencode-review-highlight-test-faces first)))
      (should (cl-some #'identity (opencode-review-highlight-test-faces (cadr opencode-ide-review-actions--hunks))))
      (ediff-jump-to-difference 1)
      (ediff-restore-highlighting)
      (opencode-ide-diff-colors--ediff-refresh)
      (should-not (cl-some #'identity (opencode-review-highlight-test-faces first)))
      (should (equal (with-current-buffer right (buffer-string)) "ONE\nsame\nTWO\n")))))

(ert-deftest opencode-review-highlight-editing-accepted-hunk-restores-color ()
  (opencode-review-highlight-test "one\nsame\ntwo\n" "ONE\nsame\nTWO\n"
    (opencode-ide-review-accept-hunk)
    (with-current-buffer right (goto-char (point-min)) (insert "edited "))
    (opencode-ide-review-actions--flush)
    (should (= 2 (length (opencode-ide-review-actions--pending))))
    (should (cl-some #'identity (opencode-review-highlight-test-faces (car opencode-ide-review-actions--hunks))))))

(ert-deftest opencode-review-highlight-decline-removes-diff-and-keeps-other-hunk-colored ()
  (opencode-review-highlight-test "one\nsame\ntwo\n" "ONE\nsame\nTWO\n"
    (opencode-ide-review-decline-hunk)
    (should (equal (with-current-buffer right (buffer-string)) "one\nsame\nTWO\n"))
    (should (= 1 (length opencode-ide-review-actions--hunks)))
    (should (cl-some #'identity (opencode-review-highlight-test-faces (car opencode-ide-review-actions--hunks))))))

(ert-deftest opencode-review-highlight-accepted-hunk-stays-plain-after-earlier-decline ()
  (opencode-review-highlight-test "one\nsame\ntwo\n" "ONE\nsame\nTWO\n"
    (ediff-jump-to-difference 2)
    (opencode-ide-review-accept-hunk)
    (ediff-jump-to-difference 1)
    (opencode-ide-review-decline-hunk)
    (should (= 1 (length opencode-ide-review-actions--hunks)))
    (should-not (opencode-ide-review-actions--pending))
    (should-not (cl-some #'identity (opencode-review-highlight-test-faces (car opencode-ide-review-actions--hunks))))))

(provide 'opencode-ide-review-highlight-tests)
