;;; consult-move.el --- Move files with two Consult pickers -*- lexical-binding: t; -*-

;;; Commentary:

;; `consult-move' first selects a file or directory, then selects a destination
;; directory beneath the same project root.  `consult-move-embark' skips the
;; first picker and uses the current Embark file target as the source.

;;; Code:

(require 'cl-lib)
(require 'consult)
(require 'consult-dir)
(require 'consult-move-orderless-path)
(require 'embark)
(require 'house-dired)
(require 'seq)
(require 'vertico)
(require 'vertico-buffer)
(require 'vertico-multiform)

(defgroup consult-move nil
  "Move files and directories with Consult."
  :group 'convenience
  :group 'consult)

(defvar consult-move--active nil)
(defvar consult-move--root nil)
(defvar consult-move--source-history nil)
(defvar consult-move--destination-history nil)

(defvar consult-move-map
  (let ((map (make-sparse-keymap)))
    (define-key map (kbd "C-c t i") #'my/house-toggle-avatars)
    map)
  "Keys active in either Consult move picker.")

(defun consult-move--normalize-directory (directory)
  "Return expanded DIRECTORY in directory form."
  (file-name-as-directory (expand-file-name directory)))

(defun consult-move--project-root ()
  "Return the current project root, falling back to `default-directory'."
  (consult-move--normalize-directory
   (or (consult--project-root) default-directory)))

(defun consult-move--inside-root-p (path root)
  "Return non-nil when PATH is ROOT or is located beneath ROOT."
  (let ((path (expand-file-name path))
        (root (consult-move--normalize-directory root)))
    (or (equal (consult-move--normalize-directory path) root)
        (file-in-directory-p path root))))

(defun consult-move--candidate-path (candidate)
  "Return the absolute path represented by CANDIDATE."
  (or (when-let* ((datum (get-text-property 0 'multi-category candidate)))
        (pcase (car datum)
          ('file (and (stringp (cdr datum)) (expand-file-name (cdr datum))))
          ('bookmark
           (when-let* ((file (ignore-errors
                               (bookmark-get-filename (cdr datum)))))
             (expand-file-name file)))))
      (when (and consult-move--root (stringp candidate))
        (expand-file-name (substring-no-properties candidate)
                          consult-move--root))))

(defun consult-move--house-directory-p (path)
  "Return non-nil when PATH is an existing directory within House."
  (and path
       (file-directory-p path)
       (not (file-remote-p path))
       (my/house-dired--inside-root-p path)))

(defun consult-move--candidate-prefix (candidate)
  "Return House artwork for CANDIDATE, or nil for a vanilla candidate."
  (when-let* ((path (consult-move--candidate-path candidate))
              ((consult-move--house-directory-p path)))
    (let ((name (file-name-nondirectory (directory-file-name path))))
      (if my/house-show-avatars
          (if-let* ((image (my/house-dired--image-string
                            (my/house-dired-icon-for-folder path))))
              (concat image dirvish-icon-delimiter)
            (my/house-dired--nerd-icon name t))
        (my/house-dired--nerd-icon name t)))))

(defun consult-move--picker-window ()
  "Return the window displaying Consult move candidates."
  (or (and (boundp 'vertico--candidates-ov)
           (overlayp vertico--candidates-ov)
           (overlay-get vertico--candidates-ov 'window))
      (selected-window)))

(defun consult-move--visible-count ()
  "Return the number of avatar-height rows visible in the picker window."
  (let* ((height (max 1 (window-pixel-height (consult-move--picker-window))))
         (line-height (max 1 (default-line-height)))
         (row-height (max line-height my/house-dired-thumbnail-size))
         (usable-height (max row-height (- height line-height))))
    (max 1 (ceiling usable-height row-height))))

(defun consult-move--has-house-candidate-p ()
  "Return non-nil when the current Vertico results contain a House folder."
  (and (boundp 'vertico--candidates)
       (seq-some (lambda (candidate)
                   (consult-move--house-directory-p
                    (consult-move--candidate-path candidate)))
                 vertico--candidates)))

(cl-defmethod vertico--format-candidate :around
  (candidate prefix suffix index start
   &context (consult-move--active (eql t)))
  "Prefix House directory CANDIDATE with its artwork."
  (cl-call-next-method candidate
                       (concat (or (consult-move--candidate-prefix candidate) "")
                               prefix)
                       suffix index start))

(cl-defmethod vertico--arrange-candidates :around
  (&context (consult-move--active (eql t)))
  "Account for tall House artwork while arranging Consult move candidates."
  (if (and my/house-show-avatars (consult-move--has-house-candidate-p))
      (let ((vertico-count (consult-move--visible-count)))
        (cl-call-next-method))
    (cl-call-next-method)))

(defun consult-move--call-with-picker (root function)
  "Call FUNCTION with the full-window Consult move UI rooted at ROOT."
  (let ((consult-move--active t)
        (consult-move--root (consult-move--normalize-directory root))
        (completion-styles '(consult-move-orderless-path))
        (completion-category-overrides
         '((file (styles consult-move-orderless-path))))
        (vertico-buffer-display-action '(display-buffer-same-window))
        (vertico-multiform-commands
         (cons (cons this-command
                     (list 'buffer (cons :keymap consult-move-map)))
               vertico-multiform-commands)))
    (funcall function)))

(defun consult-move--read-source (root)
  "Read a source file or directory recursively beneath ROOT."
  (let ((default-directory (consult-move--normalize-directory root))
        (candidates (consult-move--fd-candidates root)))
    (expand-file-name
     (consult-move--call-with-picker
      root
      (lambda ()
        (consult--read candidates
                       :prompt "Move source: "
                       :sort nil
                       :require-match t
                       :category 'file
                       :history 'consult-move--source-history)))
     root)))

(defun consult-move--fd-candidates (root &optional directories-only include-root)
  "Enumerate candidates beneath ROOT with one fixed fd invocation.
When DIRECTORIES-ONLY is non-nil, return directories only.  When INCLUDE-ROOT
is non-nil, include `./' as the first candidate.  Picker input is never passed
to fd; Orderless filters this returned list in memory."
  (let* ((default-directory (consult-move--normalize-directory root))
         (arguments (consult--build-args consult-fd-args))
         (program (car arguments))
         (options (append (cdr arguments)
                          (when directories-only '("--type" "directory"))
                          '(".")))
         (candidates (apply #'process-lines program options)))
    (if include-root
        (cons "./" candidates)
      candidates)))

(defun consult-move--valid-destination-p (candidate source root)
  "Return non-nil when CANDIDATE is a valid destination for SOURCE in ROOT."
  (let* ((destination (consult-move--normalize-directory
                       (expand-file-name candidate root)))
         (source-path (expand-file-name source))
         (source-directory (and (file-directory-p source-path)
                                (consult-move--normalize-directory source-path)))
         (source-parent
          (consult-move--normalize-directory
           (file-name-directory (directory-file-name source-path)))))
    (and (consult-move--inside-root-p destination root)
         (not (equal destination source-parent))
         (not (and source-directory
                   (or (equal destination source-directory)
                       (file-in-directory-p destination source-directory)))))))

(defun consult-move--destination-candidates (source root)
  "Return valid destination directory candidates for SOURCE beneath ROOT."
  (seq-filter (lambda (candidate)
                (consult-move--valid-destination-p candidate source root))
              (delete-dups (consult-move--fd-candidates root t t))))

(defun consult-move--read-destination (source root)
  "Read a destination directory for SOURCE beneath ROOT."
  (let ((default-directory (consult-move--normalize-directory root))
        (candidates (consult-move--destination-candidates source root)))
    (consult-move--normalize-directory
     (expand-file-name
      (consult-move--call-with-picker
       root
       (lambda ()
         (consult--read candidates
                        :prompt "Move to directory: "
                        :sort nil
                        :require-match t
                        :category 'file
                        :history 'consult-move--destination-history)))
      root))))

(defun consult-move--move (source root)
  "Move SOURCE into a chosen directory beneath ROOT and return its new path."
  (let* ((root (consult-move--normalize-directory root))
         (source (expand-file-name source root)))
    (unless (file-exists-p source)
      (user-error "Move source does not exist: %s" source))
    (unless (consult-move--inside-root-p source root)
      (user-error "Move source is outside the search root: %s" root))
    (let* ((destination (consult-move--read-destination source root))
           (new-path (expand-file-name
                      (file-name-nondirectory (directory-file-name source))
                      destination)))
      (rename-file source new-path 1)
      (message "Moved %s to %s" source new-path)
      new-path)))

;;;###autoload
(defun consult-move ()
  "Choose a source and destination, then move the source within one root."
  (interactive)
  (let* ((root (consult-move--project-root))
         (source (consult-move--read-source root)))
    (consult-move--move source root)))

;;;###autoload
(defun consult-move-embark (source)
  "Move Embark file target SOURCE within its Consult search root."
  (interactive (list (read-file-name "Move source: " nil nil t)))
  (consult-move--move source default-directory))

(define-key embark-file-map (kbd "M") #'consult-move-embark)
(vertico-multiform-mode 1)

(provide 'consult-move)
;;; consult-move.el ends here
