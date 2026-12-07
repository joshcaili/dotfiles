;;; evil-vertico-navigation.el --- Evil candidate motions for Vertico -*- lexical-binding: t; -*-

;;; Commentary:

;; Provide Vim-style vertical navigation in Evil normal state for every
;; Vertico picker.  These commands move Vertico's selection without moving
;; point in the minibuffer input.  Keep horizontal motions out of the prompt
;; in all minibuffers, including plain text prompts nested inside a picker.

;;; Code:

(require 'cl-lib)
(require 'evil)
(require 'vertico)

(defvar evil-vertico-navigation-page-size-function nil
  "Optional function returning the current picker's visible candidate count.")

(defvar-local evil-vertico-navigation--line-number-width 1
  "Stable line-number gutter width for the current Vertico session.")

(defun evil-vertico-navigation--reset-line-number-width ()
  "Reset the relative-number gutter for a new minibuffer session."
  (setq-local evil-vertico-navigation--line-number-width 1))

(add-hook 'minibuffer-setup-hook
          #'evil-vertico-navigation--reset-line-number-width)

(defun evil-vertico-navigation--keep-point-in-input ()
  "Keep point in the editable part of the current minibuffer."
  (when (minibufferp)
    (let ((input-start (minibuffer-prompt-end)))
      (when (< (point) input-start)
        (goto-char input-start)))))

(defun evil-vertico-navigation--confine-point-to-input ()
  "Keep Evil motions out of this minibuffer's prompt text."
  (add-hook 'post-command-hook
            #'evil-vertico-navigation--keep-point-in-input nil t)
  (evil-vertico-navigation--keep-point-in-input))

(add-hook 'minibuffer-setup-hook
          #'evil-vertico-navigation--confine-point-to-input)

(defun evil-vertico-navigation--line-number (index)
  "Return the Evil-style number gutter for candidate INDEX.
The selected row displays its one-based absolute candidate number.  Every
other row displays its distance from the selected candidate."
  (let* ((selected-p (= index vertico--index))
         (number (if selected-p
                     (1+ index)
                   (abs (- index vertico--index))))
         (width
          (setq evil-vertico-navigation--line-number-width
                (max evil-vertico-navigation--line-number-width
                     (length
                      (number-to-string
                       (max 1 (length vertico--candidates)))))))
         (text (format (format "%%%dd " width) number)))
    (propertize text 'face (if selected-p
                               'line-number-current-line
                             'line-number))))

(cl-defmethod vertico--format-candidate :around
  (candidate prefix suffix index start)
  "Add an Evil-style relative-number gutter to every Vertico CANDIDATE."
  (cl-call-next-method
   candidate
   (concat (evil-vertico-navigation--line-number index) prefix)
   suffix index start))

(defun evil-vertico-navigation--page-size ()
  "Return the number of candidates in the current visible page."
  (max 1
       (if evil-vertico-navigation-page-size-function
           (funcall evil-vertico-navigation-page-size-function)
         vertico-count)))

(defun evil-vertico-navigation--goto (index)
  "Select candidate INDEX without moving minibuffer point."
  (vertico--goto index))

(evil-define-command evil-vertico-navigation-next (count)
  "Select the candidate COUNT rows below the current candidate."
  :repeat nil
  (interactive "<c>")
  (evil-vertico-navigation--goto
   (+ vertico--index (or count 1))))

(evil-define-command evil-vertico-navigation-previous (count)
  "Select the candidate COUNT rows above the current candidate."
  :repeat nil
  (interactive "<c>")
  (evil-vertico-navigation--goto
   (- vertico--index (or count 1))))

(evil-define-command evil-vertico-navigation-first (count)
  "Select the first candidate, or candidate COUNT when supplied."
  :repeat nil
  (interactive "<c>")
  (evil-vertico-navigation--goto (if count (1- count) 0)))

(evil-define-command evil-vertico-navigation-last (count)
  "Select the last candidate, or candidate COUNT when supplied."
  :repeat nil
  (interactive "<c>")
  (evil-vertico-navigation--goto
   (if count (1- count) (1- vertico--total))))

(evil-define-command evil-vertico-navigation-half-page-forward (count)
  "Select a candidate COUNT half-pages forward."
  :repeat nil
  (interactive "<c>")
  (evil-vertico-navigation--goto
   (+ vertico--index
      (* (or count 1)
         (max 1 (/ (evil-vertico-navigation--page-size) 2))))))

(evil-define-command evil-vertico-navigation-half-page-backward (count)
  "Select a candidate COUNT half-pages backward."
  :repeat nil
  (interactive "<c>")
  (evil-vertico-navigation--goto
   (- vertico--index
      (* (or count 1)
         (max 1 (/ (evil-vertico-navigation--page-size) 2))))))

(evil-define-command evil-vertico-navigation-page-forward (count)
  "Select a candidate COUNT full pages forward."
  :repeat nil
  (interactive "<c>")
  (evil-vertico-navigation--goto
   (+ vertico--index
      (* (or count 1) (evil-vertico-navigation--page-size)))))

(evil-define-command evil-vertico-navigation-page-backward (count)
  "Select a candidate COUNT full pages backward."
  :repeat nil
  (interactive "<c>")
  (evil-vertico-navigation--goto
   (- vertico--index
      (* (or count 1) (evil-vertico-navigation--page-size)))))

(defun evil-vertico-navigation--visible-length ()
  "Return the number of candidates in the current visible slice."
  (max 0 (min (evil-vertico-navigation--page-size)
              (- vertico--total vertico--scroll))))

(evil-define-command evil-vertico-navigation-window-top (count)
  "Select candidate COUNT from the top of the visible slice."
  :repeat nil
  (interactive "<c>")
  (evil-vertico-navigation--goto
   (+ vertico--scroll (1- (or count 1)))))

(evil-define-command evil-vertico-navigation-window-middle ()
  "Select the middle candidate in the visible slice."
  :repeat nil
  (interactive)
  (evil-vertico-navigation--goto
   (+ vertico--scroll
      (/ (max 0 (1- (evil-vertico-navigation--visible-length))) 2))))

(evil-define-command evil-vertico-navigation-window-bottom (count)
  "Select candidate COUNT from the bottom of the visible slice."
  :repeat nil
  (interactive "<c>")
  (evil-vertico-navigation--goto
   (+ vertico--scroll
      (- (evil-vertico-navigation--visible-length)
         (or count 1)))))

;; A mode-local Evil auxiliary map does not automatically inherit the global
;; motion-state map.  Use it as the parent so ordinary horizontal motions and
;; every other native Evil motion remain available alongside the candidate
;; motions overridden below.
(set-keymap-parent
 (evil-get-auxiliary-keymap vertico-map 'normal t t)
 evil-motion-state-map)

(evil-define-key* 'normal vertico-map
  (kbd "j") #'evil-vertico-navigation-next
  (kbd "<down>") #'evil-vertico-navigation-next
  (kbd "g j") #'evil-vertico-navigation-next
  (kbd "g <down>") #'evil-vertico-navigation-next
  (kbd "k") #'evil-vertico-navigation-previous
  (kbd "<up>") #'evil-vertico-navigation-previous
  (kbd "g k") #'evil-vertico-navigation-previous
  (kbd "g <up>") #'evil-vertico-navigation-previous
  (kbd "g g") #'evil-vertico-navigation-first
  (kbd "G") #'evil-vertico-navigation-last
  (kbd "C-d") #'evil-vertico-navigation-half-page-forward
  (kbd "C-u") #'evil-vertico-navigation-half-page-backward
  (kbd "C-f") #'evil-vertico-navigation-page-forward
  (kbd "C-b") #'evil-vertico-navigation-page-backward
  (kbd "<next>") #'evil-vertico-navigation-page-forward
  (kbd "<prior>") #'evil-vertico-navigation-page-backward
  (kbd "H") #'evil-vertico-navigation-window-top
  (kbd "M") #'evil-vertico-navigation-window-middle
  (kbd "L") #'evil-vertico-navigation-window-bottom)

(provide 'evil-vertico-navigation)
;;; evil-vertico-navigation.el ends here
