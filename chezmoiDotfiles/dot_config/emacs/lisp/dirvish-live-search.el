;;; dirvish-live-search.el --- Persistent live search above Dirvish -*- lexical-binding: t; -*-

;;; Commentary:

;; A Telescope-like recursive search workspace.  A small, persistent query
;; buffer drives a real `dirvish-fd' Dired buffer, so the visible results can
;; be marked, renamed, copied, deleted, or edited with Wdired.

;;; Code:

(require 'cl-lib)
(require 'dirvish-fd)
(require 'dirvish-narrow)
(require 'orderless)
(require 'subr-x)

(declare-function consult-dir--pick "consult-dir" (&optional prompt))
(declare-function evil-define-key* "evil-core" (state keymap key def &rest bindings))
(declare-function evil-insert-state "evil-states" ())
(declare-function evil-make-overriding-map "evil-core" (keymap &optional state copy))

(defgroup dirvish-live-search nil
  "Persistent Orderless search backed by Dirvish and fd."
  :group 'dirvish)

(defcustom dirvish-live-search-root (expand-file-name "~/")
  "Default root searched by `dirvish-live-search' commands."
  :type 'directory
  :group 'dirvish-live-search)

(defcustom dirvish-live-search-debounce 0.15
  "Seconds to wait after query changes before refreshing the results."
  :type 'number
  :group 'dirvish-live-search)

(defvar dirvish-live-search--active-query-buffer nil
  "Query buffer belonging to the most recently created workspace.")

(defvar-local dirvish-live-search--result-buffer nil)
(defvar-local dirvish-live-search--query-buffer nil)
(defvar-local dirvish-live-search--refresh-timer nil)
(defvar-local dirvish-live-search--root nil)
(defvar-local dirvish-live-search--kind nil)
(defvar-local dirvish-live-search--last-error nil)
(defvar-local dirvish-live-search--cleaning-up nil)
(defvar-local dirvish-live-search--marks nil)
(defvar-local dirvish-live-search--prompt-overlay nil)
(defvar dirvish-live-search-results-mode)

(defun dirvish-live-search--kind-name (kind)
  "Return a display name for result KIND."
  (pcase kind
    ('file "files")
    ('directory "directories")
    (_ "files + directories")))

(defun dirvish-live-search--switches (kind)
  "Return fd switches for result KIND.

The absence of hidden/no-ignore flags is intentional: fd's normal ignore
policy remains in effect."
  (pcase kind
    ('file '("--type=file"))
    ('directory '("--type=directory"))
    (_ '("--type=file" "--type=directory"))))

(defun dirvish-live-search--query ()
  "Return the current one-line query without text properties."
  (buffer-substring-no-properties (point-min) (point-max)))

(defun dirvish-live-search--header-line ()
  "Build the header line for the current query buffer."
  (concat
   (propertize " Search " 'face 'mode-line-emphasis)
   (format "%s below %s"
           (dirvish-live-search--kind-name dirvish-live-search--kind)
           (abbreviate-file-name dirvish-live-search--root))
   (if dirvish-live-search--last-error
       (propertize (format "  [%s]" dirvish-live-search--last-error)
                   'face 'error)
     "")
   (propertize "    S-TAB: switch to results" 'face 'shadow)))

(defun dirvish-live-search--case-fold-p (regexps)
  "Return non-nil when every regexp in REGEXPS contains no uppercase text."
  (cl-every (lambda (regexp) (isearch-no-upper-case-p regexp t)) regexps))

(defun dirvish-live-search--clear-result ()
  "Clear the generated entries in the current Dirvish fd result buffer."
  (setq dired-subdir-alist (list (car (reverse dired-subdir-alist))))
  (let ((buffer-read-only nil))
    (buffer-disable-undo)
    (delete-region (goto-char (dirvish-prop :content-begin)) (point-max))
    (buffer-enable-undo)))

(defun dirvish-live-search--apply-query (query-buffer query)
  "Apply QUERY from QUERY-BUFFER to its paired Dirvish result buffer."
  (when (buffer-live-p query-buffer)
    (with-current-buffer query-buffer
      (setq dirvish-live-search--refresh-timer nil)
      (when (and (buffer-live-p dirvish-live-search--result-buffer)
                 (not (active-minibuffer-window))
                 (not (with-current-buffer dirvish-live-search--result-buffer
                        (eq major-mode 'wdired-mode))))
        (condition-case err
            (let* ((compiled (cdr (orderless-compile query)))
                   (case-fold (dirvish-live-search--case-fold-p compiled))
                   (result dirvish-live-search--result-buffer))
              (setq dirvish-live-search--last-error nil)
              (force-mode-line-update)
              (with-current-buffer result
                (setq dirvish-live-search--marks
                      (dired-remember-marks (point-min) (point-max)))
                (dirvish-prop :narrow-info (list query compiled case-fold))
                (dirvish-live-search--clear-result)
                (dirvish-fd--start-proc)))
          (invalid-regexp
           (setq dirvish-live-search--last-error (error-message-string err))
           (force-mode-line-update)))))))

(defun dirvish-live-search--schedule-refresh (&rest _ignored)
  "Schedule a refresh after the current query buffer changes."
  (when (save-excursion (goto-char (point-min)) (search-forward "\n" nil t))
    (let ((inhibit-modification-hooks t))
      (subst-char-in-region (point-min) (point-max) ?\n ?\s)))
  (when (buffer-live-p dirvish-live-search--result-buffer)
    (when (timerp dirvish-live-search--refresh-timer)
      (cancel-timer dirvish-live-search--refresh-timer))
    (setq dirvish-live-search--refresh-timer
          (run-with-idle-timer
           dirvish-live-search-debounce nil
           #'dirvish-live-search--apply-query
           (current-buffer) (dirvish-live-search--query)))))

(defun dirvish-live-search-toggle-focus ()
  "Toggle focus between the paired live query and Dired result buffers."
  (interactive)
  (let ((target (if (derived-mode-p 'dirvish-live-search-query-mode)
                    dirvish-live-search--result-buffer
                  dirvish-live-search--query-buffer)))
    (unless (buffer-live-p target)
      (user-error "The paired live-search buffer no longer exists"))
    (if-let* ((window (get-buffer-window target (selected-frame))))
        (select-window window)
      (if (with-current-buffer target
            (derived-mode-p 'dirvish-live-search-query-mode))
          (dirvish-live-search--display-query target (selected-window))
        (pop-to-buffer target)))
    (when (derived-mode-p 'dirvish-live-search-query-mode)
      (setq buffer-read-only nil)
      (when (fboundp 'evil-insert-state) (evil-insert-state))
      (dirvish-live-search--schedule-refresh))))

(defun dirvish-live-search--restore-marks ()
  "Restore marks after a live result scan finishes."
  (when dirvish-live-search-results-mode
    (let ((inhibit-read-only t))
      (dired-mark-remembered dirvish-live-search--marks))))

(defun dirvish-live-search--before-wdired (&rest _)
  "Stop asynchronous insertion before editing a live result with Wdired."
  (when dirvish-live-search-results-mode
    (when-let* ((process (get-buffer-process "*dirvish-fd*"))
                ((eq (process-get process 'target) (current-buffer))))
      (delete-process process))))

(with-eval-after-load 'wdired
  (advice-add 'wdired-change-to-wdired-mode :before
              #'dirvish-live-search--before-wdired))

(defvar-keymap dirvish-live-search-query-mode-map
  :doc "Keymap for the persistent Dirvish live-search query."
  "<backtab>" #'dirvish-live-search-toggle-focus
  "S-TAB" #'dirvish-live-search-toggle-focus
  "RET" #'dirvish-live-search-toggle-focus)

(define-derived-mode dirvish-live-search-query-mode fundamental-mode
  "Dired Search"
  "Major mode for a persistent Dirvish live-search query."
  (setq-local buffer-read-only nil
              mode-line-format nil
              truncate-lines t
              cursor-type 'bar
              header-line-format '(:eval (dirvish-live-search--header-line)))
  (setq-local dirvish-live-search--prompt-overlay
              (make-overlay (point-min) (point-min) nil nil t))
  (overlay-put dirvish-live-search--prompt-overlay 'before-string
               (propertize "Search: " 'face 'minibuffer-prompt))
  (overlay-put dirvish-live-search--prompt-overlay 'evaporate nil)
  (add-hook 'after-change-functions
            #'dirvish-live-search--schedule-refresh nil t)
  (add-hook 'kill-buffer-hook #'dirvish-live-search--query-killed nil t))

(defvar-keymap dirvish-live-search-results-mode-map
  :doc "Keymap active in Dirvish live-search result buffers."
  "<backtab>" #'dirvish-live-search-toggle-focus
  "S-TAB" #'dirvish-live-search-toggle-focus)

(define-minor-mode dirvish-live-search-results-mode
  "Mark a Dired buffer as the result side of a live-search workspace."
  :lighter " LiveSearch"
  :keymap dirvish-live-search-results-mode-map
  (if dirvish-live-search-results-mode
      (progn
        (add-hook 'kill-buffer-hook #'dirvish-live-search--result-killed nil t)
        (add-hook 'dirvish-fd-setup-hook
                  #'dirvish-live-search--restore-marks nil t))
    (remove-hook 'kill-buffer-hook #'dirvish-live-search--result-killed t)))

(defun dirvish-live-search--query-killed ()
  "Detach the result buffer when its query buffer is killed."
  (when (timerp dirvish-live-search--refresh-timer)
    (cancel-timer dirvish-live-search--refresh-timer))
  (set-buffer-modified-p nil)
  (unless dirvish-live-search--cleaning-up
    (when (timerp dirvish-live-search--refresh-timer)
      (cancel-timer dirvish-live-search--refresh-timer))
    (when (buffer-live-p dirvish-live-search--result-buffer)
      (with-current-buffer dirvish-live-search--result-buffer
        (setq dirvish-live-search--query-buffer nil)
        (dirvish-live-search-results-mode -1)))
    (when (eq dirvish-live-search--active-query-buffer (current-buffer))
      (setq dirvish-live-search--active-query-buffer nil))))

(defun dirvish-live-search--result-killed ()
  "Kill the small query buffer when its result buffer is killed."
  (unless dirvish-live-search--cleaning-up
    (when (buffer-live-p dirvish-live-search--query-buffer)
      (with-current-buffer dirvish-live-search--query-buffer
        (let ((dirvish-live-search--cleaning-up t))
          (setq dirvish-live-search--active-query-buffer nil)
          (kill-buffer (current-buffer)))))))

(defun dirvish-live-search--enable-match-highlighting ()
  "Enable Dirvish's narrow-match attribute in the current result buffer."
  (let ((attributes (mapcar #'car (dirvish-prop :attrs))))
    (unless (memq 'narrow-match attributes)
      (dirvish-prop :attrs
        (dirvish--attrs-expand (cons 'narrow-match attributes))))))

(defun dirvish-live-search--prepare-result (result query kind switches)
  "Pair RESULT with QUERY and configure it for KIND using SWITCHES."
  (with-current-buffer result
    ;; `dirvish-fd-noselect' can reuse a buffer.  Always reset the arguments so
    ;; switching among the three public commands cannot retain an old type.
    (dirvish-fd--argparser nil switches)
    (dirvish-prop :narrow-info (list "" nil t))
    (dirvish-live-search--enable-match-highlighting)
    (setq-local dirvish-live-search--query-buffer query
                dirvish-live-search--kind kind)
    (dirvish-live-search-results-mode 1)
    (dirvish-live-search--clear-result)
    (dirvish-fd--start-proc)))

(defun dirvish-live-search--make-query-buffer (root kind result)
  "Create and return a query buffer for ROOT, KIND, and RESULT."
  (let ((buffer (generate-new-buffer
                 (format "*Dired Search: %s*"
                         (dirvish-live-search--kind-name kind)))))
    (with-current-buffer buffer
      (dirvish-live-search-query-mode)
      (setq-local dirvish-live-search--root root
                  dirvish-live-search--kind kind
                  dirvish-live-search--result-buffer result))
    buffer))

(defun dirvish-live-search--display-query (query result-window)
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

(with-eval-after-load 'evil
  ;; This is a function, unlike `evil-define-key', so it can safely live in
  ;; `with-eval-after-load' without being evaluated as an unexpanded macro.
  (evil-define-key* '(normal motion insert)
                    dirvish-live-search-query-mode-map
                    (kbd "<backtab>") #'dirvish-live-search-toggle-focus
                    (kbd "S-TAB") #'dirvish-live-search-toggle-focus
                    (kbd "RET") #'dirvish-live-search-toggle-focus)
  (evil-define-key* '(normal motion)
                    dirvish-live-search-results-mode-map
                    (kbd "<backtab>") #'dirvish-live-search-toggle-focus
                    (kbd "S-TAB") #'dirvish-live-search-toggle-focus))

(defun dirvish-live-search--choose-root (prefix)
  "Return the default root, or use Consult Dir when PREFIX is non-nil."
  (file-name-as-directory
   (expand-file-name
    (if prefix
        (progn
          (require 'consult-dir)
          (or (consult-dir--pick "Live search root: ")
              (user-error "No search root selected")))
      dirvish-live-search-root))))

(defun dirvish-live-search--start (kind prefix)
  "Start a live Dired search for KIND; PREFIX prompts for another root."
  (let* ((root (dirvish-live-search--choose-root prefix))
         (switches (dirvish-live-search--switches kind))
         (dirvish-fd-switches (string-join switches " ")))
    (unless (file-directory-p root)
      (user-error "Search root is not a directory: %s" root))
    (unless (executable-find "fd")
      (user-error "Live Dired search requires the `fd' executable"))
    (when (buffer-live-p dirvish-live-search--active-query-buffer)
      (when-let* ((window (get-buffer-window
                          dirvish-live-search--active-query-buffer)))
        (when (window-parent window) (delete-window window)))
      (kill-buffer dirvish-live-search--active-query-buffer))
    (dirvish-fd root "")
    (let* ((dv (dirvish-curr))
           (result (cdr (dv-index dv)))
           (result-window (or (get-buffer-window result) (dv-root-window dv)))
           (query (dirvish-live-search--make-query-buffer root kind result)))
      (setq dirvish-live-search--active-query-buffer query)
      (dirvish-live-search--prepare-result result query kind switches)
      (dirvish-live-search--display-query query result-window))))

(with-eval-after-load 'evil
  ;; Evil state maps otherwise take precedence over these small local maps.
  (evil-make-overriding-map dirvish-live-search-query-mode-map 'insert)
  (evil-make-overriding-map dirvish-live-search-query-mode-map 'normal)
  (evil-make-overriding-map dirvish-live-search-results-mode-map 'normal)
  (evil-make-overriding-map dirvish-live-search-results-mode-map 'motion))

;;;###autoload
(defun dirvish-live-search (&optional prefix)
  "Live-search files and directories below home.
With PREFIX, choose another root using Consult Dir."
  (interactive "P")
  (dirvish-live-search--start 'all prefix))

;;;###autoload
(defun dirvish-live-search-files (&optional prefix)
  "Live-search regular files below home.
With PREFIX, choose another root using Consult Dir."
  (interactive "P")
  (dirvish-live-search--start 'file prefix))

;;;###autoload
(defun dirvish-live-search-directories (&optional prefix)
  "Live-search directories below home.
With PREFIX, choose another root using Consult Dir."
  (interactive "P")
  (dirvish-live-search--start 'directory prefix))

(provide 'dirvish-live-search)
;;; dirvish-live-search.el ends here
