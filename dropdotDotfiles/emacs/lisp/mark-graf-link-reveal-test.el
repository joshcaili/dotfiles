;;; mark-graf-link-reveal-test.el --- Link reveal regressions -*- lexical-binding: t; -*-

(require 'ert)
(require 'mark-graf)

(defmacro mark-graf-link-reveal-test--buffer (&rest body)
  "Run BODY with a rendered Markdown link on the second line."
  (declare (indent 0))
  `(save-window-excursion
     (with-temp-buffer
       (insert "Intro\n[GitHub - eza-community/eza](https://github.com/eza-community/eza?tab=readme-ov-file)\nAfter\n")
       (goto-char (point-min))
       (let ((mark-graf-edit-style 'line)
             (mark-graf-text-width nil)
             (mark-graf-left-margin 0))
         (mark-graf-mode)
         ,@body))))

(defun mark-graf-link-reveal-test--hidden-parts ()
  "Count overlays hiding Markdown on the current line."
  (cl-count-if (lambda (ov) (equal (overlay-get ov 'display) ""))
               (overlays-in (line-beginning-position) (line-end-position))))

(ert-deftest mark-graf-link-reveal-keyboard-movement-shows-url ()
  (mark-graf-link-reveal-test--buffer
    (search-forward "eza-community")
    (should (mark-graf--point-on-link-overlay-p))
    (should (= 2 (mark-graf-link-reveal-test--hidden-parts)))
    (let ((last-command-event ?j))
      (mark-graf--post-command))
    (should (= mark-graf--revealed-line 2))
    (should (= 0 (mark-graf-link-reveal-test--hidden-parts)))
    ;; Leaving the line restores the title-only presentation.
    (forward-line 1)
    (let ((last-command-event ?j))
      (mark-graf--post-command))
    (forward-line -1)
    (should (= 2 (mark-graf-link-reveal-test--hidden-parts)))))

(ert-deftest mark-graf-link-reveal-mouse-preserves-clickable-title ()
  (mark-graf-link-reveal-test--buffer
    (search-forward "eza-community")
    (let ((last-command-event '(mouse-1)))
      (mark-graf--post-command))
    (should (= mark-graf--revealed-line 1))
    (should (mark-graf--point-on-link-overlay-p))
    (should (= 2 (mark-graf-link-reveal-test--hidden-parts)))
    ;; A subsequent keyboard command can reveal this same link.
    (let ((last-command-event ?l))
      (mark-graf--post-command))
    (should (= mark-graf--revealed-line 2))
    (should (= 0 (mark-graf-link-reveal-test--hidden-parts)))))

(ert-deftest mark-graf-link-reveal-mouse-on-ordinary-text-still-reveals ()
  (mark-graf-link-reveal-test--buffer
    (forward-line 2)
    (let ((last-command-event '(mouse-1)))
      (mark-graf--post-command))
    (should (= mark-graf--revealed-line 3))))

(provide 'mark-graf-link-reveal-test)
;;; mark-graf-link-reveal-test.el ends here
