;;; dforderless-rename.el --- Native picker rename and Jumper repair -*- lexical-binding: t; -*-

;;; Code:

(require 'cl-lib)
(require 'house-obsidian-sync)
(require 'subr-x)

(declare-function orderless-jumper--database-file "orderless-jumper-picker" (type))

(define-error 'dforderless-picker-ui-renamed "DF Orderless candidate renamed")
(defvar dforderless-rename--preserve-backups nil)

(defun dforderless-rename--replace-path (path source target directory-p)
  "Replace SOURCE with TARGET in database PATH, including descendants."
  (cond
   ((equal path source) target)
   ((and directory-p (string-prefix-p (concat source "/") path))
    (concat target (substring path (length source))))
   (t path)))

(defun dforderless-rename--rewrite-database (contents source target directory-p)
  "Rewrite CONTENTS for SOURCE renamed to TARGET.
Preserve each record's weight, timestamp, whitespace, and line ending."
  (let ((lines (split-string contents "\n"))
        paths
        changed)
    (setq lines
          (mapcar
           (lambda (line)
             (if (not (string-match "\\`\\([^|]+\\)\\(|.*\\)\\'" line))
                 line
               (let* ((old-path (match-string 1 line))
                      (suffix (match-string 2 line))
                      (new-path (dforderless-rename--replace-path
                                 old-path source target directory-p)))
                 (push new-path paths)
                 (unless (equal old-path new-path) (setq changed t))
                 (concat new-path suffix))))
           lines))
    (when (and changed (not (= (length paths)
                                (length (delete-dups (copy-sequence paths))))))
      (user-error "Jumper already has a record for the renamed path"))
    (when changed (mapconcat #'identity lines "\n"))))

(defun dforderless-rename--database-plans (source target directory-p)
  "Stage configured Jumper database rewrites for SOURCE and TARGET."
  (require 'orderless-jumper-picker)
  (let (plans)
    (condition-case error-data
        (progn
          (dolist (type '(directories files))
            (let ((file (orderless-jumper--database-file type)))
              (when (file-exists-p file)
                (unless (file-writable-p file)
                  (user-error "Jumper database is not writable: %s" file))
                (let* ((attributes (file-attributes file))
                       (contents (with-temp-buffer
                                   (insert-file-contents-literally file)
                                   (buffer-string)))
                       (rewritten (dforderless-rename--rewrite-database
                                   contents source target directory-p)))
                  (when rewritten
                    (let (staged backup)
                      (condition-case stage-error
                          (progn
                            (setq staged (make-temp-file
                                          (concat file ".rename-"))
                                  backup (make-temp-file
                                          (concat file ".backup-")))
                            (write-region rewritten nil staged nil 'silent)
                            (write-region contents nil backup nil 'silent)
                            (set-file-modes staged (file-modes file))
                            (set-file-modes backup (file-modes file))
                            (push (list file staged backup
                                        (file-attribute-modification-time
                                         attributes))
                                  plans))
                        ((error quit)
                         (dolist (temp (list staged backup))
                           (when (and temp (file-exists-p temp))
                             (delete-file temp)))
                         (signal (car stage-error)
                                 (cdr stage-error))))))))))
          (nreverse plans))
      ((error quit)
       (dforderless-rename--cleanup-plans plans)
       (signal (car error-data) (cdr error-data))))))

(defun dforderless-rename--cleanup-plans (plans)
  "Remove temporary files belonging to PLANS, unless recovery needs backups."
  (dolist (plan plans)
    (dolist (file (if dforderless-rename--preserve-backups
                     (list (nth 1 plan))
                   (list (nth 1 plan) (nth 2 plan))))
      (when (file-exists-p file) (delete-file file)))))

(defun dforderless-rename--commit-plans (plans)
  "Replace Jumper databases with staged PLANS, restoring on failure."
  (let (committed)
    (condition-case error-data
        (progn
          (dolist (plan plans)
            (pcase-let ((`(,file ,staged ,_backup ,modified) plan))
              (unless (equal (file-attribute-modification-time
                              (file-attributes file)) modified)
                (user-error "Jumper database changed during rename: %s" file))
              (rename-file staged file t)
              (push plan committed)))
          t)
      ((error quit)
       (dolist (plan committed)
         (pcase-let ((`(,file ,_staged ,backup ,_modified) plan))
           (condition-case restore-error
               (copy-file backup file t t)
             ((error quit)
              (setq dforderless-rename--preserve-backups t)
              (display-warning
               'dforderless-rename
               (format "Could not restore Jumper database %s from %s: %s"
                       file backup (error-message-string restore-error))
               :emergency)))))
       (signal (car error-data) (cdr error-data))))))

(defun dforderless-rename--update-buffers (source target directory-p)
  "Update buffers visiting SOURCE or its descendants after renaming to TARGET."
  (dolist (buffer (buffer-list))
    (with-current-buffer buffer
      (when buffer-file-name
        (let ((new-name (dforderless-rename--replace-path
                         buffer-file-name source target directory-p)))
          (unless (equal new-name buffer-file-name)
            (set-visited-file-name new-name nil t))))
      (when (and directory-p default-directory)
        (let* ((old-dir (directory-file-name default-directory))
               (new-dir (dforderless-rename--replace-path
                         old-dir source target t)))
          (unless (equal old-dir new-dir)
            (setq default-directory (file-name-as-directory new-dir))))))))

(defun dforderless-rename-path (source new-basename)
  "Rename SOURCE to NEW-BASENAME in its current parent and return new path."
  (setq source (directory-file-name (expand-file-name source)))
  (unless (file-exists-p source)
    (user-error "Rename source no longer exists: %s" source))
  (when (or (member new-basename '("" "." ".."))
            (string-match-p "/" new-basename)
            (string-match-p "\n" new-basename))
    (user-error "Enter one nonempty filename, not a path"))
  (let* ((target (expand-file-name new-basename (file-name-directory source)))
         (directory-p (file-directory-p source))
         (plans nil)
         (dforderless-rename--preserve-backups nil)
         (renamed nil))
    (when (equal source target)
      (user-error "The name is unchanged"))
    (when (file-exists-p target)
      (user-error "Rename target already exists: %s" target))
    (setq plans (dforderless-rename--database-plans
                 source target directory-p))
    (unwind-protect
        (my/house-obsidian-sync-with-rename
         source target
         (lambda ()
           (rename-file source target nil)
           (setq renamed t)
           (condition-case error-data
               (dforderless-rename--commit-plans plans)
             ((error quit)
              (condition-case rollback-error
                  (rename-file target source nil)
                ((error quit)
                 (setq dforderless-rename--preserve-backups t)
                 (display-warning
                  'dforderless-rename
                  (format "Jumper update failed and filesystem rollback failed; database backups retained: %s"
                          (error-message-string rollback-error))
                  :emergency)))
              (signal (car error-data) (cdr error-data))))))
      (dforderless-rename--cleanup-plans plans))
    (when renamed
      (dforderless-rename--update-buffers source target directory-p)
      (message "Renamed %s to %s" source target))
    target))

(provide 'dforderless-rename)
;;; dforderless-rename.el ends here
