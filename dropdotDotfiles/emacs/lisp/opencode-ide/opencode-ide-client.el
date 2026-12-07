;;; opencode-ide-client.el --- Typed asynchronous v2 REST client -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'opencode-ide-protocol)
(require 'opencode-ide-event)
(require 'opencode-ide-preferences)
(defun opencode-ide-client-path (conversation &rest suffix)
  "Encode CONVERSATION and each SUFFIX component independently."
  (concat "/api/session/" (url-hexify-string conversation)
          (mapconcat (lambda (x) (concat "/" (url-hexify-string x))) suffix "")))
(defun opencode-ide-client-query (path parameters)
  "Add non-nil PARAMETERS to PATH with proper query escaping."
  (let ((pairs (cl-loop for (key . value) in parameters when value
                        collect (concat (url-hexify-string (symbol-name key)) "=" (url-hexify-string (format "%s" value))))))
    (concat path (when pairs (concat "?" (string-join pairs "&"))))))
(defun opencode-ide-client-data (response)
  "Unwrap RESPONSE, distinguishing missing data from a valid empty collection."
  (unless (assq 'data response) (error "OpenCode response has no data envelope"))
  (alist-get 'data response))
(defun opencode-ide-client-session-record (wire)
  "Normalize session WIRE information."
  (unless (stringp (alist-get 'id wire)) (error "OpenCode session response has no ID"))
  (let ((item (opencode-ide-event-record wire)))
    (plist-put item :location (opencode-ide-event-record (alist-get 'location wire)))))
(defun opencode-ide-client-admission (wire)
  "Normalize an admitted or pending inbox WIRE item."
  (unless (and (stringp (alist-get 'id wire)) (stringp (alist-get 'sessionID wire)))
    (error "OpenCode admission response has no identity"))
  (let* ((item (opencode-ide-event-record wire)) (payload (alist-get 'payload wire))
         (conversation (alist-get 'sessionID wire)))
    (setq item (plist-put item :conversation-id conversation))
    (when (equal (alist-get 'type wire) "user")
      (setq item (plist-put item :message
                            (opencode-ide-event-normalize-message
                             (append (list (cons 'id (alist-get 'id wire)) '(type . "user")
                                           (cons 'time (alist-get 'time wire))) payload) conversation))))
    item))
(defun opencode-ide-client-call (instance method path body callback &optional normalize)
  "Call METHOD PATH BODY for INSTANCE and normalize before CALLBACK."
  (let ((opencode-ide-protocol-structured-errors t))
    (opencode-ide-protocol-request
     instance method path body
     (lambda (response failure)
       (if failure
           (funcall callback nil (if (opencode-ide-error-p failure) failure
                                   (let ((status (and (string-match "HTTP \\([0-9]+\\)" failure)
                                                      (string-to-number (match-string 1 failure)))))
                                     (opencode-ide-protocol-error (if status 'http 'network) failure method status))))
         (let (value error)
           (condition-case err
               (setq value (if normalize (funcall normalize response) response))
             (error (setq error (opencode-ide-protocol-error 'decode (error-message-string err) method))))
           (funcall callback value error)))))))
(defun opencode-ide-client-page (response normalize)
  "Normalize a paginated RESPONSE with NORMALIZE for each row."
  (list :items (mapcar normalize (opencode-ide-client-data response))
        :next (alist-get 'next (alist-get 'cursor response))
        :previous (alist-get 'previous (alist-get 'cursor response))))
(defun opencode-ide-client-create-body (directory &optional title parent-id)
  "Build a new conversation at DIRECTORY using last-used root settings.
Children inherit their parent's settings; resume never uses this operation."
  (append (list (cons 'location (list (cons 'directory (directory-file-name directory)))))
          (when title (list (cons 'title title)))
          (if parent-id (list (cons 'parentID parent-id))
            (opencode-ide-preferences-get))))
(cl-defun opencode-ide-client-create-session (instance callback &key title parent-id)
  "Create a conversation for INSTANCE; return its request handle to CALLBACK."
  (opencode-ide-client-call instance "POST" "/api/session"
   (opencode-ide-client-create-body (opencode-ide-mcp-session-project-dir instance) title parent-id)
   callback (lambda (r) (opencode-ide-client-session-record (opencode-ide-client-data r)))))
(cl-defun opencode-ide-client-list-sessions (instance callback &key directory parent-id (limit 50) (order "desc") cursor search)
  "List conversations, preserving opaque CURSOR and requested scope."
  (opencode-ide-client-call instance "GET"
   (opencode-ide-client-query "/api/session"
    (if cursor (list (cons 'cursor cursor) (cons 'limit limit))
      (list (cons 'directory directory) (cons 'parentID parent-id) (cons 'limit limit) (cons 'order order) (cons 'search search))))
   nil callback (lambda (r) (opencode-ide-client-page r #'opencode-ide-client-session-record))))
(defun opencode-ide-client-get-session (instance conversation callback)
  "Read CONVERSATION information for INSTANCE."
  (opencode-ide-client-call instance "GET" (opencode-ide-client-path conversation) nil callback
                            (lambda (r) (opencode-ide-client-session-record (opencode-ide-client-data r)))))
(defun opencode-ide-client-list-models (instance directory callback)
  "Read the model catalog at DIRECTORY asynchronously for INSTANCE."
  (opencode-ide-client-call
   instance "GET" (concat "/api/model?location%5Bdirectory%5D="
                           (url-hexify-string (directory-file-name directory))) nil callback
   (lambda (response)
     (mapcar (lambda (wire)
               (plist-put (opencode-ide-event-record wire) :limit
                          (opencode-ide-event-record (alist-get 'limit wire))))
             (opencode-ide-client-data response)))))
(defun opencode-ide-client-rename-session (instance conversation title callback)
  "Rename CONVERSATION to TITLE, independently of local instance naming."
  (opencode-ide-client-call instance "PATCH" (opencode-ide-client-path conversation) (list (cons 'title title)) callback))
(defun opencode-ide-client-delete-session (instance conversation callback)
  "Permanently delete CONVERSATION and its saved history for INSTANCE."
  (opencode-ide-client-call instance "DELETE" (opencode-ide-client-path conversation) nil callback))
(cl-defun opencode-ide-client-list-messages (instance conversation callback &key (limit 20) (order "desc") cursor)
  "Read an unfiltered history page for CONVERSATION."
  (opencode-ide-client-call instance "GET"
   (opencode-ide-client-query (opencode-ide-client-path conversation "message")
    (append (list (cons 'limit limit)) (if cursor (list (cons 'cursor cursor)) (list (cons 'order order))))) nil callback
   (lambda (r) (opencode-ide-client-page r (lambda (m) (opencode-ide-event-normalize-message m conversation))))))
(defun opencode-ide-client-get-message (instance conversation message callback)
  "Read MESSAGE in CONVERSATION."
  (opencode-ide-client-call instance "GET" (opencode-ide-client-path conversation "message" message) nil callback
                            (lambda (r) (opencode-ide-event-normalize-message (opencode-ide-client-data r) conversation))))
(defun opencode-ide-client-get-status (instance callback)
  "Read process-owned execution status; return running conversation IDs."
  (opencode-ide-client-call instance "GET" "/api/session/active" nil callback
                            (lambda (r) (mapcar (lambda (p) (format "%s" (car p))) (opencode-ide-client-data r)))))
(cl-defun opencode-ide-client-get-diff (instance conversation callback &key from to context)
  "Retrieve a diff using user-message boundaries FROM and TO."
  (opencode-ide-client-call instance "GET"
   (opencode-ide-client-query (opencode-ide-client-path conversation "diff") (list (cons 'from from) (cons 'to to) (cons 'context context)))
   nil callback (lambda (r) (mapcar #'opencode-ide-event-record (opencode-ide-client-data r)))))
(defun opencode-ide-client-submit-prompt (instance conversation payload callback)
  "Admit frozen PAYLOAD to CONVERSATION; do not await assistant completion."
  (opencode-ide-client-call instance "POST" (opencode-ide-client-path conversation "prompt") payload callback
                            (lambda (r) (opencode-ide-client-admission (opencode-ide-client-data r)))))
(defun opencode-ide-client-list-inbox (instance conversation callback)
  "Read undelivered work for CONVERSATION."
  (opencode-ide-client-call instance "GET" (opencode-ide-client-path conversation "inbox") nil callback
                            (lambda (r) (mapcar #'opencode-ide-client-admission (opencode-ide-client-data r)))))
(defun opencode-ide-client-cancel-input (instance conversation message callback)
  "Cancel undelivered MESSAGE without interrupting execution."
  (opencode-ide-client-call instance "DELETE" (opencode-ide-client-path conversation "inbox" message) nil callback))
(defun opencode-ide-client-interrupt (instance conversation callback)
  "Interrupt CONVERSATION without automatically resuming parked work."
  (opencode-ide-client-call instance "POST" (concat (opencode-ide-client-path conversation "interrupt") "?resume=false") nil callback))
(defun opencode-ide-client-list-permissions (instance conversation callback)
  "Read pending permissions for CONVERSATION."
  (opencode-ide-client-call instance "GET" (opencode-ide-client-path conversation "permission") nil callback
                            (lambda (r) (mapcar #'opencode-ide-event-normalize-interaction (opencode-ide-client-data r)))))
(defun opencode-ide-client-reply-permission (instance conversation request decision callback)
  "Send explicit permission DECISION for REQUEST."
  (opencode-ide-client-call instance "POST" (opencode-ide-client-path conversation "permission" request "reply")
                            (list (cons 'decision decision)) callback))
(defun opencode-ide-client-list-questions (instance conversation callback)
  "Read pending questions/forms for CONVERSATION."
  (opencode-ide-client-call instance "GET" (opencode-ide-client-path conversation "form") nil callback
                            (lambda (r) (mapcar #'opencode-ide-event-normalize-interaction (opencode-ide-client-data r)))))
(defun opencode-ide-client-get-question (instance conversation question callback)
  "Read QUESTION including its settlement state."
  (opencode-ide-client-call instance "GET" (opencode-ide-client-path conversation "form" question) nil callback
                            (lambda (r) (opencode-ide-event-normalize-interaction (opencode-ide-client-data r)))))
(defun opencode-ide-client-reply-question (instance conversation question answer callback)
  "Reply to QUESTION with native ANSWER map."
  (opencode-ide-client-call instance "POST" (opencode-ide-client-path conversation "form" question "reply")
                            (list (cons 'answer answer)) callback))
(defun opencode-ide-client-cancel-question (instance conversation question callback)
  "Cancel QUESTION explicitly."
  (opencode-ide-client-call instance "DELETE" (opencode-ide-client-path conversation "form" question) nil callback))
(provide 'opencode-ide-client)
(defun opencode-ide-client-catalog (instance kind directory callback)
  "Read the location-scoped KIND catalog asynchronously."
  (opencode-ide-client-call instance "GET"
   (opencode-ide-client-query (concat "/api/" kind)
    (list (cons 'location\[directory\] (directory-file-name directory)))) nil callback
   (lambda (response) (mapcar #'opencode-ide-event-record (opencode-ide-client-data response)))))
(defun opencode-ide-client-select-model (instance conversation model callback)
  "Select the exact provider MODEL reference for CONVERSATION."
  (opencode-ide-client-select-setting instance conversation 'model model callback))
(defun opencode-ide-client-select-agent (instance conversation agent callback)
  "Select primary AGENT for CONVERSATION."
  (opencode-ide-client-select-setting instance conversation 'agent agent callback))
(defun opencode-ide-client-select-setting (instance conversation kind value callback)
  "Select KIND VALUE and remember confirmed, current choices for new sessions."
  (let ((generation (opencode-ide-mcp-session-generation instance))
        (binding (opencode-ide-mcp-session-binding-generation instance))
        (ticket (list kind)) (frozen (copy-tree value)))
    (puthash kind ticket opencode-ide-preferences--tickets)
    (opencode-ide-client-call instance "POST"
     (opencode-ide-client-path conversation (symbol-name kind))
     (list (cons kind frozen))
     (lambda (response error)
       (when (and (not error)
                  (eq ticket (gethash kind opencode-ide-preferences--tickets))
                  (not (opencode-ide-mcp-session-cleanup-done instance))
                  (equal generation (opencode-ide-mcp-session-generation instance))
                  (equal binding (opencode-ide-mcp-session-binding-generation instance))
                  (equal conversation (opencode-ide-mcp-session-v2-id instance)))
         (opencode-ide-preferences-remember kind frozen))
       (funcall callback response error)))))
(defun opencode-ide-client-command (instance conversation payload callback)
  "Execute native command PAYLOAD once; never retry an ambiguous failure."
  (opencode-ide-client-call instance "POST" (opencode-ide-client-path conversation "command") payload callback))
