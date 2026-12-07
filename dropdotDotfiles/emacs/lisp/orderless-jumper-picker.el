;;; orderless-jumper-picker.el --- Open Jumper entries with Orderless -*- lexical-binding: t; -*-

;;; Commentary:

;; Present qualifying Jumper files and directories in the shared full-window
;; Orderless picker.  This package never performs recursive `fd' enumeration:
;; files open with `find-file' and directories open in their own Minifiles
;; buffer via `minifiles-buffer-visit'.

;;; Code:

(require 'cl-lib)
(require 'consult)
(require 'dforderless-picker-ui)
(require 'subr-x)

(declare-function minifiles-buffer-visit "minifiles" (directory))

(defgroup orderless-jumper-picker nil
  "Open score-sorted Jumper entries with Consult and Orderless."
  :group 'convenience
  :group 'consult)

(defcustom orderless-jumper-threshold-mode 'frecency
  "Jumper score used to qualify picker candidates.
`frecency' uses the time-sensitive scores printed by `jumper find --scores'.
`visit-weight' uses the stored database weight with one shared threshold.
`separate-visit-weights' uses distinct stored-weight thresholds for directories
and files."
  :type '(choice (const :tag "Jumper frecency score" frecency)
                 (const :tag "Stored visit weight" visit-weight)
                 (const :tag "Separate directory/file visit weights"
                        separate-visit-weights))
  :group 'orderless-jumper-picker)

(defcustom orderless-jumper-frecency-threshold 5.0
  "Minimum Jumper frecency score included in picker candidates."
  :type 'number
  :group 'orderless-jumper-picker)

(defcustom orderless-jumper-visit-threshold 5.0
  "Minimum stored visit weight used in shared visit-weight mode."
  :type 'number
  :group 'orderless-jumper-picker)

(defcustom orderless-jumper-directory-visit-threshold 5.0
  "Minimum directory weight used in separate visit-weight mode."
  :type 'number
  :group 'orderless-jumper-picker)

(defcustom orderless-jumper-file-visit-threshold 5.0
  "Minimum file weight used in separate visit-weight mode."
  :type 'number
  :group 'orderless-jumper-picker)

;; Preserve the existing public customization names while making this package
;; the canonical owner of their values.
(defvaralias 'dforderless-jumper-picker-threshold-mode
  'orderless-jumper-threshold-mode)
(defvaralias 'dforderless-jumper-picker-frecency-threshold
  'orderless-jumper-frecency-threshold)
(defvaralias 'dforderless-jumper-picker-visit-threshold
  'orderless-jumper-visit-threshold)
(defvaralias 'dforderless-jumper-picker-directory-visit-threshold
  'orderless-jumper-directory-visit-threshold)
(defvaralias 'dforderless-jumper-picker-file-visit-threshold
  'orderless-jumper-file-visit-threshold)

(defvar orderless-jumper-picker-history nil)

(defun orderless-jumper--database-file (type)
  "Return Jumper's database file for TYPE.
TYPE is either `directories' or `files'."
  (let* ((variable (if (eq type 'directories)
                       "__JUMPER_FOLDERS"
                     "__JUMPER_FILES"))
         (configured (getenv variable)))
    (expand-file-name
     (if (and configured (not (string-empty-p configured)))
         configured
       (if (eq type 'directories) "~/.jfolders" "~/.jfiles")))))

(defun orderless-jumper--database-line-count (type)
  "Return the number of records in Jumper's TYPE database."
  (let ((file (orderless-jumper--database-file type)))
    (if (not (file-readable-p file))
        0
      (with-temp-buffer
        (insert-file-contents file)
        (count-lines (point-min) (point-max))))))

(defun orderless-jumper--stored-records (type)
  "Return Jumper TYPE records as (PATH . WEIGHT) pairs."
  (let ((file (orderless-jumper--database-file type)) records)
    (when (file-readable-p file)
      (with-temp-buffer
        (insert-file-contents file)
        (goto-char (point-min))
        (while (not (eobp))
          (let ((line (buffer-substring-no-properties
                       (line-beginning-position) (line-end-position))))
            (when (string-match
                   "\\`\\(.*\\)|\\([-+0-9.eE]+\\)|[0-9]+[[:space:]]*\\'"
                   line)
              (push (cons (expand-file-name (match-string 1 line))
                          (string-to-number (match-string 2 line)))
                    records)))
          (forward-line 1))))
    (sort records (lambda (a b) (> (cdr a) (cdr b))))))

(defun orderless-jumper--frecency-records (type)
  "Return existing Jumper TYPE records as (PATH . SCORE) pairs."
  (unless (executable-find "jumper")
    (user-error "The jumper executable is required for frecency mode"))
  (let* ((count (max 1 (orderless-jumper--database-line-count type)))
         (type-name (symbol-name type))
         (lines (process-lines "jumper" "find"
                               (concat "--type=" type-name)
                               "--scores" "--existing"
                               "-n" (number-to-string count) ""))
         records)
    (dolist (line lines (nreverse records))
      (when (string-match
             "\\`[[:space:]]*\\([-+0-9.eE]+\\)[[:space:]]+\\(.*\\)\\'"
             line)
        (push (cons (expand-file-name (match-string 2 line))
                    (string-to-number (match-string 1 line)))
              records)))))

(defun orderless-jumper--threshold (type)
  "Return the configured score threshold for Jumper entry TYPE."
  (pcase orderless-jumper-threshold-mode
    ('frecency orderless-jumper-frecency-threshold)
    ('visit-weight orderless-jumper-visit-threshold)
    ('separate-visit-weights
     (if (eq type 'directories)
         orderless-jumper-directory-visit-threshold
       orderless-jumper-file-visit-threshold))
    (_ (user-error "Unknown Orderless Jumper threshold mode: %S"
                   orderless-jumper-threshold-mode))))

(defun orderless-jumper--qualifying-records (type)
  "Return existing Jumper (PATH . SCORE) records of qualifying TYPE."
  (let* ((records (if (eq orderless-jumper-threshold-mode 'frecency)
                      (orderless-jumper--frecency-records type)
                    (orderless-jumper--stored-records type)))
         (threshold (orderless-jumper--threshold type))
         (directory-p (eq type 'directories)))
    (cl-loop for record in records
             for (path . score) = record
             when (and (>= score threshold)
                       (if directory-p
                           (file-directory-p path)
                         (and (file-exists-p path)
                              (not (file-directory-p path)))))
             collect record)))

(defun orderless-jumper-candidates ()
  "Return qualifying Jumper paths sorted by descending score."
  (let ((records
         (append (orderless-jumper--qualifying-records 'directories)
                 (orderless-jumper--qualifying-records 'files))))
    (mapcar (lambda (record) (abbreviate-file-name (car record)))
            (sort records (lambda (a b) (> (cdr a) (cdr b)))))))

(defun orderless-jumper-read (&optional prompt history)
  "Read one score-ordered Jumper path.
PROMPT defaults to `Jumper: '.  HISTORY defaults to the standalone picker
history."
  (let ((candidates (orderless-jumper-candidates)))
    (unless candidates
      (user-error "No existing Jumper entries meet the configured threshold"))
    (let ((result
           (dforderless-picker-ui-call
            default-directory
            (lambda ()
              (consult--read candidates
                             :prompt (or prompt "Jumper: ")
                             :sort nil
                             :require-match t
                             :category 'file
                             :history (or history
                                          'orderless-jumper-picker-history)))
            t)))
      (if (or (dforderless-picker-ui-refreshed-p result)
              (dforderless-picker-ui-back-p result))
          result
        (expand-file-name result)))))

(defun orderless-jumper-open (path)
  "Open Jumper PATH as a file, or visit the directory in its own Minifiles buffer."
  (setq path (expand-file-name path))
  (cond
   ((file-directory-p path)
    (unless (fboundp 'minifiles-buffer-visit) (require 'minifiles))
    (minifiles-buffer-visit path))
   ((file-exists-p path) (find-file path))
   (t (user-error "Orderless Jumper candidate no longer exists: %s" path))))

;;;###autoload
(defun orderless-jumper-picker ()
  "Choose a Jumper file or directory and open it directly."
  (interactive)
  (let (result)
    (while (or (null result)
               (dforderless-picker-ui-refreshed-p result)
               (dforderless-picker-ui-back-p result))
      (setq result (orderless-jumper-read)))
    (orderless-jumper-open result)))

(provide 'orderless-jumper-picker)
;;; orderless-jumper-picker.el ends here
