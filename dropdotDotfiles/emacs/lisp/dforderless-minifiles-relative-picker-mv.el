;;; dforderless-minifiles-relative-picker-mv.el --- Single-pane fd move picker -*- lexical-binding: t; -*-

;;; Commentary:
;; A minibuffer filter over one minifiles buffer.  Only displayed rows enter
;; the edit baseline: an fd filter can never imply filesystem deletion.
;; Marks use absolute paths and survive filtering.  Writes leave the filter
;; minibuffer before running the existing minifiles transaction machinery.

;;; Code:
(require 'cl-lib)
(require 'orderless-jesh-slash-paths)
(require 'minifiles)
(require 'orderless)
(require 'subr-x)
(require 'avl-tree)

(declare-function dforderlessmv--relative-root "dforderless" ())
(declare-function orderless-jumper-open "orderless-jumper-picker" (path))
(declare-function my-file-flow-open-house-sidebar "my-file-flow" ())
(declare-function evil-define-key* "evil-core" (state keymap key def &rest bindings))
(declare-function evil-exit-visual-state "evil-states" ())

(defgroup dforderless-minifiles-relative-picker-mv nil
  "Single-pane recursive file operations." :group 'minifiles)
(defcustom dforderless-minifiles-relative-picker-mv-debounce 0.15
  "Seconds after the last query edit before filtering results." :type 'number)
(defcustom dfm-work-budget 0.008
  "Soft time budget in seconds for one picker work batch." :type 'number)
(defcustom dfm-refresh-interval 0.05
  "Minimum interval in seconds between partial result publications." :type 'number)

(cl-defstruct (dfm--state (:constructor dfm--state-create))
  root session buffer window minibuffer process timer (generation 0)
  (stage 'source) (query "") (source-query "") source-point sources
  marks deleted entries candidates error focus-results reading closing ready loaded
  (filter-mode 'names) secondary (secondary-query "") secondary-data
  secondary-status path-filter directory-only prompt-label sort sort-enabled depth-sort
  cursor resume-cursor metadata candidate-tail seen job work-timer
  scan-timer (query-generation 0) secondary-pending working)

(cl-defstruct (dfm--candidate (:constructor dfm--candidate-create))
  path relative basename prefix depth kind signature sort-spec sort-key
  highlight-query highlight-text)
(cl-defstruct (dfm--job (:constructor dfm--job-create))
  revision compiled basename-query predicate sort depth-sort pending tree members
  (count 0) (published-count -1) (last-publish 0) iterator phase cursor
  selected viewport window-point display-tree row-markers updates)
(defvar dfm-picker-prompt-label nil
  "Selection label supplied by an embedding flow for its next picker.")
(defvar dfm-picker-sort-enabled nil
  "Non-nil lets an embedding flow offer Oil-compatible `gs' sorting.")
(defvar dfm-picker-depth-sort nil
  "Non-nil sorts by final-component query match, then shallower paths.")
(defvar dfm-picker-select-marked nil
  "When non-nil, source RET returns all marked paths as a list.
Unmarked selections and destination selections still return one path.")
(defvar dfm-picker-initial-query nil
  "Initial names-filter text supplied by an embedding flow.")
(defvar dfm-picker-last-query nil
  "Names-filter text returned to an embedding flow when the picker exits.")
(defvar dfm-picker-initial-filter-state nil
  "Initial picker plist: filters, :selected-path and optional :branch.
When non-nil, this takes precedence over `dfm-picker-initial-query'.")
(defvar dfm-picker-last-filter-state nil
  "Filter plist returned to an embedding flow when the picker exits.")
(defvar-local dfm--state nil)

(defun dfm--capture-filter-input (state)
  "Save STATE's live minibuffer text, even when a results pane has focus."
  (when-let ((buffer (dfm--state-minibuffer state)))
    (when (buffer-live-p buffer)
      (with-current-buffer buffer
        (when (and (minibufferp) (eq dfm--state state))
          (if (eq (dfm--state-filter-mode state) 'secondary)
              (setf (dfm--state-secondary-query state) (minibuffer-contents-no-properties))
            (setf (dfm--state-query state) (minibuffer-contents-no-properties))))))))

(defun dfm--filter-snapshot (state)
  "Return STATE's filters and focused entry, without live picker resources."
  (append (list :query (dfm--state-query state)
                :secondary-query (dfm--state-secondary-query state)
                :filter-mode (dfm--state-filter-mode state))
          (or (dfm--state-cursor state) (dfm--cursor-snapshot state))))

(defun dfm--cursor-snapshot (state)
  "Save the identified visible row and entered columns in STATE."
  (when-let ((session (dfm--state-session state)))
    (let ((path (dfm--selected-path state))
          (branch (cl-subseq (minifiles--session-branch session)
                             0 (1+ (minifiles--session-focus session)))))
      (append (when path (list :selected-path path))
              (unless (equal branch (list (dfm--state-root state)))
                (list :branch (copy-sequence branch)))))))

(defun dfm--restore-cursor (state)
  "Restore STATE's saved row once its filtered results are available."
  (when-let ((cursor (dfm--state-resume-cursor state)))
    (let* ((session (dfm--state-session state))
           (branch (plist-get cursor :branch))
           (path (plist-get cursor :selected-path))
           (root-buffer (dfm--state-buffer state))
           (can-enter (and branch (cl-every #'file-directory-p branch)
                           (or (dfm--state-directory-only state)
                               (and (equal (car branch) (dfm--state-root state))
                                    (with-current-buffer root-buffer
                                      (minifiles--select-entry
                                       root-buffer (directory-file-name (nth 1 branch)))))))))
      (when can-enter
        (cl-loop for directories on branch
                 for buffer = (minifiles--buffer session (car directories))
                 when (cdr directories)
                 do (with-current-buffer buffer
                      (minifiles--select-entry buffer (directory-file-name (cadr directories)))))
        (setf (minifiles--session-branch session) (copy-sequence branch)
              (minifiles--session-focus session) (1- (length branch))))
      (let* ((buffer (minifiles--buffer session (minifiles--focus-directory session)))
             (restored (with-current-buffer buffer
                         (when path (minifiles--select-entry buffer path)))))
        ;; An empty initial render may be waiting for fd or Canvas results.
        (when (or restored can-enter
                  (> (with-current-buffer root-buffer (point-max)) 1))
          (setf (dfm--state-resume-cursor state) nil)
          (unless restored (with-current-buffer buffer (goto-char (point-min))))
          (when can-enter (dfm--show session))
          (when-let ((window (cdr (assq buffer (minifiles--session-column-windows session)))))
            (when (window-live-p window)
              (set-window-point window (with-current-buffer buffer (point))))))))))

(defun dfm--picker-selection (state path)
  "Return PATH, or the marked source paths requested by the caller."
  (if (and dfm-picker-select-marked
           (eq (dfm--state-stage state) 'source)
           (> (hash-table-count (dfm--state-marks state)) 0))
      (mapcar #'minifiles--entry-path (dfm--sources state path))
    (unless path (user-error "No result selected"))
    (expand-file-name path)))

(defvar-local dfm--rendered-stage nil
  "Picker stage currently represented by this results buffer.")
(defvar dfm--current nil "Dynamically bound picker while its command is running.")

(defvar dfm-native-selection-mode-map
  (let ((map (make-sparse-keymap)))
    (dolist (key '("RET" "<return>"))
      (define-key map (kbd key) #'dfm-accept))
    map)
  "Return bindings that take priority in native directory pickers.")

(define-minor-mode dfm-native-selection-mode
  "Make a native MiniFiles column behave as a one-shot selection prompt."
  :lighter nil)

(defun dfm--native-selection-intercept-return ()
  "Make the active native-picker map win after Evil initializes its maps."
  (when (and dfm-native-selection-mode
             (fboundp 'evil-make-intercept-map))
    ;; Evil normalizes its active maps when `evil-mode' starts.  This minor
    ;; mode is enabled later, so normalize again after its intercept map is
    ;; active rather than relying on ordinary local-key precedence.
    (evil-make-intercept-map dfm-native-selection-mode-map)
    (when (fboundp 'evil-normalize-keymaps)
      (evil-normalize-keymaps))))

(add-hook 'dfm-native-selection-mode-hook
          #'dfm--native-selection-intercept-return)

(defun dfm--file-view-state ()
  "Return the picker owning the selected file pane, if it is still live."
  (let ((state (window-parameter (selected-window) 'dfm-file-view)))
    (and state (not (dfm--state-closing state))
         (buffer-live-p (dfm--state-buffer state)) state)))

(defun dfm-file-view-quit ()
  "Quit the picker owning this visited file pane."
  (interactive)
  (let ((dfm--current (dfm--file-view-state)))
    (dfm-quit)))

(defvar dfm-file-view-mode-map
  (let ((map (make-sparse-keymap)))
    (define-key map (kbd "C-g")
      '(menu-item "Quit picker" dfm-file-view-quit
                  :filter (lambda (command) (and (dfm--file-view-state) command))))
    (define-key map (kbd "C-c C-b")
      '(menu-item "Previous picker step" dfm-file-view-step-back
                  :filter (lambda (command) (and (dfm--file-view-state) command))))
    map))

(defun dfm-file-view-step-back ()
  "Return to the previous flow step from a file pane in a live picker."
  (interactive)
  (let ((dfm--current (dfm--file-view-state)))
    (dfm-back)))

(defun dfm-file-view-back ()
  "Return from a visited file to its picker's focused directory."
  (interactive)
  (when-let ((state (dfm--file-view-state)))
    (dfm--focus-column (dfm--state-session state))))

(defun dfm--focus-column (session)
  "Select SESSION's focused ordinary pane without a persistent owner."
  (let* ((buffer (minifiles--buffer session (minifiles--focus-directory session)))
         (window (cdr (assq buffer (minifiles--session-column-windows session)))))
    (when (window-live-p window) (select-window window))))

(defun dfm-file-view-trim ()
  "Remove the visited file pane and trim the picker's right branch."
  (interactive)
  (when-let ((state (dfm--file-view-state)))
    (let ((window (selected-window)) (session (dfm--state-session state)))
      (set-window-parameter window 'dfm-file-view nil)
      (dfm--focus-column session)
      (delete-window window)
      (with-current-buffer (minifiles--buffer session (minifiles--focus-directory session))
        (minifiles-trim-right))
      (dfm--focus-column session))))

(define-minor-mode dfm-file-view-mode
  "Window-scoped picker navigation in a visited file's normal state."
  :lighter nil)

(with-eval-after-load 'evil
  (evil-define-minor-mode-key '(normal insert visual motion operator replace emacs)
    'dfm-file-view-mode
    (kbd "C-g") '(menu-item "Quit picker" dfm-file-view-quit
                         :filter (lambda (command) (and (dfm--file-view-state) command)))
    (kbd "C-c C-b") '(menu-item "Previous picker step" dfm-file-view-step-back
                               :filter (lambda (command) (and (dfm--file-view-state) command))))
  (evil-define-minor-mode-key 'normal 'dfm-file-view-mode
    ;; Keep ordinary Evil motion in editable file panes, including on reload.
    (kbd "h") nil
    (kbd "C-c h") '(menu-item "Return to picker" dfm-file-view-back
                         :filter (lambda (command) (and (dfm--file-view-state) command)))
    (kbd "C-c >") '(menu-item "Trim file pane" dfm-file-view-trim
                         :filter (lambda (command) (and (dfm--file-view-state) command)))))

(defvar dfm-secondary-filter nil
  "Second filter that S-TAB switches to in a pick-one picker.
Read by `dforderless-minifiles-relative-picker-mv-pick-one'.  Nil keeps
S-TAB as `dfm-open'.  Otherwise a plist:
  :name     short label shown in prompts and the header, e.g. \"query\"
  :read     function (STATE PROMPT INITIAL) reading the filter text in the
            minibuffer; it must leave through `dfm--event' commands
  :changed  function (STATE TEXT) called whenever the text changes; it
            narrows results through `dfm-set-path-filter'
  :cleanup  optional function (STATE) called when the picker closes
Both filters apply together: a row must match the Orderless names query
and the secondary filter's path predicate.")

(defun dfm--session-state (session)
  (plist-get (minifiles--session-adapter session) :state))

(defun dfm--sort-label (state)
  "Return a concise description of STATE's Oil-style sort setting."
  (pcase-let ((`(,column . ,direction) (dfm--state-sort state)))
    (format "%s%s %s"
            (if (dfm--state-depth-sort state)
                (if (string-empty-p (string-trim (dfm--state-query state)))
                    "depth ascending; "
                  "name match; depth ascending; ")
              "")
            column (if (eq direction 'asc) "↑" "↓"))))

(defun dfm--header ()
  (let* ((secondary (dfm--state-secondary dfm--state))
         (status (dfm--state-secondary-status dfm--state)))
    (format " %s below %s | %d marked%s%s%s%s%s | → mark ← unmark  TAB focus  S-TAB %s%s  RET move  = save  q quit"
            (if (eq (dfm--state-stage dfm--state) 'source) "Sources" "Destination")
            (abbreviate-file-name (dfm--state-root dfm--state))
            (hash-table-count (dfm--state-marks dfm--state))
            (if (buffer-modified-p) " | EDITS: filter paused" "")
            (if (and (not (dfm--state-ready dfm--state))
                     (not (buffer-modified-p))) " | updating…" "")
            (if (and secondary status)
                (format " | %s: %s" (plist-get secondary :name) status) "")
            (if (dfm--state-sort-enabled dfm--state)
                (format " | sort: %s" (dfm--sort-label dfm--state)) "")
            (if (dfm--state-error dfm--state)
                (concat " | " (dfm--state-error dfm--state)) "")
            (cond ((not secondary) "open")
                  ((eq (dfm--state-filter-mode dfm--state) 'secondary) "names")
                  (t (plist-get secondary :name)))
            (if (dfm--state-sort-enabled dfm--state) "  gs sort" ""))))

(defun dfm-set-path-filter (state predicate &optional status)
  "Narrow STATE's rows to absolute paths satisfying PREDICATE, then re-render.
PREDICATE nil removes the secondary restriction.  STATUS is shown in the
header next to the secondary filter's name."
  (setf (dfm--state-path-filter state) predicate
        (dfm--state-secondary-status state) status)
  (dfm--filter-current state))

(defun dfm-set-secondary-status (state status &optional pending)
  "Show STATUS for STATE's secondary filter.
PENDING non-nil marks the results stale, so RET waits for the new filter."
  (setf (dfm--state-secondary-status state) status)
  (when pending (setf (dfm--state-ready state) nil
                      (dfm--state-secondary-pending state) t))
  (force-mode-line-update t))

(defun dfm--install-column-bindings (session)
  "Give every Miller column in SESSION the picker's navigation commands.

Only the leftmost results buffer uses `dfm-results-mode'.  Directories made
by `l' use ordinary `minifiles-mode', so their local Evil bindings must also
route through dfm or they use a stale transient file target on the next file
visit."
  (let ((state (dfm--session-state session)))
    (dolist (buffer (minifiles--buffers session))
      (when (buffer-live-p buffer)
        (with-current-buffer buffer
          (when (derived-mode-p 'minifiles-mode)
            (setq-local dfm--state state)
            ;; Copy the map: these bindings belong to this picker session.
            (unless (eq (lookup-key (current-local-map) (kbd "C-g")) #'dfm-quit)
              (use-local-map (copy-keymap (current-local-map)))
              (local-set-key (kbd "C-g") #'dfm-quit))
            ;; `local-set-key' would make `g' a prefix in Evil insert state,
            ;; where it should remain available for ordinary text input.
            ;; Evil users get this binding in normal state below; retain the
            ;; plain Emacs binding only when Evil is not available.
            (when (and (dfm--state-sort-enabled state)
                       (not (fboundp 'evil-local-set-key)))
              (local-set-key (kbd "g s") #'dfm-change-sort))
            (when (dfm--state-directory-only state)
              (dfm-native-selection-mode 1))
            (local-set-key (kbd "C-c C-b") #'dfm-back)
            (when (fboundp 'evil-local-set-key)
              (dolist (mode '(normal insert visual motion operator replace emacs))
                (evil-local-set-key mode (kbd "C-g") #'dfm-quit)
                (evil-local-set-key mode (kbd "C-c C-b") #'dfm-back))
              (when (dfm--state-sort-enabled state)
                (evil-local-set-key 'normal "gs" #'dfm-change-sort))
              (evil-local-set-key 'normal (kbd "h") #'dfm-go-out)
              (evil-local-set-key 'normal (kbd "l") #'dfm-go-in)
              (evil-local-set-key 'normal (kbd "H") #'dfm-go-out-plus)
              (evil-local-set-key 'normal (kbd "L") #'dfm-go-in-plus))))))))

(defun dfm--show (session)
  "Render SESSION with native `minifiles--internal-show'.
Branch position 0 is this picker's own results buffer (registered under
its root in `dfm--make'), so the native renderer draws it as the leftmost
column in STATE's window, followed by every directory entered with `l',
the preview column, titles, widths and focus selection -- exactly as an
embedded minifiles explorer.  The owner fields that renderer reads are
set only for the call: a permanent owner would enroll this transient
picker in the embedded explorer's buffer and bufferlo lifecycle."
  (let ((state (dfm--session-state session)))
    (when (and (window-live-p (dfm--state-window state))
               (buffer-live-p (dfm--state-buffer state)))
      (setf (minifiles--session-owner session) (dfm--state-buffer state)
            (minifiles--session-owner-window session) (dfm--state-window state))
      (unwind-protect
          (progn
            (minifiles--internal-show session)
            (dfm--install-column-bindings session))
        (setf (minifiles--session-owner session) nil
              (minifiles--session-owner-window session) nil)))))

(defun dfm--report (session buffer)
  (let ((state (dfm--session-state session)))
    (with-current-buffer buffer
      (setq-local minifiles--session session dfm--state state)
      (use-local-map (copy-keymap (current-local-map)))
      (local-set-key (kbd "C-g") #'dfm-quit)
      (when (fboundp 'evil-local-set-key)
        (dolist (mode '(normal insert visual motion operator replace emacs))
          (evil-local-set-key mode (kbd "C-g") #'dfm-quit)))
      ;; q unbound in Evil (macro recording); Emacs-state users can still press q
      (unless (fboundp 'evil-local-mode)
        (local-set-key (kbd "q") (lambda () (interactive) (dfm--show minifiles--session)))))
    (set-window-buffer (dfm--state-window state) buffer)))

(defun dfm--cancel-scan (state)
  (dfm--cancel-work state)
  (when (timerp (dfm--state-scan-timer state)) (cancel-timer (dfm--state-scan-timer state)))
  (setf (dfm--state-scan-timer state) nil)
  (cl-incf (dfm--state-generation state))
  (when (timerp (dfm--state-timer state)) (cancel-timer (dfm--state-timer state)))
  (setf (dfm--state-timer state) nil)
  (when-let ((process (dfm--state-process state)))
    (set-process-sentinel process #'ignore)
    (when (process-live-p process) (delete-process process))
    (dolist (buffer (list (process-buffer process) (process-get process 'stderr)))
      (when (buffer-live-p buffer) (kill-buffer buffer))))
  (setf (dfm--state-process state) nil))

(defun dfm--dirty-p (state)
  (or (minifiles--session-failure (dfm--state-session state))
      (> (hash-table-count (dfm--state-deleted state)) 0)
      (and (buffer-live-p (dfm--state-buffer state))
           (buffer-modified-p (dfm--state-buffer state)))))

(defvar-local dfm--display-query nil
  "Compiled filter query for the visible results (`dfm--compile-query').")

(defun dfm--parent-prefix (entry)
  "Return ENTRY's display-only root-relative parent prefix."
  (let ((path (minifiles--entry-path entry)))
    (dfm--candidate-prefix (dfm--metadata dfm--state path))))

(defun dfm--compile-query (query)
  "Compile QUERY for source/destination filter matching and highlighting.
Empty QUERY is nil (match everything, no highlights).

When QUERY contains `/', use path-aware Orderless levels -- the same
`orderless-jesh-slash-paths' style as `dforderless-jumper-picker'.

Otherwise use classic Orderless over the whole relative path: space-
separated components may match anywhere in the path (any order), which
is what the filter minibuffer input feels like with normal Orderless."
  (let ((query (string-trim query)))
    (unless (string-empty-p query)
      (if (string-search "/" query)
          (cons 'path
                (mapcar (lambda (level) (cdr (orderless-compile level)))
                        (split-string query "/" t)))
        (cons 'flat (cdr (orderless-compile query)))))))

;; Older tests and call sites still say `dfm--query-levels'.
(defalias 'dfm--query-levels #'dfm--compile-query)

(defun dfm--matches-p (name compiled)
  "Return non-nil when relative NAME matches COMPILED (`dfm--compile-query')."
  (pcase compiled
    ('nil t)
    (`(path . ,levels)
     (orderless-jesh-slash-paths-match-p
      levels (split-string name "/" nil)))
    (`(flat . ,regexps)
     (and regexps
          (let ((case-fold-search t))
            (cl-every (lambda (re) (string-match-p re name)) regexps))))
    ;; Backward-compatible: bare path-level lists from older call sites.
    ((and (pred consp) levels)
     (orderless-jesh-slash-paths-match-p
      levels (split-string name "/" nil)))))

(defun dfm--highlight-string (compiled string)
  "Return STRING with Orderless match faces for COMPILED, or nil."
  (pcase compiled
    (`(path . ,levels)
     (orderless-jesh-slash-paths-highlight levels string))
    (`(flat . ,regexps)
     (and regexps (car (orderless-highlight-matches regexps (list string)))))
    ((and (pred consp) levels)
     (orderless-jesh-slash-paths-highlight levels string))
    (_ nil)))

(defun dfm--decorate-row (start end)
  "Update one row's parent, mark and highlights between START and END."
  (when dfm--state
    (save-excursion
      (goto-char start)
      (pcase-let* ((`(,id ,name ,name-start) (minifiles--line))
                   (entry (gethash id (minifiles--session-baseline minifiles--session)))
                   (row (cl-find-if (lambda (ov) (overlay-get ov 'minifiles-decoration))
                                    (overlays-in start (min (point-max) (1+ end))))))
        (when (and entry row)
          (let* ((path (minifiles--entry-path entry))
                 (meta (dfm--metadata dfm--state path))
                 (prefix (dfm--candidate-prefix meta))
                 (key (cons dfm--display-query (concat prefix name)))
                 (mark (if (gethash path (dfm--state-marks dfm--state)) "* " "  "))
                 (icon (or (overlay-get row 'minifiles-icon) "")))
            (unless (equal key (dfm--candidate-highlight-query meta))
              (setf (dfm--candidate-highlight-query meta) key
                    (dfm--candidate-highlight-text meta)
                    (dfm--highlight-string dfm--display-query (cdr key))))
            (unless (equal key (overlay-get row 'dfm-highlight-key))
              (mapc #'delete-overlay (overlay-get row 'dfm-highlights))
              (let* ((highlighted (dfm--candidate-highlight-text meta))
                     (text (and highlighted (substring highlighted (length prefix))))
                     (pos 0) overlays)
                (while (and text (< pos (length text)))
                  (let* ((next (or (next-single-property-change pos 'face text) (length text)))
                         (face (get-text-property pos 'face text)))
                    (when face
                      (let ((ov (make-overlay (+ name-start pos) (+ name-start next))))
                        (overlay-put ov 'dfm-decoration t)
                        (overlay-put ov 'priority 10)
                        (overlay-put ov 'face face)
                        (push ov overlays)))
                    (setq pos next)))
                (overlay-put row 'dfm-highlights overlays)
                (overlay-put row 'dfm-highlight-key key)))
            (let* ((highlighted (dfm--candidate-highlight-text meta))
                   (shown (if highlighted (substring highlighted 0 (length prefix))
                            (copy-sequence prefix))))
              (add-face-text-property 0 (length shown) 'shadow t shown)
              (overlay-put row 'dfm-parent-text shown)
              (overlay-put row 'before-string
                           (concat (propertize mark 'face 'dired-mark) icon shown)))))))))

(defun dfm--decorate ()
  "Decorate rows, reusing their cached query highlights."
  (when dfm--state
    (with-silent-modifications
      (save-excursion
        (goto-char (point-min))
        (while (< (point) (point-max))
          (dfm--decorate-row (line-beginning-position) (line-end-position))
          (forward-line 1))))))

(defun dfm--highlight (compiled)
  "Paint Orderless match faces onto each visible name.
Uses the same multi-color faces as the jumper picker / `orderless-highlight-matches'."
  (when compiled
    (save-excursion
      (goto-char (point-min))
      (while (< (point) (point-max))
        (pcase-let* ((`(,id ,name ,start) (minifiles--line))
                     (entry (gethash id (minifiles--session-baseline minifiles--session)))
                     (prefix (if entry (dfm--parent-prefix entry) ""))
                     (highlighted
                      (and name
                           (not (string-empty-p name))
                           (dfm--highlight-string compiled (concat prefix name)))))
          (when highlighted
            (setq highlighted (substring highlighted (length prefix)))
            (let ((pos 0)
                  (len (length highlighted)))
              (while (< pos len)
                (let* ((next (or (next-single-property-change
                                  pos 'face highlighted)
                                 len))
                       (face (get-text-property pos 'face highlighted)))
                  (when face
                    (let ((ov (make-overlay (+ start pos) (+ start next))))
                      (overlay-put ov 'dfm-decoration t)
                      (overlay-put ov 'priority 10)
                      (overlay-put ov 'face face)))
                  (setq pos next))))))
        (forward-line 1)))))
(defun dfm--destination-p (state path)
  (and (file-directory-p path)
       (or (equal (file-truename path)
                  (file-truename (directory-file-name (dfm--state-root state))))
           (file-in-directory-p path (dfm--state-root state)))
       (cl-every
        (lambda (entry)
          (let ((source (minifiles--entry-path entry)))
            (not (and (file-directory-p source)
                      (or (equal (file-truename source) (file-truename path))
                          (file-in-directory-p path source))))))
        (dfm--state-sources state))))

(defun dfm--selected-path (state)
  "Return the identified row at STATE's visible results cursor.
The buffer's own point can differ while the minibuffer is selected, and
`read-from-minibuffer' can restore it on exit.  Never use it as a fallback
when the results window displays this buffer."
  (with-current-buffer (minifiles--buffer (dfm--state-session state)
                                        (minifiles--focus-directory (dfm--state-session state)))
    (save-excursion
      (let ((window (or (cdr (assq (current-buffer)
                                 (minifiles--session-column-windows (dfm--state-session state))))
                        (dfm--state-window state))))
        (when (and (window-live-p window)
                   (eq (window-buffer window) (current-buffer)))
          (goto-char (window-point window))))
      (when-let ((entry (gethash (car (minifiles--line))
                                (minifiles--session-baseline (dfm--state-session state)))))
        (minifiles--entry-path entry)))))

(defun dfm--rerendered (state)
  "Reconcile columns after STATE's results were re-rendered.
Applies the rule native `minifiles--post-command' applies after point
moves: drop the entered column when the row it came from is no longer at
point, then re-render when anything is entered or the preview is on.
Rendering usually happens while the query minibuffer is selected, where
that post-command hook never runs.  A report shown in the results window
is left alone; its `q' re-renders."
  (let* ((session (dfm--state-session state))
         (branch (minifiles--session-branch session))
         (next (nth 1 branch)))
    (when (and next (zerop (minifiles--session-focus session))
               (not (equal (directory-file-name next) (dfm--selected-path state))))
      (setf (minifiles--session-branch session) (list (car branch))))
    (when (and (or next (minifiles--session-preview session))
               (window-live-p (dfm--state-window state))
               (eq (window-buffer (dfm--state-window state)) (dfm--state-buffer state)))
      (minifiles--show session))))

(defalias 'dfm--birthtime #'minifiles--birthtime)

(defun dfm--path-depth (state path)
  "Return PATH's component depth relative to STATE's search root.
Ignore trailing slashes; the root itself has depth zero."
  (let ((relative (file-relative-name (directory-file-name (expand-file-name path))
                                    (dfm--state-root state))))
    (if (equal relative ".") 0 (length (split-string relative "/" t)))))

(defun dfm--sort-paths (state paths &optional compiled)
  "Sort PATHS by basename query match, depth, then STATE's Oil-style sort.
The first two priorities apply when depth sorting is enabled.  For a
slash query, only its final query level ranks the final path component.
COMPILED, when provided, reuses the display's compiled Orderless query."
  (let ((sorted (if (dfm--state-sort-enabled state)
                    (minifiles--sort-paths paths (dfm--state-sort state) #'dfm--birthtime)
                  paths)))
    (if (not (dfm--state-depth-sort state))
        sorted
      (let* ((query (or compiled (dfm--compile-query (dfm--state-query state))))
             (basename-query (pcase query
                               (`(path . ,levels) (cons 'flat (car (last levels))))
                               (_ query)))
             (ranks (make-hash-table :test 'equal)))
        (dolist (path sorted)
          (puthash path
                   (cons (if (and basename-query
                                  (dfm--matches-p
                                   (file-name-nondirectory (directory-file-name path))
                                   basename-query))
                             0 1)
                         (dfm--path-depth state path))
                   ranks))
        ;; Stable grouping preserves the existing gs order for equal ranks.
        (cl-stable-sort
         (copy-sequence sorted)
         (lambda (a b)
           (if (= (car a) (car b)) (< (cdr a) (cdr b)) (< (car a) (car b))))
         :key (lambda (path) (gethash path ranks)))))))

(defun dfm--choose-sort (state)
  "Set STATE's sort through the shared Oil-compatible chooser."
  (when-let ((spec (minifiles--read-sort (dfm--state-sort state))))
    (setf (dfm--state-sort state) spec)))

(defun dfm--sort-directory-buffers (state)
  "Re-read all native columns for STATE after changing its sort."
  (when (dfm--dirty-p state)
    (user-error "Save or discard edits before changing the sort"))
  (dolist (buffer (minifiles--buffers (dfm--state-session state)))
    (with-current-buffer buffer
      (when (derived-mode-p 'minifiles-mode) (minifiles--read-directory))))
  (dfm--show (dfm--state-session state)))

(defun dfm--metadata (state path)
  "Return session-cached path-only metadata for PATH."
  (unless (dfm--state-metadata state)
    (setf (dfm--state-metadata state) (make-hash-table :test 'equal)))
  (or (gethash path (dfm--state-metadata state))
      (let* ((relative (if (equal path (directory-file-name (dfm--state-root state)))
                           "./" (file-relative-name path (dfm--state-root state))))
             (meta (dfm--candidate-create
                    :path path :relative relative
                    :basename (file-name-nondirectory (directory-file-name path))
                    :prefix (if (equal relative "./") "" (or (file-name-directory relative) ""))
                    :depth (if (equal relative "./") 0 (length (split-string relative "/" t))))))
        (puthash path meta (dfm--state-metadata state))
        meta)))

(defun dfm--entry (state meta)
  "Get META's stable entry, recording its original filesystem signature."
  (let ((path (dfm--candidate-path meta)))
    (or (gethash path (dfm--state-entries state))
        (let ((entry (minifiles--entry-create
                      :id (cl-incf minifiles--next-id) :path path
                      :kind (minifiles--kind path) :signature (minifiles--signature path))))
          (setf (dfm--candidate-kind meta) (minifiles--entry-kind entry)
                (dfm--candidate-signature meta) (minifiles--entry-signature entry))
          (puthash path entry (dfm--state-entries state))
          entry))))

(defun dfm--job-key (state job meta)
  "Build a cached sort key only for a matching META."
  (let* ((path (dfm--candidate-path meta))
         (spec (dfm--job-sort job))
         (column (car spec))
         (entry (dfm--entry state meta)))
    (when (and spec (not (eq column (car-safe (dfm--candidate-sort-spec meta)))))
      (let ((attrs (unless (memq column '(name birthtime)) (file-attributes path))))
        (setf (dfm--candidate-sort-spec meta) (list column (file-directory-p path))
              (dfm--candidate-sort-key meta)
              (pcase column
                ('name (downcase (dfm--candidate-basename meta)))
                ('size (if attrs (file-attribute-size attrs) 0))
                ('atime (if attrs (file-attribute-access-time attrs) 0))
                ('mtime (if attrs (file-attribute-modification-time attrs) 0))
                ('ctime (if attrs (file-attribute-status-change-time attrs) 0))
                ('birthtime (dfm--birthtime path))))))
    (vector (if (and (dfm--job-depth-sort job) (dfm--job-basename-query job)
                     (dfm--matches-p (dfm--candidate-basename meta) (dfm--job-basename-query job))) 0 1)
            (if (dfm--job-depth-sort job) (dfm--candidate-depth meta) 0)
            (if (and spec (cadr (dfm--candidate-sort-spec meta))) 0 1)
            (if spec (dfm--candidate-sort-key meta) (dfm--job-count job))
            path (minifiles--entry-id entry))))

(defun dfm--key-less-p (spec left right)
  "Compare LEFT and RIGHT rank keys with the current Oil SPEC."
  (let ((index 0))
    (while (and (< index 3) (= (aref left index) (aref right index))) (cl-incf index))
    (if (< index 3) (< (aref left index) (aref right index))
      (let ((a (aref left 3)) (b (aref right 3)))
        (if (equal a b) (string-lessp (aref left 4) (aref right 4))
          (when (eq (cdr spec) 'desc) (cl-rotatef a b))
          (if (stringp a) (string-lessp a b) (time-less-p a b)))))))

(defun dfm--cancel-work (state)
  "Invalidate filtering and publishing without restarting enumeration."
  (cl-incf (dfm--state-query-generation state))
  (when (timerp (dfm--state-work-timer state)) (cancel-timer (dfm--state-work-timer state)))
  (setf (dfm--state-work-timer state) nil (dfm--state-job state) nil))

(defun dfm--schedule-work (state)
  (when (and (dfm--state-job state) (not (dfm--state-work-timer state))
             (not (dfm--state-working state))
             (not (dfm--state-closing state)))
    (setf (dfm--state-work-timer state)
          (run-with-timer 0.001 nil #'dfm--work-step state (dfm--state-query-generation state)))))

(defun dfm--work-current-p (state revision)
  (and (= revision (dfm--state-query-generation state))
       (dfm--state-job state) (not (dfm--state-closing state))
       (buffer-live-p (dfm--state-buffer state)) (not (dfm--dirty-p state))))

(defun dfm--delete-row (state)
  "Remove the current display row and its baseline, never a filesystem entry."
  (let* ((start (line-beginning-position)) (end (line-end-position))
         (id (car (minifiles--line))))
    (dolist (overlay (overlays-in start (min (point-max) (1+ end))))
      (when (or (overlay-get overlay 'minifiles-decoration) (overlay-get overlay 'dfm-decoration))
        (delete-overlay overlay)))
    (remhash id (minifiles--session-baseline (dfm--state-session state)))
    (delete-region start (min (point-max) (1+ end)))
    ;; The last row has no terminal newline.
    (when (and (= (point) (point-max)) (> (point) (point-min)) (eq (char-before) ?\n))
      (delete-char -1))))

(defun dfm--begin-publication (state job)
  "Start a bounded reconciliation of the matching tree and live rows."
  (when (or (< (dfm--job-published-count job) 0)
            (and (window-live-p (dfm--state-window state))
                 (dfm--job-window-point job)
                 (/= (window-point (dfm--state-window state)) (dfm--job-window-point job))))
    (setf (dfm--job-selected job)
          (or (and (eq (dfm--state-stage state) 'source) (dfm--state-source-point state))
              (with-current-buffer (dfm--state-buffer state)
                (when (eq dfm--rendered-stage (dfm--state-stage state))
                  (dfm--selected-path state))))))
  (when (< (dfm--job-published-count job) 0)
    ;; The first reconciliation incorporates every known match.  Later
    ;; publications insert only new matches, rather than revisiting the list.
    (setf (dfm--job-updates job) nil))
  (setf (dfm--job-phase job) (if (< (dfm--job-published-count job) 0) 'prune 'add)
        (dfm--job-cursor job) 1
        (dfm--job-last-publish job) (float-time)
        (dfm--job-viewport job)
        (when (window-live-p (dfm--state-window state)) (window-start (dfm--state-window state))))
  (with-current-buffer (dfm--state-buffer state)
    (setq dfm--display-query (dfm--job-compiled job))))

(defun dfm--publication-done (state job)
  "Record a completed partial publication for STATE and JOB."
  (setf (dfm--job-phase job) nil
        (dfm--job-last-publish job) (float-time)
        (dfm--job-published-count job) (dfm--job-count job))
  (setq dfm--rendered-stage (dfm--state-stage state)))

(defun dfm--next-displayed-key (job key)
  "Find KEY's next displayed neighbor in logarithmic time."
  ;; The built-in AVL package has no public predecessor/successor operation.
  ;; Its node accessors keep this traversal independent of representation.
  (let ((node (avl-tree--root (dfm--job-display-tree job))) next)
    (while node
      (if (dfm--key-less-p (dfm--job-sort job) key (avl-tree--node-data node))
          (setq next (avl-tree--node-data node) node (avl-tree--node-left node))
        (setq node (avl-tree--node-right node))))
    next))

(defun dfm--publish-one (state job)
  "Reconcile one row.  Return non-nil while this publication has work."
  (with-current-buffer (dfm--state-buffer state)
    (let ((inhibit-read-only t) (inhibit-modification-hooks t) (buffer-undo-list t))
      (save-excursion
        (goto-char (min (point-max) (dfm--job-cursor job)))
        (pcase (dfm--job-phase job)
          ('add
           (if-let ((key (pop (dfm--job-updates job))))
               (let* ((next (dfm--next-displayed-key job key))
                      (marker (and next (gethash (aref next 4) (dfm--job-row-markers job))))
                      (entry (gethash (aref key 4) (dfm--state-entries state))))
                 (goto-char (if marker (marker-position marker) (point-max)))
                 (when (and (not marker) (> (point) (point-min))) (insert "\n"))
                 (let ((start (point)))
                   (insert (format "/%d %s" (minifiles--entry-id entry)
                                   (if (equal (aref key 4) (directory-file-name (dfm--state-root state)))
                                       "./" (file-name-nondirectory (aref key 4)))))
                   (when marker (insert "\n"))
                   (goto-char start)
                   (puthash (aref key 4) (copy-marker start t) (dfm--job-row-markers job))
                   (puthash (minifiles--entry-id entry) entry
                            (minifiles--session-baseline (dfm--state-session state)))
                   (minifiles--decorate-async-row start (line-end-position)))
                 (avl-tree-enter (dfm--job-display-tree job) key))
             (dfm--publication-done state job)))
          ('prune
           (if (>= (point) (point-max))
               (setf (dfm--job-phase job) 'rows (dfm--job-cursor job) 1
                     (dfm--job-iterator job) (avl-tree-stack (dfm--job-tree job)))
             (let* ((id (car (minifiles--line)))
                    (entry (gethash id (minifiles--session-baseline (dfm--state-session state)))))
               (if (and entry (gethash (minifiles--entry-path entry) (dfm--job-members job)))
                   (forward-line 1)
                 (dfm--delete-row state))
               (setf (dfm--job-cursor job) (point)))))
          ('rows
           (let ((key (avl-tree-stack-pop (dfm--job-iterator job))))
             (if (not key)
                 (dfm--publication-done state job)
               (let* ((id (aref key 5))
                      (entry (gethash (aref key 4) (dfm--state-entries state)))
                      (current (and (< (point) (point-max)) (car (minifiles--line)))))
                 (unless (eq id current)
                   ;; Reposition an existing row only when ordering changed.
                   (save-excursion
                     (when (re-search-forward (format "^/%d " id) nil t)
                       (beginning-of-line) (dfm--delete-row state)))
                   (when (and (= (point) (point-max)) (> (point) (point-min)))
                     (insert "\n"))
                   (let* ((start (point))
                          (path (minifiles--entry-path entry))
                          (name (if (equal path (directory-file-name (dfm--state-root state)))
                                    "./" (file-name-nondirectory path))))
                     (insert (format "/%d %s" id name))
                     (unless (= (point) (point-max)) (insert "\n"))
                     (goto-char start)))
                 (puthash id entry (minifiles--session-baseline (dfm--state-session state)))
                 (puthash (aref key 4) (copy-marker (point) t) (dfm--job-row-markers job))
                 (avl-tree-enter (dfm--job-display-tree job) key)
                 (minifiles--decorate-async-row (line-beginning-position) (line-end-position))
                 (forward-line 1)
                 (setf (dfm--job-cursor job) (point)))))))
        (set-buffer-modified-p nil))
      (setq buffer-undo-list nil)))
  (dfm--job-phase job))

(defun dfm--publication-view (state job)
  "Restore cursor by identity without selecting the results window."
  (with-current-buffer (dfm--state-buffer state)
    (let* ((window (dfm--state-window state))
           (selected (dfm--job-selected job)))
      (goto-char (point-min))
      (unless (and selected (minifiles--select-entry (current-buffer) selected))
        (goto-char (point-min)))
      (minifiles--constrain-point)
      (when (and (window-live-p window) (eq (window-buffer window) (current-buffer)))
        (set-window-point window (point))
        (setf (dfm--job-window-point job) (point))
        (when (dfm--job-viewport job)
          (set-window-start window (min (point-max) (dfm--job-viewport job)) t)))
      (minifiles--visible-avatars))))

(defun dfm--work-step (state revision)
  "Do at most one soft-budget batch for the latest query REVISION."
  (when (= revision (dfm--state-query-generation state))
    (setf (dfm--state-work-timer state) nil))
  (if (and (= revision (dfm--state-query-generation state))
           (buffer-live-p (dfm--state-buffer state))
           (buffer-local-value 'minifiles--decorating (dfm--state-buffer state)))
      ;; Image helpers can yield to process output and timers.  Do not
      ;; publish inside their decoration binding: it suppresses the next
      ;; viewport update and can strand newly inserted avatars.
      (dfm--schedule-work state)
    (when (and (not (dfm--state-working state)) (dfm--work-current-p state revision))
      (let* ((job (dfm--state-job state)) (deadline (+ (float-time) dfm-work-budget))
             (steps 0) finished)
	(setf (dfm--state-working state) t)
	(unwind-protect
	    (condition-case err
		(progn
		  (while (and (dfm--work-current-p state revision)
                              (or (zerop steps) (and (< (float-time) deadline) (not (input-pending-p))))
                              (not finished))
		    (cl-incf steps)
		    (cond
		     ((dfm--job-phase job)
                      (unless (dfm--publish-one state job)
			(dfm--publication-view state job)
			(setq finished t)))
		     ((dfm--job-pending job)
                      (let* ((path (pop (dfm--job-pending job))) (meta (dfm--metadata state path)))
			(when (and (dfm--matches-p (dfm--candidate-relative meta) (dfm--job-compiled job))
				   (or (null (dfm--job-predicate job)) (funcall (dfm--job-predicate job) path))
				   (or (eq (dfm--state-stage state) 'source) (dfm--destination-p state path)))
			  (let ((key (dfm--job-key state job meta)))
			    (puthash path key (dfm--job-members job))
			    (avl-tree-enter (dfm--job-tree job) key)
			    (push key (dfm--job-updates job))
			    (cl-incf (dfm--job-count job)))))
                      (when (and (> (dfm--job-count job) (dfm--job-published-count job))
				 (>= (- (float-time) (dfm--job-last-publish job)) dfm-refresh-interval))
			(dfm--begin-publication state job)))
		     ((/= (dfm--job-count job) (dfm--job-published-count job))
                      (dfm--begin-publication state job))
		     (t (setq finished t))))
		  (when (and (not (dfm--job-phase job)) (not (dfm--job-pending job))
			     (= (dfm--job-count job) (dfm--job-published-count job))
			     (not (dfm--state-process state)) (dfm--state-loaded state))
		    (setf (dfm--state-job state) nil
			  (dfm--state-ready state) (not (dfm--state-secondary-pending state)))
		    (when (eq (dfm--state-stage state) 'source)
                      (setf (dfm--state-source-point state) nil))
		    (with-current-buffer (dfm--state-buffer state)
                      (dfm--rerendered state) (dfm--restore-cursor state)))
		  (when (and (dfm--state-job state)
			     (or (dfm--job-phase job) (dfm--job-pending job)
				 (/= (dfm--job-count job) (dfm--job-published-count job))))
		    (dfm--schedule-work state)))
              (error (setf (dfm--state-error state) (error-message-string err)
			   (dfm--state-ready state) nil (dfm--state-job state) nil)))
          (setf (dfm--state-working state) nil)
          (when (and (dfm--work-current-p state revision)
                     (or (dfm--job-phase job) (dfm--job-pending job)
			 (/= (dfm--job-count job) (dfm--job-published-count job))))
            (dfm--schedule-work state)))
	(force-mode-line-update t)))))

(defun dfm--await-results (state &optional timeout)
  "Wait for STATE to settle, for tests and noninteractive consumers."
  (let ((deadline (+ (float-time) (or timeout 15))))
    (while (and (< (float-time) deadline)
                (or (dfm--state-process state) (dfm--state-work-timer state)
                    (dfm--state-scan-timer state)))
      (accept-process-output nil 0.005))
    (when (or (dfm--state-process state) (dfm--state-work-timer state) (dfm--state-scan-timer state))
      (error "Picker did not settle: %s" (dfm--state-error state))))
  (when (dfm--state-error state) (error "%s" (dfm--state-error state)))
  (dfm--state-ready state))

(defun dfm--render (state candidates compiled)
  "Replace only a clean view, taking a baseline of the displayed candidates.
COMPILED is from `dfm--compile-query' (Orderless filter for the minibuffer)."
  (when (and (buffer-live-p (dfm--state-buffer state)) (not (dfm--dirty-p state)))
    (with-current-buffer (dfm--state-buffer state)
      (let ((reset-view nil))
	(let* ((inhibit-read-only t) (inhibit-modification-hooks t)
               (buffer-undo-list t)
               (old-path (or (and (eq (dfm--state-stage state) 'source)
                                  (dfm--state-source-point state))
                             (and (eq dfm--rendered-stage (dfm--state-stage state))
                                  (dfm--selected-path state))))
               (baseline (minifiles--session-baseline minifiles--session))
               (root (dfm--state-root state)))
          (setq candidates (dfm--sort-paths state candidates compiled))
          (erase-buffer)
          (clrhash baseline)
          (dolist (path candidates)
            (let ((name (if (equal path (directory-file-name root)) "./"
                          (file-relative-name path root))))
              (when (and (dfm--matches-p name compiled)
                         (or (null (dfm--state-path-filter state))
                             (funcall (dfm--state-path-filter state) path))
			 (or (eq (dfm--state-stage state) 'source)
                             (dfm--destination-p state path)))
		(let ((entry (or (gethash path (dfm--state-entries state))
				 (let ((new (minifiles--entry-create
                                             :id (cl-incf minifiles--next-id) :path path
                                             :kind (minifiles--kind path)
                                             :signature (minifiles--signature path))))
                                   (puthash path new (dfm--state-entries state)) new))))
                  (puthash (minifiles--entry-id entry) entry baseline)
                  (insert (format "/%d %s\n" (minifiles--entry-id entry)
                                  (if (equal name "./") "./" (file-name-nondirectory path))))))))
          (when (> (point-max) (point-min)) (delete-char -1))
          (goto-char (point-min))
          ;; The old source row is not a destination selection.  A failed
          ;; lookup also leaves point at EOB, so explicitly fall back to row 1.
          (unless (and old-path (minifiles--select-entry (current-buffer) old-path))
            (goto-char (point-min))
            (setq reset-view t))
          (setq dfm--rendered-stage (dfm--state-stage state))
          (set-buffer-modified-p nil))
	(setf (dfm--state-ready state) t)
	(when (eq (dfm--state-stage state) 'source)
          (setf (dfm--state-source-point state) nil))
	(setq buffer-undo-list nil)
	(setq dfm--display-query compiled)
	(minifiles--constrain-point)
	(when (and (window-live-p (dfm--state-window state))
                   (eq (window-buffer (dfm--state-window state)) (current-buffer)))
          (set-window-point (dfm--state-window state) (point))
          (when reset-view
            (set-window-start (dfm--state-window state) (point-min))))
        ;; Determine avatar visibility only after restoring the viewport.
        (minifiles--decorate)
	(force-mode-line-update)
	(dfm--rerendered state)
        (dfm--restore-cursor state)))))

(defun dfm--filter-current (state)
  "Schedule cancellable filtering of the current enumeration snapshot."
  (when (timerp (dfm--state-timer state)) (cancel-timer (dfm--state-timer state)))
  (setf (dfm--state-timer state) nil)
  (dfm--cancel-work state)
  (when (and (not (dfm--state-closing state)) (not (dfm--dirty-p state))
             (or (dfm--state-loaded state) (dfm--state-process state)))
    (condition-case err
        (let* ((compiled (dfm--compile-query (dfm--state-query state)))
               (spec (and (dfm--state-sort-enabled state) (dfm--state-sort state)))
               (job (dfm--job-create
                     :revision (dfm--state-query-generation state) :compiled compiled
                     :basename-query (pcase compiled
                                       (`(path . ,levels) (cons 'flat (car (last levels)))) (_ compiled))
                     :predicate (dfm--state-path-filter state) :sort spec
                     :depth-sort (dfm--state-depth-sort state)
                     :pending (dfm--state-candidates state)
                     :members (make-hash-table :test 'equal)
                     :row-markers (make-hash-table :test 'equal)
                     :display-tree (avl-tree-create (lambda (a b) (dfm--key-less-p spec a b)))
                     :tree (avl-tree-create (lambda (a b) (dfm--key-less-p spec a b))))))
          (setf (dfm--state-error state) nil (dfm--state-ready state) nil
                (dfm--state-job state) job)
          (dfm--schedule-work state))
      (error (setf (dfm--state-ready state) nil
                   (dfm--state-error state) (error-message-string err)))))
  (force-mode-line-update t))

(defun dfm--append-candidate (state path)
  "Queue one newly enumerated PATH without copying the growing snapshot."
  (unless (gethash path (dfm--state-seen state))
    (puthash path t (dfm--state-seen state))
    (let ((cell (list path)))
      (if (dfm--state-candidate-tail state)
          (setcdr (dfm--state-candidate-tail state) cell)
        (setf (dfm--state-candidates state) cell))
      (setf (dfm--state-candidate-tail state) cell)
      (when-let ((job (dfm--state-job state)))
        (unless (dfm--job-pending job) (setf (dfm--job-pending job) cell))))))

(defun dfm--scan-output (process text)
  "Accumulate fd output quickly; parse NUL records in scheduled batches."
  (when (buffer-live-p (process-buffer process))
    (with-current-buffer (process-buffer process)
      (goto-char (point-max)) (insert text))
    (when-let ((state (process-get process 'dfm-state)))
      (unless (dfm--state-scan-timer state)
        (setf (dfm--state-scan-timer state)
              (run-with-timer 0.001 nil #'dfm--scan-step state
                              (process-get process 'dfm-generation)))))))

(defun dfm--scan-step (state generation)
  "Ingest complete NUL records for the current scan within its work budget."
  (when (= generation (dfm--state-generation state))
    (setf (dfm--state-scan-timer state) nil)
    (when-let ((process (dfm--state-process state)))
      (when (and (not (dfm--state-closing state)) (not (dfm--dirty-p state))
                 (buffer-live-p (process-buffer process)))
        (let ((deadline (+ (float-time) dfm-work-budget)) (steps 0) more)
          (with-current-buffer (process-buffer process)
            (goto-char (or (process-get process 'dfm-position) (point-min)))
            (while (and (or (zerop steps) (and (< (float-time) deadline) (not (input-pending-p))))
                        (search-forward "\0" nil t))
              (let ((name (buffer-substring-no-properties
                           (or (process-get process 'dfm-position) (point-min)) (1- (point)))))
                (process-put process 'dfm-position (point))
                (cl-incf steps)
                (if (string-match-p "[\n\r]" name)
                    (process-put process 'dfm-unsupported t)
                  (dfm--append-candidate
                   state (directory-file-name (expand-file-name name (dfm--state-root state)))))))
            (setq more (save-excursion (search-forward "\0" nil t))))
          (cond
           (more
            (setf (dfm--state-scan-timer state)
                  (run-with-timer 0.001 nil #'dfm--scan-step state generation)))
           ((process-get process 'dfm-finished)
            (setf (dfm--state-process state) nil (dfm--state-loaded state) t)
            (when (process-get process 'dfm-unsupported)
              (setf (dfm--state-error state) "Skipped newline-containing paths"))
            (dolist (buffer (list (process-buffer process) (process-get process 'stderr)))
              (when (buffer-live-p buffer) (kill-buffer buffer)))))
          (unless (or (dfm--state-job state) (timerp (dfm--state-timer state)))
            (dfm--filter-current state))
          (dfm--schedule-work state))))))

(defun dfm--scan-done (state generation _regexps _case-fold process)
  "Finish enumeration after its queued records have been ingested."
  (if (or (/= generation (dfm--state-generation state)) (dfm--state-closing state))
      (dolist (buffer (list (process-buffer process) (process-get process 'stderr)))
        (when (buffer-live-p buffer) (kill-buffer buffer)))
    (if (/= (process-exit-status process) 0)
        (progn
          (dfm--cancel-work state)
          (setf (dfm--state-ready state) nil (dfm--state-process state) nil
                (dfm--state-error state)
                (when (buffer-live-p (process-get process 'stderr))
                  (with-current-buffer (process-get process 'stderr) (string-trim (buffer-string)))))
          (dolist (buffer (list (process-buffer process) (process-get process 'stderr)))
            (when (buffer-live-p buffer) (kill-buffer buffer))))
      (process-put process 'dfm-finished t)
      (unless (dfm--state-scan-timer state)
        (setf (dfm--state-scan-timer state)
              (run-with-timer 0.001 nil #'dfm--scan-step state generation))))))

(defun dfm--scan (state)
  "Start one asynchronous fd scan; typing never restarts it."
  (dfm--cancel-scan state)
  (unless (or (dfm--dirty-p state) (dfm--state-closing state))
    (setf (dfm--state-ready state) nil (dfm--state-loaded state) nil
          (dfm--state-candidates state) nil (dfm--state-candidate-tail state) nil
          (dfm--state-seen state) (make-hash-table :test 'equal)
          (dfm--state-metadata state) (make-hash-table :test 'equal))
    (with-current-buffer (dfm--state-buffer state) (minifiles--clear-decoration-cache))
    (when (eq (dfm--state-stage state) 'destination)
      (dfm--append-candidate state (directory-file-name (dfm--state-root state))))
    (condition-case err
        (let* ((generation (dfm--state-generation state))
               (default-directory (dfm--state-root state))
               (output (generate-new-buffer " *minifiles fd output*"))
               (stderr (generate-new-buffer " *minifiles fd stderr*")))
          (setf (dfm--state-error state) nil)
          (condition-case process-error
              (let ((process
                     (make-process
                      :name "minifiles-fd" :buffer output :stderr stderr :noquery t
                      :connection-type 'pipe :coding 'utf-8-unix :filter #'dfm--scan-output
                      :command (append (list "fd" "--color=never" "--print0" "--type=directory")
                                       (when (eq (dfm--state-stage state) 'source) '("--type=file"))
                                       '("." "."))
                      :sentinel (lambda (proc _event)
                                  (when (memq (process-status proc) '(exit signal))
                                    (dfm--scan-done state generation nil nil proc))))))
                (process-put process 'stderr stderr)
                (process-put process 'dfm-state state)
                (process-put process 'dfm-generation generation)
                (setf (dfm--state-process state) process))
            (error (kill-buffer output) (kill-buffer stderr)
                   (signal (car process-error) (cdr process-error)))))
      (error (setf (dfm--state-error state) (error-message-string err)))))
  (force-mode-line-update t))

(defun dfm--query-changed (&rest _)
  (when (and dfm--state (minibufferp))
    (let ((query (minibuffer-contents-no-properties)))
      (unless (equal query (dfm--state-query dfm--state))
        (dfm--cancel-work dfm--state)
        (setf (dfm--state-query dfm--state) query
              (dfm--state-resume-cursor dfm--state) nil)
        (when (timerp (dfm--state-timer dfm--state))
          (cancel-timer (dfm--state-timer dfm--state)))
        (unless (dfm--dirty-p dfm--state)
          (setf (dfm--state-ready dfm--state) nil
                (dfm--state-timer dfm--state)
                (run-with-timer dforderless-minifiles-relative-picker-mv-debounce
                                nil #'dfm--filter-current dfm--state)))))))

(defun dfm--secondary-changed (&rest _)
  (when (and dfm--state (minibufferp))
    (let ((text (minibuffer-contents-no-properties)))
      (unless (equal text (dfm--state-secondary-query dfm--state))
        (setf (dfm--state-secondary-query dfm--state) text
              (dfm--state-resume-cursor dfm--state) nil)
        (funcall (plist-get (dfm--state-secondary dfm--state) :changed)
                 dfm--state text)))))

(defun dfm--query-exit ()
  "Detach query observers before Emacs clears the minibuffer."
  (when dfm--state (dfm--capture-filter-input dfm--state))
  (remove-hook 'after-change-functions #'dfm--query-changed t)
  (remove-hook 'post-command-hook #'dfm--query-changed t)
  (remove-hook 'after-change-functions #'dfm--secondary-changed t)
  (remove-hook 'post-command-hook #'dfm--secondary-changed t))

(defun dfm--prepare-edit ()
  "Restore picker edit restrictions after a rejected edit."
  (add-hook 'before-change-functions #'dfm--before-change nil t))

(defun dfm--before-change (beg end)
  "Protect identities, allowing basename edits and deletion of complete rows."
  (when (and dfm--state (not undo-in-progress))
    (when (eq (dfm--state-stage dfm--state) 'destination)
      (user-error "Destination results are read-only"))
    (unless (minifiles--whole-row-change-p beg end)
      (save-excursion
        (goto-char beg)
        (let* ((line (minifiles--line))
               (entry (gethash (car line) (minifiles--session-baseline minifiles--session)))
               (start (nth 2 line)))
          (unless (and entry (>= beg start) (<= end (line-end-position)))
            (user-error "Edit only the basename, or delete complete rows")))))))

(defun dfm--edited (&rest _)
  (when dfm--state
    (dfm--cancel-scan dfm--state)
    (dfm--decorate)
    (force-mode-line-update)))

(defun dfm--operations (session)
  "Validate basename-only desired rows against the visible baseline."
  (let ((state (dfm--session-state session)) (seen (make-hash-table :test 'eql)) operations)
    (with-current-buffer (dfm--state-buffer state)
      (save-excursion
        (goto-char (point-min))
        (while (< (point) (point-max))
          (pcase-let* ((`(,id ,name ,_) (minifiles--line))
                       (entry (gethash id (minifiles--session-baseline session))))
            (unless (and (null id) (string-empty-p name))
              (unless entry (user-error "Creation and pasted copies are not supported"))
              (when (gethash id seen) (user-error "Duplicate entry: copying is not supported"))
              (puthash id t seen)
              (let* ((source (minifiles--entry-path entry))
                     (destination (minifiles--name-path name (file-name-directory source))))
                (when (string-match-p "/" name)
                  (user-error "Only basenames are editable; use RET to move entries"))
                (unless (equal source destination)
                  (push (minifiles--operation-create :kind 'move :source source
                                                    :destination destination :entry entry) operations)))))
          (forward-line 1))))
    (maphash (lambda (_path entry)
               (unless (gethash (minifiles--entry-id entry) seen)
                 (push (minifiles--operation-create :kind 'delete
                                                   :source (minifiles--entry-path entry) :entry entry)
                       operations)))
             (dfm--state-deleted state))
    (maphash (lambda (id entry)
               (unless (or (gethash id seen)
                           (gethash (minifiles--entry-path entry) (dfm--state-deleted state)))
                 (push (minifiles--operation-create :kind 'delete
                                                   :source (minifiles--entry-path entry) :entry entry)
                       operations)))
             (minifiles--session-baseline session))
    operations))

(defun dfm--mark (mark)
  (unless (eq (dfm--state-stage dfm--state) 'source) (user-error "Mark sources, not destinations"))
  (let* ((visual (bound-and-true-p evil-visual-state-minor-mode))
         (range (when visual (evil-visual-refresh) (evil-visual-range)))
         (beg (cond (range (car range)) ((use-region-p) (region-beginning))
                    (t (line-beginning-position))))
         (end (if (or range (use-region-p))
                  (save-excursion
                    (goto-char (if range (cadr range) (region-end)))
                    (if (and (bolp) (> (point) beg)) (1- (point)) (point)))
                (line-end-position))))
    (save-excursion
      (goto-char beg)
      (beginning-of-line)
      (while (and (< (point) (point-max)) (<= (point) end))
        (when-let ((path (minifiles--current-path)))
          (if mark (puthash path t (dfm--state-marks dfm--state))
            (remhash path (dfm--state-marks dfm--state))))
        (forward-line 1)))
    (when visual (evil-exit-visual-state))
    (deactivate-mark)
    (minifiles--constrain-point)
    (dfm--decorate)
    (force-mode-line-update)))
(defun dfm-mark () (interactive) (dfm--mark t))
(defun dfm-unmark () (interactive) (dfm--mark nil))
(defun dfm-unmark-all ()
  (interactive)
  (clrhash (dfm--state-marks dfm--state)) (dfm--decorate) (force-mode-line-update))

(defun dfm-delete-line-or-marked (&optional register)
  "Stage deletion of this row, or every marked source when it is marked."
  (interactive)
  (unless (eq (dfm--state-stage dfm--state) 'source)
    (user-error "Only sources can be deleted"))
  (let* ((state dfm--state)
         (current (dfm--selected-path state))
         (targets (if (gethash current (dfm--state-marks state))
                      (hash-table-keys (dfm--state-marks state))
                    (list current))))
    ;; Capture complete rows before any removal, including direct invocation.
    (let ((evil-was-yanked-without-register nil))
      (dfm--yank-rows (dfm--marked-row-text state targets) register))
    (dolist (path targets)
      (let ((entry (gethash path (dfm--state-entries state))))
        (unless entry (user-error "Marked source no longer exists: %s" path))
        (puthash path entry (dfm--state-deleted state))
        (remhash path (dfm--state-marks state))))
    (let ((inhibit-modification-hooks t))
      (save-excursion
        (goto-char (point-min))
        (while (< (point) (point-max))
          (if (member (minifiles--current-path) targets)
              (delete-region (line-beginning-position)
                             (min (point-max) (1+ (line-end-position))))
            (forward-line 1)))))
    (dfm--edited)))

(defun dfm--marked-row-text (state paths)
  "Return complete marked rows, preserving pending basename edits."
  (let ((visible (make-hash-table :test 'equal)))
    (save-excursion
      (goto-char (point-min))
      (while (< (point) (point-max))
        (puthash (minifiles--current-path)
                 (concat (buffer-substring-no-properties
                          (line-beginning-position) (line-end-position)) "\n") visible)
        (forward-line 1)))
    (apply #'concat
           (mapcar
            (lambda (path)
              (let ((entry (gethash path (dfm--state-entries state))))
                (unless entry (user-error "Marked source no longer exists: %s" path))
                (or (gethash path visible)
                    (format "/%d %s\n" (minifiles--entry-id entry)
                            (file-name-nondirectory (directory-file-name path))))))
            (sort (copy-sequence paths) #'string-lessp)))))

(defun dfm--marked-operator-p ()
  (and (derived-mode-p 'dfm-results-mode) dfm--state
       (eq (dfm--state-stage dfm--state) 'source)
       (gethash (minifiles--current-path) (dfm--state-marks dfm--state))))

(defun dfm--yank-rows (text register)
  "Store TEXT with native Evil registers and this picker's paste handler."
  (minifiles--store-linewise-register
   (propertize text 'dfm-register-state dfm--state)
   register #'dfm--yank-line-handler))

(defun dfm--yank-marked (register)
  "Yank all marked rows, including candidates hidden by the current filter."
  (dfm--yank-rows (dfm--marked-row-text
                  dfm--state (hash-table-keys (dfm--state-marks dfm--state))) register))

(defun dfm--yank-line-handler (text)
  "Restore cut rows, retaining identities and rejecting creation or copies."
  (if (not (derived-mode-p 'dfm-results-mode))
      (evil-yank-line-handler text)
    (unless (and (eq (dfm--state-stage dfm--state) 'source)
                 (eq (get-text-property 0 'dfm-register-state text) dfm--state))
      (user-error "Paste rows cut from this source picker"))
    (unless (= (or evil-paste-count 1) 1)
      (user-error "Copying candidates is not supported"))
    (let ((seen (make-hash-table :test 'eql)) entries)
      (save-excursion
        (goto-char (point-min))
        (while (< (point) (point-max))
          (puthash (car (minifiles--line)) t seen)
          (forward-line 1)))
      (dolist (row (split-string text "\n" t))
        (unless (string-match "\\`/\\([0-9]+\\) \\([^/\n\r]+\\)\\'" row)
          (user-error "Only original candidate rows can be pasted"))
        (let* ((id (string-to-number (match-string 1 row)))
               (entry (cl-find id (hash-table-values (dfm--state-entries dfm--state))
                               :key #'minifiles--entry-id)))
          (unless entry (user-error "Candidate no longer belongs to this picker"))
          (when (gethash id seen) (user-error "Candidate already present; copying is not supported"))
          (puthash id t seen)
          (push entry entries)))
      ;; Baselines cover restored hidden rows too, so undo and synchronization
      ;; can distinguish a subsequent deletion from mere filtering.
      (dolist (entry entries)
        (puthash (minifiles--entry-id entry) entry
                 (minifiles--session-baseline minifiles--session)))
      (let ((inhibit-modification-hooks t)
            (origin (point))
            (before (eq this-command 'evil-paste-before))
            (rows (substring-no-properties text)))
        (unless (string-suffix-p "\n" rows)
          (setq rows (concat rows "\n")))
        ;; Candidate rows are logical lines.  Do not delegate positioning to
        ;; Evil motions, which can be remapped or operate on display lines.
        ;; Always insert at a row boundary, never at the basename cursor.
        (if before
            (goto-char (line-beginning-position))
          (goto-char (line-end-position))
          (cond ((not (eobp)) (forward-char 1))
                ((not (bolp)) (insert "\n"))))
        (let ((beg (point)))
          (insert rows)
          (setq evil-last-paste
                (list (if before 'evil-paste-before 'evil-paste-after)
                      1 origin beg (point)))
          (evil-set-marker ?\[ beg)
          (evil-set-marker ?\] (1- (point)))
          (goto-char beg)))
      (minifiles--decorate)
      (dfm--edited)
      (minifiles--constrain-point))))

(defun dfm--evil-yank-advice (original beg end &optional type register yank-handler)
  "Treat marked candidates as a linewise selection for yank operators."
  (cond
   ((dfm--marked-operator-p) (dfm--yank-marked register))
   ((and (derived-mode-p 'dfm-results-mode) dfm--state
         (eq (dfm--state-stage dfm--state) 'source) (eq type 'line))
    (dfm--yank-rows (buffer-substring-no-properties beg end) register))
   (t (funcall original beg end type register yank-handler))))

(defun dfm--evil-paste-advice (original count &optional register yank-handler)
  "Restore linewise handling when clipboard transport strips row properties.
The row handler still validates every identity and rejects duplicates before
inserting anything.  Ordinary basename text retains Evil's paste behavior."
  (if (not (and (derived-mode-p 'dfm-results-mode) dfm--state
                (eq (dfm--state-stage dfm--state) 'source)))
      (funcall original count register yank-handler)
    (let ((text (if register (evil-get-register register) (current-kill 0))))
      (if (not (and (stringp text) (string-match-p "\\`/[0-9]+ " text)))
          (funcall original count register yank-handler)
        (let* ((prepared (copy-sequence text))
               (state (or (get-text-property 0 'dfm-register-state text) dfm--state))
               (get-register (symbol-function 'evil-get-register)))
          (unless (string-suffix-p "\n" prepared)
            (setq prepared (concat prepared "\n")))
          ;; Apply one handler to the entire payload, including its newline.
          (add-text-properties 0 (length prepared)
                               (list 'dfm-register-state state
                                     'yank-handler (list #'dfm--yank-line-handler nil t))
                               prepared)
          ;; Read the clipboard once; a second read can strip the properties
          ;; again.  Keep the real kill ring and named registers untouched.
          (let ((kill-ring (cons prepared kill-ring))
                (kill-ring-yank-pointer nil)
                (interprogram-paste-function nil))
            (cl-letf (((symbol-function 'evil-get-register)
                       (lambda (name &rest args)
                         (if (eq name register) prepared
                           (apply get-register name args)))))
              (funcall original count register #'dfm--yank-line-handler))))))))

(defun dfm--evil-delete-advice (original beg end &optional type register yank-handler)
  "Treat marked candidates as a linewise selection for delete operators."
  (if (dfm--marked-operator-p)
      (dfm-delete-line-or-marked register)
    (funcall original beg end type register yank-handler)))

(defun dfm-toggle-focus ()
  (interactive)
  (let* ((state (or dfm--state dfm--current))
         (in-query (minibufferp)))
    (setf (dfm--state-focus-results state) in-query)
    (if in-query
        (select-window (dfm--state-window state))
      (when (active-minibuffer-window) (select-window (active-minibuffer-window))))))

(defun dfm--event (action)
  (let ((state (or dfm--state dfm--current)))
    (unless (and state (dfm--state-reading state)) (user-error "Picker filter is not active"))
    (dfm--capture-filter-input state)
    (setf (dfm--state-cursor state) (dfm--cursor-snapshot state))
    ;; Freeze the visible selection before minibuffer teardown restores point.
    (throw 'dfm-event (if (memq action '(accept open open-file))
                          (cons action (dfm--selected-path state))
                        action))))
(defun dfm-accept () (interactive) (dfm--event 'accept))
(defun dfm-open ()
  "Quit this workspace and open the selected file or directory.
Directories open in a Minifiles buffer; files open with `find-file'."
  (interactive)
  (dfm--event 'open))
(defun dfm-toggle-filter-mode ()
  "Switch the filter minibuffer between the names query and the secondary filter."
  (interactive)
  (let ((state (or dfm--state dfm--current)))
    (unless (and state (dfm--state-secondary state))
      (user-error "This picker has no second filter"))
    (when (buffer-live-p (dfm--state-minibuffer state))
      (let ((text (with-current-buffer (dfm--state-minibuffer state)
                    (minibuffer-contents-no-properties))))
        (if (eq (dfm--state-filter-mode state) 'secondary)
            (setf (dfm--state-secondary-query state) text)
          (setf (dfm--state-query state) text))))
    (dfm--event 'toggle-filter)))

(defun dfm-backtab ()
  "S-TAB: switch filters when the picker has a second filter, else `dfm-open'."
  (interactive)
  (if (when-let ((state (or dfm--state dfm--current)))
        (dfm--state-secondary state))
      (dfm-toggle-filter-mode)
    (dfm-open)))
(defun dfm-back () (interactive) (dfm--event 'back))
(defun dfm-change-sort ()
  "Open the Oil-compatible sort chooser for this flow picker."
  (interactive)
  (let ((state (or dfm--state dfm--current)))
    (unless (dfm--state-sort-enabled state)
      (user-error "Sorting is not enabled for this picker"))
    (dfm--event 'change-sort)))
(defun dfm-save () (interactive) (dfm--event 'save))
(defun dfm-quit () (interactive) (dfm--event 'quit))
(defun dfm-discard () (interactive) (dfm--event 'discard))
(defun dfm-recover () (interactive) (dfm--event 'recover))
(defun dfm-insert-basename (count)
  (interactive "p")
  (pcase-let ((`(,_ ,_name ,start) (minifiles--line)))
    (goto-char start)
    (evil-insert count)))

(defun dfm-beginning-of-basename ()
  "Move to the first editable character, after the concealed identity."
  (interactive)
  (goto-char (nth 2 (minifiles--line))))

(defun dfm-go-out (&optional count)
  "Like `minifiles-go-out', but never walks past this pane's own root.
Native `minifiles--go-out-once' prepends the real filesystem parent onto
the branch once focus reaches 0 -- correct for an ordinary drill-down
session rooted anywhere, but this pane's own root is already registered
at branch position 0 (see `dfm--make'), so `h' from here should return
to the fd results pane, not walk further up the real filesystem."
  (interactive "p")
  (if (or (dfm--state-directory-only (dfm--session-state minifiles--session))
          (> (minifiles--session-focus minifiles--session) 0))
      (minifiles-go-out count)
    (message "Already at the fd results pane")))

(defun dfm-go-out-plus (&optional count)
  "`dfm-go-out', then trim the branch to the right; see `minifiles-go-out-plus'."
  (interactive "p")
  (if (or (dfm--state-directory-only (dfm--session-state minifiles--session))
          (> (minifiles--session-focus minifiles--session) 0))
      (minifiles-go-out-plus count)
    (message "Already at the fd results pane")))

(defun dfm--file-target (state)
  "Return a normal window in which STATE can visit a file.

The results window and the Miller columns belong to the transient picker.
Visiting a file in one of those windows makes the next picker redraw replace
the file buffer.  Reuse another ordinary window in the same frame when there
is one; otherwise split the rightmost column and reserve the new pane for
file visits."
  (let* ((session (dfm--state-session state))
         (frame (window-frame (dfm--state-window state)))
         (columns (mapcar #'cdr (minifiles--session-column-windows session)))
         (target (cl-find-if
                  (lambda (window)
                    (and (not (memq window columns))
                         (not (window-dedicated-p window))
                         (not (minibufferp (window-buffer window)))) )
                  (window-list frame 'no-minibuffer))))
    (or target
        (let ((edge (or (cdr (car (last (minifiles--session-column-windows session))))
                        (dfm--state-window state))))
          (condition-case nil
              (split-window edge nil 'right)
            (error (split-window edge nil 'below)))))))

(defun dfm-go-in (&optional close count)
  "Enter the selected entry, focusing files outside the picker columns."
  (interactive (list nil (prefix-numeric-value current-prefix-arg)))
  (let* ((state (or dfm--state dfm--current))
         (session (dfm--state-session state))
         (target (dfm--file-target state)))
    ;; `minifiles--go-in-once' deliberately uses the session target.  Keep
    ;; this target after the call so repeated `l' visits reuse the file pane.
    (setf (minifiles--session-target session) target)
    (minifiles-go-in close count)
    ;; Native navigation restores column focus during its final redraw.
    ;; Transfer it afterwards only when traversal actually visited a file;
    ;; directory-only traversal must keep focus in its destination column.
    (when (window-live-p target)
      (let ((path (with-current-buffer
                      (minifiles--buffer session (minifiles--focus-directory session))
                    (minifiles--current-path))))
        (when (and path
                   (equal path (buffer-file-name (window-buffer target))))
          (set-window-parameter target 'dfm-file-view state)
          (set-window-parameter target 'minifiles-file-view
                                (cons session (window-buffer target)))
          (with-current-buffer (window-buffer target) (dfm-file-view-mode 1))
          (select-window target))))))

(defun dfm-go-in-plus (&optional count)
  "Like `dfm-go-in', but return an `open-file' event after visiting a file.

Native `minifiles-go-in-plus' closes its view after a file.  The picker view
must translate that close into completion, so file-flow can open the file
after its temporary picker layout has been removed instead of mistaking the
close for cancellation."
  (interactive "p")
  (let* ((state (or dfm--state dfm--current))
         (session (dfm--state-session state))
         (original-adapter (minifiles--session-adapter session))
         (adapter (copy-sequence original-adapter)))
    (plist-put adapter :close (lambda () (dfm--event 'open-file)))
    (unwind-protect
        (progn
          (setf (minifiles--session-adapter session) adapter)
          (dfm-go-in t count))
      (setf (minifiles--session-adapter session) original-adapter))))

(defvar dfm-results-mode-map
  (let ((map (make-sparse-keymap)))
    ;; Do not bind m/u/U (or other single-letter Evil keys used for marks /
    ;; undo).  Marking is Evil-normal ←/→ only.
    (dolist (binding '(("C-g" . dfm-quit) ("RET" . dfm-accept)
                       ("C-c C-b" . dfm-back)
                       ("TAB" . dfm-toggle-focus) ("<tab>" . dfm-toggle-focus)
                       ("<backtab>" . dfm-backtab) ("S-TAB" . dfm-backtab)
                       ;; Match native `minifiles-mode-map': C-c C-c synchronizes
                       ;; (confirm + apply).  Accept is RET only -- binding C-c C-c
                       ;; to accept made a dirty buffer show the close-style
                       ;; "Pending edits" dialog before the real sync confirm.
                       ("C-c C-c" . minifiles-synchronize)
                       ("C-x C-s" . minifiles-synchronize)
                       ("=" . minifiles-synchronize)
                       ("C-c C-k" . minifiles-close) ("C-c C-r" . dfm-discard)
                       ("C-c C-f" . dfm-recover)))
      (define-key map (kbd (car binding)) (cdr binding)))
    map))

(define-derived-mode dfm-results-mode minifiles-mode "Minifiles fd"
  "One editable recursive result list, with Dired-like marks."
  ;; The inherited `minifiles--post-command' stays: this buffer is branch
  ;; position 0, so it tracks focus, drops stale entered columns and
  ;; refreshes the preview exactly as in any other minifiles column.
  (set-keymap-parent dfm-results-mode-map nil)
  (add-hook 'post-command-hook #'minifiles--constrain-point nil t)
  (add-hook 'evil-normal-state-entry-hook #'minifiles--constrain-point nil t)
  (add-hook 'before-change-functions #'dfm--before-change nil t)
  (add-hook 'pre-command-hook #'dfm--prepare-edit nil t)
  (add-hook 'after-change-functions #'dfm--edited nil t)
  (setq-local header-line-format '(:eval (dfm--header))))

(with-eval-after-load 'evil
  (evil-set-initial-state 'dfm-results-mode 'normal)
  (evil-declare-motion #'dfm-beginning-of-basename)
  (evil-add-command-properties #'dfm-beginning-of-basename :type 'exclusive)
  (evil-define-key* '(normal motion visual operator) dfm-results-mode-map
    "0" #'dfm-beginning-of-basename "^" #'dfm-beginning-of-basename
    "g0" #'dfm-beginning-of-basename "g^" #'dfm-beginning-of-basename)
  ;; Leave m/u/U unbound so Evil's marker and undo commands remain available.
  ;; Column keys copied from `minifiles--evil-setup', normal state only as
  ;; there.  h/H go through `dfm-go-out' so they stop at this pane.  `<'
  ;; (trim-left) and `@' (reveal-cwd) are left out: the first would drop
  ;; this pane off branch position 0, the second is a no-op when cwd is
  ;; the picker root.
  (evil-define-key* 'normal dfm-results-mode-map
    (kbd "<right>") #'dfm-mark
    (kbd "<left>") #'dfm-unmark
    "h" #'dfm-go-out "l" #'dfm-go-in
    "H" #'dfm-go-out-plus "L" #'dfm-go-in-plus
    ">" #'minifiles-trim-right "gp" #'minifiles-toggle-preview
    (kbd "<backspace>") #'minifiles-reset (kbd "DEL") #'minifiles-reset
    (kbd "SPC o o") #'minifiles-open-or-reveal
    (kbd "SPC o d") #'minifiles-reveal-in-finder
    (kbd "SPC o t") #'my-file-flow-open-house-sidebar
    "g?" #'minifiles-help
    "=" #'minifiles-synchronize
    "I" #'dfm-insert-basename
    ;; Match the Jumper picker's `g r': apply the rename immediately through
    ;; the shared Jumper-aware path, then refresh this fd result workspace.
    (kbd "g r") #'minifiles-rename-current
    (kbd "RET") #'dfm-accept
    (kbd "C-c C-c") #'minifiles-synchronize
    (kbd "TAB") #'dfm-toggle-focus (kbd "<tab>") #'dfm-toggle-focus
    (kbd "<backtab>") #'dfm-backtab (kbd "S-TAB") #'dfm-backtab)
  (evil-define-key* 'visual dfm-results-mode-map
    (kbd "<right>") #'dfm-mark
    (kbd "<left>") #'dfm-unmark)
  (advice-add 'evil-delete :around #'dfm--evil-delete-advice)
  (advice-add 'evil-yank :around #'dfm--evil-yank-advice)
  (advice-add 'evil-paste-after :around #'dfm--evil-paste-advice)
  (advice-add 'evil-paste-before :around #'dfm--evil-paste-advice)
  (evil-define-key* 'motion dfm-results-mode-map
    "=" #'minifiles-synchronize
    (kbd "RET") #'dfm-accept
    (kbd "C-c C-c") #'minifiles-synchronize
    (kbd "TAB") #'dfm-toggle-focus (kbd "<tab>") #'dfm-toggle-focus
    (kbd "<backtab>") #'dfm-backtab (kbd "S-TAB") #'dfm-backtab)
  (evil-define-key* 'insert dfm-results-mode-map
    (kbd "TAB") #'dfm-toggle-focus (kbd "<tab>") #'dfm-toggle-focus
    (kbd "<backtab>") #'dfm-backtab (kbd "S-TAB") #'dfm-backtab))

(defvar dfm-query-map
  (let ((map (make-sparse-keymap)))
    (set-keymap-parent map minibuffer-local-map)
    (dolist (binding '(("C-g" . dfm-quit) ("RET" . dfm-accept) ("C-c C-c" . dfm-accept)
                       ("C-c C-b" . dfm-back)
                       ("TAB" . dfm-toggle-focus) ("<tab>" . dfm-toggle-focus)
                       ("<backtab>" . dfm-backtab) ("S-TAB" . dfm-backtab)))
      (define-key map (kbd (car binding)) (cdr binding)))
    map))

(defun dfm--prompt-chip (label text)
  "Return a shadowed \"[LABEL: TEXT] \" prompt prefix, or \"\" for blank TEXT."
  (let ((text (string-trim (or text ""))))
    (if (string-empty-p text) ""
      (propertize (format "[%s: %s] " label (truncate-string-to-width text 40 nil nil "…"))
                  'face 'shadow))))

(defun dfm--prompt (state)
  "Return the filter prompt, showing the inactive filter only when it has text."
  (let ((base (or (dfm--state-prompt-label state)
                  (if (eq (dfm--state-stage state) 'source) "Move sources" "Move to directory")))
        (name (plist-get (dfm--state-secondary state) :name)))
    (if (eq (dfm--state-filter-mode state) 'secondary)
        (concat (dfm--prompt-chip "names" (dfm--state-query state))
                base " (" name "): ")
      (concat (and name (dfm--prompt-chip name (dfm--state-secondary-query state)))
              base ": "))))

(defun dfm--read-event (state)
  (setf (dfm--state-reading state) t)
  (unwind-protect
      (condition-case nil
          (catch 'dfm-event
            (let ((secondary (and (eq (dfm--state-filter-mode state) 'secondary)
                                  (dfm--state-secondary state))))
              (minibuffer-with-setup-hook
                  (lambda ()
                    (setq-local dfm--state state)
                    (setf (dfm--state-minibuffer state) (current-buffer))
                    (if secondary
                        (progn
                          (add-hook 'after-change-functions #'dfm--secondary-changed nil t)
                          (add-hook 'post-command-hook #'dfm--secondary-changed nil t))
                      ;; Same Orderless completion style the consult pickers set in
                      ;; `dforderless-picker-ui-call'.  Filtering itself is driven by
                      ;; `dfm--compile-query' / `dfm--filter-current', not completing-read.
                      (setq-local completion-styles '(orderless-jesh-slash-paths))
                      (setq-local completion-category-overrides
                                  '((file (styles orderless-jesh-slash-paths))))
                      (add-hook 'after-change-functions #'dfm--query-changed nil t)
                      ;; Some input commands inhibit modification hooks.  Observe
                      ;; their final text as well, without re-scheduling unchanged input.
                      (add-hook 'post-command-hook #'dfm--query-changed nil t))
                    (add-hook 'minibuffer-exit-hook #'dfm--query-exit nil t)
                    (when (dfm--state-focus-results state)
                      (select-window (dfm--state-window state))))
                (if secondary
                    (funcall (plist-get secondary :read) state (dfm--prompt state)
                             (dfm--state-secondary-query state))
                  (read-from-minibuffer (dfm--prompt state)
                                        (dfm--state-query state) dfm-query-map))))
            (cons 'accept (dfm--selected-path state)))
        (quit 'quit))
    (setf (dfm--state-reading state) nil (dfm--state-minibuffer state) nil)))

(defun dfm--sources (state &optional selected-path)
  (let* ((paths (or (hash-table-keys (dfm--state-marks state))
                    (when-let ((path (or selected-path (dfm--selected-path state))))
                      (list path))))
         (entries (mapcar (lambda (path)
                            (or (gethash path (dfm--state-entries state))
                                (user-error "Marked source no longer exists: %s" path))) paths)))
    (unless entries (user-error "No source selected"))
    (dfm--top-level-entries entries)))

(defun dfm--top-level-entries (entries)
  "Exclude descendants of selected directories from ENTRIES."
  (cl-remove-if
     (lambda (entry)
       (cl-some (lambda (other)
                  (and (not (eq entry other))
                       (eq (minifiles--entry-kind other) 'directory)
                       (file-in-directory-p (minifiles--entry-path entry)
                                            (minifiles--entry-path other)))) entries)) entries))

(defun dfm--move-operations (state destination)
  (unless (dfm--destination-p state destination) (user-error "Invalid destination"))
  (let (operations)
    (dolist (entry (dfm--state-sources state))
      (let* ((source (minifiles--entry-path entry))
             (target (concat (file-name-as-directory destination) (file-name-nondirectory source))))
        (unless (equal source target)
          (push (minifiles--operation-create :kind 'move :source source :destination target :entry entry)
                operations))))
    (minifiles--validate operations)))

(defun dfm--refresh (session &optional _operations)
  (let ((state (dfm--session-state session)))
    (minifiles-git--invalidate-directory (dfm--state-root state))
    (with-current-buffer (dfm--state-buffer state) (set-buffer-modified-p nil))
    (clrhash (dfm--state-deleted state))
    ;; Hidden marked entries must retain identities after an explicit refresh.
    (maphash (lambda (path entry)
               (if (not (minifiles--exists-p path))
                   (remhash path (dfm--state-entries state))
                 (setf (minifiles--entry-signature entry) (minifiles--signature path)
                       (minifiles--entry-kind entry) (minifiles--kind path))))
             (dfm--state-entries state))
    (maphash (lambda (path _) (unless (minifiles--exists-p path)
                              (remhash path (dfm--state-marks state))))
             (dfm--state-marks state))
    (dfm--scan state)
    (dfm--show session)))

(defun dfm--apply (state operations)
  "Use the same validated, confirmed transaction boundary as minifiles."
  (let ((session (dfm--state-session state)) completed)
    (dfm--cancel-scan state)
    (when (minifiles--session-failure session)
      (user-error "Inspect *minifiles recovery*, then use C-c C-f to recover"))
    (minifiles--validate operations)
    (minifiles--invalidate-house-artwork)
    (when (and operations (minifiles--confirm session operations))
      (minifiles--validate operations)
      (condition-case err
          ;; Track successful primitives for the existing recovery journal,
          ;; while preserving the House advice around the batch executor.
          (let ((execute (symbol-function 'minifiles--execute-one)))
            (cl-letf (((symbol-function 'minifiles--execute-one)
                       (lambda (op) (prog1 (funcall execute op) (push op completed)))))
              (minifiles--apply-operations operations)))
        (error
         (minifiles--record-failure session operations completed err)
         (signal (car err) (cdr err)))))
    (dfm--refresh session)
    (minifiles--refresh-house-artwork)))

(defun dfm--return-source (state)
  (setf (dfm--state-stage state) 'source
        (dfm--state-focus-results state) nil
        (dfm--state-query state) (dfm--state-source-query state))
  (dfm--scan state))

(defun dfm--resolve-edits (state)
  (if (not (dfm--dirty-p state)) t
    (pcase (read-char-choice "Pending edits: [s]ave, [d]iscard, [c]ancel: " '(?s ?d ?c))
      (?s (dfm--apply state (dfm--operations (dfm--state-session state))) t)
      (?d (when (minifiles--session-failure (dfm--state-session state))
            (user-error "Use recovery before continuing"))
          (dfm--refresh (dfm--state-session state)) t)
      (_ nil))))

(defun dfm--make (root window)
  (let* ((session (minifiles--new-session root window))
         (buffer (generate-new-buffer "*minifiles fd results*"))
         (state (dfm--state-create :root (minifiles--directory root) :session session
                                  :buffer buffer :window window
                                  :marks (make-hash-table :test 'equal)
                                  :deleted (make-hash-table :test 'equal)
                                  :entries (make-hash-table :test 'equal)
                                  :sort '(name . asc)
                                  :sort-enabled dfm-picker-sort-enabled
                                  :depth-sort dfm-picker-depth-sort)))
    (setf (minifiles--session-adapter session)
          (list :state state :show #'dfm--show :refresh #'dfm--refresh
                :eager-avatar-limit 75 :async-decoration t :decorate-row #'dfm--decorate-row
                :operations #'dfm--operations :report #'dfm--report :decorate #'dfm--decorate
                :sort (lambda (paths) (dfm--sort-paths state paths))
                :synchronize #'dfm-save :close #'dfm-quit :recover #'dfm-recover))
    (with-current-buffer buffer
      (dfm-results-mode)
      (setq-local dfm--state state minifiles--session session default-directory (dfm--state-root state))
      (minifiles-git--attach))
    (puthash (dfm--state-root state) buffer (minifiles--session-buffers session))
    state))

(defun dfm--cleanup (state)
  (setf (dfm--state-closing state) t)
  (dfm--cancel-scan state)
  (when-let ((cleanup (plist-get (dfm--state-secondary state) :cleanup)))
    (funcall cleanup state))
  (minifiles--dispose (dfm--state-session state)))

(defun dfm-directory-pick-one (root role &optional source)
  "Choose a path with ordinary editable Miller columns rooted at ROOT.
No fd scan or filter minibuffer is used.  RET selects an entry, C-c C-b
returns `back', and L returns `(open-file . PATH)' after a file visit.
ROLE and SOURCE constrain destination selection in file-flow."
  (let* ((previous-session minifiles--session)
         (previous-suspended (and previous-session
                                  (minifiles--session-suspended previous-session)))
         (state (dfm--make root (selected-window)))
         (session (dfm--state-session state))
         (dfm--current state)
         ;; The transient columns replace the persistent owner's panes.
         ;; Its idle refresh would otherwise collapse them and restore the
         ;; ordinary editable buffer underneath our selection prompt.
         ;; Reuse the owner lifecycle's existing suspension flag only for
         ;; this recursive picker; unwinding restores normal owner refresh.
         (minifiles--restoring t)
         result)
    ;; Replace the recursive results buffer with a native directory buffer;
    ;; use native identity, creation and synchronization for every column.
    (with-current-buffer (dfm--state-buffer state)
      (setq minifiles--session nil))
    (kill-buffer (dfm--state-buffer state))
    (remhash (dfm--state-root state) (minifiles--session-buffers session))
    (setf (dfm--state-directory-only state) t
          (dfm--state-resume-cursor state) dfm-picker-initial-filter-state
          (dfm--state-stage state) role
          (dfm--state-ready state) t
          ;; Install native decoration before creating the first column.
          ;; The recursive adapter defers large hidden listings, leaving
          ;; this initial column without icons or concealed entry IDs.
          (minifiles--session-adapter session)
          (list :state state :show #'dfm--show :close #'dfm-quit :report #'dfm--report
                :sort (lambda (paths) (dfm--sort-paths state paths)))
          (dfm--state-buffer state) (minifiles--buffer session (dfm--state-root state)))
    (unwind-protect
        (save-window-excursion
          ;; Already queued layout callbacks and the caller's native
          ;; post-command hook must also leave our replacement panes alone.
          (when previous-session
            (setf (minifiles--session-suspended previous-session) t))
          (dfm--show session)
          (dfm--restore-cursor state)
          (let (done)
            (while (not done)
              (let* ((event (progn
                              (setf (dfm--state-reading state) t
                                    (dfm--state-cursor state) nil)
                              (condition-case nil
                                  (catch 'dfm-event
                                    (message "%s: RET = select   C-g = cancel   C-c C-b = back"
                                             (or dfm-picker-prompt-label
                                                 (if (eq role 'source) "Choose source"
                                                   "Choose destination directory")))
                                    ;; Rendering replaces the buffer in the
                                    ;; same window.  Its with-current-buffer
                                    ;; forms restore the caller, so explicitly
                                    ;; enter the displayed column's keymaps.
                                    (set-buffer (window-buffer (selected-window)))
                                    (recursive-edit)
                                    'quit)
                                (quit 'quit))))
                     (action (if (consp event) (car event) event))
                     (path (and (consp event) (cdr event))))
                (unless (dfm--state-cursor state)
                  (setf (dfm--state-cursor state) (dfm--cursor-snapshot state)))
                (condition-case err
                    (let ((choice (if (minifiles--dirty-p session)
                                      (read-char-choice
                                       "Pending edits: [s]ynchronize, [d]iscard, [c]ancel: " '(?s ?d ?c))
                                    ?d)))
                      (when (or (= choice ?d)
                                (and (= choice ?s)
                                     (with-current-buffer (dfm--state-buffer state)
                                       (minifiles-synchronize))))
                        (pcase action
                          ('quit (setq done t))
                          ('back (setq result 'back done t))
                          ('open-file (setq result (cons 'open-file path) done t))
                          ('change-sort
                           (dfm--choose-sort state)
                           (dfm--sort-directory-buffers state))
                          ('accept
                           (setq path (or path (and (eq role 'destination)
                                                   (minifiles--focus-directory session))))
                           (unless path (user-error "No entry selected"))
                           (when (eq role 'destination)
                             (unless (and (file-directory-p path)
                                          (or (not source)
                                              (cl-every (lambda (item)
                                                          (my-file-flow--valid-destination-p path item))
                                                        (if (listp source) source (list source)))))
                               (user-error "Choose a valid destination directory")))
                           (setq result
                                 (if (and dfm-picker-select-marked (eq role 'source)
                                          (> (hash-table-count (minifiles--session-marks session)) 0))
                                     (let ((entries
                                            (mapcar (lambda (id)
                                                      (or (gethash id (minifiles--session-baseline session))
                                                          (user-error "Marked source no longer exists")))
                                                    (hash-table-keys (minifiles--session-marks session)))))
                                       (mapcar #'minifiles--entry-path
                                               (dfm--top-level-entries entries)))
                                   path)
                                 done t)))))
                  (error (message "%s" (error-message-string err))))))))
      (setq dfm-picker-last-filter-state (dfm--filter-snapshot state))
      (dfm--cleanup state)
      (when previous-session
        (setf (minifiles--session-suspended previous-session) previous-suspended)))
    result))

;;;###autoload
(defun dforderless-minifiles-relative-picker-mv ()
  "Filter recursive fd results in one editable minifiles pane.
In Evil normal mode, → marks and ← unmarks the current row without moving
point.  `m'/`u'/`U' keep their Evil bindings.  TAB switches filter/results
focus.  S-TAB opens the selected file (`find-file') or directory
(`minifiles-buffer-visit'), then quits this workspace.  RET chooses one
destination for the batch.  `g r' renames the selected entry immediately
through the Jumper-aware rename path.  Edit basenames or delete complete
rows, then save with =, :w or C-x C-s.  No creation, copying, editable
parent paths, or Miller columns are enabled."
  (interactive)
  (require 'dforderless)
  (require 'house-obsidian-sync)
  (require 'orderless-jumper-picker)
  (require 'nerd-icons nil t)
  (minifiles--ensure-house-artwork)
  (unless (executable-find "fd") (user-error "This picker requires fd"))
  (let* ((state (dfm--make (dforderlessmv--relative-root) (selected-window)))
         (dfm--current state)
         open-path)
    (unwind-protect
        (save-window-excursion
          (dfm--show (dfm--state-session state))
          (dfm--scan state)
          (let (done)
            (while (not done)
              (condition-case err
                  (let* ((event (dfm--read-event state))
                         (action (if (consp event) (car event) event))
                         (selected-path (if (consp event) (cdr event)
                                          (dfm--selected-path state))))
                    (with-current-buffer (dfm--state-buffer state)
                      (pcase action
                        ('quit (setq done (dfm--resolve-edits state)))
                        ('save (when (eq (dfm--state-stage state) 'source)
                                 (dfm--apply state (dfm--operations (dfm--state-session state)))))
                        ('discard (when (yes-or-no-p "Discard edits and reload results? ")
                                    (dfm--refresh (dfm--state-session state))))
                        ('recover (minifiles--directory-recover)
                                  (dfm--scan state))
                        ('back (when (and (eq (dfm--state-stage state) 'destination)
                                          (dfm--resolve-edits state))
                                 (dfm--return-source state)))
                        ((or 'open 'open-file)
                         (when (dfm--resolve-edits state)
                           (unless selected-path (user-error "No result selected"))
                           (setq open-path (expand-file-name selected-path)
                                 done t)))
                        ('accept
                         (if (dfm--dirty-p state)
                             (dfm--resolve-edits state)
                           (unless (dfm--state-ready state)
                             (user-error "Wait for the current fd filter to finish"))
                           (unless (or selected-path
                                       (and (eq (dfm--state-stage state) 'source)
                                            (> (hash-table-count (dfm--state-marks state)) 0)))
                             (user-error "No result selected"))
                           (if (eq (dfm--state-stage state) 'source)
                               (progn
                                 (setf (dfm--state-sources state) (dfm--sources state selected-path)
                                       (dfm--state-source-query state) (dfm--state-query state)
                                       (dfm--state-source-point state) selected-path
                                       (dfm--state-stage state) 'destination
                                       (dfm--state-focus-results state) nil
                                       (dfm--state-query state) "")
                                 (dfm--scan state))
                             (let ((destination selected-path))
                               (unless destination (user-error "No destination selected"))
                               (dfm--apply state (dfm--move-operations state destination))
                               (dfm--return-source state))))))))
                (quit nil)
                (error (setf (dfm--state-error state) (error-message-string err))
                       (message "%s" (error-message-string err)))))))
      (dfm--cleanup state))
    (when open-path
      (orderless-jumper-open open-path))))

(add-to-list 'minifiles--buffer-commands 'dforderless-minifiles-relative-picker-mv)

(defun dfm--set-static-candidates (state candidates)
  "Load CANDIDATES into STATE directly, bypassing `dfm--scan's `fd' process.
Used when the candidate set is already known and has no single directory
to recurse into with `fd' (e.g. a flat bookmark list), while still reusing
every other piece of dfm's rendering, decoration, filtering, marks, and
editing machinery -- `dfm--render' only ever consumes
`dfm--state-candidates', however that list was produced.

Every CANDIDATES path is normalized with `directory-file-name', exactly
like the paths an `fd' scan produces (see `dfm--scan-done'): `dfm--render'
takes each candidate's basename with a plain `file-name-nondirectory' on
the raw path, which silently returns an empty string for any path with a
trailing slash, so directories in CANDIDATES must have that slash removed
here or their rows would render with a blank name.  Every candidate must
also already be under STATE's root -- `dfm--destination-p' requires it on
the destination stage, exactly as it does for `fd'-scanned candidates."
  (dfm--cancel-scan state)
  (setf (dfm--state-metadata state) (make-hash-table :test 'equal))
  (with-current-buffer (dfm--state-buffer state) (minifiles--clear-decoration-cache))
  (setf (dfm--state-candidates state)
        (mapcar (lambda (path) (directory-file-name (expand-file-name path))) candidates)
        (dfm--state-loaded state) t
        (dfm--state-error state) nil)
  (dfm--filter-current state))

(defun dforderless-minifiles-relative-picker-mv-pick-one (root stage &optional sources candidates)
  "Pick exactly one path under ROOT with the full dfm results UI.

This is a single-stage entry point into the same session, results buffer,
icon/avatar decoration (`dfm--decorate'/`minifiles--decorate'), and
basename-only inline-rename editing (`dfm--before-change') as the two-stage
`dforderless-minifiles-relative-picker-mv' command above -- it just stops
after one stage instead of chaining source selection into a destination
selection and a move.  Callers that need a full move should call that
command directly instead of composing two calls to this function.

STAGE is `source' or `destination', with the same meaning as
`dfm--state-stage'.  When STAGE is `destination' and CANDIDATES is nil,
SOURCES must be a list of absolute paths already chosen as sources; only
directories valid for all of them (per `dfm--destination-p', the same
check the two-stage command uses) are offered as candidates, and ROOT
itself is offered too.

When CANDIDATES is given, it is a list of absolute paths to offer
directly -- e.g. a flat, scattered bookmark list with no single directory
`fd' could usefully recurse into -- and no `fd' process is started; ROOT
should then be a real existing directory to root the results buffer's
relative-path display at (its own common ancestor, for instance), not a
directory that is scanned.  SOURCES still filters CANDIDATES exactly as it
would filter an `fd' scan when STAGE is `destination'.

When `dfm-secondary-filter' is non-nil, S-TAB switches the filter
minibuffer to that filter and back instead of opening; both filters
narrow the rows together.

When `dfm-picker-select-marked' is non-nil, source RET returns all marked
paths (excluding descendants of marked directories).  Otherwise, marks
remain a visual/editing aid and do not change what this function returns: it normally returns the single entry at point, via `RET'
or `S-TAB' (open), nil if cancelled with `C-g' or `q', or the symbol
`back' if the user pressed `C-c C-b' (so a caller that stacked this
picker behind an earlier prompt can return to that prompt).  `L' on a file
returns `(open-file . PATH)' so an embedding flow can open it after the
temporary picker layout is gone.  Editing
basenames and saving (`=', `C-x C-s') renames files on disk exactly as in
the two-stage command; the current selection tracks the edited entry by
identity, not by stale text."
  (require 'dforderless)
  (require 'house-obsidian-sync)
  (require 'orderless-jumper-picker)
  (require 'nerd-icons nil t)
  (minifiles--ensure-house-artwork)
  (unless (executable-find "fd") (user-error "This picker requires fd"))
  (let* ((state (dfm--make root (selected-window)))
         (dfm--current state)
         result)
    (setf (dfm--state-prompt-label state) dfm-picker-prompt-label
          (dfm--state-stage state) stage
          (dfm--state-resume-cursor state) dfm-picker-initial-filter-state
          (dfm--state-query state) (or (if dfm-picker-initial-filter-state
                                         (plist-get dfm-picker-initial-filter-state :query)
                                       dfm-picker-initial-query) "")
          (dfm--state-secondary-query state)
          (or (plist-get dfm-picker-initial-filter-state :secondary-query) "")
          (dfm--state-filter-mode state)
          (if (and dfm-secondary-filter
                   (eq (plist-get dfm-picker-initial-filter-state :filter-mode) 'secondary))
              'secondary 'names)
          (dfm--state-secondary state) dfm-secondary-filter)
    (when (eq stage 'destination)
      (setf (dfm--state-sources state)
            (mapcar (lambda (path)
                      (let ((path (expand-file-name path)))
                        (minifiles--entry-create
                         :id (cl-incf minifiles--next-id) :path path
                         :kind (minifiles--kind path) :signature (minifiles--signature path))))
                    sources)))
    (unwind-protect
        (save-window-excursion
          (when (and dfm-secondary-filter
                     (not (string-empty-p (dfm--state-secondary-query state))))
            ;; Until the restored secondary query has been evaluated, don't
            ;; display or accept rows that only match the names filter.
            (setf (dfm--state-path-filter state) (lambda (_path) nil))
            (funcall (plist-get dfm-secondary-filter :changed)
                     state (dfm--state-secondary-query state)))
          (dfm--show (dfm--state-session state))
          (if candidates
              (dfm--set-static-candidates state candidates)
            (dfm--scan state))
          (let (done)
            (while (not done)
              (condition-case err
                  (let* ((_ (setf (dfm--state-cursor state) nil))
                         (event (dfm--read-event state))
                         (action (if (consp event) (car event) event))
                         (selected-path (if (consp event) (cdr event)
                                          (dfm--selected-path state))))
                    (unless (dfm--state-cursor state)
                      (setf (dfm--state-cursor state) (dfm--cursor-snapshot state)))
                    (with-current-buffer (dfm--state-buffer state)
                      (pcase action
                        ('quit (setq done (dfm--resolve-edits state)))
                        ('toggle-filter
                         (setf (dfm--state-filter-mode state)
                               (if (eq (dfm--state-filter-mode state) 'secondary)
                                   'names 'secondary)))
                        ('save (dfm--apply state (dfm--operations (dfm--state-session state))))
                        ('discard (when (yes-or-no-p "Discard edits and reload results? ")
                                    (dfm--refresh (dfm--state-session state))))
                        ('recover (minifiles--directory-recover)
                                  (if candidates
                                      (dfm--set-static-candidates state candidates)
                                    (dfm--scan state)))
                        ('change-sort
                         (dfm--choose-sort state)
                         (dfm--filter-current state))
                        ('back
                         (when (dfm--resolve-edits state)
                           (setq result 'back done t)))
                        ('open
                         (when (dfm--resolve-edits state)
                           (unless selected-path (user-error "No result selected"))
                           (setq result (expand-file-name selected-path) done t)))
                        ('open-file
                         (when (dfm--resolve-edits state)
                           (unless selected-path (user-error "No result selected"))
                           (setq result (cons 'open-file (expand-file-name selected-path))
                                 done t)))
                        ('accept
                         (if (dfm--dirty-p state)
                             (dfm--resolve-edits state)
                           (unless (dfm--state-ready state)
                             (user-error "Wait for the current fd filter to finish"))
                           (setq result (dfm--picker-selection state selected-path)
                                 done t))))))
                (quit (setq done t))
                (error (setf (dfm--state-error state) (error-message-string err))
                       (message "%s" (error-message-string err)))))))
      (setq dfm-picker-last-query (dfm--state-query state)
            dfm-picker-last-filter-state (dfm--filter-snapshot state))
      (dfm--cleanup state))
    result))

(provide 'dforderless-minifiles-relative-picker-mv)
;;; dforderless-minifiles-relative-picker-mv.el ends here
