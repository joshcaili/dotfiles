;;; opencode-ide-interactions.el --- Native permissions and forms -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:

(declare-function opencode-ide--resolve-session "opencode-ide")
(declare-function opencode-ide-client-cancel-input "opencode-ide-client")
(declare-function opencode-ide-client-cancel-question "opencode-ide-client")
(declare-function opencode-ide-client-interrupt "opencode-ide-client")
(declare-function opencode-ide-client-rename-session "opencode-ide-client")
(declare-function opencode-ide-client-reply-permission "opencode-ide-client")
(declare-function opencode-ide-client-reply-question "opencode-ide-client")
(declare-function opencode-ide-protocol-request "opencode-ide-protocol")
(declare-function opencode-ide-session-dispatch "opencode-ide-session")
(declare-function opencode-ide-session-hydrate "opencode-ide-session")
(declare-function opencode-ide-session-read-info "opencode-ide-session")
(declare-function opencode-ide-transcript-hydrate "opencode-ide-transcript")
(declare-function opencode-ide-transcript-notice "opencode-ide-transcript")
(defvar opencode-ide--session)
(require 'opencode-ide-transcript)
(require 'browse-url)
(require 'opencode-ide-catalog)
(require 'opencode-ide-forms)

(defun opencode-ide-interaction-request (session path body &optional method done)
  "Submit a native interaction; preserve pending state if rejected."
  (opencode-ide-protocol-request
   session (or method "POST") path body
   (lambda (_response failure)
     (if failure (opencode-ide-transcript-notice session failure)
       (when done (funcall done))
       (opencode-ide-transcript-hydrate session)))))

(defun opencode-ide-permission-reply (session request decision)
  "Send explicit DECISION; resolve shared state only after native confirmation."
  (let ((id (alist-get 'id request)) (native (alist-get 'sessionID request)))
    (opencode-ide-client-reply-permission session native id decision
     (lambda (_ error)
       (if error (opencode-ide-transcript-notice session error)
         (opencode-ide-session-dispatch session (make-opencode-ide-event :kind 'permission-resolved
           :source 'local :conversation-id native :interaction-id id :data (list :decision decision)) t))))))

(defun opencode-ide-form-visible-p (field answers)
  "Apply native visibility conditions for FIELD using ANSWERS."
  (and (not (eq (alist-get 'hidden field) t))
       (opencode-ide-forms-active-p field answers)))

(defun opencode-ide-form-read-field (field)
  "Read one native FIELD using Emacs input controls."
  (let* ((title (or (alist-get 'title field) (alist-get 'key field)))
         (prompt (concat title ": ")) (type (alist-get 'type field))
         (options (mapcar (lambda (option) (cons (alist-get 'label option) (alist-get 'value option))) (alist-get 'options field)))
         (custom (eq (alist-get 'custom field) t)) (default (alist-get 'default field)))
    (when (alist-get 'description field) (message "%s" (alist-get 'description field)))
    (pcase type
      ("boolean" (if (y-or-n-p prompt) t :json-false))
      ((or "integer" "number")
       (let ((value (read-number prompt (when (numberp default) default))))
         (when (and (equal type "integer") (not (integerp value))) (user-error "An integer is required"))
         (opencode-ide-forms-validate field value) value))
      ("multiselect"
       (let ((values (mapcar (lambda (label) (or (cdr (assoc label options)) label))
                            (completing-read-multiple prompt options nil (not custom)))))
         (when (and (alist-get 'minItems field) (< (length values) (alist-get 'minItems field))) (user-error "Too few choices"))
         (when (and (alist-get 'maxItems field) (> (length values) (alist-get 'maxItems field))) (user-error "Too many choices"))
         (vconcat values)))
      ("string"
       (let* ((label (if options (completing-read prompt options nil (not custom) nil nil default)
                       (read-string prompt nil nil default)))
              (value (or (cdr (assoc label options)) label)))
         (when (and (eq (alist-get 'required field) t) (string-empty-p value)) (user-error "This field is required"))
         (when (and (alist-get 'minLength field) (< (length value) (alist-get 'minLength field))) (user-error "Answer is too short"))
         (when (and (alist-get 'maxLength field) (> (length value) (alist-get 'maxLength field))) (user-error "Answer is too long")) value))
      ("external" (when (y-or-n-p (format "Open %s? " (alist-get 'url field))) (browse-url (alist-get 'url field)))
       (if (y-or-n-p "Completed this external step? ") t :json-false))
      (_ (user-error "Unsupported form field: %s; use the TUI fallback" type)))))

(defun opencode-ide-form-answer (session form)
  "Collect and submit answers for FORM; quitting does not silently reject."
  (let (answers)
    (dolist (field (alist-get 'fields form))
      (when (opencode-ide-form-visible-p field answers)
        (push (cons (intern (alist-get 'key field)) (opencode-ide-form-read-field field)) answers)))
    (opencode-ide-client-reply-question session (alist-get 'sessionID form) (alist-get 'id form)
     (or (nreverse answers) (make-hash-table))
     (lambda (_ error) (if error (opencode-ide-transcript-notice session error)
                         (opencode-ide-form-remove session form))))))

(defun opencode-ide-form-remove (session form)
  "Resolve FORM in shared state after native acknowledgement."
  (opencode-ide-session-dispatch session (make-opencode-ide-event :kind 'question-resolved :source 'local
    :conversation-id (alist-get 'sessionID form) :interaction-id (alist-get 'id form)) t))
(defun opencode-ide-form-cancel (session form)
  "Explicitly cancel FORM, retaining it when native cancellation fails."
  (opencode-ide-client-cancel-question session (alist-get 'sessionID form) (alist-get 'id form)
   (lambda (_ error) (if error (opencode-ide-transcript-notice session error) (opencode-ide-form-remove session form)))))

(defun opencode-ide-interrupt (&optional session)
  "Interrupt active native execution without stopping the instance."
  (interactive)
  (let ((session (or session opencode-ide--session (opencode-ide--resolve-session 'auto))))
    (unless session (user-error "No OpenCode instance"))
    (opencode-ide-client-interrupt session (opencode-ide-mcp-session-v2-id session)
      (lambda (_ error) (if error (opencode-ide-transcript-notice session error) (opencode-ide-session-hydrate session))))))

(defun opencode-ide-cancel-pending-prompt (session item)
  "Cancel undelivered ITEM; hydrate to distinguish cancellation from delivery."
  (opencode-ide-client-cancel-input session (or (alist-get 'sessionID item) (opencode-ide-mcp-session-v2-id session)) (alist-get 'id item)
    (lambda (_ error) (if error (opencode-ide-transcript-notice session error) (opencode-ide-session-hydrate session)))))
(defun opencode-ide-rename-conversation ()
  "Rename the native conversation independently of local instance naming."
  (interactive)
  (let ((session (or opencode-ide--session (opencode-ide--resolve-session 'auto))))
    (unless session (user-error "No OpenCode instance"))
    (opencode-ide-client-rename-session session (opencode-ide-mcp-session-v2-id session) (read-string "Conversation title: ")
      (lambda (_ error) (if error (opencode-ide-transcript-notice session error)
                         (opencode-ide-session-read-info session (opencode-ide-mcp-session-v2-id session)))))))

(defun opencode-ide-run-command ()
  "Select and run an OpenCode command through its native API."
  (interactive)
  (let* ((session (or opencode-ide--session (opencode-ide--resolve-session 'auto)))
         (conversation (and session (opencode-ide-mcp-session-v2-id session))))
    (unless conversation (user-error "No bound OpenCode conversation"))
    (opencode-ide-catalog-load session "command"
     (lambda (items failure)
       (if failure (opencode-ide-transcript-notice session failure)
         (let* ((name (completing-read "OpenCode command: " (mapcar (lambda (item) (plist-get item :name)) items) nil t))
                (text (read-string "Arguments: ")))
           (opencode-ide-client-command session conversation (list (cons 'name name) (cons 'text text))
             (lambda (_response error) (if error (opencode-ide-transcript-notice session error)
                                         (opencode-ide-session-hydrate session conversation))))))) t)))

(defun opencode-ide-run-shell ()
  "Run a shell command with OpenCode's normal session handling."
  (interactive)
  (let ((session opencode-ide--session))
    (opencode-ide-interaction-request session (format "/api/session/%s/shell" (opencode-ide-mcp-session-v2-id session))
                                     (list (cons 'command (read-shell-command "OpenCode shell command: "))))))

(defun opencode-ide-select-model-or-agent (kind)
  "Select KIND using the server's settled catalog."
  (opencode-ide-catalog-select kind))
(defun opencode-ide-select-model () (interactive) (opencode-ide-catalog-select "model"))
(defun opencode-ide-select-agent () (interactive) (opencode-ide-catalog-select "agent"))

(provide 'opencode-ide-interactions)
;;; opencode-ide-interactions.el ends here
