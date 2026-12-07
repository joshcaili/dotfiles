;;; my-file-flow.el --- Modal file-selection/move workflow -*- lexical-binding: t; -*-

;;; Commentary:

;; Two entry commands share one candidate-provider pipeline instead of one
;; command per source/destination combination:
;;
;; `my-file-flow-from-minifiles' (Flow A) runs inside a MiniFiles column.
;; The entry at point is already the source, so it only prompts for a
;; destination mode, then moves the entry there.
;;
;; `my-file-flow-global' (Flow B) is a single global command.  It prompts
;; for a source mode, lets the user pick a source file, then asks whether
;; to open it (`picker') or move it (`move').  Only the `move' branch goes
;; on to prompt for a destination mode and destination.
;;
;; Both flows read from the same `my-file-flow-modes' table (`c'urrent,
;; `p'roject, `j'umper, `J'umper+fd) and call the same
;; `my-file-flow-choose-source' / `my-file-flow-choose-destination' /
;; `my-file-flow-move' functions.  Changing a mode's key, label, or
;; candidate behavior happens once and both flows inherit it.
;;
;; Every mode's selection -- `c'/`p'/`J's fd scan under a single root, and
;; `j's flat, scattered jumper directory list with no common root -- goes
;; through the exact same `dforderless-minifiles-relative-picker-mv-pick-
;; one', a single-stage entry point into the *exact same* results buffer,
;; session, icon/avatar decoration, marks, and basename-only inline-rename
;; editing as the two-stage `dforderless-minifiles-relative-picker-mv'
;; command.  `j' passes it an explicit candidate list (the jumper
;; directories, rooted at their common ancestor) instead of a directory
;; for it to scan with `fd'; `c'/`p'/`J' give it a root to scan instead.
;; Neither path is a reimplementation of the real picker.
;;
;; In every picker, S-TAB switches the filter minibuffer between the
;; Orderless names query and a Canvas Tag Studio query
;; (`canvas-filter-query', see `my-file-flow-second-filter').  Both filters
;; narrow the rows together; the prompt shows the inactive one when it has
;; text.
;;
;; Everything specific to the personal MiniFiles port lives in the
;; "MiniFiles adapter" section near the bottom of this file.

;;; Code:

(require 'cl-lib)
(require 'subr-x)
(require 'project)
(require 'dforderless-minifiles-relative-picker-mv)
(require 'canvas-filter-query)

(defgroup my-file-flow nil
  "Modal file-selection/move workflow shared by MiniFiles and a global picker."
  :group 'files)

;;; --- Shared configuration (single source of truth) -----------------------

(defvar my-file-flow-modes
  '((:key ?c :symbol current :label "[c] oil")
    (:key ?C :symbol current-fd :label "[C]urrent+fd")
    (:key ?p :symbol project :label "[p]roject")
    (:key ?P :symbol project-fd :label "[P]roject+fd")
    (:key ?j :symbol jumper     :label "[j]umper")
    (:key ?f :symbol jumper-fd  :label "[f]d+jumper"))
  "Candidate-provider modes shared by source and destination selection.

Each entry is a plist:
  :key    the character `read-key' matches for this mode
  :symbol the provider identifier dispatched by `my-file-flow--choose-via-mode'
  :label  the bracketed fragment shown in the mode prompt

Both `my-file-flow-choose-source' and `my-file-flow-choose-destination' read
this same table, so changing a key, a label, or adding a mode here is
automatically picked up everywhere.")

(defvar my-file-flow-actions
  '((:chord "C-c C-p" :symbol picker :label "picker")
    (:chord "C-c C-m" :symbol move   :label "move"))
  "Actions offered after a Flow B source is chosen.

Each entry is a plist with :chord (a `kbd' string), :symbol (the result
returned to the caller), and :label (shown in the action prompt).  Read by
`my-file-flow--read-action', which builds a temporary keymap from this table
so `C-c C-p'/`C-c C-m' only mean \"picker\"/\"move\" while the prompt is
active; the mode's normal bindings for those chords are restored the moment
a choice (or `C-g') is made.")

(defvar my-file-flow--picker-initial-query nil
  "Names-filter text to restore when reopening a file-flow picker.")
(defvar my-file-flow--picker-query nil
  "Names-filter text from the most recently completed file-flow picker.")
(defvar my-file-flow--session nil
  "Dynamically bound session while running or resuming a file flow.")
(defvar my-file-flow--picker-step-key nil
  "Logical provider and role of the current picker, including nested roots.")
(cl-defstruct (my-file-flow--session (:constructor my-file-flow--session-create))
  flow (phase 'source-mode) source source-mode destination-mode source-query
  (filters (make-hash-table :test 'equal))
  (roots (make-hash-table :test 'equal))
  suspended buffers views)

(defun my-file-flow--remember-filter (key reader)
  "Call READER with this session's saved filter for logical step KEY."
  (let* ((filters (and my-file-flow--session
                       (my-file-flow--session-filters my-file-flow--session)))
         (dfm-picker-initial-filter-state (and filters (gethash key filters)))
         (dfm-picker-last-filter-state nil)
         (dfm-picker-initial-query
          (if dfm-picker-initial-filter-state
              (plist-get dfm-picker-initial-filter-state :query)
            (unless filters my-file-flow--picker-initial-query)))
         (dfm-picker-last-query nil))
    (unwind-protect
        (funcall reader)
      (setq my-file-flow--picker-query dfm-picker-last-query)
      (when (and filters dfm-picker-last-filter-state)
        (puthash key dfm-picker-last-filter-state filters)))))

(defcustom my-file-flow-second-filter 'canvas-filter-query-dfm-filter
  "Variable holding the S-TAB filter of the source and destination pickers.
Its value is a `dfm-secondary-filter' plist; the default is the Canvas Tag
Studio query language.  Nil leaves S-TAB as \"open\"."
  :type '(choice (const :tag "None" nil) variable)
  :group 'my-file-flow)

(defcustom my-file-flow-fd-args nil
  "Extra arguments appended to every `fd' invocation.
For example (\"--hidden\" \"--no-ignore\")."
  :type '(repeat string)
  :group 'my-file-flow)

;;; --- Swappable candidate-provider backends --------------------------------

(defcustom my-file-flow-current-directory-function
  #'my-file-flow-current-directory-default
  "Function of no arguments returning the directory used by `c' mode."
  :type 'function
  :group 'my-file-flow)

(defun my-file-flow-current-directory-default ()
  "Return `default-directory'.
This is already correct for both an ordinary buffer and a MiniFiles column
buffer, since each MiniFiles column buffer sets its own `default-directory'
to that column's directory."
  default-directory)

(defcustom my-file-flow-project-root-function
  #'my-file-flow-project-root-default
  "Function of no arguments returning the project root used by `p' mode.
Swap this to `consult--project-root', `projectile-project-root', or similar
without touching any call site."
  :type 'function
  :group 'my-file-flow)

(defun my-file-flow-project-root-default ()
  "Return the current `project.el' root, falling back to `default-directory'."
  (if-let ((project (project-current nil default-directory)))
      (expand-file-name (project-root project))
    default-directory))

(defcustom my-file-flow-jumper-directories-function
  #'my-file-flow-jumper-directories-default
  "Function of no arguments returning a list of frecent/jumper directories.
Swap this to plug in zoxide, `consult-dir', or your own history without
touching any call site."
  :type 'function
  :group 'my-file-flow)

(defun my-file-flow-jumper-directories-default ()
  "Return frecent directories from the `jumper' CLI, or nil if unavailable."
  (if (executable-find "jumper")
      (delete-dups
       (mapcar #'file-name-as-directory
               (process-lines "jumper" "find" "--type=directories"
                               "--existing" "-n" "200" "")))
    (message "my-file-flow: `jumper' not found; customize %s"
             "`my-file-flow-jumper-directories-function'")
    nil))

(defun my-file-flow--fd-type-args (directories-only)
  "Return `fd' --type arguments for DIRECTORIES-ONLY."
  (if directories-only '("--type" "d") '("--type" "f" "--type" "d" "--type" "l")))

(defun my-file-flow--fd-candidates (root &optional directories-only)
  "Return `fd' candidate names under ROOT, relative to ROOT.
Uses `process-lines' so no shell string is ever built; filenames containing
spaces or other special characters are handled safely.  When
DIRECTORIES-ONLY is non-nil, only directories are listed.

This standalone helper is not on the interactive selection path -- `c'/`p'
/`J' selection delegates to the real
`dforderless-minifiles-relative-picker-mv-pick-one', which runs its own
`fd' asynchronously.  It is kept as a plain, blocking, directly
callable/testable utility for other programmatic uses."
  (unless (executable-find "fd")
    (user-error "my-file-flow requires the `fd' executable"))
  (let* ((default-directory (file-name-as-directory (expand-file-name root)))
         (args (append '("--color" "never") (my-file-flow--fd-type-args directories-only)
                        my-file-flow-fd-args '("."))))
    (sort (apply #'process-lines "fd" args) #'string-lessp)))

;;; --- Common ancestor helper (for rooting the flat jumper list) -----------
;;
;; Every mode, including the flat jumper list, is picked through the exact
;; same `dforderless-minifiles-relative-picker-mv-pick-one' results buffer
;; (icons/avatars, marks, basename-only editing -- see `my-file-flow--fd-
;; choose' and `my-file-flow--jumper-choose' below).  That function still
;; wants one root directory to display candidates relative to, even in its
;; explicit-CANDIDATES mode where nothing is scanned with `fd'; for the
;; jumper list, this computes the deepest directory that actually contains
;; every candidate, so relative names shown in the results buffer are real
;; subpaths instead of `../..'-laden nonsense.

(defun my-file-flow--common-ancestor (paths)
  "Return the deepest existing directory containing every path in PATHS.
Falls back to \"/\" when PATHS is empty or the paths share no ancestor
deeper than the filesystem root."
  (if (null paths)
      "/"
    (let* ((split (lambda (p) (split-string (directory-file-name (expand-file-name p)) "/")))
           (parts-lists (mapcar (lambda (p) (funcall split p)) paths))
           (shortest (apply #'min (mapcar #'length parts-lists)))
           (common nil))
      (catch 'my-file-flow-common-ancestor
        (dotimes (index shortest)
          (let ((component (nth index (car parts-lists))))
            (if (cl-every (lambda (parts) (equal (nth index parts) component)) parts-lists)
                (push component common)
              (throw 'my-file-flow-common-ancestor nil)))))
      (let ((joined (mapconcat #'identity (nreverse common) "/")))
        (file-name-as-directory (if (string-empty-p joined) "/" joined))))))

;;; --- Generic selection helpers --------------------------------------------

(defun my-file-flow--read-mode (prompt-label &optional allow-back)
  "Read one mode symbol from `my-file-flow-modes'.
PROMPT-LABEL names the selection being made, e.g. \"Source\" or
\"Destination\".  Return the chosen mode symbol, or `back' when ALLOW-BACK
is non-nil and the user presses `C-c C-b'.  `C-g' signals `quit'.

Uses `read-key-sequence-vector' and a throwaway keymap (same pattern as
`my-file-flow--read-action') so the two-event `C-c C-b' chord works;
`read-key' cannot express it.  Per `read-key-sequence's docstring, `C-g'
is not treated as quit there, so it is bound explicitly to a cancel
sentinel that this function turns into `(signal 'quit nil)'."
  (let ((map (make-sparse-keymap))
        (cancel (make-symbol "my-file-flow-read-mode-cancel"))
        (back (and allow-back (make-symbol "my-file-flow-read-mode-back"))))
    (dolist (mode my-file-flow-modes)
      (define-key map (vector (plist-get mode :key)) (plist-get mode :symbol)))
    (define-key map (kbd "C-g") cancel)
    (when back (define-key map (kbd "C-c C-b") back))
    (let ((prompt (format "%s mode: %s   C-g = cancel%s  "
                           prompt-label
                           (mapconcat (lambda (m) (plist-get m :label))
                                      my-file-flow-modes " ")
                           (if allow-back "   C-c C-b = back" ""))))
      (catch 'my-file-flow-mode
        (while t
          (message "%s" prompt)
          (redisplay t)
          (let* ((keys (read-key-sequence-vector prompt))
                 (binding (lookup-key map keys)))
            (cond
             ((eq binding cancel) (signal 'quit nil))
             ((and back (eq binding back)) (throw 'my-file-flow-mode 'back))
             ((cl-find binding my-file-flow-modes
                       :key (lambda (m) (plist-get m :symbol)))
              (throw 'my-file-flow-mode binding))
             (t (message "%sinvalid key %s, try again"
                         prompt (key-description keys))
                (sit-for 0.6)))))))))

(defun my-file-flow--valid-destination-p (destination source)
  "Return non-nil when DESTINATION is structurally usable for SOURCE.
Rejects DESTINATION being SOURCE itself, and DESTINATION being SOURCE's own
directory or a descendant of it when SOURCE is a directory.  Does not check
no-op moves or pre-existing targets; `my-file-flow-move' re-checks
everything unconditionally before touching the filesystem, regardless of
whether this predicate was used to pre-filter a candidate list."
  (let* ((destination (file-name-as-directory (expand-file-name destination)))
         (source (expand-file-name source))
         (source-dir (and (file-directory-p source) (file-name-as-directory source))))
    (and (file-directory-p destination)
         (not (equal destination (file-name-as-directory source)))
         (not (and source-dir
                   (or (equal destination source-dir)
                       (file-in-directory-p destination source-dir)))))))

(defun my-file-flow--fd-choose (root role &optional source)
  "Pick one candidate under ROOT for ROLE with the exact dfm results UI.
ROLE is `source' or `destination', matching `dfm--state-stage' directly.
This delegates to `dforderless-minifiles-relative-picker-mv-pick-one', the
same session, results buffer, icon/avatar decoration, marks, and
basename-only inline-rename editing as the two-stage
`dforderless-minifiles-relative-picker-mv' command -- not a
reimplementation.  When SOURCE is given and ROLE is `destination',
invalid destinations for it are hidden using that command's own
`dfm--destination-p' check.  Every file-flow fd stage ranks final-component
query matches first, then path depth, then its existing sort order."
  (let ((dfm-picker-depth-sort t)
        (dfm-secondary-filter (my-file-flow--second-filter)))
    (my-file-flow--remember-filter
     (list my-file-flow--picker-step-key role 'fd
           (file-name-as-directory (expand-file-name root)))
     (lambda ()
       (dforderless-minifiles-relative-picker-mv-pick-one
        (file-name-as-directory (expand-file-name root))
        role
        (and source (eq role 'destination)
             (if (listp source) source (list source))))))))

(defun my-file-flow--second-filter ()
  (and my-file-flow-second-filter (symbol-value my-file-flow-second-filter)))

(defun my-file-flow--jumper-choose (role &optional source)
  "Pick one directory from the jumper list for ROLE with the exact dfm UI.
ROLE is `source' or `destination', matching `dfm--state-stage' directly,
exactly as in `my-file-flow--fd-choose'.  This delegates to
`dforderless-minifiles-relative-picker-mv-pick-one' too, passing the
jumper directories as its explicit CANDIDATES list (rooted at their
`my-file-flow--common-ancestor') instead of an `fd'-scanned ROOT, since
this list is flat and scattered with no single directory to recurse into.
The results buffer, icon/avatar decoration, marks, and basename-only
inline-rename editing are exactly the same as every other mode -- this is
not a separate picker implementation.  When SOURCE is given and ROLE is
`destination', invalid destinations for it are hidden via
`dfm--destination-p', exactly as `my-file-flow--fd-choose' does."
  (let ((dirs (funcall my-file-flow-jumper-directories-function)))
    (unless dirs
      (user-error "No jumper directories available; see `my-file-flow-jumper-directories-function'"))
    (let ((dfm-secondary-filter (my-file-flow--second-filter)))
      (my-file-flow--remember-filter
       (list my-file-flow--picker-step-key role 'jumper)
       (lambda ()
         (dforderless-minifiles-relative-picker-mv-pick-one
          (my-file-flow--common-ancestor dirs)
          role
          (and source (eq role 'destination)
               (if (listp source) source (list source)))
          dirs))))))

(defun my-file-flow--choose-via-mode (mode role &optional source)
  "Resolve MODE to a final absolute path for ROLE, nil if cancelled, or `back'.
ROLE is `source' or `destination'.  SOURCE, when given and ROLE is
`destination', is used to filter out structurally invalid destinations.
This is the single dispatch point for `c'/`p'/`j'/`J'; see
`my-file-flow-modes'.

`jumper-fd' is two nested pickers: a jumper-root choice, then an `fd'
browse under that root.  `C-c C-b' in the `fd' stage returns to the
jumper list; `C-c C-b' (or cancel) from the jumper list itself bubbles
out as `back'/nil to the caller."
  (let ((my-file-flow--picker-step-key (list role mode))
        (dfm-picker-prompt-label
         (format "%s (%s)"
                 (if (eq role 'source) "Choose source" "Choose destination directory")
                 (pcase mode
                   ('current "oil") ('project "project")
                   ('current-fd "current+fd") ('project-fd "project+fd")
                   ('jumper "jumper") ('jumper-fd "fd+jumper")))))
    (pcase mode
      ((or 'current 'project)
       (let* ((root (funcall (if (eq mode 'current)
                                my-file-flow-current-directory-function
                              my-file-flow-project-root-function)))
              ;; The native picker owns fresh buffers.  Seed its first visit
              ;; from the launching column instead of defaulting to row one.
              ;; Saved picker state still wins when revisiting a flow step.
              (selected (and (eq mode 'current)
                             (derived-mode-p 'minifiles-mode)
                             (equal (file-name-as-directory (expand-file-name root))
                                    (file-name-as-directory (expand-file-name default-directory)))
                             (save-excursion
                               (when (eq (window-buffer (selected-window)) (current-buffer))
                                 (goto-char (window-point (selected-window))))
                               (minifiles--current-path)))))
         (my-file-flow--remember-filter
          (list my-file-flow--picker-step-key 'native (expand-file-name root))
          (lambda ()
            (let ((dfm-picker-initial-filter-state
                   (or dfm-picker-initial-filter-state
                       (and selected (list :selected-path selected)))))
              (dfm-directory-pick-one root role source))))))
      ('current-fd (my-file-flow--fd-choose
                    (funcall my-file-flow-current-directory-function) role source))
      ('project-fd (my-file-flow--fd-choose
                    (funcall my-file-flow-project-root-function) role source))
      ('jumper (my-file-flow--jumper-choose role source))
      ('jumper-fd
       (let* ((roots (if my-file-flow--session
                         (my-file-flow--session-roots my-file-flow--session)
                       (make-hash-table :test 'equal)))
              (key (list role 'jumper-fd))
              (root (gethash key roots)))
         (catch 'my-file-flow-jumper-fd
           (while t
             (unless root
               (setq root
                     (let ((dfm-picker-select-marked nil)
                           (my-file-flow--picker-initial-query nil)
                           (dfm-picker-prompt-label "Choose search directory (jumper)"))
                       (my-file-flow--jumper-choose 'source))))
             (cond
              ((eq root 'back) (throw 'my-file-flow-jumper-fd 'back))
              ((null root) (throw 'my-file-flow-jumper-fd nil))
              ((and (consp root) (eq (car root) 'open-file))
               (throw 'my-file-flow-jumper-fd root))
              (t
               (puthash key root roots)
               (let* ((my-file-flow--picker-initial-query nil)
                      (path (my-file-flow--fd-choose root role source)))
                 (if (eq path 'back)
                     (progn (remhash key roots) (setq root nil))
                   (throw 'my-file-flow-jumper-fd path)))))))))
      (_ (error "Unknown my-file-flow mode: %s" mode)))))

;;; --- Public reusable API --------------------------------------------------

(defun my-file-flow-choose-source (mode)
  "Choose and return an absolute source path using MODE.
Return nil if cancelled, or `back' if the picker asked to return to the
previous prompt."
  (my-file-flow--choose-via-mode mode 'source))

(defun my-file-flow-choose-destination (mode &optional source)
  "Choose and return an absolute destination directory using MODE.
SOURCE may be a path or list of paths.  Structurally invalid destinations
for any given source are hidden
from the candidate list.  Return nil if cancelled, or `back' if the
picker asked to return to the previous prompt."
  (my-file-flow--choose-via-mode mode 'destination source))

(defun my-file-flow--cross-device-error-p (err)
  "Return non-nil when ERR (a `file-error') looks like a cross-device error."
  (string-match-p "cross-device\\|Invalid cross-device link"
                   (error-message-string err)))

(defun my-file-flow--copy-then-delete (source target)
  "Explicit cross-filesystem move fallback: copy SOURCE to TARGET, then delete.
SOURCE is only removed after the copy of it to TARGET has completed
successfully, so a failed or partial copy never loses data.  This bypasses
`my-file-flow-rename-function' entirely (there is no batched, advised
primitive for \"copy then delete\" the way there is for a plain rename),
so a cross-device move never gets a House/Obsidian CLI sync transaction --
an inherent limitation of that rare case, not a bug."
  (if (file-directory-p source)
      (copy-directory source target t t t)
    (copy-file source target t t t t))
  (if (file-directory-p source)
      (delete-directory source t)
    (delete-file source)))

(defcustom my-file-flow-rename-function #'my-file-flow-minifiles-rename-default
  "Function of two arguments SOURCE and TARGET, called by `my-file-flow-move'
to perform the actual on-disk rename once every safety check above (no-op,
overwrite, structural validity) has already passed.  Must behave like
`(rename-file SOURCE TARGET t)' -- overwriting TARGET is safe to assume
already confirmed.  Replace this with plain `rename-file' (or your own
integration) if the default MiniFiles/House-Obsidian-sync behavior below
is not what you want."
  :type 'function
  :group 'my-file-flow)

(defun my-file-flow--minifiles-operation (kind path &optional destination)
  "Build a `minifiles--operation' of KIND for PATH (and DESTINATION for a move).
Constructs a fresh `minifiles--entry' for PATH so the operation is self-
contained and does not depend on any live MiniFiles session or baseline."
  (require 'minifiles)
  (minifiles--operation-create
   :kind kind :source path :destination destination
   :entry (minifiles--entry-create
           :id (cl-incf minifiles--next-id) :path path
           :kind (minifiles--kind path) :signature (minifiles--signature path))))

(defun my-file-flow-minifiles-rename-default (source target)
  "Rename SOURCE to TARGET via `minifiles--apply-operations'.
This is the exact same advised batch executor every other MiniFiles-based
move already goes through (the two-stage `dforderless-minifiles-relative-
picker-mv' command's `dfm--apply', MiniFiles' own in-buffer edits, etc.),
called directly with one or two operations instead of through a whole
session/confirm-buffer flow, since `my-file-flow-move' already has its own
lighter-weight safety checks and overwrite confirmation for its one file.

House-Obsidian-sync's `:around' advice on `minifiles--apply-operations'
inspects each operation's source/destination path and, for anything under
the configured House root, wraps the affected operations in one Obsidian
CLI prepare/commit transaction instead of touching the filesystem
directly -- and raises a clear error instead of silently desynchronizing
the Obsidian database if a House-managed path would move outside House,
or if the House root itself would be renamed.  For paths entirely outside
House, this is a plain, uneventful rename with no CLI involvement at all.

`minifiles--execute-one' never overwrites an existing destination on its
own (it signals an error instead), unlike `rename-file' with its third
argument non-nil.  When TARGET already exists here, `my-file-flow-move'
has already confirmed the overwrite, so this trashes the pre-existing
TARGET (via a `delete' operation, in the very same batch/transaction as
the move) immediately before renaming SOURCE into its place, rather than
failing or falling back to a plain, unsynced `rename-file'."
  (let ((move (my-file-flow--minifiles-operation 'move source target)))
    (minifiles--apply-operations
     (if (file-exists-p target)
         (list (my-file-flow--minifiles-operation 'delete target) move)
       (list move)))))

(defun my-file-flow-move (source destination)
  "Move SOURCE into directory DESTINATION, preserving SOURCE's basename.

Refuses:
- moving a nonexistent source;
- an invalid destination (not a directory, SOURCE itself, or SOURCE-as-a-
  directory containing DESTINATION);
- a no-op move (DESTINATION is already SOURCE's parent);
- silently overwriting an existing file at the target path (an explicit
  `yes-or-no-p' confirmation is required first).

Uses `my-file-flow-rename-function' for the actual move, so House-managed
paths get an Obsidian CLI sync transaction by default (see
`my-file-flow-minifiles-rename-default').  If that fails with what looks
like a cross-filesystem (`EXDEV') error, falls back explicitly to copying
SOURCE to the target and then deleting SOURCE, rather than leaving the
failure to a generic error path.  Returns the new absolute path."
  (let* ((source (expand-file-name source))
         (destination (file-name-as-directory (expand-file-name destination))))
    (unless (file-exists-p source)
      (user-error "Move source no longer exists: %s" source))
    (unless (my-file-flow--valid-destination-p destination source)
      (user-error "Invalid destination for %s: %s" source destination))
    (let* ((basename (file-name-nondirectory (directory-file-name source)))
           (target (expand-file-name basename destination)))
      (when (equal (file-name-as-directory (file-name-directory source)) destination)
        (user-error "Move destination is already the source's directory: %s" destination))
      (when (equal (expand-file-name target) source)
        (user-error "Source and destination resolve to the same path: %s" source))
      (when (file-exists-p target)
        (unless (yes-or-no-p (format "%s already exists at destination; overwrite? " basename))
          (user-error "Move cancelled: %s already exists" target)))
      (condition-case move-error
          (funcall my-file-flow-rename-function source target)
        (file-error
         (if (my-file-flow--cross-device-error-p move-error)
             (my-file-flow--copy-then-delete source target)
           (user-error "Move failed: %s" (error-message-string move-error)))))
      (message "Moved %s -> %s" source target)
      target)))

;;; --- Action prompt (Flow B only): temporary keymap, not `read-key' -------

(defun my-file-flow--read-action ()
  "Read the post-source action from `my-file-flow-actions'.

Unlike the single-character mode prompt, each action here is bound to a
two-event chord (`C-c C-p', `C-c C-m'), which `read-key' cannot express.
A throwaway keymap built from `my-file-flow-actions' interprets whichever
raw key sequence is read with `read-key-sequence-vector': `C-c' is already
bound as a prefix key in essentially every active keymap (`mode-specific-
map'), so that read naturally waits for and returns the full two-event
chord on its own, with no need to install this map as a real
active/overriding keymap or to juggle `recursive-edit'/`set-transient-map'
to \"pause\" for it (an earlier version did, but `set-transient-map's own
`on-exit' cleanup and each bound command's own `exit-recursive-edit' call
both fired for the same keypress, exiting a recursive edit that had
already exited -- \"No recursive edit in progress\").

The prompt is shown with an explicit `message' followed by a forced
`redisplay', exactly the belt-and-suspenders every other prompt in this
file already gets, rather than relying only on `read-key-sequence-vector's
own PROMPT argument to paint it.

Per `read-key-sequence's own docstring, \"A C-g typed while in this
function is treated like any other character, and `quit-flag' is not
set\" -- unlike `read-key', it does NOT propagate as the usual `quit'
condition on its own.  `C-g' is therefore bound in this map too, to a
private sentinel that this function turns into a real `(signal (quit)...)'
itself, so callers can still handle it exactly like every other `quit'
in this file (`my-file-flow--read-mode' included).  `C-c C-b' returns
`back' so the caller can re-enter the previous prompt.  Return the chosen
action symbol, `back', or nil for any other key."
  (let ((map (make-sparse-keymap))
        (cancel (make-symbol "my-file-flow-read-action-cancel"))
        (back (make-symbol "my-file-flow-read-action-back")))
    (dolist (action my-file-flow-actions)
      (define-key map (kbd (plist-get action :chord)) (plist-get action :symbol)))
    (define-key map (kbd "C-g") cancel)
    (define-key map (kbd "C-c C-b") back)
    (let ((prompt (format "Action:  %s   C-g = cancel   C-c C-b = back  "
                           (mapconcat (lambda (a) (format "%s = %s" (plist-get a :chord)
                                                           (plist-get a :label)))
                                      my-file-flow-actions "   "))))
      (message "%s" prompt)
      (redisplay t)
      (let* ((keys (read-key-sequence-vector prompt))
             (binding (lookup-key map keys)))
        (cond
         ((eq binding cancel) (signal 'quit nil))
         ((eq binding back) 'back)
         ((cl-find binding my-file-flow-actions :key (lambda (a) (plist-get a :symbol))) binding)
         (t (message "my-file-flow: unrecognized key %s" (key-description keys))
            (sit-for 0.6)
            nil))))))

(defcustom my-file-flow-open-function #'my-file-flow-open-default
  "Function of one argument PATH, called for Flow B's `picker' action.
Swap this to a plain `dired'/`find-file' dispatch, or your own handling,
if the default MiniFiles integration below is not what you want."
  :type 'function
  :group 'my-file-flow)

(defun my-file-flow-open-default (path)
  "Open PATH via `orderless-jumper-open', not a `dired' shortcut.
This is the exact same function the real two-stage `dforderless-minifiles-
relative-picker-mv' command's own `S-TAB' (open) action calls on its
selected path: a directory is visited in its own MiniFiles buffer via
`minifiles-buffer-visit', not `dired'; a file opens with `find-file'."
  (require 'orderless-jumper-picker)
  (orderless-jumper-open path))

;;; --- MiniFiles adapter -----------------------------------------------------
;;; This is the main section of this file that knows about `minifiles.el'.
;;; Replace these two pieces to integrate a different file manager.  (The
;;; other place is `my-file-flow-minifiles-rename-default' above, behind
;;; the swappable `my-file-flow-rename-function' -- swap that too, or just
;;; back it with plain `rename-file', if MiniFiles/House-Obsidian-sync
;;; integration on every move is not wanted.)

(declare-function minifiles--current-path "minifiles" ())
(declare-function minifiles--read-directory "minifiles" ())

(defun my-file-flow-minifiles-file-at-point ()
  "Return the absolute path of the entry at point in a MiniFiles column.
Uses `minifiles--current-path', the file manager's own internal lookup,
rather than scraping the rendered buffer text.  Return nil outside a
MiniFiles column buffer or when point is on no entry."
  (and (derived-mode-p 'minifiles-mode) (minifiles--current-path)))

(defcustom my-file-flow-refresh-function #'my-file-flow-minifiles-refresh-default
  "Function of no arguments, called after a successful Flow A move.
Replace this with your own refresh/re-render implementation if the default
MiniFiles behavior is not what you want."
  :type 'function
  :group 'my-file-flow)

(defun my-file-flow-minifiles-refresh-default ()
  "Re-read the current MiniFiles column's directory listing in place."
  (when (derived-mode-p 'minifiles-mode) (minifiles--read-directory)))

(declare-function dfm--selected-path "dforderless-minifiles-relative-picker-mv" (state))
(declare-function my/house-obsidian-sync-open-house-sidebar "house-obsidian-sync" (absolute-path))
(defvar dfm--state)
(defvar dfm--current)

;;;###autoload
(defun my-file-flow-open-house-sidebar ()
  "Reveal the focused MiniFiles or dfm picker entry in Obsidian's House sidebar.
Available while a standard `minifiles-mode' column or a `dfm-results-mode'
buffer from my-file-flow / the relative picker is active.  Uses the Obsidian CLI via
`my/house-obsidian-sync-open-house-sidebar': refuses quietly (user-error)
when there is no selection, the path is outside House, or there is no
associated Canvas Tag Studio Entry."
  (interactive)
  (let ((state (or (and (bound-and-true-p dfm--state) dfm--state)
                   (and (bound-and-true-p dfm--current) dfm--current)))
        path)
    (setq path
          (cond
           ((and state (derived-mode-p 'dfm-results-mode))
            (dfm--selected-path state))
           ((derived-mode-p 'minifiles-mode)
            (minifiles--current-path))
           (t
            (user-error "House sidebar reveal only works in a MiniFiles or file-flow results buffer"))))
    (unless path (user-error "No result selected"))
    (require 'house-obsidian-sync)
    (my/house-obsidian-sync-open-house-sidebar path)))

;;; --- Resumable opened views ------------------------------------------------

(defvar my-file-flow--return-session nil
  "Most recent flow; only its suspended opened views can resume it.")
(defvar-local my-file-flow--return-owner nil
  "Flow associated with this persistent MiniFiles owner buffer.")
(defvar-local my-file-flow--return-mode-session nil)

(defun my-file-flow--return-context ()
  "Return the suspended flow belonging to this exact window and buffer."
  (let ((view (window-parameter (selected-window) 'my-file-flow-return)))
    (and (consp view)
         (eq (car view) my-file-flow--return-session)
         (my-file-flow--session-suspended (car view))
         (eq (cdr view) (window-buffer (selected-window)))
         (car view))))

(defvar my-file-flow-return-mode-map
  (let ((map (make-sparse-keymap)))
    (define-key map (kbd "C-c C-b")
      '(menu-item "Previous file-flow step" my-file-flow-back
                  :filter (lambda (command) (and (my-file-flow--return-context) command))))
    (define-key map (kbd "C-g")
      '(menu-item "Cancel file-flow return" my-file-flow-cancel-return
                  :filter (lambda (command) (and (my-file-flow--return-context) command))))
    map))

(define-minor-mode my-file-flow-return-mode
  "Return from this flow's opened view without changing ordinary file bindings."
  :lighter nil)

(with-eval-after-load 'evil
  (evil-define-minor-mode-key '(normal insert visual motion operator replace emacs)
    'my-file-flow-return-mode
    (kbd "C-c C-b")
    '(menu-item "Previous file-flow step" my-file-flow-back
                :filter (lambda (command) (and (my-file-flow--return-context) command)))
    (kbd "C-g")
    '(menu-item "Cancel file-flow return" my-file-flow-cancel-return
                :filter (lambda (command) (and (my-file-flow--return-context) command)))))

(defun my-file-flow--attach-view (session window)
  "Give SESSION a return binding in WINDOW's current buffer only."
  (when (window-live-p window)
    (let ((buffer (window-buffer window)))
      (set-window-parameter window 'my-file-flow-return (cons session buffer))
      (cl-pushnew window (my-file-flow--session-views session))
      (cl-pushnew buffer (my-file-flow--session-buffers session))
      (with-current-buffer buffer
        (setq my-file-flow--return-mode-session session)
        (my-file-flow-return-mode 1)))))

(defun my-file-flow--detach-views (session)
  "Remove SESSION's return bindings while keeping opened files and views."
  (dolist (window (my-file-flow--session-views session))
    (when (and (window-live-p window)
               (eq (car-safe (window-parameter window 'my-file-flow-return)) session))
      (set-window-parameter window 'my-file-flow-return nil)))
  (dolist (buffer (my-file-flow--session-buffers session))
    (when (buffer-live-p buffer)
      (with-current-buffer buffer
        (when (eq my-file-flow--return-owner session)
          (setq my-file-flow--return-owner nil))
        (when (eq my-file-flow--return-mode-session session)
          (setq my-file-flow--return-mode-session nil)
          (my-file-flow-return-mode -1)))))
  (setf (my-file-flow--session-views session) nil
        (my-file-flow--session-buffers session) nil
        (my-file-flow--session-suspended session) nil))

(defun my-file-flow--opened-columns (native)
  "Attach new columns of NATIVE if its owner belongs to a suspended flow."
  (when-let* ((owner (minifiles--session-owner native))
              ((buffer-live-p owner))
              (session (buffer-local-value 'my-file-flow--return-owner owner))
              ((eq session my-file-flow--return-session))
              ((my-file-flow--session-suspended session)))
    (dolist (window (mapcar #'cdr (minifiles--session-column-windows native)))
      (my-file-flow--attach-view session window))
    (let ((window (minifiles--session-owner-window native)))
      (when (and (window-live-p window) (eq (window-buffer window) owner))
        (my-file-flow--attach-view session window)))))

(advice-add 'minifiles--show :after #'my-file-flow--opened-columns)

(defun my-file-flow--opened-file (original &rest args)
  "Carry a persistent flow's return binding into a file opened from its columns."
  (let* ((native minifiles--session)
         (owner (and native (minifiles--session-owner native)))
         (session (and (buffer-live-p owner)
                       (buffer-local-value 'my-file-flow--return-owner owner)))
         (target (and session (minifiles--file-target native)))
         (result (apply original args)))
    (when (and (eq result 'file) session
               (eq session my-file-flow--return-session)
               (my-file-flow--session-suspended session))
      (my-file-flow--attach-view session target))
    result))

(advice-add 'minifiles--go-in-once :around #'my-file-flow--opened-file)

(defun my-file-flow--open-resumable (session paths)
  "Open PATHS and suspend SESSION at the immediately preceding step."
  (setf (my-file-flow--session-suspended session) t)
  (let (opened)
    (unwind-protect
        (progn
          (dolist (path (if (listp paths) paths (list paths)))
            (funcall my-file-flow-open-function path)
            (my-file-flow--attach-view session (selected-window))
            (when-let* ((native (bound-and-true-p minifiles--session))
                        (owner (minifiles--session-owner native))
                        ((buffer-live-p owner)))
              (with-current-buffer owner (setq my-file-flow--return-owner session))
              (cl-pushnew owner (my-file-flow--session-buffers session))
              (my-file-flow--opened-columns native)))
          (setq opened t))
      (unless opened (my-file-flow--detach-views session))))
  (message "C-c C-b = previous file-flow step   C-g = cancel return"))

(defun my-file-flow-cancel-return ()
  "Forget this view's suspended flow, leaving the opened file or directory alone."
  (interactive)
  (when-let ((session (my-file-flow--return-context)))
    (my-file-flow--detach-views session)
    (setq my-file-flow--return-session nil)))

(defun my-file-flow-back ()
  "Resume the immediately previous file-flow step from its opened view."
  (interactive)
  (let ((session (my-file-flow--return-context)))
    (unless session (user-error "No file-flow return point in this view"))
    (my-file-flow--detach-views session)
    (my-file-flow--run session)))

;;; --- Entry commands and step navigation -----------------------------------

(defun my-file-flow--run (session)
  "Run SESSION's current step, recreating picker resources on every visit."
  (let ((my-file-flow--session session)
        (dfm-picker-sort-enabled (eq (my-file-flow--session-flow session) 'global)))
    (unwind-protect
        (condition-case nil
            (while (and (my-file-flow--session-phase session)
                        (not (my-file-flow--session-suspended session)))
              (pcase (my-file-flow--session-phase session)
                ('source-mode
                 (setf (my-file-flow--session-source-mode session)
                       (my-file-flow--read-mode "Source")
                       (my-file-flow--session-phase session) 'source))
                ('source
                 (let* ((my-file-flow--picker-initial-query
                         (my-file-flow--session-source-query session))
                        (my-file-flow--picker-query nil)
                        (dfm-picker-select-marked t)
                        (source (my-file-flow-choose-source
                                 (my-file-flow--session-source-mode session))))
                   (when my-file-flow--picker-query
                     (setf (my-file-flow--session-source-query session) my-file-flow--picker-query))
                   (cond
                    ((eq source 'back) (setf (my-file-flow--session-phase session) 'source-mode))
                    ((null source) (setf (my-file-flow--session-phase session) nil))
                    ((and (consp source) (eq (car source) 'open-file))
                     (my-file-flow--open-resumable session (cdr source)))
                    (t (setf (my-file-flow--session-source session) source
                             (my-file-flow--session-phase session) 'action)))))
                ('action
                 (pcase (my-file-flow--read-action)
                   ('back (setf (my-file-flow--session-phase session) 'source))
                   ('picker (my-file-flow--open-resumable session (my-file-flow--session-source session)))
                   ('move (setf (my-file-flow--session-phase session) 'destination-mode))
                   (_ (setf (my-file-flow--session-phase session) nil))))
                ('destination-mode
                 (let ((mode (my-file-flow--read-mode
                              "Destination" (eq (my-file-flow--session-flow session) 'global))))
                   (if (eq mode 'back)
                       (setf (my-file-flow--session-phase session) 'action)
                     (setf (my-file-flow--session-destination-mode session) mode
                           (my-file-flow--session-phase session) 'destination))))
                ('destination
                 (let* ((my-file-flow--picker-initial-query nil)
                        (my-file-flow--picker-query nil)
                        (source (my-file-flow--session-source session))
                        (destination (my-file-flow-choose-destination
                                      (my-file-flow--session-destination-mode session) source)))
                   (cond
                    ((eq destination 'back)
                     (setf (my-file-flow--session-phase session) 'destination-mode))
                    ((null destination) (setf (my-file-flow--session-phase session) nil))
                    ((and (consp destination) (eq (car destination) 'open-file))
                     (my-file-flow--open-resumable session (cdr destination)))
                    (t
                     (let ((items (if (listp source) source (list source)))
                           (skipped 0))
                       (dolist (item items)
                         ;; Marks can span directories, including the chosen
                         ;; destination.  Leave those entries in place while
                         ;; still moving the rest of the batch.
                         (if (and (listp source)
                                  (file-exists-p item)
                                  (file-equal-p
                                   (file-name-directory
                                    (directory-file-name (expand-file-name item)))
                                   destination))
                             (cl-incf skipped)
                           (my-file-flow-move item destination)))
                       (when (> skipped 0)
                         (message "Moved %d; skipped %d already in %s"
                                  (- (length items) skipped) skipped destination)))
                     (when (eq (my-file-flow--session-flow session) 'minifiles)
                       (funcall my-file-flow-refresh-function))
                     (setf (my-file-flow--session-phase session) nil)))))))
          (quit (setf (my-file-flow--session-phase session) nil)
                (message "my-file-flow: cancelled")))
      (unless (my-file-flow--session-suspended session)
        (my-file-flow--detach-views session)
        (when (eq my-file-flow--return-session session)
          (setq my-file-flow--return-session nil))))))

(defun my-file-flow--start (session)
  "Replace the old return point with a fresh SESSION and run it."
  (when my-file-flow--return-session
    (my-file-flow--detach-views my-file-flow--return-session))
  (setq my-file-flow--return-session session)
  (my-file-flow--run session))

;;;###autoload
(defun my-file-flow-from-minifiles ()
  "Move the MiniFiles entry at point, preserving filters across back navigation."
  (interactive)
  (let ((source (my-file-flow-minifiles-file-at-point)))
    (unless source (user-error "No file at point in this MiniFiles column"))
    (my-file-flow--start
     (my-file-flow--session-create :flow 'minifiles :source source :phase 'destination-mode))))

;;;###autoload
(defun my-file-flow-global ()
  "Choose sources, then open or move them, retaining each step's filters.
From a MiniFiles buffer, begin directly with current-directory source selection.
C-c C-b returns to the previous step.  After the picker action opens a
file or directory, it returns to Action, then to the final source picker.
Marked entries already in the chosen destination are left in place.
C-g cancels; a completed move finishes the flow without an undo return point."
  (interactive)
  (my-file-flow--start
   (if (derived-mode-p 'minifiles-mode 'minifiles-buffer-mode)
       (my-file-flow--session-create :flow 'global :source-mode 'current :phase 'source)
     (my-file-flow--session-create :flow 'global))))

(provide 'my-file-flow)
;;; my-file-flow.el ends here
