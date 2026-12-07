;;; dforderless-dired-relative-picker.el --- fd + Wdired picker -*- lexical-binding: t; -*-

;;; Commentary:

;; `dforderless-dired-relative-picker' pairs a small persistent "Find: "
;; filter buffer with a real, recursively populated `fd'-backed Dired buffer
;; beneath `default-directory'.  Typing in the filter narrows the results
;; live with Orderless.  The results buffer can be switched into Wdired
;; (`gr') to rename entries with Evil and save; renames stay restricted to
;; the final path element (`wdired-basename-only') and are synchronized
;; through the Obsidian CLI transaction exactly like every other House
;; mutation (`house-obsidian-sync').
;;
;; The listing itself uses a dedicated column layout: each entry's relative
;; path is split into a left-aligned path prefix and a final path element
;; that lines up in its own column across every row, followed by the
;; permission string, size, and modification time (Dirvish's existing
;; `file-modes', `file-size', and `file-time' attributes).
;;
;; This file is self-contained: it depends on, but does not modify,
;; `dforderless.el' (for the Minifiles-aware search root),
;; `wdired-basename-only.el', and `house-obsidian-sync.el'.

;;; Code:

(require 'cl-lib)
(require 'dired)
(require 'dforderless)
(require 'dirvish-fd)
(require 'dirvish-narrow)
(require 'house-obsidian-sync)
(require 'orderless)
(require 'subr-x)
(require 'wdired)
(require 'wdired-basename-only)

(declare-function evil-define-key* "evil-core" (state keymap key def &rest bindings))
(declare-function evil-insert-state "evil-states" ())
(declare-function evil-make-overriding-map "evil-core" (keymap &optional state copy))

;; When invoked through Minifiles' `minifiles--buffer-commands' routing, this
;; picker's UI outlives the command that creates it (it is a persistent
;; workspace, not a blocking minibuffer read).  Setting this dynamic variable
;; to the query buffer tells `minifiles--route-command' to defer finishing
;; the route until that buffer is killed, exactly like a Bufferlo Snipe menu.
;; Outside of Minifiles routing this variable simply has no reader and is a
;; no-op.
(defvar minifiles--route-async-buffer)

(defgroup dforderless-dired-relative-picker nil
  "Live `fd' + Evil \"Find:\" filter over a Wdired-editable Dired buffer."
  :group 'dirvish)

(defcustom dforderless-dired-relative-picker-debounce 0.15
  "Seconds to wait after query changes before refreshing the results."
  :type 'number
  :group 'dforderless-dired-relative-picker)

(defvar dforderless-dired-relative-picker--active-query-buffer nil
  "Query buffer belonging to the most recently created picker workspace.")

(defvar-local dforderless-dired-relative-picker--result-buffer nil)
(defvar-local dforderless-dired-relative-picker--query-buffer nil)
(defvar-local dforderless-dired-relative-picker--refresh-timer nil)
(defvar-local dforderless-dired-relative-picker--root nil)
(defvar-local dforderless-dired-relative-picker--last-error nil)
(defvar-local dforderless-dired-relative-picker--cleaning-up nil)
(defvar-local dforderless-dired-relative-picker--marks nil)
(defvar-local dforderless-dired-relative-picker--prompt-overlay nil)
(defvar-local dforderless-dired-relative-picker--max-prefix-width 0)

(defconst dforderless-dired-relative-picker-column-gap 2
  "Spaces between the path-prefix column and the final-path-element column.")

;;;; Path-prefix / final-path-element column alignment

(defun dforderless-dired-relative-picker--prefix-length (name)
  "Return the length of NAME's path prefix, ending just after its last slash.
Return 0 when NAME (a relative or absolute path) has no directory
component.  This is the same last-slash boundary rule used by
`dired-basename-navigation.el' and `wdired-basename-only.el'."
  (let ((slash (cl-position ?/ name :from-end t)))
    (if slash (1+ slash) 0)))

(defun dforderless-dired-relative-picker--column-pad (prefix-len)
  "Return spaces needed after a PREFIX-LEN path so basenames share a column."
  (+ dforderless-dired-relative-picker-column-gap
     (max 0 (- dforderless-dired-relative-picker--max-prefix-width
               prefix-len))))

(defun dforderless-dired-relative-picker--compute-max-prefix-width ()
  "Return the widest path-prefix length among entries in the current buffer."
  (let ((max-width 0))
    (save-excursion
      (goto-char (point-min))
      (while (not (eobp))
        (let ((beg (dired-move-to-filename)))
          (when beg
            (let* ((end (dired-move-to-end-of-filename t))
                   (name (buffer-substring-no-properties beg end)))
              (setq max-width
                    (max max-width
                         (dforderless-dired-relative-picker--prefix-length
                          name))))))
        (forward-line 1)))
    max-width))

(defun dforderless-dired-relative-picker--refresh-max-prefix-width ()
  "Recompute the cached path-prefix column width for the current buffer."
  (setq dforderless-dired-relative-picker--max-prefix-width
        (dforderless-dired-relative-picker--compute-max-prefix-width)))

(dirvish-define-attribute dforderless-relative-path
  "Split each fd result into aligned path-prefix and final-path-element columns.
The parent path is dimmed and padded to the widest prefix in the listing,
plus a fixed gap, so every final path element starts in the same column.
The overlay is display-only; the underlying buffer text (and therefore
Wdired's rename logic) is untouched.  Point is kept out of the parent-path
portion separately by `dforderless-dired-relative-picker--clamp-to-basename'."
  :when (and dired-hide-details-mode (dirvish-prop :fd-info))
  (let* ((prefix-len (dforderless-dired-relative-picker--prefix-length f-str))
         (pad (dforderless-dired-relative-picker--column-pad prefix-len))
         (padding (make-string pad ?\s))
         overlays)
    (if (zerop prefix-len)
        (let ((gap (make-overlay f-beg f-beg)))
          (overlay-put gap 'before-string padding)
          (push gap overlays))
      (let ((prefix (make-overlay f-beg (+ f-beg prefix-len))))
        (overlay-put prefix 'face 'shadow)
        (overlay-put prefix 'display
                     (concat (substring-no-properties f-str 0 prefix-len)
                             padding))
        (push prefix overlays)))
    `(ovs . ,overlays)))

(defun dforderless-dired-relative-picker--basename-bounds ()
  "Return (BASENAME-START . FILENAME-END) for the current line, or nil.
BASENAME-START is the position just after the last slash of the line's
displayed relative path, i.e. the start of its final path element.
FILENAME-END excludes any `-F' classifier, matching
`dired-move-to-end-of-filename'.  Return nil on lines with no filename, such
as headers and subdirectory lines."
  (when-let* ((begin (dired-move-to-filename))
              (end (progn (dired-move-to-end-of-filename t) (point))))
    (let ((name (buffer-substring-no-properties begin end)))
      (cons (+ begin (dforderless-dired-relative-picker--prefix-length name))
            end))))

(defun dforderless-dired-relative-picker--clamp-point ()
  "Move point onto the current row's final path element when it has left it.
Return the position point was moved to, or nil when this row has no
filename.  Evil motions, Dirvish's filename-start snap, and line-start
commands such as `0' all land here."
  (when-let* ((bounds (save-excursion
                        (dforderless-dired-relative-picker--basename-bounds))))
    (cond ((< (point) (car bounds)) (goto-char (car bounds)))
          ((> (point) (cdr bounds)) (goto-char (cdr bounds)))
          (t (point)))))

(defun dforderless-dired-relative-picker--clamp-to-basename (window)
  "Keep WINDOW's point on the final path element after every command.
Runs from `pre-redisplay-functions' *after* Dirvish's own redisplay hook,
which would otherwise snap point back to the start of the full relative
path whenever `dirvish-hide-cursor' is in effect."
  (with-current-buffer (window-buffer window)
    (save-excursion
      (goto-char (window-point window))
      (when-let* ((pos (dforderless-dired-relative-picker--clamp-point)))
        (set-window-point window pos)))
    (when (eq window (selected-window))
      (dforderless-dired-relative-picker--clamp-point))))

(defun dforderless-dired-relative-picker-beginning-of-basename ()
  "Move to the start of this row's final path element."
  (interactive)
  (if-let* ((bounds (save-excursion
                      (dforderless-dired-relative-picker--basename-bounds))))
      (goto-char (car bounds))
    (user-error "No filename on this line")))

(defun dforderless-dired-relative-picker-end-of-basename ()
  "Move to the last character of this row's final path element."
  (interactive)
  (if-let* ((bounds (save-excursion
                      (dforderless-dired-relative-picker--basename-bounds))))
      (progn
        (goto-char (cdr bounds))
        (when (and (not (bolp))
                   (not (eq (char-before) ?\n)))
          (backward-char)))
    (user-error "No filename on this line")))

;;;; Persistent "Find: " query buffer

(defun dforderless-dired-relative-picker--query ()
  "Return the current one-line query without text properties."
  (buffer-substring-no-properties (point-min) (point-max)))

(defun dforderless-dired-relative-picker--header-line ()
  "Build the header line for the current query buffer."
  (concat
   (propertize " Find " 'face 'mode-line-emphasis)
   (format "below %s"
           (abbreviate-file-name dforderless-dired-relative-picker--root))
   (if dforderless-dired-relative-picker--last-error
       (propertize (format "  [%s]" dforderless-dired-relative-picker--last-error)
                   'face 'error)
     "")
   (propertize "    S-TAB: switch to results" 'face 'shadow)))

(defun dforderless-dired-relative-picker--case-fold-p (regexps)
  "Return non-nil when every regexp in REGEXPS contains no uppercase text."
  (cl-every (lambda (regexp) (isearch-no-upper-case-p regexp t)) regexps))

(defun dforderless-dired-relative-picker--clear-result ()
  "Clear the generated entries in the current Dirvish fd result buffer."
  (setq dired-subdir-alist (list (car (reverse dired-subdir-alist))))
  (let ((buffer-read-only nil))
    (buffer-disable-undo)
    (delete-region (goto-char (dirvish-prop :content-begin)) (point-max))
    (buffer-enable-undo)))

(defun dforderless-dired-relative-picker--enable-match-highlighting ()
  "Enable Dirvish's narrow-match attribute in the current result buffer."
  (let ((attributes (mapcar #'car (dirvish-prop :attrs))))
    (unless (memq 'narrow-match attributes)
      (dirvish-prop :attrs
        (dirvish--attrs-expand (cons 'narrow-match attributes))))))

(defun dforderless-dired-relative-picker--apply-query (query-buffer query)
  "Apply QUERY from QUERY-BUFFER to its paired Dirvish result buffer."
  (when (buffer-live-p query-buffer)
    (with-current-buffer query-buffer
      (setq dforderless-dired-relative-picker--refresh-timer nil)
      (when (and (buffer-live-p dforderless-dired-relative-picker--result-buffer)
                 (not (active-minibuffer-window))
                 (not (with-current-buffer
                          dforderless-dired-relative-picker--result-buffer
                        (eq major-mode 'wdired-mode))))
        (condition-case err
            (let* ((compiled (cdr (orderless-compile query)))
                   (case-fold
                    (dforderless-dired-relative-picker--case-fold-p compiled))
                   (result dforderless-dired-relative-picker--result-buffer))
              (setq dforderless-dired-relative-picker--last-error nil)
              (force-mode-line-update)
              (with-current-buffer result
                (setq dforderless-dired-relative-picker--marks
                      (dired-remember-marks (point-min) (point-max)))
                (dirvish-prop :narrow-info (list query compiled case-fold))
                (dforderless-dired-relative-picker--clear-result)
                (dirvish-fd--start-proc)))
          (invalid-regexp
           (setq dforderless-dired-relative-picker--last-error
                 (error-message-string err))
           (force-mode-line-update)))))))

(defun dforderless-dired-relative-picker--schedule-refresh (&rest _ignored)
  "Schedule a refresh after the current query buffer changes."
  (when (save-excursion (goto-char (point-min)) (search-forward "\n" nil t))
    (let ((inhibit-modification-hooks t))
      (subst-char-in-region (point-min) (point-max) ?\n ?\s)))
  (when (buffer-live-p dforderless-dired-relative-picker--result-buffer)
    (when (timerp dforderless-dired-relative-picker--refresh-timer)
      (cancel-timer dforderless-dired-relative-picker--refresh-timer))
    (setq dforderless-dired-relative-picker--refresh-timer
          (run-with-idle-timer
           dforderless-dired-relative-picker-debounce nil
           #'dforderless-dired-relative-picker--apply-query
           (current-buffer) (dforderless-dired-relative-picker--query)))))

(defun dforderless-dired-relative-picker-toggle-focus ()
  "Toggle focus between the paired query and Dired result buffers."
  (interactive)
  (let ((target (if (derived-mode-p 'dforderless-dired-relative-picker-query-mode)
                     dforderless-dired-relative-picker--result-buffer
                   dforderless-dired-relative-picker--query-buffer)))
    (unless (buffer-live-p target)
      (user-error "The paired picker buffer no longer exists"))
    (if-let* ((window (get-buffer-window target (selected-frame))))
        (select-window window)
      (if (with-current-buffer target
            (derived-mode-p 'dforderless-dired-relative-picker-query-mode))
          (dforderless-dired-relative-picker--display-query
           target (selected-window))
        (pop-to-buffer target)))
    (when (derived-mode-p 'dforderless-dired-relative-picker-query-mode)
      (setq buffer-read-only nil)
      (when (fboundp 'evil-insert-state) (evil-insert-state))
      (dforderless-dired-relative-picker--schedule-refresh))))

(defun dforderless-dired-relative-picker--before-wdired (&rest _)
  "Stop asynchronous insertion before editing a live result with Wdired."
  (when (bound-and-true-p dforderless-dired-relative-picker-results-mode)
    (when-let* ((process (get-buffer-process "*dirvish-fd*"))
                ((eq (process-get process 'target) (current-buffer))))
      (delete-process process))))

(with-eval-after-load 'wdired
  (advice-add 'wdired-change-to-wdired-mode :before
              #'dforderless-dired-relative-picker--before-wdired))

(defvar-keymap dforderless-dired-relative-picker-query-mode-map
  :doc "Keymap for the persistent relative fd + Wdired picker query."
  "<backtab>" #'dforderless-dired-relative-picker-toggle-focus
  "S-TAB" #'dforderless-dired-relative-picker-toggle-focus
  "RET" #'dforderless-dired-relative-picker-toggle-focus)

(define-derived-mode dforderless-dired-relative-picker-query-mode fundamental-mode
  "Find"
  "Major mode for the persistent relative fd + Wdired picker query."
  (setq-local buffer-read-only nil
              mode-line-format nil
              truncate-lines t
              cursor-type 'bar
              header-line-format
              '(:eval (dforderless-dired-relative-picker--header-line)))
  (setq-local dforderless-dired-relative-picker--prompt-overlay
              (make-overlay (point-min) (point-min) nil nil t))
  (overlay-put dforderless-dired-relative-picker--prompt-overlay 'before-string
               (propertize "Find: " 'face 'minibuffer-prompt))
  (overlay-put dforderless-dired-relative-picker--prompt-overlay 'evaporate nil)
  (add-hook 'after-change-functions
            #'dforderless-dired-relative-picker--schedule-refresh nil t)
  (add-hook 'kill-buffer-hook
            #'dforderless-dired-relative-picker--query-killed nil t))

(defvar-keymap dforderless-dired-relative-picker-results-mode-map
  :doc "Keymap active in relative fd + Wdired picker result buffers."
  "<backtab>" #'dforderless-dired-relative-picker-toggle-focus
  "S-TAB" #'dforderless-dired-relative-picker-toggle-focus)

(defvar dforderless-dired-relative-picker-results-mode)

(defun dforderless-dired-relative-picker--restore-marks ()
  "Restore marks after a live result scan finishes."
  (when dforderless-dired-relative-picker-results-mode
    (let ((inhibit-read-only t))
      (dired-mark-remembered dforderless-dired-relative-picker--marks))))

(defun dforderless-dired-relative-picker--after-refresh ()
  "Update the alignment cache, restore marks, and redraw path columns."
  (dforderless-dired-relative-picker--refresh-max-prefix-width)
  (dforderless-dired-relative-picker--restore-marks)
  (when-let* ((window (get-buffer-window (current-buffer) t)))
    (dirvish--render-attrs window)))

(define-minor-mode dforderless-dired-relative-picker-results-mode
  "Mark a Dired buffer as the result side of a relative fd + Wdired picker."
  :lighter " FdPicker"
  :keymap dforderless-dired-relative-picker-results-mode-map
  (if dforderless-dired-relative-picker-results-mode
      (progn
        (add-hook 'pre-redisplay-functions
                  #'dforderless-dired-relative-picker--clamp-to-basename
                  90 t)
        (add-hook 'kill-buffer-hook
                  #'dforderless-dired-relative-picker--result-killed nil t)
        (add-hook 'dirvish-fd-setup-hook
                  #'dforderless-dired-relative-picker--after-refresh nil t))
    (remove-hook 'pre-redisplay-functions
                 #'dforderless-dired-relative-picker--clamp-to-basename t)
    (remove-hook 'kill-buffer-hook
                 #'dforderless-dired-relative-picker--result-killed t)
    (remove-hook 'dirvish-fd-setup-hook
                 #'dforderless-dired-relative-picker--after-refresh t)))

(defun dforderless-dired-relative-picker--query-killed ()
  "Detach the result buffer when its query buffer is killed."
  (when (timerp dforderless-dired-relative-picker--refresh-timer)
    (cancel-timer dforderless-dired-relative-picker--refresh-timer))
  (set-buffer-modified-p nil)
  (unless dforderless-dired-relative-picker--cleaning-up
    (when (buffer-live-p dforderless-dired-relative-picker--result-buffer)
      (with-current-buffer dforderless-dired-relative-picker--result-buffer
        (setq dforderless-dired-relative-picker--query-buffer nil)
        (dforderless-dired-relative-picker-results-mode -1)))
    (when (eq dforderless-dired-relative-picker--active-query-buffer
              (current-buffer))
      (setq dforderless-dired-relative-picker--active-query-buffer nil))))

(defun dforderless-dired-relative-picker--result-killed ()
  "Kill the small query buffer when its result buffer is killed."
  (unless dforderless-dired-relative-picker--cleaning-up
    (when (buffer-live-p dforderless-dired-relative-picker--query-buffer)
      (with-current-buffer dforderless-dired-relative-picker--query-buffer
        (let ((dforderless-dired-relative-picker--cleaning-up t))
          (setq dforderless-dired-relative-picker--active-query-buffer nil)
          (kill-buffer (current-buffer)))))))

(with-eval-after-load 'evil
  ;; This is a function, unlike `evil-define-key', so it can safely live in
  ;; `with-eval-after-load' without being evaluated as an unexpanded macro.
  (evil-define-key* '(normal motion insert)
                     dforderless-dired-relative-picker-query-mode-map
                     (kbd "<backtab>") #'dforderless-dired-relative-picker-toggle-focus
                     (kbd "S-TAB") #'dforderless-dired-relative-picker-toggle-focus
                     (kbd "RET") #'dforderless-dired-relative-picker-toggle-focus)
  (evil-define-key* '(normal motion)
                     dforderless-dired-relative-picker-results-mode-map
                     (kbd "<backtab>") #'dforderless-dired-relative-picker-toggle-focus
                     (kbd "S-TAB") #'dforderless-dired-relative-picker-toggle-focus
                     (kbd "0") #'dforderless-dired-relative-picker-beginning-of-basename
                     (kbd "^") #'dforderless-dired-relative-picker-beginning-of-basename
                     (kbd "_") #'dforderless-dired-relative-picker-beginning-of-basename
                     (kbd "g^") #'dforderless-dired-relative-picker-beginning-of-basename
                     (kbd "$") #'dforderless-dired-relative-picker-end-of-basename))

(with-eval-after-load 'evil
  ;; `evil-make-overriding-map' keeps these bindings reachable ahead of
  ;; whatever the current major mode supplies, so `S-TAB' keeps working
  ;; whether the results buffer is currently Dired or Wdired.
  (evil-make-overriding-map
   dforderless-dired-relative-picker-query-mode-map 'insert)
  (evil-make-overriding-map
   dforderless-dired-relative-picker-query-mode-map 'normal)
  (evil-make-overriding-map
   dforderless-dired-relative-picker-results-mode-map 'normal)
  (evil-make-overriding-map
   dforderless-dired-relative-picker-results-mode-map 'motion))

(defun dforderless-dired-relative-picker--prepare-result (result query switches)
  "Pair RESULT with QUERY and configure it with SWITCHES and the picker UI."
  (with-current-buffer result
    ;; `dirvish-fd-noselect' can reuse a buffer.  Always reset the arguments
    ;; and attributes so repeated invocations cannot retain stale state.
    (dirvish-fd--argparser nil switches)
    (dirvish-prop :narrow-info (list "" nil t))
    (setq-local dirvish-attributes
                '(dforderless-relative-path file-modes file-size file-time))
    (dirvish-prop :attrs (dirvish--attrs-expand dirvish-attributes))
    ;; This picker's own attribute -- the aligned path-prefix/basename split
    ;; -- and the other Dirvish attributes above all require the native
    ;; `ls -l' detail columns to be hidden.  A bare `dirvish-fd' session (no
    ;; full Dirvish layout) does not always toggle this on its own; force it
    ;; explicitly so the picker's columns render every time.
    (dired-hide-details-mode 1)
    ;; Dirvish's default hidden cursor also snaps point to
    ;; `dired-move-to-filename', i.e. the start of the path prefix.  Keep the
    ;; cursor visible on the final path element instead.
    (setq-local dirvish-hide-cursor nil)
    (dirvish--maybe-toggle-cursor 'box)
    (dforderless-dired-relative-picker--enable-match-highlighting)
    (setq-local dforderless-dired-relative-picker--query-buffer query)
    (dforderless-dired-relative-picker-results-mode 1)
    (dforderless-dired-relative-picker--clear-result)
    (dirvish-fd--start-proc)))

(defun dforderless-dired-relative-picker--make-query-buffer (root result)
  "Create and return a query buffer for ROOT paired with RESULT."
  (let ((buffer (generate-new-buffer "*Find (fd + Wdired)*")))
    (with-current-buffer buffer
      (dforderless-dired-relative-picker-query-mode)
      (setq-local dforderless-dired-relative-picker--root root
                  dforderless-dired-relative-picker--result-buffer result))
    buffer))

(defun dforderless-dired-relative-picker--display-query (query result-window)
  "Display QUERY in a small window above RESULT-WINDOW."
  (let ((query-window (split-window result-window -4 'above)))
    (set-window-buffer query-window query)
    (set-window-dedicated-p query-window t)
    (set-window-margins query-window 1 0)
    (set-window-parameter query-window 'no-other-window nil)
    (select-window query-window)
    (goto-char (point-max))
    (when (fboundp 'evil-insert-state)
      (evil-insert-state))))

;;;; Entry point

(defun dforderless-dired-relative-picker--switches ()
  "Return the `fd' switches used by this picker: files and directories."
  '("--type=file" "--type=directory"))

(defun dforderless-dired-relative-picker--start (root)
  "Start a live fd + Wdired picker workspace rooted at ROOT."
  (let* ((switches (dforderless-dired-relative-picker--switches))
         (dirvish-fd-switches (string-join switches " ")))
    (unless (file-directory-p root)
      (user-error "Search root is not a directory: %s" root))
    (unless (executable-find "fd")
      (user-error "This picker requires the `fd' executable"))
    (when (buffer-live-p dforderless-dired-relative-picker--active-query-buffer)
      (when-let* ((window (get-buffer-window
                           dforderless-dired-relative-picker--active-query-buffer)))
        (when (window-parent window) (delete-window window)))
      (kill-buffer dforderless-dired-relative-picker--active-query-buffer))
    (dirvish-fd root "")
    (let* ((dv (dirvish-curr))
           (result (cdr (dv-index dv)))
           (result-window (or (get-buffer-window result) (dv-root-window dv)))
           (query (dforderless-dired-relative-picker--make-query-buffer
                   root result)))
      (setq dforderless-dired-relative-picker--active-query-buffer query)
      (dforderless-dired-relative-picker--prepare-result result query switches)
      (dforderless-dired-relative-picker--display-query query result-window)
      (when (boundp 'minifiles--route-async-buffer)
        (setq minifiles--route-async-buffer query)))))

;;;###autoload
(defun dforderless-dired-relative-picker ()
  "Live `fd' + Evil \"Find:\" filter over a Wdired-editable Dired buffer.
Results are a real, recursively populated Dired buffer beneath
`default-directory' (Minifiles-aware via `dforderlessmv--relative-root').
Switch into Wdired (`gr') to rename entries with Evil and save; renames are
restricted to the final path element and synchronized through the Obsidian
CLI transaction exactly like every other House mutation.  `S-TAB' toggles
focus between this filter and the results/Wdired buffer at any point."
  (interactive)
  (dforderless-dired-relative-picker--start (dforderlessmv--relative-root)))

(defvar minifiles--buffer-commands)
(with-eval-after-load 'minifiles
  (add-to-list 'minifiles--buffer-commands 'dforderless-dired-relative-picker))

(provide 'dforderless-dired-relative-picker)
;;; dforderless-dired-relative-picker.el ends here
