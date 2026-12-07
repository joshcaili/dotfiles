;;; review-display-gui.el --- Isolated graphical review acceptance runner -*- lexical-binding: t; -*-
(let ((directory (file-name-directory (or load-file-name buffer-file-name))))
  (add-to-list 'load-path directory)
  (add-to-list 'load-path (expand-file-name ".." directory))
  (dolist (package '("evil" "goto-chg"))
    (let ((path (expand-file-name (concat "../../../elpaca/sources/" package) directory)))
      (when (file-directory-p path) (add-to-list 'load-path path)))))
(setq load-prefer-newer t inhibit-startup-screen t)
(let ((sources (expand-file-name "../../../elpaca/sources/" (file-name-directory load-file-name))))
  (dolist (package '("transient/lisp" "cond-let" "llama" "compat"))
    (add-to-list 'load-path (expand-file-name package sources))))
(require 'compat)
(require 'opencode-ide-review-display-tests)
(require 'opencode-ide-files-tests)
(require 'opencode-ide-files-preview-tests)
(require 'evil nil t)
(run-at-time
 0.5 nil
 (lambda ()
   (let ((path (or (getenv "OPENCODE_REVIEW_GUI_LOG") "/private/tmp/opencode-review-gui.log")))
     (condition-case failure
         (let* ((stats (ert-run-tests-batch
                        '(or "opencode-ide-review-graphical-"
                             "opencode-ide-files-preview-"
                             "opencode-ide-files-review-bridge-auto")))
                (failed (ert-stats-completed-unexpected stats)))
           (with-temp-file path
             (insert (format "Unexpected: %d\n" failed))
             (insert-buffer-substring "*Messages*"))
           (kill-emacs (if (zerop failed) 0 1)))
       (error
        (with-temp-file path (prin1 failure (current-buffer)))
        (kill-emacs 1))))))
