;;; mark-graf-table-reveal-test.el --- Table navigation regressions -*- lexical-binding: t; -*-

(require 'ert)
(require 'evil)
(require 'mark-graf)

(defmacro mark-graf-table-test--buffer (&rest body)
  "Run BODY with a rendered table and Evil normal state."
  (declare (indent 0))
  `(save-window-excursion
     (with-temp-buffer
       (insert "Intro\n| Name | Value |\n| --- | --- |\n| One | 1 |\n| Two | 2 |\nAfter\n")
       (goto-char (point-min))
       (let ((mark-graf-edit-style 'line)
             (mark-graf-text-width nil)
             (mark-graf-left-margin 0))
         (evil-local-mode 1)
         (evil-normal-state)
         (mark-graf-mode)
         ,@body))))

(defun mark-graf-table-test--rows ()
  "Return rendered table row strings in source order."
  (mapcar (lambda (ov) (overlay-get ov 'display))
          (sort (cl-remove-if-not
                 (lambda (ov) (eq (overlay-get ov 'mark-graf-type) 'table))
                 (overlays-in (point-min) (point-max)))
                (lambda (a b) (< (overlay-start a) (overlay-start b))))))

(ert-deftest mark-graf-table-normal-navigation-reveals-current-row ()
  (mark-graf-table-test--buffer
    (let ((rows (mark-graf-table-test--rows)))
      (should (= (length rows) 4))
      (dotimes (_ 4)
        (forward-line 1)
        (mark-graf--post-command)
        (should (= mark-graf--revealed-line (line-number-at-pos)))
        (should (= (length (mark-graf-table-test--rows)) 3)))
      ;; Leaving restores all rows; returning reveals only the current row.
      (forward-line 1)
      (mark-graf--post-command)
      (should (equal rows (mark-graf-table-test--rows)))
      (forward-line -1)
      (mark-graf--post-command)
      (should (= (length (mark-graf-table-test--rows)) 3))
      ;; Background rerenders must not hide source under the cursor.
      (mark-graf-render--render-region (point-min) (point-max))
      (mark-graf--reassert-revealed-state)
      (should (= (length (mark-graf-table-test--rows)) 3)))))

(ert-deftest mark-graf-table-state-switch-at-same-position ()
  (mark-graf-table-test--buffer
    (forward-line 3)
    (mark-graf--post-command)
    (let ((rows (mark-graf-table-test--rows)))
      (should (= (length rows) 3))
      (evil-insert-state)
      (mark-graf--post-command)
      (should (equal rows (mark-graf-table-test--rows)))
      (should (= mark-graf--revealed-line 4))
      (evil-normal-state)
      (mark-graf--post-command)
      (should (equal rows (mark-graf-table-test--rows)))
      (should (= mark-graf--revealed-line 4)))))

(ert-deftest mark-graf-table-without-evil-still-reveals-source ()
  (mark-graf-table-test--buffer
    (evil-local-mode -1)
    (forward-line 3)
    (mark-graf--post-command)
    (should (= mark-graf--revealed-line 4))
    (should (= (length (mark-graf-table-test--rows)) 3))))

(provide 'mark-graf-table-reveal-test)
;;; mark-graf-table-reveal-test.el ends here
