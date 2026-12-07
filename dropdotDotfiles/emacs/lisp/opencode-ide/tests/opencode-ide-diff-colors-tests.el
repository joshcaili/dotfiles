;;; opencode-ide-diff-colors-tests.el --- Semantic change colors -*- lexical-binding: t; -*-
(require 'opencode-ide-files-tests)
(require 'opencode-ide-review-display-tests)
(require 'opencode-ide-diff-view)

(ert-deftest opencode-ide-diff-colors-graphical-palette ()
  (skip-unless (display-graphic-p))
  (let ((red (color-values (face-background 'opencode-ide-diff-deleted nil t)))
        (green (color-values (face-background 'opencode-ide-diff-added nil t)))
        (blue (color-values (face-background 'opencode-ide-diff-modified nil t)))
        (refined (color-values (face-background 'opencode-ide-diff-modified-refined nil t))))
    (should (> (car red) (cadr red)))
    (should (> (cadr green) (car green)))
    (should (> (nth 2 blue) (car blue)))
    (should (> (nth 2 refined) (car refined)))
    (should-not (equal blue refined)))
  (dolist (faces '((opencode-ide-change-added-face opencode-ide-git-added-face opencode-ide-diff-added)
                   (opencode-ide-change-deleted-face opencode-ide-git-deleted-face opencode-ide-diff-deleted)
                   (opencode-ide-change-modified-face opencode-ide-git-modified-face opencode-ide-diff-modified)))
    (let ((color (face-foreground (car faces) nil t)))
      (dolist (face (cdr faces)) (should (equal color (face-foreground face nil t)))))))

(ert-deftest opencode-ide-diff-colors-mixed-ediff-navigation ()
  (let ((ediff-force-faces t))
    (opencode-ide-review-test
        "start\nremove\nkeep1\nkeep2\nkeep3\nold value\nkeep4\nkeep5\nkeep6\nend\n"
        "start\nkeep1\nkeep2\nkeep3\nnew value\nkeep4\nkeep5\nkeep6\nadd\nend\n"
      (with-current-buffer control
        (should (= ediff-number-of-differences 3))
        (dolist (kind '(deleted modified added))
          (dolist (side '(A B))
            (let ((overlay (symbol-value (cdr (assq side ediff-current-diff-overlay-alist)))))
              (should (eq (overlay-get overlay 'face)
                          (opencode-ide-diff-colors-face kind "current")))))
          (unless (eq kind 'added) (ediff-next-difference)))
        (should (eq (overlay-get (ediff-get-diff-overlay 0 'A) 'face) 'opencode-ide-diff-deleted))
        (should (eq (overlay-get (ediff-get-diff-overlay 1 'B) 'face) 'opencode-ide-diff-modified))))))

(ert-deftest opencode-ide-diff-colors-ediff-kinds-and-refinements ()
  (let ((ediff-force-faces t))
    (dolist (example '(("old red value\n" "new blue value\n" modified)
                       ("removed\n" "" deleted) ("" "added\n" added)))
      (opencode-ide-review-test (car example) (cadr example)
        (with-current-buffer control
          (should (= ediff-current-difference 0))
          (dolist (side '(A B))
            (let ((overlay (symbol-value (cdr (assq side ediff-current-diff-overlay-alist)))))
              (should (eq (overlay-get overlay 'face)
                          (opencode-ide-diff-colors-face (nth 2 example) "current"))))
            (mapc (lambda (overlay)
                    (when (overlay-get overlay 'face)
                      (should (eq (overlay-get overlay 'face)
                                  (opencode-ide-diff-colors-face (nth 2 example) "refined")))))
                  (ediff-get-fine-diff-vector 0 side)))
          ;; Disabling alignment must retain semantic coloring.
          (opencode-ide-review-display-mode -1)
          (ediff-restore-highlighting)
          (should (eq (overlay-get ediff-current-diff-overlay-A 'face)
                      (opencode-ide-diff-colors-face (nth 2 example) "current"))))))))

(ert-deftest opencode-ide-diff-colors-recompute-and-shared-source-isolation ()
  (let ((ediff-force-faces t))
    (opencode-ide-review-test "old\n" "new\n"
      (with-current-buffer right (erase-buffer))
      (with-current-buffer control
        (ediff-update-diffs)
        (ediff-next-difference)
        (should (eq (overlay-get ediff-current-diff-overlay-A 'face)
                    'opencode-ide-diff-deleted-current)))
      (with-current-buffer left (erase-buffer))
      (with-current-buffer right (insert "added\n"))
      (with-current-buffer control
        (ediff-update-diffs)
        (ediff-next-difference)
        (should (eq (overlay-get ediff-current-diff-overlay-B 'face)
                    'opencode-ide-diff-added-current)))
      (let ((other (generate-new-buffer " *unrelated diff*")) other-control)
        (unwind-protect
            (progn
              (with-current-buffer other (insert "unrelated\n") (set-buffer-modified-p nil))
              (setq other-control (ediff-buffers left other))
              (with-current-buffer other-control
                (ediff-next-difference)
                (should-not opencode-ide-diff-colors--ediff-p)
                (should (eq (overlay-get ediff-current-diff-overlay-A 'face) 'ediff-current-diff-A)))
              (with-current-buffer control
                (ediff-restore-highlighting)
                (should (eq (overlay-get ediff-current-diff-overlay-A 'face)
                            'opencode-ide-diff-added-current))))
          (when (buffer-live-p other-control)
            (with-current-buffer other-control (ediff-really-quit nil)))
          (when (buffer-live-p other) (kill-buffer other)))))))

(ert-deftest opencode-ide-diff-colors-session-patch-context-headers-and-refresh ()
  (with-temp-buffer
    (opencode-ide-diff-mode)
    (let ((inhibit-read-only t)
          (file '(:file "a.css" :additions 2 :deletions 2
                  :patch "--- a/a.css\n+++ b/a.css\n@@ -1,5 +1,5 @@\n-delete\n keep\n---old\n\\ No newline at end of file\n+++new\n end\n+add\n")))
      (dotimes (_ 2)
        (erase-buffer)
        (opencode-ide-diff-insert-file file)
        (font-lock-ensure)
        (dolist (example '(("-delete" . opencode-ide-diff-deleted)
                           ("---old" . opencode-ide-diff-modified)
                           ("+++new" . opencode-ide-diff-modified)
                           ("+add" . opencode-ide-diff-added)))
          (goto-char (point-min)) (search-forward (car example))
          (should (cl-some (lambda (overlay) (eq (overlay-get overlay 'face) (cdr example)))
                           (overlays-at (1- (point))))))
        (dolist (text '("--- a/a.css" "+++ b/a.css" " keep" "\\ No newline at end of file"))
          (goto-char (point-min)) (search-forward text)
          (should-not (cl-some (lambda (overlay) (overlay-get overlay 'opencode-diff-color))
                               (overlays-at (1- (point))))))
        (should (= 4 (length (cl-remove-if-not
                             (lambda (overlay) (overlay-get overlay 'opencode-diff-color))
                             (overlays-in (point-min) (point-max))))))))))

(provide 'opencode-ide-diff-colors-tests)
