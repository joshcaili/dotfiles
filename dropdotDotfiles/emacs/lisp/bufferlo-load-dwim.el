;;; bufferlo-load-dwim.el --- Activities-like Bufferlo load picker -*- lexical-binding: t; -*-

;;; Commentary:

;; Wrapper around Bufferlo load that mirrors the Activities /
;; activity-groups resume picker UI — without forking or advising
;; Bufferlo's completing-read helpers.
;;
;; Bind `bufferlo-load-dwim' to SPC a a / C-x C-a C-a when using the
;; Bufferlo stack.

;;; Code:

(require 'cl-lib)
(require 'color)
(require 'seq)
(require 'subr-x)
(require 'bookmark)
(require 'bufferlo)

(defgroup bufferlo-load-dwim nil
  "Activities-like load UI for Bufferlo."
  :group 'bufferlo)

(defcustom bufferlo-load-dwim-group-prefix "Group: "
  "Prefix for Bufferlo set bookmarks in the load picker."
  :type 'string
  :group 'bufferlo-load-dwim)

(defcustom bufferlo-load-dwim-annotation-colors '("blue" "red" 0.65)
  "Colors for age annotations, matching `activities-annotation-colors'.
A list (OLD-COLOR NEW-COLOR ALPHA)."
  :type '(list (color :tag "Old Color")
               (color :tag "New Color")
               (float :tag "Blend Fraction"))
  :group 'bufferlo-load-dwim)

(defvar bufferlo-load-dwim-history nil
  "History for `bufferlo-load-dwim'.")

;;;; Age helper (Activities-compatible formatting)

(defvar bufferlo-load-dwim--age-spec
  `((?Y "year"   "years"   ,(round (* 60 60 24 365.2425)))
    (?M "month"  "months"  ,(round (* 60 60 24 30.436875)))
    (?w "week"   "weeks"   ,(* 60 60 24 7))
    (?d "day"    "days"    ,(* 60 60 24))
    (?h "hour"   "hours"   ,(* 60 60))
    (?m "min"    "mins"    60)
    (?s "sec"    "secs"    1))
  "Age specification mirroring `activities--age-spec'.")

(defun bufferlo-load-dwim--age (age)
  "Summarize AGE in seconds like `activities--age'."
  (let ((half t)
        (age-spec bufferlo-load-dwim--age-spec)
        age-unit cnt)
    (if (= (round age (if half 0.5 1.)) 0)
        "0 seconds"
      (while (and (setq age-unit (pop age-spec)) age-spec
                  (< (/ age (nth 3 age-unit)) 1)))
      (setq cnt (round (/ (float age) (nth 3 age-unit)) (if half 0.5 1.)))
      (concat (let ((c (if half (/ cnt 2) cnt)))
                (and (> c 0) (number-to-string c)))
              (and half (= (mod cnt 2) 1) "½")
              " "
              (cond ((<= cnt (if half 2 1)) (nth 1 age-unit))
                    (t (nth 2 age-unit)))))))

;;;; Bookmark introspection

(defun bufferlo-load-dwim--group-candidate-p (candidate)
  "Return non-nil if CANDIDATE is a set/group picker entry."
  (string-prefix-p bufferlo-load-dwim-group-prefix candidate))

(defun bufferlo-load-dwim--group-name (candidate)
  "Return bare set name for group CANDIDATE."
  (substring candidate (length bufferlo-load-dwim-group-prefix)))

(defun bufferlo-load-dwim--active-p (name)
  "Return non-nil if bookmark NAME is currently active."
  (and (assoc name (bufferlo--active-bookmarks)) t))

(defun bufferlo-load-dwim--set-active-p (set-name)
  "Return non-nil if set SET-NAME is in `bufferlo--active-sets'."
  (and (assoc set-name bufferlo--active-sets) t))

(defun bufferlo-load-dwim--record-alist (bookmark)
  "Return the property alist for BOOKMARK name or record."
  (let ((bm (if (stringp bookmark)
                (bufferlo--bookmark-get-bookmark bookmark)
              bookmark)))
    (when bm
      (if (stringp (car-safe bm))
          (cdr bm)
        bm))))

(defun bufferlo-load-dwim--tab-buffer-names (tab-record)
  "Return buffer name list from a Bufferlo TAB-RECORD."
  (or (alist-get 'buffer-list tab-record) '()))

(defun bufferlo-load-dwim--frame-buffer-names (bookmark)
  "Collect unique buffer names stored in a frame BOOKMARK."
  (let ((tabs (alist-get 'tabs (bufferlo-load-dwim--record-alist bookmark)))
        names)
    (dolist (tab tabs)
      (setq names (append names (bufferlo-load-dwim--tab-buffer-names tab))))
    (delete-dups names)))

(defun bufferlo-load-dwim--bookmark-buffer-names (name)
  "Return stored buffer names for bookmark NAME (frame, tab, or set)."
  (when-let ((record (bufferlo--bookmark-get-bookmark name)))
    (pcase (bookmark-get-handler record)
      ((pred (eq #'bufferlo--bookmark-frame-handler))
       (bufferlo-load-dwim--frame-buffer-names record))
      ((pred (eq #'bufferlo--bookmark-tab-handler))
       (bufferlo-load-dwim--tab-buffer-names
        (bufferlo-load-dwim--record-alist record)))
      ((pred (eq #'bufferlo--bookmark-set-handler))
       (let ((members (bookmark-prop-get record 'bufferlo-bookmark-names))
             names)
         (dolist (m members)
           (setq names (append names (bufferlo-load-dwim--bookmark-buffer-names m))))
         (delete-dups names)))
      (_ nil))))

(defun bufferlo-load-dwim--file-count (buffer-names)
  "Count BUFFER-NAMES that look like file-backed buffers."
  (seq-count
   (lambda (n)
     (when-let ((buf (get-buffer n)))
       (buffer-file-name buf)))
   buffer-names))

(defun bufferlo-load-dwim--bookmark-age (name)
  "Return age in seconds for bookmark NAME, or nil."
  (when-let* ((record (bufferlo--bookmark-get-bookmark name))
              (mtime
               (or
                ;; Some bookmark backends store a timestamp.
                (bookmark-prop-get record 'last-modified)
                (when-let ((file (bookmark-prop-get record 'filename)))
                  (when (file-exists-p file)
                    (file-attribute-modification-time
                     (file-attributes file)))))))
    (float-time (time-since mtime))))

(defun bufferlo-load-dwim--oldest-age (names)
  "Return max age among NAMES, or 1.0 as a safe default."
  (or (cl-loop for n in names
               for age = (bufferlo-load-dwim--bookmark-age n)
               when age maximize age)
      1.0))

;;;; Annotations

(defun bufferlo-load-dwim--format-annotation (active-p num-buffers num-files age max-age)
  "Build Activities-style annotation columns."
  (pcase-let*
      ((`(,old-col ,new-col ,blend-frac) bufferlo-load-dwim-annotation-colors)
       (annotation (format "%s%s buf%s %s file%s "
                           (if active-p (propertize "@" 'face 'bold) " ")
                           (propertize (format "%2d" num-buffers) 'face 'success)
                           (if (= num-buffers 1) " " "s")
                           (propertize (format "%2d" num-files) 'face 'warning)
                           (if (= num-files 1) " " "s")))
       (age-color (and age max-age (> max-age 0)
                       (apply #'color-rgb-to-hex
                              (cl-loop for co in (color-name-to-rgb old-col)
                                       for cn in (color-name-to-rgb new-col)
                                       for cd in (color-name-to-rgb (face-foreground 'default))
                                       collect (+ (* blend-frac
                                                     (+ cn (* (- co cn) (/ age max-age))))
                                                  (* (- 1. blend-frac) cd))))))
       (age-annotation (if (and age age-color)
                           (propertize (format "%10s" (bufferlo-load-dwim--age age))
                                       'face `(:foreground ,age-color :weight bold))
                         (format "%10s" "")))
       ;; Bufferlo has no last-vs-default dirty bit; keep column for layout parity.
       (dirty-annotation " "))
    (concat (propertize " " 'display
                        `(space :align-to (- right ,(+ 1 (length annotation)
                                                       (length age-annotation)))))
            annotation age-annotation dirty-annotation)))

(defun bufferlo-load-dwim--frame-annotation (name max-age)
  "Annotate frame/tab bookmark NAME."
  (let* ((buffers (or (bufferlo-load-dwim--bookmark-buffer-names name) '()))
         (num-buffers (length buffers))
         (num-files (bufferlo-load-dwim--file-count buffers))
         (age (bufferlo-load-dwim--bookmark-age name))
         (active-p (bufferlo-load-dwim--active-p name)))
    (bufferlo-load-dwim--format-annotation active-p num-buffers num-files age max-age)))

(defun bufferlo-load-dwim--group-annotation (candidate max-age)
  "Annotate set candidate CANDIDATE."
  (let* ((set-name (bufferlo-load-dwim--group-name candidate))
         (buffers (or (bufferlo-load-dwim--bookmark-buffer-names set-name) '()))
         (num-buffers (length buffers))
         (num-files (bufferlo-load-dwim--file-count buffers))
         (age (bufferlo-load-dwim--bookmark-age set-name))
         (active-p (bufferlo-load-dwim--set-active-p set-name)))
    (bufferlo-load-dwim--format-annotation active-p num-buffers num-files age max-age)))

(defun bufferlo-load-dwim--sort-frame-names (names)
  "Sort frame bookmark NAMES: active first, then younger first."
  (sort (copy-sequence names)
        (lambda (a b)
          (let ((aa (bufferlo-load-dwim--active-p a))
                (ab (bufferlo-load-dwim--active-p b))
                (age-a (or (bufferlo-load-dwim--bookmark-age a) most-positive-fixnum))
                (age-b (or (bufferlo-load-dwim--bookmark-age b) most-positive-fixnum)))
            (if (xor aa ab)
                aa
              (< age-a age-b))))))

(defun bufferlo-load-dwim--sort-candidates (candidates)
  "Sort frame candidates; keep Group: entries after them."
  (let ((frames (cl-remove-if #'bufferlo-load-dwim--group-candidate-p candidates))
        (groups (cl-remove-if-not #'bufferlo-load-dwim--group-candidate-p candidates)))
    (append (bufferlo-load-dwim--sort-frame-names frames)
            (sort groups #'string<))))

;;;; Command

(defun bufferlo-load-dwim--load (name)
  "Load Bufferlo bookmark NAME via its handler."
  (let ((record (or (bufferlo--bookmark-get-bookmark name)
                    (user-error "Unknown Bufferlo bookmark %S" name))))
    (funcall (bookmark-get-handler record) record 'not-jump)))

;;;###autoload
(defun bufferlo-load-dwim ()
  "Load a Bufferlo frame bookmark or set with an Activities-like picker.
Frame bookmarks appear as plain names; sets as `Group: NAME'.
Annotations show active marker, buffer/file counts, and age when known."
  (interactive)
  (bufferlo--warn)
  (bookmark-maybe-load-default-file)
  (let* ((frame-names
          (bufferlo--bookmark-get-names #'bufferlo--bookmark-frame-handler))
         (set-names
          (bufferlo--bookmark-get-names #'bufferlo--bookmark-set-handler))
         (group-candidates
          (mapcar (lambda (g) (concat bufferlo-load-dwim-group-prefix g))
                  set-names))
         (names (append frame-names group-candidates))
         (bare-for-age (append frame-names set-names))
         (max-age (bufferlo-load-dwim--oldest-age bare-for-age))
         (default
          (or (frame-parameter nil 'bufferlo-bookmark-frame-name)
              (car frame-names)))
         (prompt (format-prompt "Resume activity" default)))
    (unless names
      (user-error "No Bufferlo frame bookmarks or sets defined"))
    (cl-labels
        ((annotation-function (cand)
           (if (bufferlo-load-dwim--group-candidate-p cand)
               (bufferlo-load-dwim--group-annotation cand max-age)
             (bufferlo-load-dwim--frame-annotation cand max-age)))
         (table (str pred action)
           (if (eq action 'metadata)
               `(metadata (annotation-function . ,#'annotation-function)
                          (display-sort-function . ,#'bufferlo-load-dwim--sort-candidates))
             (complete-with-action action names str pred))))
      (let ((choice (completing-read prompt #'table nil t nil
                                     'bufferlo-load-dwim-history
                                     default)))
        (if (bufferlo-load-dwim--group-candidate-p choice)
            (bufferlo-load-dwim--load (bufferlo-load-dwim--group-name choice))
          (bufferlo-load-dwim--load choice))))))

(provide 'bufferlo-load-dwim)
;;; bufferlo-load-dwim.el ends here
