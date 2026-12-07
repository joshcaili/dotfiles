;;; house-avatar-ui.el --- Shared House folder avatar UI -*- lexical-binding: t; -*-

;; This file is not part of GNU Emacs.

;;; Commentary:

;; House folder artwork used by Dirvish/Dired, Minifiles, and DF Orderless
;; pickers.  `my/house-avatar-ui' opens the House root with that artwork in
;; place of ordinary icons.  Images are display overlays, so Wdired only
;; edits real filenames.

;;; Code:

(require 'cl-lib)
(require 'dired)
(require 'dired-basename-navigation)
(require 'dirvish)
(require 'dirvish-icons)
(require 'nerd-icons)
(require 'image)
(require 'image-avif-support)
(require 'image-mode)
(require 'evil nil t)

(declare-function evil-make-overriding-map "evil-core"
                  (keymap &optional state copy))
(declare-function wdired-get-filename "wdired" (&optional no-dir old))
(declare-function wdired-finish-edit "wdired" ())
(declare-function wdired-abort-changes "wdired" ())
(declare-function evil-define-key* "evil-core"
                  (state keymap key def &rest bindings))

(defgroup my/house-avatar-ui nil
  "Shared House folder avatar UI for Dired, Minifiles, and pickers."
  :group 'files)

(defcustom my/house-avatar-ui-root
  "/Users/jesh/Library/Mobile Documents/com~apple~CloudDocs/Download2/SharedVault/House/"
  "Root directory opened by `my/house-avatar-ui'."
  :type 'directory)

(defcustom my/house-avatar-ui-icons-root
  "/Users/jesh/Library/Mobile Documents/com~apple~CloudDocs/Download2/SharedVault/icons/"
  "Directory containing artwork parallel to `my/house-avatar-ui-root'."
  :type 'directory)

(defcustom my/house-avatar-ui-placeholder
  "/Users/jesh/Library/Mobile Documents/com~apple~CloudDocs/Download2/SharedVault/icons/_templates/placeholder.png"
  "Image displayed for a House folder without its own artwork."
  :type 'file)

(defcustom my/house-avatar-ui-thumbnail-size 32
  "Height in pixels of House folder thumbnails."
  :type 'integer
  :set (lambda (symbol value)
         (set-default symbol (max 16 (min 2000 value)))))

(defcustom my/house-avatar-ui-thumbnail-step 8
  "Base number of pixels added or removed by House thumbnail zoom commands."
  :type 'integer)

(defcustom my/house-avatar-ui-thumbnail-minimum 16
  "Smallest permitted House thumbnail height in pixels."
  :type 'integer)

(defcustom my/house-avatar-ui-thumbnail-maximum 2000
  "Largest permitted House thumbnail height in pixels."
  :type 'integer)

(defcustom my/house-avatar-ui-thumbnail-default 32
  "Thumbnail height restored by `my/house-avatar-ui-thumbnail-reset'."
  :type 'integer)

(defcustom my/house-avatar-ui-viewport-overscan 0
  "Lines rendered above and below each visible House Dired window."
  :type 'integer)

(defcustom my/house-avatar-ui-scroll-idle-delay 0.15
  "Seconds used to debounce plain Dired and Wdired viewport rendering."
  :type 'number)

(defcustom my/house-avatar-ui-navigation-repeat-timeout 0.01
  "Maximum seconds to fetch a pending House Dired j/k repeat event.

This is only used after `input-pending-p' reports queued input; House Dired
does not wait here for future key presses."
  :type 'number)

(defcustom my/house-avatar-ui-cache-validation-interval 2.0
  "Seconds cached filesystem metadata may be reused without another stat."
  :type 'number)

(defcustom my/house-avatar-ui-icon-extensions
  '("png" "jpg" "jpeg" "webp" "gif" "svg" "avif" "bmp")
  "Image extensions checked for a House folder, in priority order."
  :type '(repeat string))

(defcustom my/house-show-avatars t
  "Whether House Dired and Consult Dir show House folder avatars."
  :type 'boolean)

(defvar-local my/house-avatar-ui--dirvish-configured nil)
(defvar-local my/house-avatar-ui--configured-size nil)
(defvar-local my/house-avatar-ui--configured-avatar-state nil)
(defvar-local my/house-avatar-ui--viewport-timer nil)
(defvar-local my/house-avatar-ui-mode nil)

(defvar my/house-avatar-ui--directory-index-cache (make-hash-table :test #'equal))
(defvar my/house-avatar-ui--image-cache (make-hash-table :test #'equal))
(defvar my/house-avatar-ui--save-size-timer nil)

(defvar my/house-avatar-ui-mode-map
  (let ((map (make-sparse-keymap)))
    ;; Meta bindings (clean separation from Emacs text-scale C-=/C--)
    (define-key map (kbd "M-+") #'my/house-avatar-ui-thumbnail-increase)
    (define-key map (kbd "M-=") #'my/house-avatar-ui-thumbnail-increase)
    (define-key map (kbd "M--") #'my/house-avatar-ui-thumbnail-decrease)
    (define-key map (kbd "M-0") #'my/house-avatar-ui-thumbnail-reset)

    ;; C-c t prefix bindings
    (define-key map (kbd "C-c t +") #'my/house-avatar-ui-thumbnail-increase)
    (define-key map (kbd "C-c t =") #'my/house-avatar-ui-thumbnail-increase)
    (define-key map (kbd "C-c t -") #'my/house-avatar-ui-thumbnail-decrease)
    (define-key map (kbd "C-c t 0") #'my/house-avatar-ui-thumbnail-reset)

    ;; Prefix fallbacks
    (define-key map (kbd "C-c +") #'my/house-avatar-ui-thumbnail-increase)
    (define-key map (kbd "C-c =") #'my/house-avatar-ui-thumbnail-increase)
    (define-key map (kbd "C-c -") #'my/house-avatar-ui-thumbnail-decrease)
    (define-key map (kbd "C-c 0") #'my/house-avatar-ui-thumbnail-reset)

    ;; C-c bindings remain available in every state without claiming plain
    ;; character prefixes such as z in Wdired insert state.
    (define-key map (kbd "C-c t i") #'my/house-toggle-avatars)
    (define-key map (kbd "] t") #'my/house-avatar-ui-thumbnail-increase)
    (define-key map (kbd "[ t") #'my/house-avatar-ui-thumbnail-decrease)
    (define-key map (kbd "] 0") #'my/house-avatar-ui-thumbnail-reset)
    (define-key map (kbd "[ 0") #'my/house-avatar-ui-thumbnail-reset)

    map))

(defvar my/house-avatar-ui-thumbnail-repeat-map
  (let ((map (make-sparse-keymap)))
    ;; Single keystrokes for repeated adjustments (like text-scale-adjust)
    (define-key map (kbd "+") #'my/house-avatar-ui-thumbnail-increase)
    (define-key map (kbd "=") #'my/house-avatar-ui-thumbnail-increase)
    (define-key map (kbd "-") #'my/house-avatar-ui-thumbnail-decrease)
    (define-key map (kbd "0") #'my/house-avatar-ui-thumbnail-reset)
    ;; Repeat while holding Alt/Meta
    (define-key map (kbd "M-+") #'my/house-avatar-ui-thumbnail-increase)
    (define-key map (kbd "M-=") #'my/house-avatar-ui-thumbnail-increase)
    (define-key map (kbd "M--") #'my/house-avatar-ui-thumbnail-decrease)
    (define-key map (kbd "M-0") #'my/house-avatar-ui-thumbnail-reset)
    ;; Repeat with prefix
    (define-key map (kbd "C-c t +") #'my/house-avatar-ui-thumbnail-increase)
    (define-key map (kbd "C-c t =") #'my/house-avatar-ui-thumbnail-increase)
    (define-key map (kbd "C-c t -") #'my/house-avatar-ui-thumbnail-decrease)
    (define-key map (kbd "C-c t 0") #'my/house-avatar-ui-thumbnail-reset)
    ;; Repeat with Evil normal keys
    (define-key map (kbd "] t") #'my/house-avatar-ui-thumbnail-increase)
    (define-key map (kbd "[ t") #'my/house-avatar-ui-thumbnail-decrease)
    (define-key map (kbd "] 0") #'my/house-avatar-ui-thumbnail-reset)
    (define-key map (kbd "[ 0") #'my/house-avatar-ui-thumbnail-reset)
    map)
  "Keymap used while repeatedly resizing House thumbnails.")

(put 'my/house-avatar-ui-thumbnail-increase 'repeat-map 'my/house-avatar-ui-thumbnail-repeat-map)
(put 'my/house-avatar-ui-thumbnail-decrease 'repeat-map 'my/house-avatar-ui-thumbnail-repeat-map)
(put 'my/house-avatar-ui-thumbnail-reset 'repeat-map 'my/house-avatar-ui-thumbnail-repeat-map)

(with-eval-after-load 'evil
  ;; The raw minor-mode map is active in Wdired Insert state.  Keep the
  ;; fullscreen prefix in Evil's Normal/Motion maps only, so spaces remain
  ;; literal filename characters while editing.
  (define-key my/house-avatar-ui-mode-map (kbd "SPC") nil)
  (when (fboundp 'evil-define-key*)
    (evil-define-key* '(normal motion) my/house-avatar-ui-mode-map
      ;; Keep movement logical and drain queued repeats over tall images.
      ;; These must be Evil-state bindings, not raw minor-mode bindings:
      ;; Wdired needs literal j/k in insert state for filenames.
      (kbd "j") #'my/house-avatar-ui-next-line
      (kbd "k") #'my/house-avatar-ui-previous-line
      (kbd "SPC SPC") #'my/house-avatar-ui-fullscreen-image))
  (when (fboundp 'evil-make-overriding-map)
    (evil-make-overriding-map my/house-avatar-ui-mode-map 'normal)
    (evil-make-overriding-map my/house-avatar-ui-mode-map 'motion)))

(defun my/house-avatar-ui--plain-key-event-p (event key)
  "Return non-nil when EVENT is the unmodified character KEY."
  (and (eq (event-basic-type event) key)
       (null (event-modifiers event))))

(defun my/house-avatar-ui--move-line (count repeat-key)
  "Move COUNT logical Dired lines and consume queued REPEAT-KEY events."
  (let ((origin-buffer (current-buffer))
        (origin-window (selected-window)))
    (dired-next-line count)
    ;; At large avatar sizes, redisplay can take longer than the OS key-repeat
    ;; interval.  Consume repeated j/k events that have already accumulated so
    ;; they cannot leak into later, deliberately separate key presses.
    (when (and (= (abs count) 1)
               (> my/house-avatar-ui-navigation-repeat-timeout 0)
               (my/house-avatar-ui--plain-key-event-p
                last-command-event repeat-key)
               (not defining-kbd-macro)
               (not executing-kbd-macro))
      (catch 'done
        (while (input-pending-p)
          (let ((event (read-event nil nil
                                   my/house-avatar-ui-navigation-repeat-timeout)))
            (cond
             ((null event)
              (throw 'done nil))
             ((or (not (eq (current-buffer) origin-buffer))
                  (not (eq (selected-window) origin-window)))
              (push (cons 'no-record event) unread-command-events)
              (throw 'done nil))
             ((my/house-avatar-ui--plain-key-event-p event repeat-key)
              (dired-next-line count))
             (t
              ;; `read-event' already put EVENT in the recording stream.  Let
              ;; the command loop process it without recording it a second time.
              (push (cons 'no-record event) unread-command-events)
              (throw 'done nil)))))))
    (when (derived-mode-p 'dired-mode)
      (my/dired-move-to-basename))))

(defun my/house-avatar-ui-next-line (count)
  "Move down COUNT logical Dired lines without leaking key repeats."
  (interactive "p")
  (my/house-avatar-ui--move-line count ?j))

(defun my/house-avatar-ui-previous-line (count)
  "Move up COUNT logical Dired lines without leaking key repeats."
  (interactive "p")
  (my/house-avatar-ui--move-line (- count) ?k))

(defun my/house-avatar-ui--normalized-directory (directory)
  "Return the expanded, directory-form name of DIRECTORY."
  (file-name-as-directory (expand-file-name directory)))

(defun my/house-avatar-ui--inside-root-p (&optional directory)
  "Return non-nil when DIRECTORY is the House root or one of its children."
  (let ((directory (my/house-avatar-ui--normalized-directory
                    (or directory default-directory)))
        (root (my/house-avatar-ui--normalized-directory my/house-avatar-ui-root)))
    (or (equal directory root)
        (file-in-directory-p directory root))))

(defun my/house-avatar-ui--relative-folder (folder)
  "Return FOLDER relative to the House root, without a trailing slash."
  (directory-file-name
   (file-relative-name (my/house-avatar-ui--normalized-directory folder)
                       (my/house-avatar-ui--normalized-directory
                        my/house-avatar-ui-root))))

(defun my/house-avatar-ui--file-mtime (path)
  "Return PATH's modification time, or nil when PATH is unavailable."
  (when-let* ((attributes (ignore-errors (file-attributes path 'string))))
    (file-attribute-modification-time attributes)))

(defun my/house-avatar-ui--extension-rank (extension)
  "Return EXTENSION's priority when Emacs recognizes it as an image.

Configured extensions retain their explicit priority.  Other image formats
known by this Emacs build remain eligible after those preferences, so avatar
lookup never assumes that an icon is a PNG (or any other single extension)."
  (let* ((extension (downcase extension))
         (configured (cl-position extension my/house-avatar-ui-icon-extensions
                                  :test #'string-equal)))
    (or configured
        (when (and (fboundp 'image-type-from-file-name)
                   (image-type-from-file-name (concat "avatar." extension)))
          (+ (length my/house-avatar-ui-icon-extensions) 1)))))

(defun my/house-avatar-ui--build-directory-index (directory)
  "Build an icon stem index for DIRECTORY with one filesystem scan."
  (let ((table (make-hash-table :test #'equal)))
    (when (file-directory-p directory)
      (dolist (path (directory-files directory t
                                     directory-files-no-dot-files-regexp t))
        (when (file-regular-p path)
          (let* ((name (file-name-nondirectory path))
                 (extension (file-name-extension name))
                 (rank (and extension
                            (my/house-avatar-ui--extension-rank extension))))
            (when rank
              (let* ((stem (downcase (file-name-sans-extension name)))
                     (current (gethash stem table)))
                (when (or (null current) (< rank (car current)))
                  (puthash stem (cons rank path) table))))))))
    table))

(defun my/house-avatar-ui--directory-index (directory)
  "Return a current cached icon index for DIRECTORY."
  (let* ((directory (my/house-avatar-ui--normalized-directory directory))
         (now (float-time))
         (cached (gethash directory my/house-avatar-ui--directory-index-cache))
         (checked (plist-get cached :checked)))
    (if (and cached checked
             (< (- now checked) my/house-avatar-ui-cache-validation-interval))
        (plist-get cached :index)
      (let ((mtime (my/house-avatar-ui--file-mtime directory)))
        (if (and cached (equal mtime (plist-get cached :mtime)))
            (progn
              (setf (plist-get cached :checked) now)
              (puthash directory cached my/house-avatar-ui--directory-index-cache)
              (plist-get cached :index))
          (let ((index (my/house-avatar-ui--build-directory-index directory)))
            (puthash directory
                     (list :checked now :mtime mtime :index index)
                     my/house-avatar-ui--directory-index-cache)
            index))))))

(defun my/house-avatar-ui-icon-for-folder (folder)
  "Return the preferred icon image for House FOLDER.

The relative folder path is mirrored below `my/house-avatar-ui-icons-root'.
If not found there, it falls back to checking the root of `my/house-avatar-ui-icons-root'
for an image matching the folder's name.
Extensions are resolved according to `my/house-avatar-ui-icon-extensions'."
  (when (and (file-directory-p folder)
             (my/house-avatar-ui--inside-root-p folder))
    (let* ((relative (my/house-avatar-ui--relative-folder folder))
           (base (expand-file-name relative my/house-avatar-ui-icons-root))
           (directory (file-name-directory base))
           (stem (downcase (file-name-nondirectory base)))
           (indexed-mirrored (gethash stem (my/house-avatar-ui--directory-index directory)))
           (indexed-flat (gethash stem (my/house-avatar-ui--directory-index my/house-avatar-ui-icons-root))))
      (or (cdr indexed-mirrored)
          (cdr indexed-flat)
          (and (file-regular-p my/house-avatar-ui-placeholder)
               my/house-avatar-ui-placeholder)))))

(defun my/house-avatar-ui--icon-sidecar-for-folder (folder)
  "Return FOLDER's explicit artwork file without using the cache or placeholder.
This is the deletion counterpart of `my/house-avatar-ui-icon-for-folder'.
It deliberately scans the filesystem afresh: synchronizing a deletion must
not leave recently-added artwork behind because a display cache is still
valid."
  (when (and (file-directory-p folder)
             (my/house-avatar-ui--inside-root-p folder))
    (let* ((relative (my/house-avatar-ui--relative-folder folder))
           (base (expand-file-name relative my/house-avatar-ui-icons-root))
           (directory (file-name-directory base))
           (stem (downcase (file-name-nondirectory base))))
      (or (cdr (gethash stem (my/house-avatar-ui--build-directory-index directory)))
          (cdr (gethash stem
                        (my/house-avatar-ui--build-directory-index
                         my/house-avatar-ui-icons-root)))))))

(defun my/house-avatar-ui-icon-sidecars-for-folder (folder)
  "Return explicit artwork files associated with FOLDER and its descendants.
The shared placeholder is never included.  A directory tree can have one
artwork file per House directory, so deleting the tree must collect all of
them before its root is moved to the trash."
  (when (and (file-directory-p folder)
             (my/house-avatar-ui--inside-root-p folder))
    (let ((pending (list folder))
          (seen (make-hash-table :test #'equal))
          sidecars)
      (while pending
        (let ((directory (pop pending)))
          (when-let ((icon (my/house-avatar-ui--icon-sidecar-for-folder directory)))
            (let ((key (file-truename icon)))
              (unless (gethash key seen)
                (puthash key t seen)
                (push icon sidecars))))
          (dolist (child (ignore-errors
                           (directory-files directory t
                                            directory-files-no-dot-files-regexp t)))
            ;; Do not follow a symlinked directory while collecting sidecars:
            ;; it is an entry in the deleted tree, not another House branch.
            (when (and (file-directory-p child) (not (file-symlink-p child)))
              (push child pending)))))
      (nreverse sidecars))))

(defun my/house-avatar-ui-invalidate-icon-caches ()
  "Forget cached House artwork after artwork files change on disk.
Flush decoded images on every frame before dropping their specifications,
so replacing a file at the same path takes effect on the next redisplay."
  (maphash
   (lambda (_key cached)
     (when-let* ((rendered (plist-get cached :rendered))
                 (spec (and (stringp rendered) (> (length rendered) 0)
                            (get-text-property 0 'display rendered))))
       (when (eq (car-safe spec) 'image)
         (image-flush spec t))))
   my/house-avatar-ui--image-cache)
  (clrhash my/house-avatar-ui--directory-index-cache)
  (clrhash my/house-avatar-ui--image-cache))

(defun my/house-avatar-ui--image-file-p (file)
  "Return non-nil if FILE has an image format Emacs recognizes."
  (when (and file (stringp file))
    (let ((ext (downcase (or (file-name-extension file) ""))))
      (and (not (string-empty-p ext))
           (my/house-avatar-ui--extension-rank ext)))))

(defun my/house-avatar-ui--item-image-at-point ()
  "Return the path to the image or folder artwork for the item at point."
  (when-let* ((file-or-dir (dired-get-filename nil t)))
    (if (file-directory-p file-or-dir)
        (my/house-avatar-ui-icon-for-folder file-or-dir)
      (when (my/house-avatar-ui--image-file-p file-or-dir)
        file-or-dir))))

(defvar-local my/house-avatar-ui--saved-window-config nil
  "Saved window configuration before opening fullscreen image view.")

(defun my/house-avatar-ui-fullscreen-quit ()
  "Close fullscreen image view and restore the previous window layout."
  (interactive)
  (let ((saved my/house-avatar-ui--saved-window-config)
        (buf (current-buffer)))
    (kill-buffer buf)
    (when (window-configuration-p saved)
      (set-window-configuration saved))))

(defvar my/house-avatar-ui-fullscreen-mode-map
  (let ((map (make-sparse-keymap)))
    (define-key map (kbd "<escape>") #'my/house-avatar-ui-fullscreen-quit)
    (define-key map (kbd "SPC SPC") #'my/house-avatar-ui-fullscreen-quit)
    (define-key map (kbd "RET") #'my/house-avatar-ui-fullscreen-quit)
    map)
  "Keymap for `my/house-avatar-ui-fullscreen-image' viewer.")

(define-minor-mode my/house-avatar-ui-fullscreen-mode
  "Minor mode active in the fullscreen image viewer buffer."
  :init-value nil
  :lighter " House-Image"
  :keymap my/house-avatar-ui-fullscreen-mode-map)

(with-eval-after-load 'evil
  (when (fboundp 'evil-define-key*)
    (evil-define-key* '(normal motion) my/house-avatar-ui-fullscreen-mode-map
      (kbd "<escape>") #'my/house-avatar-ui-fullscreen-quit
      (kbd "SPC SPC") #'my/house-avatar-ui-fullscreen-quit
      (kbd "RET") #'my/house-avatar-ui-fullscreen-quit))
  (when (fboundp 'evil-make-overriding-map)
    (evil-make-overriding-map my/house-avatar-ui-fullscreen-mode-map 'normal)
    (evil-make-overriding-map my/house-avatar-ui-fullscreen-mode-map 'motion)))

;;;###autoload
(defun my/house-avatar-ui-fullscreen-image ()
  "Display the House folder artwork or image under point full-window."
  (interactive)
  (let ((image-path (my/house-avatar-ui--item-image-at-point)))
    (if (not (and image-path (file-exists-p image-path)))
        (message "No image available for item at point")
      (let* ((orig-config (current-window-configuration))
             (buf-name (format "*House Image: %s*" (file-name-nondirectory image-path)))
             (buf (get-buffer-create buf-name)))
        (with-current-buffer buf
          (let ((inhibit-read-only t))
            (erase-buffer)
            (insert-file-contents-literally image-path))
          (image-mode)
          (setq-local my/house-avatar-ui--saved-window-config orig-config)
          (my/house-avatar-ui-fullscreen-mode 1))
        (switch-to-buffer buf)
        (delete-other-windows)
        (when (fboundp 'image-transform-fit-both)
          (condition-case nil
              (image-transform-fit-both)
            (error nil)))))))

(defun my/house-avatar-ui--image-string (path)
  "Return a display string for image PATH, or nil when unavailable."
  (when (and path (display-images-p))
    (let* ((key (list path my/house-avatar-ui-thumbnail-size))
           (now (float-time))
           (cached (gethash key my/house-avatar-ui--image-cache))
           (checked (plist-get cached :checked)))
      (if (and cached checked
               (< (- now checked) my/house-avatar-ui-cache-validation-interval))
          (plist-get cached :rendered)
        (let ((mtime (my/house-avatar-ui--file-mtime path)))
          (if (and cached (equal mtime (plist-get cached :mtime)))
              (progn
                (setf (plist-get cached :checked) now)
                (puthash key cached my/house-avatar-ui--image-cache)
                (plist-get cached :rendered))
            (let ((rendered
                   (let ((image (ignore-errors
                                  (create-image path nil nil
                                                :height my/house-avatar-ui-thumbnail-size
                                                :ascent 'center))))
                     ;; `create-image' can return nil as well as signal an
                     ;; error.  Do not cache a truthy, invisible display string.
                     (when image
                       (propertize " " 'display image 'rear-nonsticky t)))))
              (puthash key (list :checked now :mtime mtime
                                 :rendered rendered)
                       my/house-avatar-ui--image-cache)
              rendered)))))))

(defun my/house-avatar-ui--nerd-icon (file-name directory-p)
  "Return the normal Nerd Icon string for FILE-NAME.

DIRECTORY-P selects the folder icon backend."
  (let ((icon (if directory-p
                  (nerd-icons-icon-for-dir file-name)
                (nerd-icons-icon-for-file file-name))))
    (concat icon dirvish-icon-delimiter)))

(defun my/house-avatar-ui--icon-string (file-name display-name directory-p)
  "Return the icon column for FILE-NAME and DISPLAY-NAME.

When avatars are enabled and DIRECTORY-P is non-nil, use House artwork."
  (if (and directory-p my/house-show-avatars)
      (if-let* ((image (my/house-avatar-ui--image-string
                        (my/house-avatar-ui-icon-for-folder file-name))))
          (concat image dirvish-icon-delimiter)
        (my/house-avatar-ui--nerd-icon display-name t))
    (my/house-avatar-ui--nerd-icon display-name nil)))

(dirvish-define-attribute house-icons
  "House artwork for directories and Nerd Icons for regular files."
  :width (if my/house-show-avatars
             (+ (length dirvish-icon-delimiter)
                (max 3 (ceiling my/house-avatar-ui-thumbnail-size
                                (max 1 (frame-char-width)))))
           (+ (length dirvish-icon-delimiter) 2))
  (let* ((directory-p (eq (car f-type) 'dir))
         (icon (my/house-avatar-ui--icon-string f-name f-str directory-p))
         (overlay (make-overlay (1- f-beg) f-beg)))
    (overlay-put overlay 'after-string icon)
    (overlay-put overlay 'my/house-avatar-ui-overlay t)
    `(ov . ,overlay)))

(defun my/house-avatar-ui--attributes ()
  "Return the current Dirvish attributes with House icons installed."
  (cons 'house-icons
        (remove 'house-icons (remove 'nerd-icons dirvish-attributes))))

(defun my/house-avatar-ui--remove-plain-overlays ()
  "Remove temporary avatar overlays owned by the plain/Wdired renderer."
  (remove-overlays (point-min) (point-max)
                   'my/house-avatar-ui-plain-overlay t))

(defun my/house-avatar-ui--configure-dirvish ()
  "Install House attributes in the current Dirvish session."
  (when-let* ((session (dirvish-curr)))
    ;; Wdired uses the plain renderer because Dirvish suspends its attribute
    ;; renderer while filenames are editable.  Remove those temporary overlays
    ;; whenever Dirvish takes ownership again; otherwise saving Wdired can leave
    ;; both renderers' avatar overlays on the same filename.
    (my/house-avatar-ui--remove-plain-overlays)
    (unless (and my/house-avatar-ui--dirvish-configured
                 (equal my/house-avatar-ui--configured-size
                        my/house-avatar-ui-thumbnail-size)
                 (eq my/house-avatar-ui--configured-avatar-state
                     my/house-show-avatars)
                 (cl-find 'house-icons (dv-attributes session)
                          :key #'car))
      (setf (dv-attributes session)
            (dirvish--attrs-expand (my/house-avatar-ui--attributes)))
      (dirvish-prop :attrs (dv-attributes session))
      (setq-local my/house-avatar-ui--dirvish-configured t)
      (setq-local my/house-avatar-ui--configured-size
                  my/house-avatar-ui-thumbnail-size)
      (setq-local my/house-avatar-ui--configured-avatar-state
                  my/house-show-avatars)
      (when (fboundp 'dirvish--redisplay)
        (dirvish--redisplay)))))

(defun my/house-avatar-ui--viewport-bounds ()
  "Return the overscanned visible buffer bounds as a cons, or nil."
  (when-let* ((windows (get-buffer-window-list (current-buffer) nil t)))
    (let ((begin (point-max))
          (end (point-min)))
      (dolist (window windows)
        (let ((window-begin (window-start window))
              (window-end (window-end window t)))
          (save-excursion
            (goto-char window-begin)
            (forward-line (- my/house-avatar-ui-viewport-overscan))
            (setq begin (min begin (line-beginning-position)))
            (goto-char window-end)
            (forward-line my/house-avatar-ui-viewport-overscan)
            (setq end (max end (line-end-position))))))
      (cons begin end))))

(defun my/house-avatar-ui--render-file-name-at-point ()
  "Return the on-disk file name represented by the current Dired row.

Wdired's ordinary filename lookup returns the proposed, uncommitted name.
Use its saved source name instead so an edited directory retains its House
avatar until the edit is saved or cancelled."
  (if (derived-mode-p 'wdired-mode)
      (wdired-get-filename nil t)
    (dired-get-filename nil t)))

(defun my/house-avatar-ui--wdired-file-candidates (&optional abort)
  "Return current Wdired row paths that may exist after exit.

When ABORT is non-nil, only the original path can survive.  Otherwise prefer
the proposed name, falling back to the original path if a rename fails."
  (let ((old (ignore-errors (wdired-get-filename nil t)))
        (new (unless abort (ignore-errors (wdired-get-filename nil nil)))))
    (delete-dups (delq nil (if abort (list old) (list new old))))))

(defun my/house-avatar-ui--capture-wdired-location (&optional abort)
  "Capture the selected House Wdired row and viewport before exit.

ABORT selects original paths because Wdired restores the old listing in that
case."
  (let ((buffer (current-buffer))
        (window (selected-window)))
    (list :buffer buffer
          :window window
          :point-files (my/house-avatar-ui--wdired-file-candidates abort)
          :start-files
          (save-excursion
            (goto-char (window-start window))
            (my/house-avatar-ui--wdired-file-candidates abort)))))

(defun my/house-avatar-ui--goto-first-file (files)
  "Move point to the first existing Dired row among FILES."
  (catch 'found
    (dolist (file files)
      (when (dired-goto-file file)
        (throw 'found t)))))

(defun my/house-avatar-ui--restore-wdired-location (location)
  "Restore House Dired LOCATION after Wdired returns to Dired mode."
  (let ((buffer (plist-get location :buffer))
        (window (plist-get location :window)))
    (when (and (buffer-live-p buffer)
               (window-live-p window)
               (eq (window-buffer window) buffer))
      (with-current-buffer buffer
        (when (and my/house-avatar-ui-mode (derived-mode-p 'dired-mode))
          (with-selected-window window
            (when (my/house-avatar-ui--goto-first-file
                   (plist-get location :start-files))
              (set-window-start window (line-beginning-position) t))
            (when (my/house-avatar-ui--goto-first-file
                   (plist-get location :point-files))
              (set-window-point window (point)))))))))

(defun my/house-avatar-ui--wdired-finish-a (original &rest args)
  "Preserve the selected House row and viewport around a Wdired save."
  (let ((location (and my/house-avatar-ui-mode
                       (my/house-avatar-ui--capture-wdired-location))))
    (prog1 (apply original args)
      (when location
        (my/house-avatar-ui--restore-wdired-location location)))))

(defun my/house-avatar-ui--wdired-abort-a (original &rest args)
  "Preserve the selected House row and viewport around a Wdired cancel."
  (let ((location (and my/house-avatar-ui-mode
                       (my/house-avatar-ui--capture-wdired-location t))))
    (prog1 (apply original args)
      (when location
        (my/house-avatar-ui--restore-wdired-location location)))))

(unless (advice-member-p #'my/house-avatar-ui--wdired-finish-a
                         #'wdired-finish-edit)
  (advice-add #'wdired-finish-edit :around #'my/house-avatar-ui--wdired-finish-a))

(unless (advice-member-p #'my/house-avatar-ui--wdired-abort-a
                         #'wdired-abort-changes)
  (advice-add #'wdired-abort-changes :around #'my/house-avatar-ui--wdired-abort-a))

(defun my/house-avatar-ui--render-plain-dired ()
  "Render visible House icons outside Dirvish's attribute renderer."
  (remove-overlays (point-min) (point-max) 'my/house-avatar-ui-overlay t)
  (when-let* ((bounds (my/house-avatar-ui--viewport-bounds)))
    (save-excursion
      (goto-char (car bounds))
      (while (< (point) (cdr bounds))
        (when-let* ((file-name (my/house-avatar-ui--render-file-name-at-point))
                    (filename-position (dired-move-to-filename))
                    (display-name (file-name-nondirectory
                                   (directory-file-name file-name))))
          (let* ((directory-p (file-directory-p file-name))
                 (icon (my/house-avatar-ui--icon-string
                        file-name display-name directory-p))
                 (overlay (make-overlay (1- filename-position)
                                        filename-position)))
            (overlay-put overlay 'after-string icon)
            (overlay-put overlay 'my/house-avatar-ui-overlay t)
            (overlay-put overlay 'my/house-avatar-ui-plain-overlay t)))
        (forward-line 1)))))

(defun my/house-avatar-ui--cancel-viewport-timer ()
  "Cancel the current buffer's pending viewport redraw."
  (when (timerp my/house-avatar-ui--viewport-timer)
    (cancel-timer my/house-avatar-ui--viewport-timer))
  (setq my/house-avatar-ui--viewport-timer nil))

(defun my/house-avatar-ui--run-viewport-refresh (buffer)
  "Refresh visible overlays in BUFFER after a scroll debounce."
  (when (buffer-live-p buffer)
    (with-current-buffer buffer
      (setq my/house-avatar-ui--viewport-timer nil)
      (when my/house-avatar-ui-mode
        (my/house-avatar-ui--render-plain-dired)))))

(defun my/house-avatar-ui--schedule-viewport-refresh (&rest _)
  "Schedule viewport rendering outside native Dirvish display."
  (when (and my/house-avatar-ui-mode
             (or (derived-mode-p 'wdired-mode) (not (dirvish-curr))))
    (my/house-avatar-ui--cancel-viewport-timer)
    (setq my/house-avatar-ui--viewport-timer
          (run-with-idle-timer my/house-avatar-ui-scroll-idle-delay nil
                              #'my/house-avatar-ui--run-viewport-refresh
                              (current-buffer)))))

(defun my/house-avatar-ui--refresh ()
  "Refresh House icons in the current Dired or Wdired buffer."
  (when (and my/house-avatar-ui-mode (my/house-avatar-ui--inside-root-p))
    (if (and (dirvish-curr) (not (derived-mode-p 'wdired-mode)))
        (my/house-avatar-ui--configure-dirvish)
      (my/house-avatar-ui--render-plain-dired))))

(defun my/house-avatar-ui--live-buffers (&optional except)
  "Return live House Dired buffers other than EXCEPT."
  (cl-loop for buffer in (buffer-list)
           unless (eq buffer except)
           when (buffer-local-value 'my/house-avatar-ui-mode buffer)
           collect buffer))

(defun my/house-avatar-ui--clear-caches-if-unused ()
  "Clear global caches when no House Dired buffers remain."
  (unless (my/house-avatar-ui--live-buffers (current-buffer))
    (clrhash my/house-avatar-ui--directory-index-cache)
    (clrhash my/house-avatar-ui--image-cache)))

(defun my/house-avatar-ui--persist-thumbnail-size (value)
  "Persist thumbnail size VALUE through Emacs Customize."
  (setq my/house-avatar-ui--save-size-timer nil)
  (customize-save-variable 'my/house-avatar-ui-thumbnail-size value))

(defun my/house-avatar-ui--schedule-size-save ()
  "Persist the current thumbnail size after an idle debounce."
  (when (timerp my/house-avatar-ui--save-size-timer)
    (cancel-timer my/house-avatar-ui--save-size-timer))
  (setq my/house-avatar-ui--save-size-timer
        (run-with-idle-timer 1 nil #'my/house-avatar-ui--persist-thumbnail-size
                            my/house-avatar-ui-thumbnail-size)))

(defun my/house-avatar-ui--set-thumbnail-size (size)
  "Set House thumbnail SIZE, redraw all House buffers, and persist it."
  (setq size (max my/house-avatar-ui-thumbnail-minimum
                  (min my/house-avatar-ui-thumbnail-maximum size)))
  (set-default 'my/house-avatar-ui-thumbnail-size size)
  (clrhash my/house-avatar-ui--image-cache)
  (dolist (buffer (my/house-avatar-ui--live-buffers))
    (with-current-buffer buffer
      (setq my/house-avatar-ui--dirvish-configured nil)
      (setq my/house-avatar-ui--configured-size nil)
      (my/house-avatar-ui--refresh)
      (force-window-update buffer)))
  ;; Minifiles and recursive picker rows own their own display overlays.  They
  ;; subscribe to this notification to rebuild them from the cleared image
  ;; cache at the new size.
  (my/house--refresh-avatar-consumers t)
  (my/house-avatar-ui--schedule-size-save)
  (set-transient-map my/house-avatar-ui-thumbnail-repeat-map t)
  (message "House thumbnails: %dpx (press +, -, 0 to adjust further)" size))

(defun my/house-avatar-ui--current-step (&optional decrease)
  "Calculate proportional step based on current thumbnail size."
  (let ((current (if decrease (max 0 (- my/house-avatar-ui-thumbnail-size 1))
                   my/house-avatar-ui-thumbnail-size)))
    (cond
     ((>= current 1024) 128)
     ((>= current 512) 64)
     ((>= current 256) 32)
     ((>= current 128) 16)
     (t my/house-avatar-ui-thumbnail-step))))

(defun my/house-avatar-ui-thumbnail-increase ()
  "Increase the rendered House thumbnail size."
  (interactive)
  (my/house-avatar-ui--set-thumbnail-size
   (+ my/house-avatar-ui-thumbnail-size (my/house-avatar-ui--current-step))))

(defun my/house-avatar-ui-thumbnail-decrease ()
  "Decrease the rendered House thumbnail size."
  (interactive)
  (my/house-avatar-ui--set-thumbnail-size
   (- my/house-avatar-ui-thumbnail-size (my/house-avatar-ui--current-step t))))

(defun my/house-avatar-ui-thumbnail-reset ()
  "Reset rendered House thumbnails to their default size."
  (interactive)
  (my/house-avatar-ui--set-thumbnail-size my/house-avatar-ui-thumbnail-default))

(defun my/house--refresh-avatar-consumers (&optional dired-already-refreshed)
  "Refresh avatar consumers.
When DIRED-ALREADY-REFRESHED is non-nil, notify external consumers without
redrawing House Dired buffers a second time."
  (unless dired-already-refreshed
    (dolist (buffer (my/house-avatar-ui--live-buffers))
      (with-current-buffer buffer
        (setq my/house-avatar-ui--dirvish-configured nil)
        (setq my/house-avatar-ui--configured-avatar-state nil)
        (my/house-avatar-ui--refresh)
        (force-window-update buffer))))
  (when-let* ((window (active-minibuffer-window))
              (buffer (window-buffer window)))
    (with-current-buffer buffer
      (when (and (boundp 'dforderlessmv--active)
                 dforderlessmv--active
                 (fboundp 'vertico--exhibit))
        (vertico--exhibit)))))

(defun my/house-toggle-avatars ()
  "Toggle avatars and regular Nerd Icons in all House interfaces."
  (interactive)
  (setq my/house-show-avatars (not my/house-show-avatars))
  (my/house--refresh-avatar-consumers)
  (message "House folder display: %s"
           (if my/house-show-avatars "avatars" "regular icons")))

(defalias 'my/house-avatar-ui-toggle-avatars #'my/house-toggle-avatars)

(define-minor-mode my/house-avatar-ui-mode
  "Display House folder artwork in Dired, Dirvish, and Wdired."
  :init-value nil
  :lighter " House"
  (if my/house-avatar-ui-mode
      (progn
        (unless (my/house-avatar-ui--inside-root-p)
          (setq my/house-avatar-ui-mode nil)
          (user-error "House Dired mode only works below %s"
                      my/house-avatar-ui-root))
        (add-hook 'dired-after-readin-hook #'my/house-avatar-ui--refresh nil t)
        (add-hook 'wdired-mode-hook #'my/house-avatar-ui--refresh nil t)
        (add-hook 'window-scroll-functions
                  #'my/house-avatar-ui--schedule-viewport-refresh nil t)
        (add-hook 'window-buffer-change-functions
                  #'my/house-avatar-ui--schedule-viewport-refresh nil t)
        (add-hook 'kill-buffer-hook #'my/house-avatar-ui--clear-caches-if-unused
                  nil t)
        (my/house-avatar-ui--refresh))
    (remove-hook 'dired-after-readin-hook #'my/house-avatar-ui--refresh t)
    (remove-hook 'wdired-mode-hook #'my/house-avatar-ui--refresh t)
    (remove-hook 'window-scroll-functions
                 #'my/house-avatar-ui--schedule-viewport-refresh t)
    (remove-hook 'window-buffer-change-functions
                 #'my/house-avatar-ui--schedule-viewport-refresh t)
    (remove-hook 'kill-buffer-hook #'my/house-avatar-ui--clear-caches-if-unused t)
    (my/house-avatar-ui--cancel-viewport-timer)
    (remove-overlays (point-min) (point-max) 'my/house-avatar-ui-overlay t)
    (when my/house-avatar-ui--dirvish-configured
      (when-let* ((session (dirvish-curr)))
        (setf (dv-attributes session) (dirvish--attrs-expand
                                      dirvish-attributes))
        (dirvish-prop :attrs (dv-attributes session))
        (dirvish--redisplay))
      (setq-local my/house-avatar-ui--dirvish-configured nil)
      (setq-local my/house-avatar-ui--configured-size nil)
      (setq-local my/house-avatar-ui--configured-avatar-state nil))
    (my/house-avatar-ui--clear-caches-if-unused)))

(defun my/house-avatar-ui--maybe-enable ()
  "Enable `my/house-avatar-ui-mode' in Dired buffers below the House root."
  (when (my/house-avatar-ui--inside-root-p)
    (my/house-avatar-ui-mode 1)))

;;;###autoload
(defun my/house-avatar-ui ()
  "Open the House root in Dired/Dirvish in the selected window."
  (interactive)
  (unless (file-directory-p my/house-avatar-ui-root)
    (user-error "House directory does not exist: %s" my/house-avatar-ui-root))
  (let ((dirvish-attributes (my/house-avatar-ui--attributes)))
    (dired (my/house-avatar-ui--normalized-directory my/house-avatar-ui-root)))
  (my/house-avatar-ui-mode 1))

(add-hook 'dired-mode-hook #'my/house-avatar-ui--maybe-enable)
(add-hook 'dirvish-setup-hook #'my/house-avatar-ui--maybe-enable)

(provide 'house-avatar-ui)
;;; house-avatar-ui.el ends here
