;;; activity-groups.el --- Named groups of Activities frames -*- lexical-binding: t; -*-

;;; Commentary:

;; Thin layer on top of `activities': a group is an ordered list of
;; activity names.  Beframe still owns per-frame buffer isolation;
;; Activities still owns each frame's layout persistence.
;;
;; Usage:
;;   1. Define activities as usual (`activities-define').
;;   2. `activity-groups-define' — pick existing activities into a group.
;;   3. `activity-groups-resume-dwim' (C-x C-a C-a / SPC a a) — same
;;      completing-read UI as `activities-resume', with groups included.
;;   Group resume raises already-open member frames and only creates
;;   missing ones via `activities-resume'.

;;; Code:

(require 'cl-lib)
(require 'color)
(require 'map)
(require 'persist)
(require 'seq)
(require 'subr-x)
(require 'activities)

(defgroup activity-groups nil
  "Named groups of Activities frames."
  :group 'activities)

(defcustom activity-groups-prefix "Group: "
  "Prefix shown for group candidates in the unified resume picker."
  :type 'string
  :group 'activity-groups)

(with-demoted-errors "activity-groups: failed to load persisted data: %S"
  (persist-defvar activity-groups-alist nil
    "Alist of group name (string) to list of activity name strings."))

(defvar activity-groups-history nil
  "Minibuffer history for activity group names.")

;;;; Helpers

(defun activity-groups-names ()
  "Return list of defined group names."
  (mapcar #'car activity-groups-alist))

(defun activity-groups--members (group-name)
  "Return activity name list for GROUP-NAME."
  (map-elt activity-groups-alist group-name))

(defun activity-groups--persist ()
  "Persist `activity-groups-alist' to disk."
  (persist-save 'activity-groups-alist))

(defun activity-groups--group-candidate-p (candidate)
  "Return non-nil if CANDIDATE is a group entry in the resume picker."
  (string-prefix-p activity-groups-prefix candidate))

(defun activity-groups--group-name (candidate)
  "Return bare group name for group CANDIDATE."
  (substring candidate (length activity-groups-prefix)))

(defun activity-groups--set (group-name members)
  "Store MEMBERS under GROUP-NAME and persist."
  (setf (map-elt activity-groups-alist group-name) members)
  (activity-groups--persist)
  members)

(defun activity-groups--resume-group (group-name)
  "Raise open members of GROUP-NAME; resume missing ones."
  (let ((members (activity-groups--members group-name))
        first-frame)
    (unless members
      (user-error "Group %S has no members" group-name))
    (dolist (name members)
      (if-let ((activity (activities-named name)))
          (progn
            (if (activities-activity-active-p activity)
                (select-frame-set-input-focus (activities--frame activity))
              (activities-resume activity))
            (unless first-frame
              (setq first-frame (activities--frame activity))))
        (message "activity-groups: skipping missing activity %S" name)))
    (when first-frame
      (select-frame-set-input-focus first-frame))
    (message "Resumed group %S" group-name)))

;;;; Annotations (match `activities-completing-read')

(defun activity-groups--activity-annotation (name max-age)
  "Return the same annotation string `activities-completing-read' uses for NAME.
MAX-AGE is from `activities--oldest-age'."
  (when-let ((activity (map-elt activities-activities name)))
    (let (activity-data)
      (dolist (type '(last default))
        (when-let ((state (cl-struct-slot-value 'activities-activity type activity)))
          (let* ((time (map-elt (activities-activity-state-etc state) 'time))
                 (buffers-and-files (activities--buffers-and-files state)))
            (setf (alist-get type activity-data)
                  (list (and time (float-time (time-since time)))
                        buffers-and-files)))))
      (pcase-let*
          ((`(,default-age ,default-buffers-and-files) (map-elt activity-data 'default))
           (`(,last-age ,last-buffers-and-files) (map-elt activity-data 'last))
           (age (if last-age (min last-age default-age) default-age))
           (buffers-and-files (if last-age last-buffers-and-files
                                default-buffers-and-files))
           (num-buffers (length buffers-and-files))
           (num-files (seq-count #'stringp (mapcar #'cdr buffers-and-files)))
           (dirtyp (when last-buffers-and-files
                     (activities--buffers-and-files-differ-p
                      last-buffers-and-files
                      default-buffers-and-files)))
           (`(,old-col ,new-col ,blend-frac) activities-annotation-colors)
           (annotation (format "%s%s buf%s %s file%s "
                               (if (activities-activity-active-p activity)
                                   (propertize "@" 'face 'bold) " ")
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
                               (propertize (format "%10s" (activities--age age))
                                           'face `(:foreground ,age-color :weight bold))
                             (format "%10s" "")))
           (dirty-annotation (if dirtyp (propertize "*" 'face 'bold) " ")))
        (concat (propertize " " 'display
                            `(space :align-to (- right ,(+ 1 (length annotation)
                                                           (length age-annotation)))))
                annotation age-annotation dirty-annotation)))))

(defun activity-groups--group-annotation (candidate max-age)
  "Annotate group CANDIDATE in the same column style as activities.
Aggregates member buffer/file counts; MAX-AGE matches activity coloring."
  (let* ((group-name (activity-groups--group-name candidate))
         (members (activity-groups--members group-name))
         (activities (delq nil (mapcar #'activities-named members)))
         (active-p (cl-some #'activities-activity-active-p activities))
         buffers-and-files ages)
    (dolist (activity activities)
      (let* ((state (or (activities-activity-last activity)
                        (activities-activity-default activity)))
             (time (and state (map-elt (activities-activity-state-etc state) 'time)))
             (bf (and state (activities--buffers-and-files state))))
        (when bf (setq buffers-and-files (append buffers-and-files bf)))
        (when time (push (float-time (time-since time)) ages))))
    (setq buffers-and-files (delete-dups buffers-and-files))
    (pcase-let*
        ((num-buffers (length buffers-and-files))
         (num-files (seq-count #'stringp (mapcar #'cdr buffers-and-files)))
         (age (and ages (apply #'min ages)))
         (`(,old-col ,new-col ,blend-frac) activities-annotation-colors)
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
                             (propertize (format "%10s" (activities--age age))
                                         'face `(:foreground ,age-color :weight bold))
                           (format "%10s" "")))
         (dirty-annotation " "))
      (concat (propertize " " 'display
                          `(space :align-to (- right ,(+ 1 (length annotation)
                                                         (length age-annotation)))))
              annotation age-annotation dirty-annotation))))

(defun activity-groups--sort-candidates (candidates)
  "Sort activity CANDIDATES like Activities; keep groups after them."
  (let ((activities (cl-remove-if #'activity-groups--group-candidate-p candidates))
        (groups (cl-remove-if-not #'activity-groups--group-candidate-p candidates)))
    (append (funcall activities-sort-by activities) (sort groups #'string<))))

;;;; Commands

;;;###autoload
(defun activity-groups-define (group-name members)
  "Define GROUP-NAME as the ordered list of activity MEMBERS.
Interactively, prompt for a group name and existing activities."
  (interactive
   (list (completing-read "New activity group: "
                          (activity-groups-names)
                          nil nil nil 'activity-groups-history)
         (let ((names (activities-names)))
           (unless names
             (user-error "No activities defined yet; use `activities-define' first"))
           (completing-read-multiple
            "Activities (comma-separated): " names nil t))))
  (when (and (map-contains-key activity-groups-alist group-name)
             (not (y-or-n-p (format "Redefine group %S? " group-name))))
    (user-error "Aborted"))
  (activity-groups--set group-name members)
  (message "Group %S → %s" group-name (string-join members ", ")))

;;;###autoload
(cl-defun activity-groups-resume-dwim (&optional resetp)
  "Resume an activity or group with the same UI as `activities-resume'.
Activity rows use the stock Activities annotations (buffers, files,
age, active/dirty).  Groups appear as `activity-groups-prefix' entries
with the same column layout.  With prefix RESETP, reset a single
activity to its default state."
  (interactive "P")
  (let* ((activity-names (activities-names))
         (group-candidates
          (mapcar (lambda (g) (concat activity-groups-prefix g))
                  (activity-groups-names)))
         (names (append activity-names group-candidates))
         (max-age (activities--oldest-age activities-activities))
         (default (when (activities-current)
                    (activities-activity-name (activities-current))))
         (prompt (format-prompt "Resume activity" default)))
    (unless names
      (user-error "No activities or groups defined"))
    (cl-labels
        ((annotation-function (name)
           (if (activity-groups--group-candidate-p name)
               (activity-groups--group-annotation name max-age)
             (activity-groups--activity-annotation name max-age)))
         (table (str pred action)
           (if (eq action 'metadata)
               `(metadata (annotation-function . ,#'annotation-function)
                          (display-sort-function . ,#'activity-groups--sort-candidates))
             (complete-with-action action names str pred))))
      (let ((choice (completing-read prompt #'table nil t nil
                                     'activities-completing-read-history
                                     default)))
        (if (activity-groups--group-candidate-p choice)
            (activity-groups--resume-group (activity-groups--group-name choice))
          (activities-resume (or (activities-named choice)
                                 (user-error "Unknown activity %S" choice))
                             :resetp resetp))))))

(provide 'activity-groups)
;;; activity-groups.el ends here
