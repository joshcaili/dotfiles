;;; startup-benchmark.el --- Startup performance & milestone tracer -*- lexical-binding: t; -*-

;;; Commentary:
;; Modular startup benchmark tool to trace initialization milestones and CPU profile
;; without littering `init.el` or package configurations with debug logging.

;;; Code:

(defgroup startup-benchmark nil
  "Instrumentation tools for measuring Emacs startup."
  :group 'convenience)

(defcustom startup-benchmark-track-packages '(evil evil-collection which-key dashboard wdired)
  "List of features to track load milestones for."
  :type '(repeat symbol)
  :group 'startup-benchmark)

(defcustom startup-benchmark-enable-profiler t
  "When non-nil, start CPU profiler at early-init and stop at startup completion."
  :type 'boolean
  :group 'startup-benchmark)

(defvar startup-benchmark--start-time (or before-init-time (current-time))
  "Timestamp when Emacs was invoked by the OS.")

(defvar startup-benchmark--milestones nil
  "Alist of (TIME-OFFSET . LABEL) records.")

(defun startup-benchmark-log (label)
  "Record milestone with LABEL and log to *Messages*."
  (let ((elapsed (float-time (time-subtract (current-time) startup-benchmark--start-time))))
    (push (cons elapsed label) startup-benchmark--milestones)
    (message "[Startup] %.3fs — %s" elapsed label)))

;;;###autoload
(defun startup-benchmark-report ()
  "Display recorded startup milestones in a dedicated buffer."
  (interactive)
  (let ((buf (get-buffer-create "*Startup Benchmark*"))
        (events (reverse startup-benchmark--milestones)))
    (with-current-buffer buf
      (read-only-mode -1)
      (erase-buffer)
      (insert "=== Emacs Startup Timeline ===\n\n")
      (dolist (item events)
        (insert (format "%6.3fs   %s\n" (car item) (cdr item))))
      (insert (format "\nTotal Emacs Init Time: %s\n" (emacs-init-time)))
      (when startup-benchmark-enable-profiler
        (insert "\n[Tip] CPU Profiling was recorded during startup. Run `M-x profiler-report` to view CPU breakdown.\n"))
      (special-mode))
    (pop-to-buffer buf)))

;;; --- Instrumentation & Hooks ---

(when startup-benchmark-enable-profiler
  (profiler-start 'cpu))

(startup-benchmark-log "early-init started")

;; Hook lifecycle milestones
(add-hook 'after-init-hook
          (lambda () (startup-benchmark-log "after-init-hook")))

(add-hook 'window-setup-hook
          (lambda () (startup-benchmark-log "window-setup-hook")))

(add-hook 'emacs-startup-hook
          (lambda ()
            (startup-benchmark-log "emacs-startup-hook (ready)")
            (when startup-benchmark-enable-profiler
              (profiler-stop)))
          t)

;; Track packages non-intrusively via `with-eval-after-load`
(dolist (pkg startup-benchmark-track-packages)
  (let ((feature pkg))
    (with-eval-after-load feature
      (startup-benchmark-log (format "package '%s' loaded" feature)))))

(provide 'startup-benchmark)
;;; startup-benchmark.el ends here
