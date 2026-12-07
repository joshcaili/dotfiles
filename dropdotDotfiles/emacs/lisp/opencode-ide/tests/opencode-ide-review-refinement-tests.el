;;; opencode-ide-review-refinement-tests.el --- Word-level review colors -*- lexical-binding: t; -*-
(require 'opencode-ide-review-highlight-tests)

(defun opencode-review-refinement-test-right (right)
  "Return visible refined ranges in RIGHT."
  (cl-remove-if-not (lambda (o) (eq (overlay-buffer o) right))
                    opencode-ide-review-actions--refined-overlays))

(ert-deftest opencode-review-refinement-updates-words-and-clears-on-accept ()
  (let ((ediff-auto-refine 'on) (opencode-ide-review-keep-updating t))
    (opencode-review-highlight-test "const color = red;\n" "const color = blue;\n"
      (let ((refined (opencode-review-refinement-test-right right)))
        (should refined)
        (should (cl-every (lambda (o) (eq (overlay-get o 'face) 'opencode-ide-diff-modified-refined)) refined))
        (should (cl-every (lambda (o) (> (overlay-start o) 1)) refined)))
      (with-current-buffer right
        (goto-char (point-min)) (search-forward "blue") (replace-match "green"))
      (opencode-ide-review-actions--flush)
      (should (opencode-review-refinement-test-right right))
      (let ((hunk (car opencode-ide-review-actions--hunks)))
        (with-current-buffer right
          (goto-char (overlay-start (plist-get hunk :b)))
          (opencode-ide-review-accept-hunk)))
      (should-not opencode-ide-review-actions--refined-overlays)
      (opencode-ide-diff-colors--ediff-refresh)
      (should-not opencode-ide-review-actions--refined-overlays))))

(ert-deftest opencode-review-refinement-manual-word-is-not-a-proposal ()
  (let ((ediff-auto-refine 'on))
    (opencode-review-highlight-test "const color = red;\n" "const color = red;\n"
      (with-current-buffer right
        (goto-char (point-min)) (search-forward "red") (replace-match "blue"))
      (opencode-ide-review-actions--flush)
      (should-not (opencode-ide-review-actions--pending))
      (should (opencode-review-refinement-test-right right))
      (should (equal (with-current-buffer left (buffer-string)) "const color = red;\n")))))

(ert-deftest opencode-review-refinement-clips-around-accepted-proposals ()
  (let ((ediff-auto-refine 'on))
    (opencode-review-highlight-test "const first = red;\nconst second = old;\n"
        "const first = blue;\nconst second = old;\n"
      (opencode-ide-review-accept-hunk)
      (with-current-buffer right
        (goto-char (point-min)) (search-forward "old") (replace-match "new"))
      (opencode-ide-review-actions--flush)
      (should-not (opencode-ide-review-actions--pending))
      (let ((end (overlay-end (plist-get (car opencode-ide-review-actions--proposals) :b)))
            (refined (opencode-review-refinement-test-right right)))
        (should refined)
        (should (cl-every (lambda (o) (>= (overlay-start o) end)) refined))))))
