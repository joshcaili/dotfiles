;;; dforderless-picker-ui.el --- Shared UI for DF Orderless pickers -*- lexical-binding: t; -*-

;;; Commentary:

;; This module owns the full-window Vertico presentation shared by
;; `dforderlessmv' and `dforderless-jumper-picker'.  Candidate generation and
;; actions deliberately remain in `dforderless.el'.

;;; Code:

(require 'cl-lib)
(require 'dforderless-rename)
(require 'orderless-jesh-slash-paths)
(require 'dired)
(require 'evil-vertico-navigation)
(require 'house-avatar-ui)
(require 'vertico)
(require 'vertico-buffer)
(require 'vertico-multiform)

(defvar minifiles--buffer-commands)

(defvar dforderless-picker-ui--active nil)
(defvar dforderless-picker-ui--root nil)
(defvar dforderless-picker-ui--minibuffer-depth nil)
(defvar dforderless-picker-ui--rename-result nil)
(defvar dforderless-picker-ui--root-renamable nil)

(define-error 'dforderless-picker-ui-back "Return to the previous picker")

(defun dforderless-picker-ui-back-p (result)
  "Return non-nil when RESULT requests the previous picker stage."
  (and (consp result) (eq (car result) 'dforderless-picker-ui-back)))

(defun dforderless-picker-ui-back ()
  "Return from the current picker to the previous prompt stage."
  (interactive)
  (throw 'dforderless-picker-ui-back '(dforderless-picker-ui-back)))

(defun dforderless-picker-ui-renamed-p (result)
  "Return non-nil when RESULT requests a refreshed picker after a rename."
  (and (consp result) (eq (car result) 'dforderless-picker-ui-renamed)))

(defun dforderless-picker-ui-trashed-p (result)
  "Return non-nil when RESULT requests a refreshed picker after a trash."
  (and (consp result) (eq (car result) 'dforderless-picker-ui-trashed)))

(defun dforderless-picker-ui-refreshed-p (result)
  "Return non-nil when RESULT asks the caller to rebuild the current stage."
  (or (dforderless-picker-ui-renamed-p result)
      (dforderless-picker-ui-trashed-p result)))

(defun dforderless-picker-ui--current-picker-p ()
  "Return non-nil only in this DF Orderless picker's minibuffer.
Nested prompts, such as Embark's action menu, inherit dynamic bindings but
must use their own Vertico layout and candidate formatting."
  (and dforderless-picker-ui--active
       (numberp dforderless-picker-ui--minibuffer-depth)
       (= (minibuffer-depth) dforderless-picker-ui--minibuffer-depth)))

(defvar dforderless-picker-ui-map
  (let ((map (make-sparse-keymap)))
    (define-key map (kbd "C-c t i") #'my/house-toggle-avatars)
    (define-key map (kbd "C-c C-b") #'dforderless-picker-ui-back)
    map)
  "Keys active in every DF Orderless picker.")

(defun dforderless-picker-ui-rename-candidate ()
  "Rename the selected file or directory, then refresh this picker."
  (interactive)
  (unless (dforderless-picker-ui--current-picker-p)
    (user-error "No active DF Orderless picker"))
  (let* ((source (dforderless-picker-ui--candidate-path
                  (vertico--candidate)))
         (source (and source (directory-file-name source))))
    (unless source (user-error "No file or directory is selected"))
    (when (and (not dforderless-picker-ui--root-renamable)
               (equal source
                      (directory-file-name dforderless-picker-ui--root)))
      (user-error "Cannot rename the active search root from this stage"))
    (let* ((old-name (file-name-nondirectory source))
           (new-name (let ((enable-recursive-minibuffers t))
                       (read-string "Rename to: " old-name)))
           (new-path (dforderless-rename-path source new-name)))
      (setq dforderless-picker-ui--rename-result
            (list 'dforderless-picker-ui-renamed source new-path))
      (vertico-exit))))

(defun dforderless-picker-ui-trash-candidate ()
  "Move the selected file or directory to trash, then refresh this picker.
House paths go through `dired-delete-file' so Obsidian sync can prepare and
commit the deletion."
  (interactive)
  (unless (dforderless-picker-ui--current-picker-p)
    (user-error "No active DF Orderless picker"))
  (let* ((source (dforderless-picker-ui--candidate-path
                  (vertico--candidate)))
         (source (and source (directory-file-name (expand-file-name source)))))
    (unless source (user-error "No file or directory is selected"))
    (unless (file-exists-p source)
      (user-error "Selected path no longer exists: %s" source))
    (when (and (not dforderless-picker-ui--root-renamable)
               (equal source
                      (directory-file-name dforderless-picker-ui--root)))
      (user-error "Cannot trash the active search root from this stage"))
    (let ((enable-recursive-minibuffers t))
      (when (yes-or-no-p (format "Trash %s? " (abbreviate-file-name source)))
        (dired-delete-file source
                           (and (file-directory-p source) 'always)
                           t)
        (setq dforderless-picker-ui--rename-result
              (list 'dforderless-picker-ui-trashed source))
        (vertico-exit)))))

(evil-define-key 'normal dforderless-picker-ui-map
  (kbd "g r") #'dforderless-picker-ui-rename-candidate
  (kbd "g d") #'dforderless-picker-ui-trash-candidate)

;; Category-scoped picker settings below are interpreted by Multiform.  Keep
;; its dispatcher with the shared UI rather than relying on a particular
;; consumer such as `dforderless.el' to have been loaded first.
(vertico-multiform-mode 1)

;; Every DF Orderless picker must run in Minifiles' real owner window rather
;; than directly inside a narrow column pane; a column pane is not a normal
;; buffer-display context and corrupts the picker's full-window UI.  Minifiles
;; already reroutes commands like `consult-buffer' the same way; opt every
;; picker entry point into that existing mechanism.
(with-eval-after-load 'minifiles
  (dolist (command '(orderless-jumper-picker
                      dforderless-jumper-picker
                      dforderless-jumper-mv
                      dforderlessmv
                      dforderless-relative-picker
                      dforderless-relative-mv))
    (add-to-list 'minifiles--buffer-commands command)))

(defun dforderless-picker-ui--candidate-path (candidate)
  "Return the absolute path represented by CANDIDATE."
  (or (when-let* ((datum (get-text-property 0 'multi-category candidate)))
        (pcase (car datum)
          ('file (and (stringp (cdr datum)) (expand-file-name (cdr datum))))
          ('bookmark
           (when-let* ((file (ignore-errors
                               (bookmark-get-filename (cdr datum)))))
             (expand-file-name file)))))
      (when (and dforderless-picker-ui--root (stringp candidate))
        (expand-file-name (substring-no-properties candidate)
                          dforderless-picker-ui--root))))

(defun dforderless-picker-ui--house-directory-p (path)
  "Return non-nil when PATH is an existing directory within House."
  (and path
       (file-directory-p path)
       (not (file-remote-p path))
       (my/house-avatar-ui--inside-root-p path)))

(defun dforderless-picker-ui--candidate-icon (candidate)
  "Return Minifiles-style artwork for CANDIDATE.
House directories use their avatar when avatars are enabled.  All other
candidates use Nerd Icons when available and simple text glyphs otherwise."
  (when-let* ((path (dforderless-picker-ui--candidate-path candidate)))
    (let* ((directory-p (file-directory-p path))
           (name (file-name-nondirectory (directory-file-name path))))
      (or (and directory-p
               (dforderless-picker-ui--house-directory-p path)
               my/house-show-avatars
               (when-let* ((image (my/house-avatar-ui--image-string
                                    (my/house-avatar-ui-icon-for-folder path))))
                 (concat image " ")))
          (when (fboundp 'nerd-icons-icon-for-file)
            (concat (if directory-p
                        (nerd-icons-icon-for-dir name)
                      (nerd-icons-icon-for-file name))
                    " "))
          (if directory-p "▸ " "· ")))))

(defun dforderless-picker-ui--style-candidate (candidate)
  "Give directory CANDIDATE the same filename face as Minifiles.
Append the directory face so existing Orderless match faces keep priority."
  (let ((styled (copy-sequence candidate)))
    (when-let* ((path (dforderless-picker-ui--candidate-path candidate))
                ((file-directory-p path)))
      (add-face-text-property 0 (length styled)
                              'font-lock-function-name-face t styled))
    styled))

(defun dforderless-picker-ui--picker-window ()
  "Return the window displaying DF Orderless candidates."
  (or (and (boundp 'vertico--candidates-ov)
           (overlayp vertico--candidates-ov)
           (overlay-get vertico--candidates-ov 'window))
      (selected-window)))

(defun dforderless-picker-ui--candidate-row-height (candidate line-height)
  "Return CANDIDATE's rendered pixel height given LINE-HEIGHT."
  (if (and my/house-show-avatars
           (dforderless-picker-ui--house-directory-p
            (dforderless-picker-ui--candidate-path candidate)))
      (max line-height my/house-avatar-ui-thumbnail-size)
    line-height))

(defun dforderless-picker-ui--prospective-scroll (count)
  "Return the Vertico scroll position produced with candidate COUNT."
  (let ((vertico-count count)
        (vertico--scroll vertico--scroll))
    (vertico--compute-scroll)
    vertico--scroll))

(defun dforderless-picker-ui--count-fitting-rows (start limit)
  "Count up to LIMIT candidates fitting in the viewport from START."
  (let* ((window (dforderless-picker-ui--picker-window))
         (line-height (max 1 (default-line-height)))
         (remaining (max line-height
                         (- (window-pixel-height window) line-height)))
         (candidates (nthcdr start vertico--candidates))
         (count 0))
    (while (and candidates (< count limit))
      (let ((row-height
             (dforderless-picker-ui--candidate-row-height
              (car candidates) line-height)))
        (if (and (> count 0) (> row-height remaining))
            (setq candidates nil)
          (setq remaining (- remaining row-height)
                count (1+ count)
                candidates (cdr candidates)))))
    (max 1 count)))

(defun dforderless-picker-ui--visible-count ()
  "Return a row-height-aware candidate count for the picker viewport."
  (if (not (dforderless-picker-ui--current-picker-p))
      vertico-count
    (let ((count (max 1 vertico-count))
          previous)
      ;; Candidate height changes the count, which can change Vertico's scroll
      ;; start.  Iterate the small calculation until that pair stabilizes.
      (dotimes (_ 8)
        (let* ((start (dforderless-picker-ui--prospective-scroll count))
               (state (cons start count)))
          (unless (equal state previous)
            (setq previous state
                  count (dforderless-picker-ui--count-fitting-rows
                         start (max 1 vertico-count))))))
      count)))

(cl-defmethod vertico--format-candidate :around
  (candidate prefix suffix index start
   &context (dforderless-picker-ui--active (eql t)))
  "Format CANDIDATE like Minifiles with a relative-number gutter."
  (if (dforderless-picker-ui--current-picker-p)
      (cl-call-next-method
       (dforderless-picker-ui--style-candidate candidate)
       (concat (or (dforderless-picker-ui--candidate-icon candidate) "")
               prefix)
       suffix index start)
    (cl-call-next-method)))

(cl-defmethod vertico--arrange-candidates :around
  (&context (dforderless-picker-ui--active (eql t)))
  "Account for tall House artwork while arranging DF Orderless candidates."
  (if (and (dforderless-picker-ui--current-picker-p)
           my/house-show-avatars)
      (let ((vertico-count (dforderless-picker-ui--visible-count)))
        (cl-call-next-method))
    (cl-call-next-method)))

(defun dforderless-picker-ui-call (root function &optional root-renamable)
  "Call FUNCTION with the shared full-window picker UI rooted at ROOT.
When ROOT-RENAMABLE is non-nil, absolute Jumper candidates may include ROOT."
  (let ((dforderless-picker-ui--active t)
        (dforderless-picker-ui--rename-result nil)
        (dforderless-picker-ui--root-renamable root-renamable)
        (dforderless-picker-ui--minibuffer-depth (1+ (minibuffer-depth)))
        (dforderless-picker-ui--root
         (file-name-as-directory (expand-file-name root)))
        (evil-vertico-navigation-page-size-function
         #'dforderless-picker-ui--visible-count)
        (completion-styles '(orderless-jesh-slash-paths))
        ;; Do not inherit Emacs/file defaults (`basic' / `partial-completion'),
        ;; which present slash-delimited paths as one directory level at a time.
        (completion-category-defaults nil)
        (completion-category-overrides
         '((file (styles orderless-jesh-slash-paths))))
        (vertico-buffer-display-action '(display-buffer-same-window))
        ;; Command settings take precedence over categories in Multiform.  Do
        ;; not let an unrelated outer command or catch-all entry bypass this
        ;; picker's category-scoped UI.
        (vertico-multiform-commands nil)
        ;; Every caller uses the file category.  Scoping the UI to that stable
        ;; category avoids relying on `this-command', which changes between
        ;; sequential minibuffers in the two-stage pickers.
        (vertico-multiform-categories
         (cons (cons 'file
                     (list 'buffer
                           (cons :keymap dforderless-picker-ui-map)))
               vertico-multiform-categories)))
    (let ((result (catch 'dforderless-picker-ui-back
                    (funcall function))))
      (cond
       ((equal result '(dforderless-picker-ui-back)) result)
       (dforderless-picker-ui--rename-result
        dforderless-picker-ui--rename-result)
       (t result)))))

(provide 'dforderless-picker-ui)
;;; dforderless-picker-ui.el ends here
