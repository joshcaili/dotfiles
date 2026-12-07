;;; opencode-ide-diff-colors.el --- Semantic OpenCode diff colors -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'cl-lib)
(require 'ediff)
(require 'diff-mode)

(defface opencode-ide-change-added-face
  '((((class color) (min-colors 88) (background light)) :foreground "#518732")
    (((class color) (min-colors 88)) :foreground "#81b88b")
    (t :foreground "green"))
  "Shared green for additions in OpenCode." :group 'opencode-ide)
(defface opencode-ide-change-deleted-face
  '((((class color) (min-colors 88) (background light)) :foreground "#ad0707")
    (((class color) (min-colors 88)) :foreground "#e06c75")
    (t :foreground "red"))
  "Shared red for deletions in OpenCode." :group 'opencode-ide)
(defface opencode-ide-change-modified-face
  '((((class color) (min-colors 88) (background light)) :foreground "#2a65b7")
    (((class color) (min-colors 88)) :foreground "#82aaff")
    (t :foreground "blue"))
  "Shared blue for modifications in OpenCode." :group 'opencode-ide)

(defface opencode-ide-diff-added
  '((t :inherit (opencode-ide-change-added-face diff-added)))
  "Added text in OpenCode comparisons." :group 'opencode-ide)
(defface opencode-ide-diff-deleted
  '((t :inherit (opencode-ide-change-deleted-face diff-removed)))
  "Deleted text in OpenCode comparisons." :group 'opencode-ide)
(defface opencode-ide-diff-modified
  '((((class color) (min-colors 88) (background light))
     :inherit opencode-ide-change-modified-face :background "#dceaff" :extend t)
    (((class color) (min-colors 88))
     :inherit opencode-ide-change-modified-face :background "#243b55" :extend t)
    (t :inherit opencode-ide-change-modified-face :extend t))
  "Replaced text on both sides of OpenCode comparisons." :group 'opencode-ide)
(defface opencode-ide-diff-added-current
  '((t :inherit opencode-ide-diff-added :weight bold))
  "Selected added text." :group 'opencode-ide)
(defface opencode-ide-diff-deleted-current
  '((t :inherit opencode-ide-diff-deleted :weight bold))
  "Selected deleted text." :group 'opencode-ide)
(defface opencode-ide-diff-modified-current
  '((t :inherit opencode-ide-diff-modified :weight bold))
  "Selected modified text." :group 'opencode-ide)
(defface opencode-ide-diff-added-refined
  '((t :inherit (opencode-ide-change-added-face diff-refine-added)))
  "Changed words in added text." :group 'opencode-ide)
(defface opencode-ide-diff-deleted-refined
  '((t :inherit (opencode-ide-change-deleted-face diff-refine-removed)))
  "Changed words in deleted text." :group 'opencode-ide)
(defface opencode-ide-diff-modified-refined
  '((((class color) (min-colors 88) (background light))
     :inherit opencode-ide-change-modified-face :background "#b6d2ff" :extend t)
    (((class color) (min-colors 88))
     :inherit opencode-ide-change-modified-face :background "#355f8c" :extend t)
    (t :inherit opencode-ide-diff-modified :weight bold))
  "Changed words in modified text." :group 'opencode-ide)

(defvar-local opencode-ide-diff-colors--ediff-p nil)

(defun opencode-ide-diff-colors-kind (before after)
  "Classify a block with BEFORE and AFTER content lengths."
  (cond ((zerop before) 'added) ((zerop after) 'deleted) (t 'modified)))

(defun opencode-ide-diff-colors-face (kind &optional variant)
  "Return KIND's shared face, optionally its current or refined VARIANT."
  (intern (format "opencode-ide-diff-%s%s" kind (if variant (concat "-" variant) ""))))

(defun opencode-ide-diff-colors--ediff-refresh (&rest _)
  "Recolor only the current OpenCode-owned Ediff's existing overlays."
  (when (and opencode-ide-diff-colors--ediff-p (not ediff-3way-job)
             ediff-use-faces (ediff-has-face-support-p)
             (vectorp ediff-difference-vector-A) (vectorp ediff-difference-vector-B)
             (= (length ediff-difference-vector-A) ediff-number-of-differences)
             (= (length ediff-difference-vector-B) ediff-number-of-differences))
    (dotimes (n ediff-number-of-differences)
      (let* ((kind (opencode-ide-diff-colors-kind
                    (- (ediff-get-diff-posn 'A 'end n) (ediff-get-diff-posn 'A 'beg n))
                    (- (ediff-get-diff-posn 'B 'end n) (ediff-get-diff-posn 'B 'beg n))))
             (current (= n ediff-current-difference)))
        (dolist (side '(A B))
          (let ((background (ediff-get-diff-overlay n side)))
            (when (overlay-get background 'face)
              (overlay-put background 'face (opencode-ide-diff-colors-face kind))))
          (when current
            (let ((overlay (symbol-value (cdr (assq side ediff-current-diff-overlay-alist)))))
              (when (and (overlayp overlay) (overlay-get overlay 'face))
                (overlay-put overlay 'face (opencode-ide-diff-colors-face kind "current")))))
          (mapc (lambda (overlay)
                  (when (overlay-get overlay 'face)
                    (overlay-put overlay 'face (opencode-ide-diff-colors-face kind "refined"))))
                (ediff-get-fine-diff-vector n side)))))))

(defun opencode-ide-diff-colors-attach (control)
  "Enable semantic colors in OpenCode's two-pane CONTROL exactly once."
  (with-current-buffer control
    (unless (or (not (derived-mode-p 'ediff-mode))
                ediff-3way-job opencode-ide-diff-colors--ediff-p)
      (setq-local opencode-ide-diff-colors--ediff-p t
                  ediff-use-faces t ediff-highlight-all-diffs t)
      (when (ediff-has-face-support-p) (setq-local ediff-highlighting-style 'face))
      (add-hook 'ediff-cleanup-hook
                (lambda () (setq opencode-ide-diff-colors--ediff-p nil)) nil t)
      (ediff-restore-highlighting)
      (when (and (< ediff-current-difference 0) (> ediff-number-of-differences 0))
        (ediff-next-difference)))))

(defun opencode-ide-diff-colors-patch (start end)
  "Color change blocks in a unified patch between START and END.
Adjacent removed and added lines form a modified block.  Context, headers,
and no-final-newline metadata do not affect its classification."
  (remove-overlays start end 'opencode-diff-color t)
  (save-excursion
    (goto-char start)
    (let (hunk ranges (before 0) (after 0))
      (cl-labels ((flush ()
                    (when ranges
                      (let ((face (opencode-ide-diff-colors-face
                                   (opencode-ide-diff-colors-kind before after))))
                        (dolist (range ranges)
                          (let ((overlay (make-overlay (car range) (cdr range))))
                            (overlay-put overlay 'opencode-diff-color t)
                            (overlay-put overlay 'evaporate t)
                            (overlay-put overlay 'face face)
                            (overlay-put overlay 'priority 10)))))
                    (setq ranges nil before 0 after 0)))
        (while (< (point) end)
          (cond
           ((looking-at "^@@ ") (flush) (setq hunk t))
           ((and hunk (memq (char-after) '(?- ?+)))
            (if (eq (char-after) ?-) (cl-incf before) (cl-incf after))
            (push (cons (point) (min end (1+ (line-end-position)))) ranges))
           ((and hunk (looking-at "^\\\\ No newline at end of file")))
           (t (flush) (unless (eq (char-after) ?\s) (setq hunk nil))))
          (forward-line 1))
        (flush)))))

(dolist (function '(ediff-select-difference ediff-paint-background-regions
                    ediff-set-fine-diff-properties ediff-update-diffs))
  (advice-add function :after #'opencode-ide-diff-colors--ediff-refresh))

(provide 'opencode-ide-diff-colors)
;;; opencode-ide-diff-colors.el ends here
