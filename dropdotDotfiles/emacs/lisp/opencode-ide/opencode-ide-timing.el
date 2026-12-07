;;; opencode-ide-timing.el --- Local bridge timing diagnostics -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Commentary:
;; Bounded, content-free diagnostics, independent of general debug logging.
;; A heartbeat detects event-loop starvation after Emacs becomes responsive.
;; It cannot sample a Lisp stack while that same thread is blocked.
;;; Code:
(require 'json)
(require 'subr-x)

(defvar opencode-ide-timing-buffer "*opencode-ide-timing*"
  "Buffer holding bounded bridge diagnostics (approximately 256 KiB).")
(defvar opencode-ide-timing--heartbeat-at nil)
(defvar opencode-ide-timing--last-lag nil)
(defvar opencode-ide-timing--last-gc nil)

(defun opencode-ide-timing-log (event &rest fields)
  "Record EVENT and content-free alist FIELDS without affecting the caller."
  (condition-case nil
      (save-match-data
        (with-current-buffer (get-buffer-create opencode-ide-timing-buffer)
          (let ((inhibit-read-only t) (inhibit-modification-hooks t)
                (buffer-undo-list t))
            (save-excursion
              (goto-char (point-max))
              (insert (json-encode
                       (append `((time_ms . ,(* 1000 (float-time)))
                                 (pid . ,(emacs-pid)) (event . ,event)) fields)) "\n")
              (when (> (buffer-size) (* 256 1024))
                (goto-char (- (point-max) (* 192 1024)))
                (forward-line 1)
                (delete-region (point-min) (point)))))))
    (error nil)))

(defun opencode-ide-timing-heartbeat ()
  "Record timer starvation, with GC and command clues, when Emacs resumes."
  (let* ((now (float-time))
         (previous opencode-ide-timing--heartbeat-at)
         (gc-before opencode-ide-timing--last-gc)
         (lag (and previous (max 0 (- now previous 1)))))
    (setq opencode-ide-timing--heartbeat-at now
          opencode-ide-timing--last-gc (cons gcs-done gc-elapsed))
    (when (and lag (>= lag 0.25))
      (setq opencode-ide-timing--last-lag (cons previous now))
      (opencode-ide-timing-log
       "emacs.loop-lag" `(from_ms . ,(* 1000 previous))
       `(to_ms . ,(* 1000 now)) `(lag_ms . ,(* 1000 lag))
       `(command . ,(format "%s" this-command))
       `(gc_count . ,gcs-done) `(gc_seconds . ,gc-elapsed)
       `(gc_count_delta . ,(when gc-before (- gcs-done (car gc-before))))
       `(gc_seconds_delta . ,(when gc-before (- gc-elapsed (cdr gc-before))))
       `(recursion_depth . ,(recursion-depth))
       `(minibuffer . ,(if (active-minibuffer-window) t :json-false))))))

(defun opencode-ide-timing-request (process event &rest fields)
  "Record request EVENT for PROCESS with additional FIELDS."
  (apply #'opencode-ide-timing-log event
         (append
          `((connection . ,(process-name process))
            (request_id . ,(process-get process 'timing-id))
            (hook_id . ,(process-get process 'timing-hook))
            (elapsed_ms . ,(when-let* ((start (process-get process 'timing-accepted)))
                            (* 1000 (- (float-time) start)))))
          fields)))

(defun opencode-ide-timing-headers (process headers)
  "Correlate PROCESS with diagnostic HEADERS, without logging credentials."
  (process-put process 'timing-id
               (substring (or (cdr (assoc "x-opencode-ide-request-id" headers)) "") 0
                          (min 80 (length (or (cdr (assoc "x-opencode-ide-request-id" headers)) "")))))
  (process-put process 'timing-hook
               (substring (or (cdr (assoc "x-opencode-ide-hook-id" headers)) "") 0
                          (min 80 (length (or (cdr (assoc "x-opencode-ide-hook-id" headers)) "")))))
  (let* ((sent (string-to-number (or (cdr (assoc "x-opencode-ide-sent-ms" headers)) "0")))
         (now (float-time)))
    (opencode-ide-timing-request
     process "emacs.request"
     `(client_to_dispatch_ms . ,(when (> sent 0) (- (* now 1000) sent)))
     `(heartbeat_age_ms . ,(when opencode-ide-timing--heartbeat-at
                             (* 1000 (- now opencode-ide-timing--heartbeat-at))))
     `(last_lag_from_ms . ,(when opencode-ide-timing--last-lag
                             (* 1000 (car opencode-ide-timing--last-lag))))
     `(last_lag_to_ms . ,(when opencode-ide-timing--last-lag
                           (* 1000 (cdr opencode-ide-timing--last-lag)))))))

(provide 'opencode-ide-timing)
;;; opencode-ide-timing.el ends here
