;;; neovim-scrolloff.el --- Neovim-style keyboard scrolloff  -*- lexical-binding: t; -*-

;;; Commentary:

;; Keep context around point while performing cursor motion and viewport
;; adjustment in the same command.  This avoids the delayed second movement
;; produced by Emacs's built-in `scroll-margin' redisplay handling.

;;; Code:

(defgroup my/neovim-scrolloff nil
  "Neovim-style scrolloff for keyboard cursor movement."
  :group 'scrolling)

(defcustom my/neovim-scrolloff-margin 15
  "Minimum number of screen lines to retain above and below point."
  :type 'natnum
  :group 'my/neovim-scrolloff)

(defvar my/neovim-scrolloff-mode nil
  "Non-nil when Neovim-style scrolloff is enabled.")

(defvar my/neovim-scrolloff--moving nil
  "Non-nil while an outer motion owns viewport adjustment.")

(defconst my/neovim-scrolloff--logical-down-commands
  '(evil-next-line dired-next-line)
  "Commands that move down by logical lines.")

(defconst my/neovim-scrolloff--logical-up-commands
  '(evil-previous-line dired-previous-line)
  "Commands that move up by logical lines.")

(defconst my/neovim-scrolloff--visual-down-commands
  '(evil-next-visual-line)
  "Commands that move down by visual screen rows.")

(defconst my/neovim-scrolloff--visual-up-commands
  '(evil-previous-visual-line)
  "Commands that move up by visual screen rows.")

(defconst my/neovim-scrolloff--adaptive-commands
  '(next-line previous-line)
  "Commands whose unit follows `line-move-visual'.")

(defconst my/neovim-scrolloff--commands
  (append my/neovim-scrolloff--logical-down-commands
          my/neovim-scrolloff--logical-up-commands
          my/neovim-scrolloff--visual-down-commands
          my/neovim-scrolloff--visual-up-commands
          my/neovim-scrolloff--adaptive-commands)
  "Cursor commands around which to maintain the scrolloff margin.")

(defun my/neovim-scrolloff--visual-line-start (window)
  "Return the start of point's visual line in WINDOW."
  (save-excursion
    (vertical-motion 0 window)
    (point)))

(defun my/neovim-scrolloff--motion-count (args)
  "Return the numeric line count represented by command ARGS."
  (if-let* ((count (car args)))
      (prefix-numeric-value count)
    1))

(defun my/neovim-scrolloff--effective-margin (window)
  "Return the non-overlapping scrolloff margin for WINDOW."
  (min my/neovim-scrolloff-margin
       (max 0 (/ (1- (window-body-height window)) 2))))

(defun my/neovim-scrolloff--prepare-motion (direction count)
  "Pre-scroll for a COUNT-line motion in DIRECTION.

DIRECTION is either `down' or `up'.  Negative COUNT reverses it."
  (when (and my/neovim-scrolloff-mode
             (not (minibufferp))
             (eq (window-buffer (selected-window)) (current-buffer)))
    (when (< count 0)
      (setq direction (if (eq direction 'down) 'up 'down)
            count (- count)))
    (let* ((window (selected-window))
           (height (window-body-height window))
           (margin (my/neovim-scrolloff--effective-margin window))
           (line-start (my/neovim-scrolloff--visual-line-start window))
           (above (count-screen-lines (window-start window)
                                      line-start nil window))
           (below (max 0 (- height above 1)))
           (available (if (eq direction 'down) below above))
           ;; Scroll before point moves, so Emacs never gets a chance to do
           ;; its own fallback recenter at the physical window edge.  COUNT
           ;; also keeps margin zero fluid when crossing that edge.
           (needed (max 0 (- (+ margin count) available))))
      (condition-case nil
          (when (> needed 0)
            (save-excursion
              (if (eq direction 'down)
                  (scroll-up needed)
                (scroll-down needed))))
        ((beginning-of-buffer end-of-buffer) nil)))))

(defun my/neovim-scrolloff--down-a (original &rest args)
  "Run downward motion ORIGINAL with Neovim-style pre-scrolling."
  (if (zerop my/neovim-scrolloff-margin)
      (apply #'my/neovim-scrolloff--zero-margin-a original args)
    (my/neovim-scrolloff--prepare-motion
     'down (my/neovim-scrolloff--motion-count args))
    (apply original args)))

(defun my/neovim-scrolloff--up-a (original &rest args)
  "Run upward motion ORIGINAL with Neovim-style pre-scrolling."
  (if (zerop my/neovim-scrolloff-margin)
      (apply #'my/neovim-scrolloff--zero-margin-a original args)
    (my/neovim-scrolloff--prepare-motion
     'up (my/neovim-scrolloff--motion-count args))
    (apply original args)))

(defun my/neovim-scrolloff--visual-position (position rows window)
  "Return the position ROWS visual screen rows from POSITION in WINDOW."
  (save-excursion
    (goto-char position)
    (vertical-motion rows window)
    (point)))

(defun my/neovim-scrolloff--visual-distance (from to window)
  "Return the signed number of visual rows from FROM to TO in WINDOW."
  (if (<= from to)
      (count-screen-lines from to nil window)
    (- (count-screen-lines to from nil window))))

(defun my/neovim-scrolloff--visual-context-end (destination margin window)
  "Return a position that includes MARGIN rows below DESTINATION in WINDOW."
  (save-excursion
    (goto-char destination)
    (vertical-motion margin window)
    (min (point-max) (1+ (point)))))

(defun my/neovim-scrolloff--visual-down-target
    (window start destination margin max-shift)
  "Return WINDOW start for a downward visual motion.
START is the old window start, DESTINATION is the destination visual row,
MARGIN is the requested context, and MAX-SHIFT caps viewport movement."
  (let ((height (window-body-height window t))
        (end (my/neovim-scrolloff--visual-context-end
              destination margin window))
        (target start)
        (shifted 0))
    (while (and (< shifted max-shift)
                (> (cdr (window-text-pixel-size
                         window target end nil (1+ height)))
                   height))
      (let ((next (my/neovim-scrolloff--visual-position target 1 window)))
        (setq target (if (> next target) next destination)
              shifted (1+ shifted))))
    target))

(defun my/neovim-scrolloff--visual-up-target
    (window start destination margin max-shift)
  "Return WINDOW start for an upward visual motion.
START is the old window start, DESTINATION is the destination visual row,
MARGIN is the requested context, and MAX-SHIFT caps viewport movement."
  (let ((target start)
        (shifted 0))
    (while (and (< shifted max-shift)
                (< (my/neovim-scrolloff--visual-distance
                    target destination window)
                   margin))
      (let ((previous
             (my/neovim-scrolloff--visual-position target -1 window)))
        (setq target (if (< previous target) previous destination)
              shifted (1+ shifted))))
    target))

(defun my/neovim-scrolloff--visual-a (original args)
  "Run visual motion ORIGINAL with arguments ARGS.
The viewport follows through visual continuation rows and moves no farther
than the motion itself."
  (if (or my/neovim-scrolloff--moving
          (not my/neovim-scrolloff-mode)
          (minibufferp)
          (not (eq (window-buffer) (current-buffer))))
      (apply original args)
    (let ((my/neovim-scrolloff--moving t)
          (inhibit-redisplay t)
          (window (selected-window))
          (buffer (current-buffer))
          (origin (my/neovim-scrolloff--visual-line-start
                   (selected-window)))
          (start (window-start)))
      (prog1 (apply original args)
        (when (and (eq buffer (current-buffer))
                   (eq window (selected-window)))
          (let* ((destination
                  (my/neovim-scrolloff--visual-line-start window))
                 (distance
                  (abs (my/neovim-scrolloff--visual-distance
                        origin destination window)))
                 (actual-direction
                  (if (< destination origin) 'up 'down))
                 (margin (my/neovim-scrolloff--effective-margin window))
                 (target
                  (cond
                   ((zerop distance) start)
                   ((eq actual-direction 'down)
                    (my/neovim-scrolloff--visual-down-target
                     window start destination margin distance))
                   (t
                    (my/neovim-scrolloff--visual-up-target
                     window start destination margin distance)))))
            (when (/= target start)
              ;; Force the computed continuation row.  A non-nil NOFORCE
              ;; argument lets redisplay discard it and jump to a logical line.
              (set-window-start window target nil))
            (set-window-point window (point))))))))

(defun my/neovim-scrolloff--visual-down-a (original &rest args)
  "Run downward visual motion ORIGINAL with visual-row scrolloff."
  (my/neovim-scrolloff--visual-a original args))

(defun my/neovim-scrolloff--visual-up-a (original &rest args)
  "Run upward visual motion ORIGINAL with visual-row scrolloff."
  (my/neovim-scrolloff--visual-a original args))

(defun my/neovim-scrolloff--next-line-a (original &rest args)
  "Run `next-line' according to the current visual-line setting."
  (if line-move-visual
      (my/neovim-scrolloff--visual-a original args)
    (apply #'my/neovim-scrolloff--down-a original args)))

(defun my/neovim-scrolloff--previous-line-a (original &rest args)
  "Run `previous-line' according to the current visual-line setting."
  (if line-move-visual
      (my/neovim-scrolloff--visual-a original args)
    (apply #'my/neovim-scrolloff--up-a original args)))

(defun my/neovim-scrolloff--pixel-window-start (window start destination)
  "Return a start that fully exposes DESTINATION in WINDOW.
Measure through the destination row, including its entire height.  Frame
character counts cannot distinguish a full bottom row from a clipped one,
and do not account for text scaling or variable-height lines."
  (let* ((height (window-body-height window t))
         (line (my/neovim-scrolloff--visual-line-start window))
         (target (min start line)))
    (save-excursion
      (while (and (< target line)
                  (> (cdr (window-text-pixel-size
                           window target (min (point-max) (1+ destination))
                           nil (1+ height)))
                     height))
        (goto-char target)
        (vertical-motion 1 window)
        (setq target (if (> (point) target) (min (point) line) line))))
    target))

(defun my/neovim-scrolloff--zero-margin-a (original &rest args)
  "Run ORIGINAL and expose its destination before permitting redisplay.
Use the actual destination, including wrapped lines and blocked motions,
rather than assuming the requested count equals the screen displacement."
  (if (or my/neovim-scrolloff--moving
          (not my/neovim-scrolloff-mode)
          (minibufferp)
          (not (eq (window-buffer) (current-buffer))))
      (apply original args)
    (let ((my/neovim-scrolloff--moving t)
          (inhibit-redisplay t)
          (window (selected-window))
          (buffer (current-buffer))
          (origin (point))
          (start (window-start)))
      (prog1 (apply original args)
        (when (and (eq buffer (current-buffer))
                   (eq window (selected-window))
                   (/= origin (point)))
          (let ((target (my/neovim-scrolloff--pixel-window-start
                         window start (point))))
            (when (/= target start)
              (set-window-vscroll window 0 t))
            (set-window-start window target t)
            (set-window-point window (point))))))))

;;;###autoload
(define-minor-mode my/neovim-scrolloff-mode
  "Maintain a Neovim-like scrolloff during keyboard cursor movement."
  :global t
  :group 'my/neovim-scrolloff
  (dolist (command my/neovim-scrolloff--commands)
    ;; Removing first also upgrades an already-running session from the old
    ;; post-motion implementation when this file is re-evaluated.
    (advice-remove command 'my/neovim-scrolloff--maintain-margin)
    (advice-remove command #'my/neovim-scrolloff--down-a)
    (advice-remove command #'my/neovim-scrolloff--up-a)
    (advice-remove command #'my/neovim-scrolloff--visual-down-a)
    (advice-remove command #'my/neovim-scrolloff--visual-up-a)
    (advice-remove command #'my/neovim-scrolloff--next-line-a)
    (advice-remove command #'my/neovim-scrolloff--previous-line-a)
    (when my/neovim-scrolloff-mode
      (advice-add command :around
                  (cond
                   ((memq command my/neovim-scrolloff--logical-down-commands)
                    #'my/neovim-scrolloff--down-a)
                   ((memq command my/neovim-scrolloff--logical-up-commands)
                    #'my/neovim-scrolloff--up-a)
                   ((memq command my/neovim-scrolloff--visual-down-commands)
                    #'my/neovim-scrolloff--visual-down-a)
                   ((memq command my/neovim-scrolloff--visual-up-commands)
                    #'my/neovim-scrolloff--visual-up-a)
                   ((eq command 'next-line)
                    #'my/neovim-scrolloff--next-line-a)
                   (t #'my/neovim-scrolloff--previous-line-a))))))

(provide 'neovim-scrolloff)
;;; neovim-scrolloff.el ends here
