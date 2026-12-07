;;; house-consult-dir.el --- Centered Consult Dir with House avatars -*- lexical-binding: t; -*-

;;; Commentary:

;; Adds every House folder to `consult-dir' and decorates visible Vertico
;; candidates with the same cached avatars used by House Dired.

;;; Code:

(require 'bookmark)
(require 'cl-lib)
(require 'consult-dir)
(require 'house-dired)
(require 'vertico)
(require 'vertico-buffer)
(require 'vertico-multiform)

(defgroup my/house-consult-dir nil
  "House integration for Consult Dir."
  :group 'my/house-dired)

(defcustom my/consult-dir-picker-width 0.72
  "Fraction of the parent frame width used by the Consult Dir picker."
  :type 'number
  :group 'my/house-consult-dir)

(defcustom my/consult-dir-picker-height 0.68
  "Fraction of the parent frame height used by the Consult Dir picker."
  :type 'number
  :group 'my/house-consult-dir)

(defvar my/consult-dir--active nil)
(defvar my/consult-dir--house-items-cache nil)

(defvar my/consult-dir-map
  (let ((map (make-sparse-keymap)))
    (define-key map (kbd "C-c t i") #'my/house-toggle-avatars)
    map)
  "Keys active only during the full-frame Consult Dir picker.")

(defun my/consult-dir--reserved-house-directory-p (path)
  "Return non-nil when PATH is hidden or reserved within House."
  (let ((relative (file-relative-name path my/house-dired-root)))
    (cl-some (lambda (part)
               (or (string-prefix-p "." part)
                   (string-equal part "_templates")))
             (split-string relative "/" t))))

(defun my/consult-dir--house-directories ()
  "Return the House root and every eligible descendant directory."
  (let* ((root (my/house-dired--normalized-directory my/house-dired-root))
         (queue (list root))
         (seen (make-hash-table :test #'equal))
         result)
    (while queue
      (let* ((directory (pop queue))
             (true-directory (ignore-errors (file-truename directory))))
        (unless (and true-directory (gethash true-directory seen))
          (when true-directory (puthash true-directory t seen))
          (push directory result)
          (dolist (child (ignore-errors
                           (directory-files directory t
                                            directory-files-no-dot-files-regexp
                                            t)))
            (when (and (file-directory-p child)
                       (not (my/consult-dir--reserved-house-directory-p child)))
              (push (my/house-dired--normalized-directory child) queue))))))
    (sort result #'string-lessp)))

(defun my/consult-dir--house-items ()
  "Return Consult display/actual-path pairs for all House directories."
  (or my/consult-dir--house-items-cache
      (setq my/consult-dir--house-items-cache
            (mapcar
             (lambda (directory)
               (let ((relative (file-relative-name directory
                                                   my/house-dired-root)))
                 (cons (if (string-equal relative "./")
                           "House/"
                         (concat "House/" relative))
                       directory)))
             (my/consult-dir--house-directories)))))

(defvar my/consult-dir-house-source
  `(:name "House"
    :narrow ?h
    :category file
    :face consult-file
    :history file-name-history
    :items ,#'my/consult-dir--house-items)
  "Consult Dir source containing every eligible House folder.")

(defun my/consult-dir--candidate-path (candidate)
  "Return the directory represented by Vertico CANDIDATE, if known."
  (when-let* ((datum (get-text-property 0 'multi-category candidate)))
    (pcase (car datum)
      ('file (and (stringp (cdr datum)) (cdr datum)))
      ('bookmark (ignore-errors (bookmark-get-filename (cdr datum)))))))

(defun my/consult-dir--candidate-prefix (candidate)
  "Return an avatar or regular folder icon for CANDIDATE."
  (when-let* ((path (my/consult-dir--candidate-path candidate)))
    (let ((name (file-name-nondirectory (directory-file-name path))))
      (if (and my/house-show-avatars
               (not (file-remote-p path))
               (my/house-dired--inside-root-p path))
          (if-let* ((image (my/house-dired--image-string
                            (my/house-dired-icon-for-folder path))))
              (concat image dirvish-icon-delimiter)
            (my/house-dired--nerd-icon name t))
        (my/house-dired--nerd-icon name t)))))

(defun my/consult-dir--picker-window ()
  "Return the window displaying Consult Dir candidates."
  (or (and (boundp 'vertico--candidates-ov)
           (overlayp vertico--candidates-ov)
           (overlay-get vertico--candidates-ov 'window))
      (selected-window)))

(defun my/consult-dir--visible-count ()
  "Return avatar rows needed to fill the picker through its bottom edge.
Count a final partial row so the window clips it naturally, as Dired does,
rather than omitting that candidate and leaving apparently empty space.
The returned Vertico count includes one additional slot for Consult's source
group title; otherwise Vertico drops the last candidate beside the prompt and
first selection, then drops the title only after the selection moves down."
  (let* ((window (my/consult-dir--picker-window))
         (height (max 1 (window-pixel-height window)))
         (line-height (max 1 (default-line-height)))
         (row-height (max line-height my/house-dired-thumbnail-size))
         ;; The Vertico buffer has one mode-line; do not discard whole avatar
         ;; rows for UI chrome.
         (usable-height (max row-height (- height line-height))))
    (1+ (max 1 (ceiling usable-height row-height)))))

(cl-defmethod vertico--format-candidate :around
  (candidate prefix suffix index start
   &context (my/consult-dir--active (eql t)))
  "Prefix visible Consult Dir candidates with folder artwork."
  (cl-call-next-method candidate
                       (concat (or (my/consult-dir--candidate-prefix candidate)
                                   "")
                               prefix)
                       suffix index start))

(cl-defmethod vertico--arrange-candidates :around
  (&context (my/consult-dir--active (eql t)))
  "Render enough full-width Consult Dir rows to include a clipped last row."
  (if my/house-show-avatars
      (let ((vertico-count (my/consult-dir--visible-count)))
        (cl-call-next-method))
    (cl-call-next-method)))

(defun my/consult-dir--picker-frames ()
  "Return live child frames belonging to the Consult Dir picker."
  (cl-remove-if-not
   (lambda (frame) (frame-parameter frame 'my/consult-dir-picker))
   (frame-list)))

(defun my/consult-dir--delete-picker-frames ()
  "Delete any child frames created for the Consult Dir picker."
  (dolist (frame (my/consult-dir--picker-frames))
    (when (frame-live-p frame)
      (delete-frame frame t))))

(defun my/consult-dir--display-centered (buffer alist)
  "Display BUFFER in a centered child frame according to ALIST.
Fall back to a centered-height window when child frames are unavailable."
  (if (display-graphic-p)
      (let* ((parent (selected-frame))
             (parent-width (frame-inner-width parent))
             (parent-height (frame-inner-height parent))
             (width (max 480 (round (* parent-width
                                       my/consult-dir-picker-width))))
             (height (max 320 (round (* parent-height
                                       my/consult-dir-picker-height))))
             (left (max 0 (/ (- parent-width width) 2)))
             (top (max 0 (/ (- parent-height height) 2))))
        (display-buffer-in-child-frame
         buffer
         `((child-frame-parameters
            . ((parent-frame . ,parent)
               (my/consult-dir-picker . t)
               (name . " *consult-dir-picker*")
               (minibuffer . nil)
               (undecorated . t)
               (no-accept-focus . t)
               (no-other-frame . t)
               (unsplittable . t)
               (desktop-dont-save . t)
               (left . ,left)
               (top . ,top)
               (width . (text-pixels . ,width))
               (height . (text-pixels . ,height))))
           ,@alist)))
    (display-buffer-below-selected
     buffer
     `((window-height . ,my/consult-dir-picker-height) ,@alist))))

(defun my/consult-dir--pick-centered-a (original &rest arguments)
  "Run Consult Dir picker ORIGINAL in a centered floating child frame."
  (let ((my/consult-dir--active t)
        (my/consult-dir--house-items-cache nil)
        (vertico-buffer-display-action '(my/consult-dir--display-centered)))
    (unwind-protect
        (apply original arguments)
      (my/consult-dir--delete-picker-frames))))

(defun my/consult-dir--enable-multiform (command)
  "Configure Vertico buffer display and toggle keys for COMMAND."
  (let ((settings (list 'buffer (cons :keymap my/consult-dir-map))))
    (setf (alist-get command vertico-multiform-commands) settings)))

(add-to-list 'consult-dir-sources 'my/consult-dir-house-source)
(my/consult-dir--enable-multiform 'consult-dir)
(my/consult-dir--enable-multiform 'consult-dir-jump-file)
(vertico-multiform-mode 1)

(when (and (fboundp 'my/consult-dir--pick-full-frame-a)
           (advice-member-p 'my/consult-dir--pick-full-frame-a
                            #'consult-dir--pick))
  (advice-remove 'consult-dir--pick 'my/consult-dir--pick-full-frame-a))
(unless (advice-member-p #'my/consult-dir--pick-centered-a
                         #'consult-dir--pick)
  (advice-add 'consult-dir--pick :around #'my/consult-dir--pick-centered-a))
(when (and (fboundp 'my/consult-dir--hide-initial-input-row-a)
           (advice-member-p 'my/consult-dir--hide-initial-input-row-a
                            #'vertico-buffer--redisplay))
  (advice-remove 'vertico-buffer--redisplay
                 'my/consult-dir--hide-initial-input-row-a))

(provide 'house-consult-dir)
;;; house-consult-dir.el ends here
