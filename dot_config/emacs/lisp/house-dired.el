;;; house-dired.el --- Dired view for the House hierarchy -*- lexical-binding: t; -*-

;; This file is not part of GNU Emacs.

;;; Commentary:

;; `my/house-dired' opens the House folder and replaces Dirvish's normal
;; icon column with the corresponding image from the parallel icons tree.
;; The images are display overlays, so Wdired only edits real filenames.

;;; Code:

(require 'cl-lib)
(require 'dired)
(require 'dirvish)
(require 'dirvish-icons)
(require 'nerd-icons)

(declare-function evil-make-overriding-map "evil-core"
                  (keymap &optional state copy))

(defgroup my/house-dired nil
  "Browse the House hierarchy with its folder artwork."
  :group 'dired)

(defcustom my/house-dired-root
  "/Users/jesh/PermaDownload/SharedVault/House/"
  "Root directory opened by `my/house-dired'."
  :type 'directory)

(defcustom my/house-dired-icons-root
  "/Users/jesh/PermaDownload/SharedVault/icons/"
  "Directory containing artwork parallel to `my/house-dired-root'."
  :type 'directory)

(defcustom my/house-dired-placeholder
  "/Users/jesh/PermaDownload/SharedVault/icons/_templates/placeholder.png"
  "Image displayed for a House folder without its own artwork."
  :type 'file)

(defcustom my/house-dired-thumbnail-size 32
  "Height in pixels of House folder thumbnails."
  :type 'integer
  :set (lambda (symbol value)
         (set-default symbol (max 16 (min 2000 value)))))

(defcustom my/house-dired-thumbnail-step 8
  "Base number of pixels added or removed by House thumbnail zoom commands."
  :type 'integer)

(defcustom my/house-dired-thumbnail-minimum 16
  "Smallest permitted House thumbnail height in pixels."
  :type 'integer)

(defcustom my/house-dired-thumbnail-maximum 2000
  "Largest permitted House thumbnail height in pixels."
  :type 'integer)

(defcustom my/house-dired-thumbnail-default 32
  "Thumbnail height restored by `my/house-dired-thumbnail-reset'."
  :type 'integer)

(defcustom my/house-dired-viewport-overscan 0
  "Lines rendered above and below each visible House Dired window."
  :type 'integer)

(defcustom my/house-dired-scroll-idle-delay 0.15
  "Seconds used to debounce plain Dired and Wdired viewport rendering."
  :type 'number)

(defcustom my/house-dired-navigation-repeat-timeout 0.01
  "Maximum seconds to fetch a pending House Dired j/k repeat event.

This is only used after `input-pending-p' reports queued input; House Dired
does not wait here for future key presses."
  :type 'number)

(defcustom my/house-dired-cache-validation-interval 2.0
  "Seconds cached filesystem metadata may be reused without another stat."
  :type 'number)

(defcustom my/house-dired-icon-extensions
  '("png" "jpg" "jpeg" "webp" "gif" "svg" "avif" "bmp")
  "Image extensions checked for a House folder, in priority order."
  :type '(repeat string))

(defcustom my/house-show-avatars t
  "Whether House Dired and Consult Dir show House folder avatars."
  :type 'boolean)

(defvar-local my/house-dired--dirvish-configured nil)
(defvar-local my/house-dired--configured-size nil)
(defvar-local my/house-dired--configured-avatar-state nil)
(defvar-local my/house-dired--viewport-timer nil)
(defvar-local my/house-dired-mode nil)

(defvar my/house-dired--directory-index-cache (make-hash-table :test #'equal))
(defvar my/house-dired--image-cache (make-hash-table :test #'equal))
(defvar my/house-dired--save-size-timer nil)

(defvar my/house-dired-mode-map
  (let ((map (make-sparse-keymap)))
    ;; Meta bindings (clean separation from Emacs text-scale C-=/C--)
    (define-key map (kbd "M-+") #'my/house-dired-thumbnail-increase)
    (define-key map (kbd "M-=") #'my/house-dired-thumbnail-increase)
    (define-key map (kbd "M--") #'my/house-dired-thumbnail-decrease)
    (define-key map (kbd "M-0") #'my/house-dired-thumbnail-reset)

    ;; C-c t prefix bindings
    (define-key map (kbd "C-c t +") #'my/house-dired-thumbnail-increase)
    (define-key map (kbd "C-c t =") #'my/house-dired-thumbnail-increase)
    (define-key map (kbd "C-c t -") #'my/house-dired-thumbnail-decrease)
    (define-key map (kbd "C-c t 0") #'my/house-dired-thumbnail-reset)

    ;; Prefix fallbacks
    (define-key map (kbd "C-c +") #'my/house-dired-thumbnail-increase)
    (define-key map (kbd "C-c =") #'my/house-dired-thumbnail-increase)
    (define-key map (kbd "C-c -") #'my/house-dired-thumbnail-decrease)
    (define-key map (kbd "C-c 0") #'my/house-dired-thumbnail-reset)

    ;; Evil normal-state keys (z+, z-, z0 and bracket navigation)
    (define-key map (kbd "z +") #'my/house-dired-thumbnail-increase)
    (define-key map (kbd "z =") #'my/house-dired-thumbnail-increase)
    (define-key map (kbd "z -") #'my/house-dired-thumbnail-decrease)
    (define-key map (kbd "z 0") #'my/house-dired-thumbnail-reset)
    (define-key map (kbd "z i") #'my/house-toggle-avatars)
    (define-key map (kbd "C-c t i") #'my/house-toggle-avatars)
    (define-key map (kbd "] t") #'my/house-dired-thumbnail-increase)
    (define-key map (kbd "[ t") #'my/house-dired-thumbnail-decrease)
    (define-key map (kbd "] 0") #'my/house-dired-thumbnail-reset)
    (define-key map (kbd "[ 0") #'my/house-dired-thumbnail-reset)

    ;; Keep movement logical and drain queued repeats over tall images.
    (define-key map (kbd "j") #'my/house-dired-next-line)
    (define-key map (kbd "k") #'my/house-dired-previous-line)
    map))

(defvar my/house-dired-thumbnail-repeat-map
  (let ((map (make-sparse-keymap)))
    ;; Single keystrokes for repeated adjustments (like text-scale-adjust)
    (define-key map (kbd "+") #'my/house-dired-thumbnail-increase)
    (define-key map (kbd "=") #'my/house-dired-thumbnail-increase)
    (define-key map (kbd "-") #'my/house-dired-thumbnail-decrease)
    (define-key map (kbd "0") #'my/house-dired-thumbnail-reset)
    ;; Repeat while holding Alt/Meta
    (define-key map (kbd "M-+") #'my/house-dired-thumbnail-increase)
    (define-key map (kbd "M-=") #'my/house-dired-thumbnail-increase)
    (define-key map (kbd "M--") #'my/house-dired-thumbnail-decrease)
    (define-key map (kbd "M-0") #'my/house-dired-thumbnail-reset)
    ;; Repeat with prefix
    (define-key map (kbd "C-c t +") #'my/house-dired-thumbnail-increase)
    (define-key map (kbd "C-c t =") #'my/house-dired-thumbnail-increase)
    (define-key map (kbd "C-c t -") #'my/house-dired-thumbnail-decrease)
    (define-key map (kbd "C-c t 0") #'my/house-dired-thumbnail-reset)
    ;; Repeat with Evil normal keys
    (define-key map (kbd "z +") #'my/house-dired-thumbnail-increase)
    (define-key map (kbd "z =") #'my/house-dired-thumbnail-increase)
    (define-key map (kbd "z -") #'my/house-dired-thumbnail-decrease)
    (define-key map (kbd "z 0") #'my/house-dired-thumbnail-reset)
    (define-key map (kbd "] t") #'my/house-dired-thumbnail-increase)
    (define-key map (kbd "[ t") #'my/house-dired-thumbnail-decrease)
    (define-key map (kbd "] 0") #'my/house-dired-thumbnail-reset)
    (define-key map (kbd "[ 0") #'my/house-dired-thumbnail-reset)
    map)
  "Keymap used while repeatedly resizing House thumbnails.")

(put 'my/house-dired-thumbnail-increase 'repeat-map 'my/house-dired-thumbnail-repeat-map)
(put 'my/house-dired-thumbnail-decrease 'repeat-map 'my/house-dired-thumbnail-repeat-map)
(put 'my/house-dired-thumbnail-reset 'repeat-map 'my/house-dired-thumbnail-repeat-map)

(with-eval-after-load 'evil
  (evil-make-overriding-map my/house-dired-mode-map 'normal)
  (evil-make-overriding-map my/house-dired-mode-map 'motion))

(defun my/house-dired--plain-key-event-p (event key)
  "Return non-nil when EVENT is the unmodified character KEY."
  (and (eq (event-basic-type event) key)
       (null (event-modifiers event))))

(defun my/house-dired--move-line (count repeat-key)
  "Move COUNT logical Dired lines and consume queued REPEAT-KEY events."
  (let ((origin-buffer (current-buffer))
        (origin-window (selected-window)))
    (dired-next-line count)
    ;; At large avatar sizes, redisplay can take longer than the OS key-repeat
    ;; interval.  Consume repeated j/k events that have already accumulated so
    ;; they cannot leak into later, deliberately separate key presses.
    (when (and (= (abs count) 1)
               (> my/house-dired-navigation-repeat-timeout 0)
               (my/house-dired--plain-key-event-p
                last-command-event repeat-key)
               (not defining-kbd-macro)
               (not executing-kbd-macro))
      (catch 'done
        (while (input-pending-p)
          (let ((event (read-event nil nil
                                   my/house-dired-navigation-repeat-timeout)))
            (cond
             ((null event)
              (throw 'done nil))
             ((or (not (eq (current-buffer) origin-buffer))
                  (not (eq (selected-window) origin-window)))
              (push (cons 'no-record event) unread-command-events)
              (throw 'done nil))
             ((my/house-dired--plain-key-event-p event repeat-key)
              (dired-next-line count))
             (t
              ;; `read-event' already put EVENT in the recording stream.  Let
              ;; the command loop process it without recording it a second time.
              (push (cons 'no-record event) unread-command-events)
              (throw 'done nil)))))))))

(defun my/house-dired-next-line (count)
  "Move down COUNT logical Dired lines without leaking key repeats."
  (interactive "p")
  (my/house-dired--move-line count ?j))

(defun my/house-dired-previous-line (count)
  "Move up COUNT logical Dired lines without leaking key repeats."
  (interactive "p")
  (my/house-dired--move-line (- count) ?k))

(defun my/house-dired--normalized-directory (directory)
  "Return the expanded, directory-form name of DIRECTORY."
  (file-name-as-directory (expand-file-name directory)))

(defun my/house-dired--inside-root-p (&optional directory)
  "Return non-nil when DIRECTORY is the House root or one of its children."
  (let ((directory (my/house-dired--normalized-directory
                    (or directory default-directory)))
        (root (my/house-dired--normalized-directory my/house-dired-root)))
    (or (equal directory root)
        (file-in-directory-p directory root))))

(defun my/house-dired--relative-folder (folder)
  "Return FOLDER relative to the House root, without a trailing slash."
  (directory-file-name
   (file-relative-name (my/house-dired--normalized-directory folder)
                       (my/house-dired--normalized-directory
                        my/house-dired-root))))

(defun my/house-dired--file-mtime (path)
  "Return PATH's modification time, or nil when PATH is unavailable."
  (when-let* ((attributes (ignore-errors (file-attributes path 'string))))
    (file-attribute-modification-time attributes)))

(defun my/house-dired--extension-rank (extension)
  "Return EXTENSION's priority, or nil when it is unsupported."
  (cl-position (downcase extension) my/house-dired-icon-extensions
               :test #'string-equal))

(defun my/house-dired--build-directory-index (directory)
  "Build an icon stem index for DIRECTORY with one filesystem scan."
  (let ((table (make-hash-table :test #'equal)))
    (when (file-directory-p directory)
      (dolist (path (directory-files directory t
                                     directory-files-no-dot-files-regexp t))
        (when (file-regular-p path)
          (let* ((name (file-name-nondirectory path))
                 (extension (file-name-extension name))
                 (rank (and extension
                            (my/house-dired--extension-rank extension))))
            (when rank
              (let* ((stem (downcase (file-name-sans-extension name)))
                     (current (gethash stem table)))
                (when (or (null current) (< rank (car current)))
                  (puthash stem (cons rank path) table))))))))
    table))

(defun my/house-dired--directory-index (directory)
  "Return a current cached icon index for DIRECTORY."
  (let* ((directory (my/house-dired--normalized-directory directory))
         (now (float-time))
         (cached (gethash directory my/house-dired--directory-index-cache))
         (checked (plist-get cached :checked)))
    (if (and cached checked
             (< (- now checked) my/house-dired-cache-validation-interval))
        (plist-get cached :index)
      (let ((mtime (my/house-dired--file-mtime directory)))
        (if (and cached (equal mtime (plist-get cached :mtime)))
            (progn
              (setf (plist-get cached :checked) now)
              (puthash directory cached my/house-dired--directory-index-cache)
              (plist-get cached :index))
          (let ((index (my/house-dired--build-directory-index directory)))
            (puthash directory
                     (list :checked now :mtime mtime :index index)
                     my/house-dired--directory-index-cache)
            index))))))

(defun my/house-dired-icon-for-folder (folder)
  "Return the preferred icon image for House FOLDER.

The relative folder path is mirrored below `my/house-dired-icons-root'.
Extensions are resolved according to `my/house-dired-icon-extensions'."
  (when (and (file-directory-p folder)
             (my/house-dired--inside-root-p folder))
    (let* ((relative (my/house-dired--relative-folder folder))
           (base (expand-file-name relative my/house-dired-icons-root))
           (directory (file-name-directory base))
           (stem (downcase (file-name-nondirectory base)))
           (indexed (gethash stem (my/house-dired--directory-index directory))))
      (or (cdr indexed)
          (and (file-regular-p my/house-dired-placeholder)
               my/house-dired-placeholder)))))

(defun my/house-dired--image-string (path)
  "Return a display string for image PATH, or nil when unavailable."
  (when (and path (display-images-p))
    (let* ((key (list path my/house-dired-thumbnail-size))
           (now (float-time))
           (cached (gethash key my/house-dired--image-cache))
           (checked (plist-get cached :checked)))
      (if (and cached checked
               (< (- now checked) my/house-dired-cache-validation-interval))
          (plist-get cached :rendered)
        (let ((mtime (my/house-dired--file-mtime path)))
          (if (and cached (equal mtime (plist-get cached :mtime)))
              (progn
                (setf (plist-get cached :checked) now)
                (puthash key cached my/house-dired--image-cache)
                (plist-get cached :rendered))
            (let ((rendered
                   (condition-case nil
                       (propertize " " 'display
                                   (create-image
                                    path nil nil
                                    :height my/house-dired-thumbnail-size
                                    :ascent 'center)
                                   'rear-nonsticky t)
                     (error nil))))
              (puthash key (list :checked now :mtime mtime
                                 :rendered rendered)
                       my/house-dired--image-cache)
              rendered)))))))

(defun my/house-dired--nerd-icon (file-name directory-p)
  "Return the normal Nerd Icon string for FILE-NAME.

DIRECTORY-P selects the folder icon backend."
  (let ((icon (if directory-p
                  (nerd-icons-icon-for-dir file-name)
                (nerd-icons-icon-for-file file-name))))
    (concat icon dirvish-icon-delimiter)))

(defun my/house-dired--icon-string (file-name display-name directory-p)
  "Return the icon column for FILE-NAME and DISPLAY-NAME.

When avatars are enabled and DIRECTORY-P is non-nil, use House artwork."
  (if (and directory-p my/house-show-avatars)
      (if-let* ((image (my/house-dired--image-string
                        (my/house-dired-icon-for-folder file-name))))
          (concat image dirvish-icon-delimiter)
        (my/house-dired--nerd-icon display-name t))
    (my/house-dired--nerd-icon display-name nil)))

(dirvish-define-attribute house-icons
  "House artwork for directories and Nerd Icons for regular files."
  :width (if my/house-show-avatars
             (+ (length dirvish-icon-delimiter)
                (max 3 (ceiling my/house-dired-thumbnail-size
                                (max 1 (frame-char-width)))))
           (+ (length dirvish-icon-delimiter) 2))
  (let* ((directory-p (eq (car f-type) 'dir))
         (icon (my/house-dired--icon-string f-name f-str directory-p))
         (overlay (make-overlay (1- f-beg) f-beg)))
    (overlay-put overlay 'after-string icon)
    (overlay-put overlay 'my/house-dired-overlay t)
    `(ov . ,overlay)))

(defun my/house-dired--attributes ()
  "Return the current Dirvish attributes with House icons installed."
  (cons 'house-icons
        (remove 'house-icons (remove 'nerd-icons dirvish-attributes))))

(defun my/house-dired--configure-dirvish ()
  "Install House attributes in the current Dirvish session."
  (when-let* ((session (dirvish-curr)))
    (unless (and my/house-dired--dirvish-configured
                 (equal my/house-dired--configured-size
                        my/house-dired-thumbnail-size)
                 (eq my/house-dired--configured-avatar-state
                     my/house-show-avatars)
                 (cl-find 'house-icons (dv-attributes session)
                          :key #'car))
      ;; Clear fallback overlays installed before Dirvish created its session.
      (remove-overlays (point-min) (point-max) 'my/house-dired-overlay t)
      (setf (dv-attributes session)
            (dirvish--attrs-expand (my/house-dired--attributes)))
      (dirvish-prop :attrs (dv-attributes session))
      (setq-local my/house-dired--dirvish-configured t)
      (setq-local my/house-dired--configured-size
                  my/house-dired-thumbnail-size)
      (setq-local my/house-dired--configured-avatar-state
                  my/house-show-avatars)
      (when (fboundp 'dirvish--redisplay)
        (dirvish--redisplay)))))

(defun my/house-dired--viewport-bounds ()
  "Return the overscanned visible buffer bounds as a cons, or nil."
  (when-let* ((windows (get-buffer-window-list (current-buffer) nil t)))
    (let ((begin (point-max))
          (end (point-min)))
      (dolist (window windows)
        (let ((window-begin (window-start window))
              (window-end (window-end window t)))
          (save-excursion
            (goto-char window-begin)
            (forward-line (- my/house-dired-viewport-overscan))
            (setq begin (min begin (line-beginning-position)))
            (goto-char window-end)
            (forward-line my/house-dired-viewport-overscan)
            (setq end (max end (line-end-position))))))
      (cons begin end))))

(defun my/house-dired--render-plain-dired ()
  "Render visible House icons outside Dirvish's attribute renderer."
  (remove-overlays (point-min) (point-max) 'my/house-dired-overlay t)
  (when-let* ((bounds (my/house-dired--viewport-bounds)))
    (save-excursion
      (goto-char (car bounds))
      (while (< (point) (cdr bounds))
        (when-let* ((file-name (dired-get-filename nil t))
                    (filename-position (dired-move-to-filename))
                    (display-name (file-name-nondirectory
                                   (directory-file-name file-name))))
          (let* ((directory-p (file-directory-p file-name))
                 (icon (my/house-dired--icon-string
                        file-name display-name directory-p))
                 (overlay (make-overlay (1- filename-position)
                                        filename-position)))
            (overlay-put overlay 'after-string icon)
            (overlay-put overlay 'my/house-dired-overlay t)))
        (forward-line 1)))))

(defun my/house-dired--cancel-viewport-timer ()
  "Cancel the current buffer's pending viewport redraw."
  (when (timerp my/house-dired--viewport-timer)
    (cancel-timer my/house-dired--viewport-timer))
  (setq my/house-dired--viewport-timer nil))

(defun my/house-dired--run-viewport-refresh (buffer)
  "Refresh visible overlays in BUFFER after a scroll debounce."
  (when (buffer-live-p buffer)
    (with-current-buffer buffer
      (setq my/house-dired--viewport-timer nil)
      (when my/house-dired-mode
        (my/house-dired--render-plain-dired)))))

(defun my/house-dired--schedule-viewport-refresh (&rest _)
  "Schedule viewport rendering outside native Dirvish display."
  (when (and my/house-dired-mode
             (or (derived-mode-p 'wdired-mode) (not (dirvish-curr))))
    (my/house-dired--cancel-viewport-timer)
    (setq my/house-dired--viewport-timer
          (run-with-idle-timer my/house-dired-scroll-idle-delay nil
                              #'my/house-dired--run-viewport-refresh
                              (current-buffer)))))

(defun my/house-dired--refresh ()
  "Refresh House icons in the current Dired or Wdired buffer."
  (when (and my/house-dired-mode (my/house-dired--inside-root-p))
    (if (and (dirvish-curr) (not (derived-mode-p 'wdired-mode)))
        (my/house-dired--configure-dirvish)
      (my/house-dired--render-plain-dired))))

(defun my/house-dired--live-buffers (&optional except)
  "Return live House Dired buffers other than EXCEPT."
  (cl-loop for buffer in (buffer-list)
           unless (eq buffer except)
           when (buffer-local-value 'my/house-dired-mode buffer)
           collect buffer))

(defun my/house-dired--clear-caches-if-unused ()
  "Clear global caches when no House Dired buffers remain."
  (unless (my/house-dired--live-buffers (current-buffer))
    (clrhash my/house-dired--directory-index-cache)
    (clrhash my/house-dired--image-cache)))

(defun my/house-dired--persist-thumbnail-size (value)
  "Persist thumbnail size VALUE through Emacs Customize."
  (setq my/house-dired--save-size-timer nil)
  (customize-save-variable 'my/house-dired-thumbnail-size value))

(defun my/house-dired--schedule-size-save ()
  "Persist the current thumbnail size after an idle debounce."
  (when (timerp my/house-dired--save-size-timer)
    (cancel-timer my/house-dired--save-size-timer))
  (setq my/house-dired--save-size-timer
        (run-with-idle-timer 1 nil #'my/house-dired--persist-thumbnail-size
                            my/house-dired-thumbnail-size)))

(defun my/house-dired--set-thumbnail-size (size)
  "Set House thumbnail SIZE, redraw all House buffers, and persist it."
  (setq size (max my/house-dired-thumbnail-minimum
                  (min my/house-dired-thumbnail-maximum size)))
  (set-default 'my/house-dired-thumbnail-size size)
  (clrhash my/house-dired--image-cache)
  (dolist (buffer (my/house-dired--live-buffers))
    (with-current-buffer buffer
      (setq my/house-dired--dirvish-configured nil)
      (setq my/house-dired--configured-size nil)
      (my/house-dired--refresh)
      (force-window-update buffer)))
  (my/house-dired--schedule-size-save)
  (set-transient-map my/house-dired-thumbnail-repeat-map t)
  (message "House thumbnails: %dpx (press +, -, 0 to adjust further)" size))

(defun my/house-dired--current-step (&optional decrease)
  "Calculate proportional step based on current thumbnail size."
  (let ((current (if decrease (max 0 (- my/house-dired-thumbnail-size 1))
                   my/house-dired-thumbnail-size)))
    (cond
     ((>= current 1024) 128)
     ((>= current 512) 64)
     ((>= current 256) 32)
     ((>= current 128) 16)
     (t my/house-dired-thumbnail-step))))

(defun my/house-dired-thumbnail-increase ()
  "Increase the rendered House thumbnail size."
  (interactive)
  (my/house-dired--set-thumbnail-size
   (+ my/house-dired-thumbnail-size (my/house-dired--current-step))))

(defun my/house-dired-thumbnail-decrease ()
  "Decrease the rendered House thumbnail size."
  (interactive)
  (my/house-dired--set-thumbnail-size
   (- my/house-dired-thumbnail-size (my/house-dired--current-step t))))

(defun my/house-dired-thumbnail-reset ()
  "Reset rendered House thumbnails to their default size."
  (interactive)
  (my/house-dired--set-thumbnail-size my/house-dired-thumbnail-default))

(defun my/house--refresh-avatar-consumers ()
  "Refresh every House Dired buffer and any active Consult Dir picker."
  (dolist (buffer (my/house-dired--live-buffers))
    (with-current-buffer buffer
      (setq my/house-dired--dirvish-configured nil)
      (setq my/house-dired--configured-avatar-state nil)
      (my/house-dired--refresh)
      (force-window-update buffer)))
  (when-let* ((window (active-minibuffer-window))
              (buffer (window-buffer window)))
    (with-current-buffer buffer
      (when (and (boundp 'my/consult-dir--active)
                 my/consult-dir--active
                 (fboundp 'vertico--exhibit))
        (vertico--exhibit)))))

(defun my/house-toggle-avatars ()
  "Toggle avatars and regular Nerd Icons in all House interfaces."
  (interactive)
  (setq my/house-show-avatars (not my/house-show-avatars))
  (my/house--refresh-avatar-consumers)
  (message "House folder display: %s"
           (if my/house-show-avatars "avatars" "regular icons")))

(defalias 'my/house-dired-toggle-avatars #'my/house-toggle-avatars)

(define-minor-mode my/house-dired-mode
  "Display House folder artwork in Dired, Dirvish, and Wdired."
  :init-value nil
  :lighter " House"
  (if my/house-dired-mode
      (progn
        (unless (my/house-dired--inside-root-p)
          (setq my/house-dired-mode nil)
          (user-error "House Dired mode only works below %s"
                      my/house-dired-root))
        (add-hook 'dired-after-readin-hook #'my/house-dired--refresh nil t)
        (add-hook 'wdired-mode-hook #'my/house-dired--refresh nil t)
        (add-hook 'window-scroll-functions
                  #'my/house-dired--schedule-viewport-refresh nil t)
        (add-hook 'window-buffer-change-functions
                  #'my/house-dired--schedule-viewport-refresh nil t)
        (add-hook 'kill-buffer-hook #'my/house-dired--clear-caches-if-unused
                  nil t)
        (my/house-dired--refresh))
    (remove-hook 'dired-after-readin-hook #'my/house-dired--refresh t)
    (remove-hook 'wdired-mode-hook #'my/house-dired--refresh t)
    (remove-hook 'window-scroll-functions
                 #'my/house-dired--schedule-viewport-refresh t)
    (remove-hook 'window-buffer-change-functions
                 #'my/house-dired--schedule-viewport-refresh t)
    (remove-hook 'kill-buffer-hook #'my/house-dired--clear-caches-if-unused t)
    (my/house-dired--cancel-viewport-timer)
    (remove-overlays (point-min) (point-max) 'my/house-dired-overlay t)
    (when my/house-dired--dirvish-configured
      (when-let* ((session (dirvish-curr)))
        (setf (dv-attributes session) (dirvish--attrs-expand
                                      dirvish-attributes))
        (dirvish-prop :attrs (dv-attributes session))
        (dirvish--redisplay))
      (setq-local my/house-dired--dirvish-configured nil)
      (setq-local my/house-dired--configured-size nil)
      (setq-local my/house-dired--configured-avatar-state nil))
    (my/house-dired--clear-caches-if-unused)))

(defun my/house-dired--maybe-enable ()
  "Enable `my/house-dired-mode' in Dired buffers below the House root."
  (when (my/house-dired--inside-root-p)
    (my/house-dired-mode 1)))

;;;###autoload
(defun my/house-dired ()
  "Open the House root in Dired/Dirvish in the selected window."
  (interactive)
  (unless (file-directory-p my/house-dired-root)
    (user-error "House directory does not exist: %s" my/house-dired-root))
  (let ((dirvish-attributes (my/house-dired--attributes)))
    (dired (my/house-dired--normalized-directory my/house-dired-root)))
  (my/house-dired-mode 1))

(add-hook 'dired-mode-hook #'my/house-dired--maybe-enable)
(add-hook 'dirvish-setup-hook #'my/house-dired--maybe-enable)

(provide 'house-dired)
;;; house-dired.el ends here
