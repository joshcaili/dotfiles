;;; neovim-scrolloff-test.el --- Tests for neovim-scrolloff  -*- lexical-binding: t; -*-

(require 'ert)
(require 'cl-lib)
(require 'neovim-scrolloff)
(require 'evil nil t)

(defmacro my/neovim-scrolloff-test--with-wrapped-line (&rest body)
  "Run BODY with one logical line occupying four visual rows.
The batch frame uses one layout unit per row, so scale measured text by ten
and model a window that displays three and a half complete rows."
  (declare (indent 0) (debug t))
  `(save-window-excursion
     (with-temp-buffer
       (setq-local truncate-lines nil)
       (setq-local word-wrap nil)
       (setq-local line-move-visual t)
       (insert (make-string 300 ?x) "\nnext\n")
       (switch-to-buffer (current-buffer))
       (goto-char (point-min))
       (set-window-start nil (point-min) nil)
       (let ((my/neovim-scrolloff-margin 0)
             (my/neovim-scrolloff-mode t)
             (real-height (symbol-function 'window-body-height))
             (measure (symbol-function 'window-text-pixel-size)))
         (cl-letf (((symbol-function 'window-body-height)
                    (lambda (&optional window pixelwise)
                      (if pixelwise 35 (funcall real-height window))))
                   ((symbol-function 'window-text-pixel-size)
                    (lambda (window from to &rest _)
                      (let ((size (funcall measure window from to)))
                        (cons (car size) (* 10 (cdr size)))))))
           ,@body)))))

(ert-deftest my/neovim-scrolloff-visual-arrows-use-continuation-rows ()
  "Each visual down motion advances a wrapped viewport by one screen row."
  (my/neovim-scrolloff-test--with-wrapped-line
    (let* ((window (selected-window))
           (row-1 (point-min))
           (row-2 (my/neovim-scrolloff--visual-position row-1 1 window))
           (row-3 (my/neovim-scrolloff--visual-position row-1 2 window))
           (row-4 (my/neovim-scrolloff--visual-position row-1 3 window))
           (row-5 (my/neovim-scrolloff--visual-position row-1 4 window)))
      (goto-char row-3)
      (my/neovim-scrolloff--visual-down-a #'line-move-visual 1)
      (should (= (point) row-4))
      (should (= (window-start window) row-2))
      (should (= (line-number-at-pos row-1)
                 (line-number-at-pos (window-start window))))
      (my/neovim-scrolloff--visual-down-a #'line-move-visual 1)
      (should (= (point) row-5))
      (should (= (window-start window) row-3)))))

(ert-deftest my/neovim-scrolloff-evil-visual-and-logical-motions-stay-distinct ()
  "Evil arrows use visual rows while Evil j uses logical lines."
  (skip-unless (featurep 'evil))
  (my/neovim-scrolloff-test--with-wrapped-line
    (let* ((window (selected-window))
           (row-1 (point-min))
           (row-2 (my/neovim-scrolloff--visual-position row-1 1 window))
           (row-3 (my/neovim-scrolloff--visual-position row-1 2 window))
           (row-4 (my/neovim-scrolloff--visual-position row-1 3 window)))
      (goto-char row-3)
      ;; `line-move' deliberately disables visual movement in batch mode.
      (let ((noninteractive nil))
        (my/neovim-scrolloff--visual-down-a #'evil-next-visual-line 1))
      (should (= (my/neovim-scrolloff--visual-line-start window) row-4))
      (should (= (window-start window) row-2))
      (goto-char row-3)
      (set-window-start window row-1 nil)
      (let ((noninteractive nil))
        (my/neovim-scrolloff--down-a #'evil-next-line 1))
      (should (= (line-number-at-pos) 2))
      (should (> (window-start window) row-2)))))

(ert-deftest my/neovim-scrolloff-visual-arrow-prefix-count ()
  "A visual prefix motion advances by the same number of screen rows."
  (my/neovim-scrolloff-test--with-wrapped-line
    (let* ((window (selected-window))
           (row-1 (point-min))
           (row-3 (my/neovim-scrolloff--visual-position row-1 2 window))
           (row-5 (my/neovim-scrolloff--visual-position row-1 4 window)))
      (goto-char row-3)
      (my/neovim-scrolloff--visual-down-a #'line-move-visual 2)
      (should (= (point) row-5))
      (should (= (window-start window) row-3)))))

(ert-deftest my/neovim-scrolloff-visual-arrow-one-line-margin ()
  "A one-row visual motion preserves one visual row of context."
  (my/neovim-scrolloff-test--with-wrapped-line
    (let* ((my/neovim-scrolloff-margin 1)
           (window (selected-window))
           (row-1 (point-min))
           (row-2 (my/neovim-scrolloff--visual-position row-1 1 window))
           (row-3 (my/neovim-scrolloff--visual-position row-1 2 window)))
      (goto-char row-2)
      (my/neovim-scrolloff--visual-down-a #'line-move-visual 1)
      (should (= (point) row-3))
      (should (= (window-start window) row-2)))))

(ert-deftest my/neovim-scrolloff-visual-up-arrow-is-symmetric ()
  "A visual up motion moves the viewport to the prior continuation row."
  (my/neovim-scrolloff-test--with-wrapped-line
    (let* ((window (selected-window))
           (row-1 (point-min))
           (row-2 (my/neovim-scrolloff--visual-position row-1 1 window))
           (row-3 (my/neovim-scrolloff--visual-position row-1 2 window)))
      (goto-char row-3)
      (set-window-start window row-3 nil)
      (my/neovim-scrolloff--visual-up-a #'line-move-visual -1)
      (should (= (point) row-2))
      (should (= (window-start window) row-2)))))

(ert-deftest my/neovim-scrolloff-logical-motion-keeps-logical-behavior ()
  "A logical motion may scroll across multiple rows of a wrapped line."
  (my/neovim-scrolloff-test--with-wrapped-line
    (let* ((window (selected-window))
           (row-1 (point-min))
           (row-3 (my/neovim-scrolloff--visual-position row-1 2 window))
           (row-5 (my/neovim-scrolloff--visual-position row-1 4 window)))
      (goto-char row-3)
      (my/neovim-scrolloff--down-a #'forward-line 1)
      (should (= (point) row-5))
      (should (= (window-start window) row-3)))))

(ert-deftest my/neovim-scrolloff-next-line-follows-line-move-visual ()
  "Ordinary arrow motions select wrappers from `line-move-visual'."
  (let (used)
    (cl-letf (((symbol-function 'my/neovim-scrolloff--visual-a)
               (lambda (&rest _) (setq used 'visual)))
              ((symbol-function 'my/neovim-scrolloff--down-a)
               (lambda (&rest _) (setq used 'logical-down)))
              ((symbol-function 'my/neovim-scrolloff--up-a)
               (lambda (&rest _) (setq used 'logical-up))))
      (let ((line-move-visual t))
        (my/neovim-scrolloff--next-line-a #'ignore 1)
        (should (eq used 'visual))
        (setq used nil)
        (my/neovim-scrolloff--previous-line-a #'ignore 1)
        (should (eq used 'visual)))
      (let ((line-move-visual nil))
        (my/neovim-scrolloff--next-line-a #'ignore 1)
        (should (eq used 'logical-down))
        (setq used nil)
        (my/neovim-scrolloff--previous-line-a #'ignore 1)
        (should (eq used 'logical-up))))))

(ert-deftest my/neovim-scrolloff-clipped-bottom-row ()
  "A window with 3.5 rows scrolls once per motion past its third row.
Keep real text layout and movement; scale terminal layout units to pixels
and supply the fractional window height unavailable in batch frames."
  (save-window-excursion
    (with-temp-buffer
      (dotimes (_ 30) (insert "abcdefgh\n"))
      (switch-to-buffer (current-buffer))
      (goto-char (point-min))
      (set-window-start nil (point-min) t)
      (forward-line 2)
      (let ((my/neovim-scrolloff-margin 0)
            (my/neovim-scrolloff-mode t)
            (measure (symbol-function 'window-text-pixel-size)))
        (cl-letf (((symbol-function 'window-body-height)
                   (lambda (&optional _ pixelwise) (if pixelwise 35 4)))
                  ((symbol-function 'window-text-pixel-size)
                   (lambda (window from to &rest _)
                     (let ((size (funcall measure window from to)))
                       (cons (car size) (* 10 (cdr size)))))))
          (dotimes (step 3)
            (my/neovim-scrolloff--zero-margin-a #'forward-line 1)
            (should (= (line-number-at-pos) (+ step 4)))
            (should (= (line-number-at-pos (window-start)) (+ step 2)))))))))

(ert-deftest my/neovim-scrolloff-zero-real-window-motion ()
  "Zero margin advances one row at each edge using real motion functions."
  (save-window-excursion
    (with-temp-buffer
      (dotimes (_ 200) (insert "abcdefgh\n"))
      (switch-to-buffer (current-buffer))
      (let* ((my/neovim-scrolloff-margin 0)
             (scroll-margin 0)
             (height (window-body-height))
             (was-enabled my/neovim-scrolloff-mode))
        (my/neovim-scrolloff-mode 1)
        (unwind-protect
            (progn
              (goto-char (point-min))
              (set-window-start nil (point-min) t)
              (forward-line (1- height))
              (funcall-interactively #'next-line 1)
              (should (= (line-number-at-pos) (1+ height)))
              (should (= (line-number-at-pos (window-start)) 2))
              (funcall-interactively #'next-line 1)
              (should (= (line-number-at-pos (window-start)) 3))
              (goto-char (window-start))
              (funcall-interactively #'previous-line 1)
              (should (= (line-number-at-pos) 2))
              (should (= (line-number-at-pos (window-start)) 2))
              ;; A trainer-blocked motion must not scroll the window.
              (let ((start (window-start)))
                (my/neovim-scrolloff--down-a #'ignore 100)
                (should (= start (window-start)))))
          (my/neovim-scrolloff-mode (if was-enabled 1 -1)))))))

(ert-deftest my/neovim-scrolloff-scrolls-with-downward-motion ()
  "Moving into the lower margin scrolls before point moves."
  (with-temp-buffer
    (let ((my/neovim-scrolloff-mode t)
          (my/neovim-scrolloff-margin 3)
          events)
      (cl-letf (((symbol-function 'minibufferp) (lambda (&optional _) nil))
                ((symbol-function 'window-buffer)
                 (lambda (&optional _) (current-buffer)))
                ((symbol-function 'window-body-height) (lambda (&optional _) 21))
                ((symbol-function 'window-start) (lambda (&optional _) 1))
                ((symbol-function 'my/neovim-scrolloff--visual-line-start)
                 (lambda (_) 100))
                ((symbol-function 'count-screen-lines)
                 (lambda (&rest _) 17))
                ((symbol-function 'scroll-up)
                 (lambda (lines) (push (list 'scroll lines) events))))
        (my/neovim-scrolloff--down-a
         (lambda (&rest _) (push 'move events)) 1)
        (should (equal (nreverse events) '((scroll 1) move)))))))

(ert-deftest my/neovim-scrolloff-zero-margin-pre-scrolls-at-edge ()
  "A zero context margin still avoids fallback recentering at the edge."
  (with-temp-buffer
    (let ((my/neovim-scrolloff-mode t)
          (my/neovim-scrolloff-margin 0)
          scrolled-up)
      (cl-letf (((symbol-function 'minibufferp) (lambda (&optional _) nil))
                ((symbol-function 'window-buffer)
                 (lambda (&optional _) (current-buffer)))
                ((symbol-function 'window-body-height) (lambda (&optional _) 21))
                ((symbol-function 'window-start) (lambda (&optional _) 1))
                ((symbol-function 'my/neovim-scrolloff--visual-line-start)
                 (lambda (_) 100))
                ((symbol-function 'count-screen-lines)
                 (lambda (&rest _) 20))
                ((symbol-function 'scroll-up)
                 (lambda (lines) (setq scrolled-up lines))))
        (my/neovim-scrolloff--prepare-motion 'down 1)
        (should (= scrolled-up 1))))))

(ert-deftest my/neovim-scrolloff-one-line-margin-scrolls-before-edge ()
  "A one-line context margin scrolls before point consumes that line."
  (with-temp-buffer
    (let ((my/neovim-scrolloff-mode t)
          (my/neovim-scrolloff-margin 1)
          scrolled-up)
      (cl-letf (((symbol-function 'minibufferp) (lambda (&optional _) nil))
                ((symbol-function 'window-buffer)
                 (lambda (&optional _) (current-buffer)))
                ((symbol-function 'window-body-height) (lambda (&optional _) 21))
                ((symbol-function 'window-start) (lambda (&optional _) 1))
                ((symbol-function 'my/neovim-scrolloff--visual-line-start)
                 (lambda (_) 100))
                ((symbol-function 'count-screen-lines)
                 (lambda (&rest _) 19))
                ((symbol-function 'scroll-up)
                 (lambda (lines) (setq scrolled-up lines))))
        (my/neovim-scrolloff--prepare-motion 'down 1)
        (should (= scrolled-up 1))))))

(ert-deftest my/neovim-scrolloff-reduces-margin-in-small-windows ()
  "A large requested margin does not overlap itself in a short window."
  (with-temp-buffer
    (let ((my/neovim-scrolloff-mode t)
          (my/neovim-scrolloff-margin 100)
          scrolled-down)
      (cl-letf (((symbol-function 'minibufferp) (lambda (&optional _) nil))
                ((symbol-function 'window-buffer)
                 (lambda (&optional _) (current-buffer)))
                ((symbol-function 'window-body-height) (lambda (&optional _) 9))
                ((symbol-function 'window-start) (lambda (&optional _) 1))
                ((symbol-function 'my/neovim-scrolloff--visual-line-start)
                 (lambda (_) 100))
                ((symbol-function 'count-screen-lines)
                 (lambda (&rest _) 2))
                ((symbol-function 'scroll-down)
                 (lambda (lines) (setq scrolled-down lines))))
        (my/neovim-scrolloff--prepare-motion 'up 1)
        ;; The maximum non-overlapping margin is floor((9 - 1) / 2) = 4.
        (should (= scrolled-down 3))))))

(provide 'neovim-scrolloff-test)
;;; neovim-scrolloff-test.el ends here
