;;; bufferlo-snipe.el --- Persistent Snipe/Harpoon menu for Bufferlo -*- lexical-binding: t; -*-

;; A frame-local buffer menu with automatically assigned hints, persistent
;; Harpoon-style ordering, and Snipe-style split actions.

;;; Code:

(require 'cl-lib)
(require 'seq)
(require 'subr-x)
(require 'bufferlo)

(declare-function evil-insert-state "evil-states")
(declare-function evil-local-set-key "evil-core" (state key def))
(declare-function evil-define-key* "evil-core" (state keymap key def &rest bindings))
(declare-function nerd-icons-icon-for-file "nerd-icons" (file &rest args))
(defvar evil-split-window-below)
(defvar evil-vsplit-window-right)

(defgroup bufferlo-snipe nil
  "Fast, ordered navigation among Bufferlo-local buffers."
  :group 'bufferlo)

(defcustom bufferlo-snipe-hint-dictionary "sadflewcmpghio"
  "Characters assigned to successive menu entries."
  :type 'string)

(defcustom bufferlo-snipe-hint-prefix "."
  "Prefix added for every pass through the hint dictionary."
  :type 'string)

(defcustom bufferlo-snipe-width-ratio 0.625
  "Fraction of the parent frame width used by the menu."
  :type 'number)

(defcustom bufferlo-snipe-max-height 14
  "Maximum number of menu rows visible at once."
  :type 'integer)

(defcustom bufferlo-snipe-state-file
  (expand-file-name "persist/bufferlo-snipe-state.el" user-emacs-directory)
  "File used to persist ordering for named Bufferlo frames."
  :type 'file)

(defconst bufferlo-snipe--state-version 1)
(defvar bufferlo-snipe--registries nil
  "Alist of Bufferlo frame bookmark names to ordered entry lists.")
(defvar bufferlo-snipe--state-loaded nil)

(defvar-local bufferlo-snipe--entries nil)
(defvar-local bufferlo-snipe--origin-frame nil)
(defvar-local bufferlo-snipe--origin-window nil)
(defvar-local bufferlo-snipe--menu-frame nil)
(defvar-local bufferlo-snipe--menu-window nil)
(defvar-local bufferlo-snipe--closing nil)

(defface bufferlo-snipe-hint-face
  '((t :inherit font-lock-keyword-face :weight bold))
  "Face for direct-selection hints."
  :group 'bufferlo-snipe)

(defface bufferlo-snipe-current-face
  '((t :inherit highlight :weight bold))
  "Face for the current buffer's row."
  :group 'bufferlo-snipe)

(defface bufferlo-snipe-dormant-face
  '((t :inherit shadow :slant italic))
  "Face for remembered files without a local live buffer."
  :group 'bufferlo-snipe)

(defun bufferlo-snipe--hint (index)
  "Return the positional hint for zero-based INDEX."
  (let ((base (length bufferlo-snipe-hint-dictionary)))
    (when (zerop base)
      (user-error "`bufferlo-snipe-hint-dictionary' cannot be empty"))
    (concat (mapconcat #'identity
                       (make-list (/ index base) bufferlo-snipe-hint-prefix)
                       "")
            (string (aref bufferlo-snipe-hint-dictionary (% index base))))))

(defun bufferlo-snipe--canonical-file (file)
  "Return a stable identity for FILE without contacting remote hosts."
  (let ((expanded (expand-file-name file)))
    (if (or (file-remote-p expanded) (not (file-exists-p expanded)))
        expanded
      (file-truename expanded))))

(defun bufferlo-snipe--entry-for-buffer (buffer)
  "Create a registry entry for BUFFER."
  (with-current-buffer buffer
    (if buffer-file-name
        (list :kind 'file :id (bufferlo-snipe--canonical-file buffer-file-name))
      (list :kind 'buffer :id (buffer-name buffer) :buffer buffer))))

(defun bufferlo-snipe--entry-equal-p (a b)
  "Return non-nil when entries A and B identify the same target."
  (and (eq (plist-get a :kind) (plist-get b :kind))
       (if (eq (plist-get a :kind) 'file)
           (equal (plist-get a :id) (plist-get b :id))
         (eq (plist-get a :buffer) (plist-get b :buffer)))))

(defun bufferlo-snipe--entry-buffer (entry &optional local-buffers)
  "Return ENTRY's live buffer, optionally restricted to LOCAL-BUFFERS."
  (let ((buffer
         (if (eq (plist-get entry :kind) 'file)
             (seq-find
              (lambda (candidate)
                (with-current-buffer candidate
                  (and buffer-file-name
                       (equal (bufferlo-snipe--canonical-file buffer-file-name)
                              (plist-get entry :id)))))
              (or local-buffers (buffer-list)))
           (plist-get entry :buffer))))
    (and (buffer-live-p buffer)
         (or (null local-buffers) (memq buffer local-buffers))
         buffer)))

(defun bufferlo-snipe--valid-persisted-entry-p (entry)
  "Return non-nil when ENTRY has the persisted file-entry shape."
  (and (listp entry)
       (eq (plist-get entry :kind) 'file)
       (stringp (plist-get entry :id))))

(defun bufferlo-snipe--load-state ()
  "Load persistent named-frame ordering once."
  (unless bufferlo-snipe--state-loaded
    (setq bufferlo-snipe--state-loaded t
          bufferlo-snipe--registries nil)
    (when (file-readable-p bufferlo-snipe-state-file)
      (condition-case err
          (let ((data (with-temp-buffer
                        (insert-file-contents bufferlo-snipe-state-file)
                        (read (current-buffer)))))
            (when (and (listp data)
                       (= (or (plist-get data :version) -1)
                          bufferlo-snipe--state-version))
              (dolist (record (plist-get data :frames))
                (when (and (consp record) (stringp (car record))
                           (listp (cdr record)))
                  (push (cons (car record)
                              (seq-filter #'bufferlo-snipe--valid-persisted-entry-p
                                          (cdr record)))
                        bufferlo-snipe--registries)))))
        (error (message "bufferlo-snipe: ignoring unreadable state: %s"
                        (error-message-string err)))))))

(defun bufferlo-snipe--serializable-registries ()
  "Return persistent file-only copies of named-frame registries."
  (cl-loop for (name . entries) in bufferlo-snipe--registries
           for files = (cl-loop for entry in entries
                                when (eq (plist-get entry :kind) 'file)
                                collect (list :kind 'file
                                              :id (plist-get entry :id)))
           when files collect (cons name files)))

(defun bufferlo-snipe--save-state ()
  "Atomically save named-frame ordering."
  (let* ((directory (file-name-directory bufferlo-snipe-state-file))
         (temporary nil))
    (make-directory directory t)
    (setq temporary (make-temp-file
                     (expand-file-name ".bufferlo-snipe-" directory)))
    (unwind-protect
        (progn
          (with-temp-file temporary
            (let ((print-length nil) (print-level nil))
              (prin1 (list :version bufferlo-snipe--state-version
                           :frames (bufferlo-snipe--serializable-registries))
                     (current-buffer)))
            (insert "\n"))
          (rename-file temporary bufferlo-snipe-state-file t)
          (setq temporary nil))
      (when (and temporary (file-exists-p temporary))
        (delete-file temporary)))))

(defun bufferlo-snipe--bookmark-name (&optional frame)
  "Return FRAME's Bufferlo frame bookmark name, if any."
  (frame-parameter frame 'bufferlo-bookmark-frame-name))

(defun bufferlo-snipe--registry (frame)
  "Return FRAME's registry, promoting session state when it becomes named."
  (bufferlo-snipe--load-state)
  (let* ((name (bufferlo-snipe--bookmark-name frame))
         (previous-name (frame-parameter frame 'bufferlo-snipe-registry-name))
         (session-order (frame-parameter frame 'bufferlo-snipe-order)))
    (cond
     (name
      (unless (equal name previous-name)
        (when (and (null previous-name) session-order
                   (null (assoc name bufferlo-snipe--registries)))
          (push (cons name (copy-tree session-order))
                bufferlo-snipe--registries)
          (bufferlo-snipe--save-state))
        (set-frame-parameter frame 'bufferlo-snipe-registry-name name))
      (cdr (assoc name bufferlo-snipe--registries)))
     (t
      (set-frame-parameter frame 'bufferlo-snipe-registry-name nil)
      session-order))))

(defun bufferlo-snipe--set-registry (frame entries)
  "Set FRAME's ordered registry to ENTRIES and persist it when named."
  (let ((name (bufferlo-snipe--bookmark-name frame)))
    (if name
        (let ((cell (assoc name bufferlo-snipe--registries)))
          (if cell (setcdr cell entries)
            (push (cons name entries) bufferlo-snipe--registries))
          (set-frame-parameter frame 'bufferlo-snipe-registry-name name)
          (bufferlo-snipe--save-state))
      (set-frame-parameter frame 'bufferlo-snipe-order entries)))
  entries)

(defun bufferlo-snipe--reconcile (frame local-buffers)
  "Reconcile FRAME's registry with LOCAL-BUFFERS and return the result."
  (let (kept)
    (dolist (entry (bufferlo-snipe--registry frame))
      (pcase (plist-get entry :kind)
        ('file
         (when (or (bufferlo-snipe--entry-buffer entry local-buffers)
                   (file-exists-p (plist-get entry :id)))
           (push entry kept)))
        ('buffer
         (when (bufferlo-snipe--entry-buffer entry local-buffers)
           (push entry kept)))))
    (setq kept (nreverse kept))
    (dolist (buffer local-buffers)
      ;; Skip minibuffers and space-prefixed internals (e.g. " *which-key*").
      (unless (or (minibufferp buffer)
                  (string-prefix-p " " (buffer-name buffer)))
        (let ((entry (bufferlo-snipe--entry-for-buffer buffer)))
          (unless (seq-some (lambda (known)
                              (bufferlo-snipe--entry-equal-p known entry))
                            kept)
            (setq kept (append kept (list entry)))))))
    (bufferlo-snipe--set-registry frame kept)))

(defun bufferlo-snipe--entry-label (entry local-buffers)
  "Return a display label for ENTRY relative to LOCAL-BUFFERS."
  (let* ((file-p (eq (plist-get entry :kind) 'file))
         (id (plist-get entry :id))
         (buffer (bufferlo-snipe--entry-buffer entry local-buffers))
         (name (if file-p (file-name-nondirectory id) id))
         (directory (and file-p
                         (abbreviate-file-name (file-name-directory id))))
         (icon (when (and file-p (fboundp 'nerd-icons-icon-for-file))
                 (ignore-errors (nerd-icons-icon-for-file name))))
         (label (concat (if (stringp icon) (concat icon " ") "")
                        name
                        (if directory (concat "  " directory) ""))))
    (if buffer label (propertize label 'face 'bufferlo-snipe-dormant-face))))

(defun bufferlo-snipe--render ()
  "Render the active menu and install its direct hint bindings."
  (let ((inhibit-read-only t)
        (local-buffers (bufferlo-buffer-list bufferlo-snipe--origin-frame))
        (current (and (window-live-p bufferlo-snipe--origin-window)
                      (window-buffer bufferlo-snipe--origin-window))))
    (erase-buffer)
    (cl-loop for entry in bufferlo-snipe--entries
             for index from 0
             for tag = (bufferlo-snipe--hint index)
             for start = (point)
             for live = (bufferlo-snipe--entry-buffer entry local-buffers)
             do
             (insert (propertize (format "%-4s" tag)
                                 'face 'bufferlo-snipe-hint-face)
                     (bufferlo-snipe--entry-label entry local-buffers)
                     "\n")
             (add-text-properties
              start (point)
              (list 'bufferlo-snipe-entry entry
                    'bufferlo-snipe-index index
                    'mouse-face 'highlight))
             (when (eq live current)
               (add-face-text-property start (1- (point))
                                       'bufferlo-snipe-current-face t))
             (bufferlo-snipe--bind-hint tag entry))
    (goto-char (point-min))
    (when current
      (let ((position
             (text-property-any (point-min) (point-max)
                                'bufferlo-snipe-entry
                                (seq-find
                                 (lambda (entry)
                                   (eq (bufferlo-snipe--entry-buffer
                                        entry local-buffers)
                                       current))
                                 bufferlo-snipe--entries))))
        (when position (goto-char position))))
    (set-buffer-modified-p nil)))

(defun bufferlo-snipe--bind-hint (tag entry)
  "Bind TAG in Evil insert state to open ENTRY."
  (let ((command (lambda () (interactive) (bufferlo-snipe--open-entry entry))))
    (if (fboundp 'evil-local-set-key)
        (evil-local-set-key 'insert (kbd tag) command)
      (local-set-key (kbd tag) command))))

(defun bufferlo-snipe--entry-at-point ()
  "Return the menu entry on the current line."
  (or (get-text-property (line-beginning-position) 'bufferlo-snipe-entry)
      (user-error "No buffer on this row")))

(defun bufferlo-snipe--resolve-entry (entry)
  "Return ENTRY's buffer, reopening a dormant file when necessary."
  (or (bufferlo-snipe--entry-buffer entry)
      (when (eq (plist-get entry :kind) 'file)
        (let ((file (plist-get entry :id)))
          (unless (file-exists-p file)
            (user-error "Remembered file no longer exists: %s" file))
          (find-file-noselect file)))
      (user-error "Buffer is no longer live: %s" (plist-get entry :id))))

(defun bufferlo-snipe-close (&optional restore-origin)
  "Close the active menu; when RESTORE-ORIGIN is non-nil, refocus its origin."
  (interactive "p")
  (unless bufferlo-snipe--closing
    (setq bufferlo-snipe--closing t)
    (let ((buffer (current-buffer))
          (menu-frame bufferlo-snipe--menu-frame)
          (menu-window bufferlo-snipe--menu-window)
          (origin-frame bufferlo-snipe--origin-frame)
          (origin-window bufferlo-snipe--origin-window))
      (cond
       ((and (frame-live-p menu-frame)
             (frame-parameter menu-frame 'parent-frame))
        ;; This is disposable UI, not a Bufferlo workspace.  Without this
        ;; scoped binding Bufferlo's `delete-frame-functions' hook treats the
        ;; child frame like a real frame and asks to save a new bookmark.
        (let ((bufferlo-bookmark-frame-save-on-delete nil))
          (delete-frame menu-frame t)))
       ((window-live-p menu-window)
        (quit-window nil menu-window)))
      (when (buffer-live-p buffer) (kill-buffer buffer))
      (when (and restore-origin (frame-live-p origin-frame))
        (select-frame-set-input-focus origin-frame)
        (when (window-live-p origin-window) (select-window origin-window))))))

(defun bufferlo-snipe-cancel ()
  "Close the menu and return to its originating window."
  (interactive)
  (bufferlo-snipe-close t))

(defun bufferlo-snipe--redirect-generic-quit ()
  "Route generic quit commands through the menu's frame cleanup.
This also handles higher-precedence user maps that shadow the explicit
Bufferlo Snipe bindings for `q' or `C-g'."
  (when (memq this-command '(keyboard-quit quit-window))
    (setq this-command #'bufferlo-snipe-cancel
          real-this-command #'bufferlo-snipe-cancel)))

(defun bufferlo-snipe--open-entry (entry &optional split-kind)
  "Open ENTRY, optionally using SPLIT-KIND `horizontal' or `vertical'."
  (let ((buffer (bufferlo-snipe--resolve-entry entry))
        (origin-frame bufferlo-snipe--origin-frame)
        (origin-window bufferlo-snipe--origin-window))
    (bufferlo-snipe-close nil)
    (unless (frame-live-p origin-frame)
      (user-error "Originating frame no longer exists"))
    (select-frame-set-input-focus origin-frame)
    (unless (window-live-p origin-window)
      (setq origin-window (frame-selected-window origin-frame)))
    (select-window origin-window)
    (pcase split-kind
      ('horizontal
       (let ((window (split-window
                      origin-window nil
                      (if (bound-and-true-p evil-split-window-below)
                          'below 'above))))
         (set-window-buffer window buffer)
         (select-window window)))
      ('vertical
       (let ((window (split-window
                      origin-window nil
                      (if (bound-and-true-p evil-vsplit-window-right)
                          'right 'left))))
         (set-window-buffer window buffer)
         (select-window window)))
      (_ (switch-to-buffer buffer)))))

(defun bufferlo-snipe-open ()
  "Open the highlighted entry in the originating window."
  (interactive)
  (bufferlo-snipe--open-entry (bufferlo-snipe--entry-at-point)))

(defun bufferlo-snipe-open-horizontal ()
  "Open the highlighted entry in a horizontal split."
  (interactive)
  (bufferlo-snipe--open-entry (bufferlo-snipe--entry-at-point) 'horizontal))

(defun bufferlo-snipe-open-vertical ()
  "Open the highlighted entry in a vertical split."
  (interactive)
  (bufferlo-snipe--open-entry (bufferlo-snipe--entry-at-point) 'vertical))

(defun bufferlo-snipe-first-line ()
  "Move to the first menu row."
  (interactive)
  (goto-char (point-min)))

(defun bufferlo-snipe-last-line ()
  "Move to the last menu row."
  (interactive)
  (goto-char (point-max))
  (forward-line -1))

(defun bufferlo-snipe-next-line (&optional count)
  "Move COUNT rows down without leaving the menu entries."
  (interactive "p")
  (let* ((count (or count 1))
         (current (or (get-text-property (line-beginning-position)
                                         'bufferlo-snipe-index)
                      (1- (length bufferlo-snipe--entries))))
         (target (max 0
                      (min (1- (length bufferlo-snipe--entries))
                           (+ current count)))))
    (goto-char (point-min))
    (forward-line target)))

(defun bufferlo-snipe-previous-line (&optional count)
  "Move COUNT rows up without leaving the menu entries."
  (interactive "p")
  (bufferlo-snipe-next-line (- (or count 1))))

(defun bufferlo-snipe--move-entry (delta)
  "Move the current entry by DELTA rows and persist the new order."
  (let* ((index (or (get-text-property (line-beginning-position)
                                       'bufferlo-snipe-index)
                    (user-error "No buffer on this row")))
         (target (+ index delta))
         (length (length bufferlo-snipe--entries)))
    (if (or (< target 0) (>= target length))
        (message "Already at the %s of the list"
                 (if (< target 0) "top" "bottom"))
      (let ((entry (nth index bufferlo-snipe--entries)))
        (setf (nth index bufferlo-snipe--entries)
              (nth target bufferlo-snipe--entries)
              (nth target bufferlo-snipe--entries) entry)
        (bufferlo-snipe--set-registry bufferlo-snipe--origin-frame
                                      bufferlo-snipe--entries)
        (bufferlo-snipe--render)
        (goto-char (point-min))
        (forward-line target)))))

(defun bufferlo-snipe-move-down ()
  "Move the highlighted entry down one row."
  (interactive)
  (bufferlo-snipe--move-entry 1))

(defun bufferlo-snipe-move-up ()
  "Move the highlighted entry up one row."
  (interactive)
  (bufferlo-snipe--move-entry -1))

(defun bufferlo-snipe--delete-rows (first last)
  "Delete entries from zero-based FIRST through LAST, inclusive."
  (let ((locals (bufferlo-buffer-list bufferlo-snipe--origin-frame))
        (index -1) kept)
    (dolist (entry bufferlo-snipe--entries)
      (cl-incf index)
      (let ((buffer (and (<= first index last)
                         (bufferlo-snipe--entry-buffer entry locals))))
        (when (or (< index first) (> index last)
                  (and buffer (not (kill-buffer buffer))))
          (push entry kept))))
    (setq bufferlo-snipe--entries (nreverse kept))
    (bufferlo-snipe--set-registry bufferlo-snipe--origin-frame
                                  bufferlo-snipe--entries)
    (if (null bufferlo-snipe--entries)
        (bufferlo-snipe-cancel)
      (bufferlo-snipe--render)
      (goto-char (point-min))
      (forward-line (min first (1- (length bufferlo-snipe--entries)))))))

(defun bufferlo-snipe-delete ()
  "Delete the highlighted entry from this frame's menu.
Kill its buffer when it is live and local to the originating frame.  Dormant
file entries are only forgotten; files on disk are never deleted."
  (interactive)
  (bufferlo-snipe--entry-at-point)
  (let ((index (get-text-property (line-beginning-position) 'bufferlo-snipe-index)))
    (bufferlo-snipe--delete-rows index index)))

(defun bufferlo-snipe-delete-and-keep-file ()
  "Kill the highlighted buffer while retaining file entries as dormant rows.
Non-file buffers have no dormant representation and are removed like `dd'."
  (interactive)
  (let* ((entry (bufferlo-snipe--entry-at-point))
         (index (get-text-property (line-beginning-position)
                                   'bufferlo-snipe-index))
         (locals (bufferlo-buffer-list bufferlo-snipe--origin-frame))
         (buffer (bufferlo-snipe--entry-buffer entry locals)))
    (when (or (null buffer) (kill-buffer buffer))
      (if (eq (plist-get entry :kind) 'file)
          (progn
            (bufferlo-snipe--set-registry bufferlo-snipe--origin-frame
                                          bufferlo-snipe--entries)
            (bufferlo-snipe--render)
            (goto-char (point-min))
            (forward-line (min index (1- (length bufferlo-snipe--entries)))))
        (bufferlo-snipe-delete)))))

(defun bufferlo-snipe-insert-state ()
  "Return the menu to its direct-hint Evil insert state."
  (interactive)
  (if (fboundp 'evil-insert-state)
      (evil-insert-state)
    (message "Evil is not available")))

(defvar bufferlo-snipe-mode-map
  (let ((map (make-sparse-keymap)))
    (define-key map (kbd "RET") #'bufferlo-snipe-open)
    (define-key map (kbd "H") #'bufferlo-snipe-open-horizontal)
    (define-key map (kbd "V") #'bufferlo-snipe-open-vertical)
    (define-key map (kbd "C-g") #'bufferlo-snipe-cancel)
    map)
  "Base keymap for `bufferlo-snipe-mode'.")

(define-derived-mode bufferlo-snipe-mode special-mode "Bufferlo-Snipe"
  "Major mode for the Bufferlo Snipe/Harpoon menu."
  (setq-local truncate-lines t
              mode-line-format nil
              ;; Keep every requested frame line available for a buffer row.
              ;; The former help header reduced small menus to only a couple
              ;; of visible candidates and visually covered the first rows.
              header-line-format nil
              tab-line-format nil
              cursor-type 'box
              scroll-margin 0)
  (add-hook 'pre-command-hook #'bufferlo-snipe--redirect-generic-quit nil t)
  (hl-line-mode 1))

(defun bufferlo-snipe--setup-evil-keys ()
  "Install modal menu bindings after Evil is available."
  (when (fboundp 'evil-set-initial-state)
    (evil-set-initial-state 'bufferlo-snipe-mode 'insert)
    (evil-define-key* 'normal bufferlo-snipe-mode-map
      (kbd "j") #'bufferlo-snipe-next-line
      (kbd "k") #'bufferlo-snipe-previous-line
      (kbd "gg") #'bufferlo-snipe-first-line
      (kbd "G") #'bufferlo-snipe-last-line
      (kbd "J") #'bufferlo-snipe-move-down
      (kbd "K") #'bufferlo-snipe-move-up
      (kbd "d") #'bufferlo-snipe-delete-operator
      (kbd "D") #'bufferlo-snipe-delete-and-keep-file
      (kbd "RET") #'bufferlo-snipe-open
      (kbd "H") #'bufferlo-snipe-open-horizontal
      (kbd "V") #'evil-visual-line
      (kbd "i") #'bufferlo-snipe-insert-state
      (kbd "<escape>") #'bufferlo-snipe-cancel)
    (evil-define-key* 'visual bufferlo-snipe-mode-map
      (kbd "d") #'bufferlo-snipe-delete-operator)
    (evil-define-key* 'insert bufferlo-snipe-mode-map
      (kbd "RET") #'bufferlo-snipe-open
      (kbd "H") #'bufferlo-snipe-open-horizontal
      (kbd "V") #'bufferlo-snipe-open-vertical
      (kbd "C-g") #'bufferlo-snipe-cancel)))

(with-eval-after-load 'evil
  (evil-define-operator bufferlo-snipe-delete-operator (beg end type)
    "Delete all menu entries touched by the Evil range BEG to END."
    :repeat nil
    (let* ((first (save-excursion (goto-char beg) (line-number-at-pos)))
           (last (save-excursion
                   (goto-char (if (> end beg) (1- end) end))
                   (line-number-at-pos))))
      (bufferlo-snipe--delete-rows (1- first) (1- last))))
  (bufferlo-snipe--setup-evil-keys))

(defun bufferlo-snipe--child-frame-supported-p (frame)
  "Return non-nil when FRAME can host a graphical child frame."
  (and (display-graphic-p frame)
       (not (frame-parameter frame 'parent-frame))))

(defun bufferlo-snipe--display (buffer width height parent)
  "Display BUFFER at WIDTH by HEIGHT, centered over PARENT."
  (if (bufferlo-snipe--child-frame-supported-p parent)
      (let* ((frame
              (make-frame
               `((parent-frame . ,parent)
                 (minibuffer . nil) (fullscreen . nil)
                 (name . "bufferlo-snipe") (undecorated . t)
                 (internal-border-width . 8) (child-frame-border-width . 1)
                 (width . ,width) (height . ,height)
                 (visibility . nil) (menu-bar-lines . 0) (tool-bar-lines . 0)
                 (tab-bar-lines . 0)
                 (vertical-scroll-bars . nil) (horizontal-scroll-bars . nil)
                 (left-fringe . 4) (right-fringe . 4)
                 (no-other-frame . t) (desktop-dont-save . t))))
             (window (frame-root-window frame)))
        (set-window-buffer window buffer)
        ;; Window parameters win over global mode/header/tab-line packages.
        ;; Use `none' instead of merely relying on buffer-local nil values so
        ;; no bufferline can be injected over the candidate rows.
        (set-window-parameter window 'mode-line-format 'none)
        (set-window-parameter window 'header-line-format 'none)
        (set-window-parameter window 'tab-line-format 'none)
        ;; Frame character height can include internal UI lines inherited from
        ;; the user's defaults.  Grow by the measured shortfall so HEIGHT is
        ;; the number of candidate rows that are actually visible.
        (let ((missing (- height (window-body-height window))))
          (when (> missing 0)
            (set-frame-height frame (+ (frame-height frame) missing))))
        (set-frame-position
         frame
         (max 0 (/ (- (frame-pixel-width parent) (frame-pixel-width frame)) 2))
         (max 0 (/ (- (frame-pixel-height parent) (frame-pixel-height frame)) 2)))
        (make-frame-visible frame)
        (select-frame-set-input-focus frame)
        (cons frame window))
    (let ((window (display-buffer-pop-up-window
                   buffer `((window-height . ,height)
                            (window-parameters
                             (mode-line-format . none)
                             (header-line-format . none)
                             (tab-line-format . none))))))
      (select-window window)
      (cons nil window))))

;;;###autoload
(defun bufferlo-snipe ()
  "Open the ordered, direct-hint menu for this Bufferlo frame."
  (interactive)
  (bufferlo--warn)
  (let* ((origin-frame (selected-frame))
         (origin-window (selected-window))
         (local-buffers (bufferlo-buffer-list origin-frame))
         (entries (bufferlo-snipe--reconcile origin-frame local-buffers)))
    (unless entries
      (user-error "This Bufferlo frame has no local buffers"))
    (let ((buffer (generate-new-buffer " *bufferlo-snipe*")))
      (with-current-buffer buffer
        (bufferlo-snipe-mode)
        (setq bufferlo-snipe--entries entries
              bufferlo-snipe--origin-frame origin-frame
              bufferlo-snipe--origin-window origin-window)
        (bufferlo-snipe--render))
      (let* ((longest
              (with-current-buffer buffer
                (apply #'max 1
                       (mapcar #'string-width
                               (split-string (buffer-string) "\n" t)))))
             ;; Harpoon uses its width ratio as the actual popup width.  Keep
             ;; enough room for unusually long rendered rows, but never shrink
             ;; a short list down to its content width.
             (ratio-width (max 40 (floor (* (frame-width origin-frame)
                                             bufferlo-snipe-width-ratio))))
             (width (min (max 10 (- (frame-width origin-frame) 4))
                         (max ratio-width (+ longest 2))))
             (height (max 1 (min bufferlo-snipe-max-height (length entries))))
             (display (bufferlo-snipe--display buffer width height origin-frame)))
        (with-current-buffer buffer
          (setq bufferlo-snipe--menu-frame (car display)
                bufferlo-snipe--menu-window (cdr display)))
        (with-selected-window (cdr display)
          (goto-char (with-current-buffer buffer (point)))
          (when (fboundp 'evil-insert-state)
            (evil-insert-state)))))))

(defun bufferlo-snipe--rename-registry (old-name new-name)
  "Move persisted ordering from OLD-NAME to NEW-NAME."
  (bufferlo-snipe--load-state)
  (when-let ((old (assoc old-name bufferlo-snipe--registries)))
    (setq bufferlo-snipe--registries
          (assoc-delete-all new-name bufferlo-snipe--registries))
    (setcar old new-name)
    (bufferlo-snipe--save-state)))

(with-eval-after-load 'bufferlo
  (unless (advice-member-p #'bufferlo-snipe--rename-registry
                           #'bufferlo--rename-frame-bookmark)
    (advice-add #'bufferlo--rename-frame-bookmark :after
                #'bufferlo-snipe--rename-registry)))

(provide 'bufferlo-snipe)
;;; bufferlo-snipe.el ends here
