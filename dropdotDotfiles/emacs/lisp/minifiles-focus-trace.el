;;; minifiles-focus-trace.el --- Log who takes OS focus -*- lexical-binding: t; -*-

;; M-x minifiles-focus-trace toggles logging to `minifiles-focus-trace-file'.
;; Each line records the caller chain of every focus/raise/visibility call and
;; every OS focus change, so a Cmd-Tab steal can be traced to its source.

(require 'cl-lib)

(defvar minifiles-focus-trace-file
  (expand-file-name "minifiles-focus-trace.log" user-emacs-directory))

(defconst minifiles-focus-trace--functions
  '(select-frame-set-input-focus x-focus-frame raise-frame make-frame-visible
    handle-switch-frame))

(defvar minifiles-focus-trace--active nil)

(defun minifiles-focus-trace--frame-name (frame)
  (if (frame-live-p frame)
      (format "%s%s" (frame-parameter frame 'name)
              (if (frame-parameter frame 'parent-frame) "[child]" ""))
    (format "%S" frame)))

(defun minifiles-focus-trace--states ()
  (mapconcat (lambda (frame)
               (format "%s=%s" (minifiles-focus-trace--frame-name frame)
                       (frame-focus-state frame)))
             (cl-remove-if-not #'frame-visible-p (frame-list)) " "))

(defun minifiles-focus-trace--callers ()
  (let (names)
    (dolist (frame (backtrace-frames))
      (let ((fn (nth 1 frame)))
        (when (and (symbolp fn) (fboundp fn)
                   (not (special-form-p fn)) (not (macrop fn))
                   (not (memq fn '(minifiles-focus-trace--log minifiles-focus-trace--callers
                                   apply funcall format backtrace-frames))))
          (push fn names))))
    (mapconcat #'symbol-name (seq-take (nreverse names) 14) " < ")))

(defun minifiles-focus-trace--log (label &optional frame)
  (let ((line (format "%s %-28s frame=%s cmd=%s\n  states: %s\n  callers: %s\n"
                      (format-time-string "%H:%M:%S.%3N") label
                      (if frame (minifiles-focus-trace--frame-name frame) "-")
                      this-command (minifiles-focus-trace--states)
                      (minifiles-focus-trace--callers))))
    (write-region line nil minifiles-focus-trace-file t 'silent)))

(defun minifiles-focus-trace--advice (name)
  (lambda (original &rest args)
    (minifiles-focus-trace--log (symbol-name name) (and (framep (car args)) (car args)))
    (apply original args)))

(defun minifiles-focus-trace--focus-change ()
  (minifiles-focus-trace--log "after-focus-change"))

;;;###autoload
(defun minifiles-focus-trace ()
  "Toggle logging of focus changes and focus-taking calls."
  (interactive)
  (setq minifiles-focus-trace--active (not minifiles-focus-trace--active))
  (if minifiles-focus-trace--active
      (progn
        (dolist (fn minifiles-focus-trace--functions)
          (advice-add fn :around (minifiles-focus-trace--advice fn)
                      '((name . minifiles-focus-trace))))
        (add-function :after after-focus-change-function
                      #'minifiles-focus-trace--focus-change)
        (write-region (format "\n=== trace started %s ===\n" (current-time-string))
                      nil minifiles-focus-trace-file t 'silent)
        (message "Minifiles focus trace ON -> %s" minifiles-focus-trace-file))
    (dolist (fn minifiles-focus-trace--functions)
      (advice-remove fn 'minifiles-focus-trace))
    (remove-function after-focus-change-function #'minifiles-focus-trace--focus-change)
    (message "Minifiles focus trace OFF")))

(provide 'minifiles-focus-trace)
;;; minifiles-focus-trace.el ends here
