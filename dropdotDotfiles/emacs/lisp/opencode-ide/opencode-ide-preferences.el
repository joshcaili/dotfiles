;;; opencode-ide-preferences.el --- Last-used conversation settings -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'json)
(require 'cl-lib)

(defvar opencode-ide-preferences-file
  (expand-file-name "opencode-ide/preferences.json" user-emacs-directory)
  "Data-only settings file, or nil to keep preferences in memory only.
Confirmed model/variant, agent, and shared progress choices are saved.  Existing
conversation model/agent choices and OpenCode's global configuration are
never changed.")
(defvar opencode-ide-preferences--loaded nil)
(defvar opencode-ide-preferences--settings nil)
(defvar opencode-ide-preferences--tickets (make-hash-table :test 'eq))

(defun opencode-ide-preferences-progress (value version)
  "Read progress VALUE from preferences schema VERSION.
Older Off meant quiet narration with visible activity, now called Minimal."
  (if (equal version 2)
      (and (member value '("off" "minimal" "detailed")) value)
    (pcase value
      ((or "off" "minimal" "normal") "minimal")
      ("detailed" "detailed"))))

(defun opencode-ide-preferences-valid-model-p (model)
  "Return non-nil when MODEL is a usable OpenCode model reference."
  (and (listp model) (stringp (alist-get 'id model))
       (stringp (alist-get 'providerID model))
       (or (null (alist-get 'variant model))
           (stringp (alist-get 'variant model)))))

(defun opencode-ide-preferences-get ()
  "Read remembered settings once and return an independent copy."
  (unless opencode-ide-preferences--loaded
    (setq opencode-ide-preferences--loaded t)
    (when (and opencode-ide-preferences-file
               (file-exists-p opencode-ide-preferences-file))
      (condition-case error
          (let* ((value (with-temp-buffer
                          (insert-file-contents opencode-ide-preferences-file)
                          (json-parse-buffer :object-type 'alist :array-type 'list
                                             :null-object nil :false-object nil)))
                 (model (alist-get 'model value)) (agent (alist-get 'agent value))
                 (progress (opencode-ide-preferences-progress
                            (alist-get 'progress value) (alist-get 'progressVersion value))))
            (setq opencode-ide-preferences--settings
                  (append (when (opencode-ide-preferences-valid-model-p model)
                            (list (cons 'model model)))
                          (when (stringp agent) (list (cons 'agent agent)))
                          (when progress
                            (list (cons 'progress progress) '(progressVersion . 2))))))
        (error (message "OpenCode: could not read remembered settings: %s"
                        (error-message-string error))))))
  (copy-tree opencode-ide-preferences--settings))

(defun opencode-ide-preferences-remember (kind value)
  "Remember confirmed KIND selection VALUE, including an omitted variant.
Persistence failures do not turn a successful server operation into a failure."
  (opencode-ide-preferences-get)
  (when (pcase kind
          ('model (opencode-ide-preferences-valid-model-p value))
          ('agent (stringp value))
          ('progress (member value '("off" "minimal" "detailed"))))
    (setf (alist-get kind opencode-ide-preferences--settings) (copy-tree value))
    (when (eq kind 'progress)
      (setf (alist-get 'progressVersion opencode-ide-preferences--settings) 2))
    (when opencode-ide-preferences-file
      (condition-case error
          (let* ((directory (file-name-directory opencode-ide-preferences-file))
                 temporary)
            (make-directory directory t)
            (unwind-protect
                (progn
                  (setq temporary (make-temp-file (expand-file-name ".preferences-" directory)))
                  (with-temp-file temporary
                    (insert (json-serialize opencode-ide-preferences--settings)))
                  (set-file-modes temporary #o600)
                  (rename-file temporary opencode-ide-preferences-file t))
              (when (and temporary (file-exists-p temporary)) (delete-file temporary))))
        (error (message "OpenCode: could not save remembered settings: %s"
                        (error-message-string error)))))))

(provide 'opencode-ide-preferences)
;;; opencode-ide-preferences.el ends here
