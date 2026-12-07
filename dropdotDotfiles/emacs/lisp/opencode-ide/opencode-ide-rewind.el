;;; opencode-ide-rewind.el --- Edit submitted prompts -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'opencode-ide-transcript)
(require 'opencode-ide-composer)
(declare-function opencode-ide-prompt-text "opencode-ide-prompt")
(declare-function opencode-ide-prompt-replace "opencode-ide-prompt")
(declare-function opencode-ide-focus-prompt "opencode-ide-prompt")
(defvar opencode-ide-completion-bindings)
(defvar-local opencode-ide-rewind--pending nil)
(defvar-local opencode-ide-rewind--draft nil)

(defun opencode-ide-rewind--lifecycle (instance kind)
  "Release INSTANCE's pending operation when its transport stops with KIND."
  (when (memq kind '(transport-stopped server-exited))
    (when-let* ((buffer (opencode-ide-mcp-session-native-buffer instance)))
      (when (buffer-live-p buffer)
        (with-current-buffer buffer (setq opencode-ide-rewind--pending nil))))))
(add-hook 'opencode-ide-session-lifecycle-hook #'opencode-ide-rewind--lifecycle)

(defun opencode-ide-rewind-pending-p (instance)
  "Whether INSTANCE has a prompt rewind request in progress."
  (when-let* ((buffer (opencode-ide-mcp-session-native-buffer instance)))
    (and (buffer-live-p buffer)
         (buffer-local-value 'opencode-ide-rewind--pending buffer))))

(defun opencode-ide-rewind-admitted (instance)
  "Reconcile a committed rewind before projecting INSTANCE's new prompt."
  (when-let* ((conversation (opencode-ide-state-conversation
                             (opencode-ide-session-init instance)
                             (opencode-ide-mcp-session-v2-id instance)))
              (boundary (alist-get 'messageID (opencode-ide-conversation-state-revert conversation))))
    (opencode-ide-session-dispatch instance
				   (make-opencode-ide-event :kind 'revert-committed :source 'local
							    :conversation-id (opencode-ide-mcp-session-v2-id instance) :data (list :to boundary)) t))
  (when-let* ((buffer (opencode-ide-mcp-session-native-buffer instance)))
    (when (buffer-live-p buffer)
      (with-current-buffer buffer (setq opencode-ide-rewind--draft nil)))))

(defun opencode-ide-rewind--capture (instance text)
  "Save draft TEXT and its structured inputs for INSTANCE."
  (list :conversation (opencode-ide-mcp-session-v2-id instance) :text text
        :origin (copy-tree (opencode-ide-mcp-session-draft-origin instance))
        :files (copy-tree (opencode-ide-mcp-session-input-files instance))
        :agents (copy-tree (opencode-ide-mcp-session-input-agents instance))
        :skills (copy-tree (opencode-ide-mcp-session-input-skills instance))
        :bindings (copy-tree opencode-ide-completion-bindings)))

(defun opencode-ide-rewind--restore (instance draft)
  "Restore DRAFT to INSTANCE's current composer."
  (setf (opencode-ide-mcp-session-draft-origin instance) (plist-get draft :origin)
        (opencode-ide-mcp-session-input-files instance) (plist-get draft :files)
        (opencode-ide-mcp-session-input-agents instance) (plist-get draft :agents)
        (opencode-ide-mcp-session-input-skills instance) (plist-get draft :skills))
  (setq opencode-ide-completion-bindings (plist-get draft :bindings))
  (opencode-ide-prompt-replace (or (plist-get draft :text) ""))
  (setq opencode-ide-composer-caret (length (opencode-ide-prompt-text))
        opencode-ide-composer-mark nil opencode-ide-composer-evil-state 'insert)
  (opencode-ide-focus-prompt))

(defun opencode-ide-rewind--run (redo)
  "Stage editing the previous prompt, or cancel that rewind when REDO."
  (let* ((instance opencode-ide--session)
         (buffer (and instance (opencode-ide-mcp-session-native-buffer instance))))
    (unless (and instance (eq (opencode-ide-mcp-session-frontend instance) 'native)
                 (eq buffer (current-buffer)))
      (user-error "Use this command in the native OpenCode session buffer"))
    (when (or opencode-ide-rewind--pending (opencode-ide-mcp-session-submitting instance))
      (user-error "Wait for the pending prompt operation or reconcile its result first"))
    (when (bound-and-true-p opencode-ide-question-target)
      (user-error "Leave the question before editing a submitted prompt"))
    (unless (eq (opencode-ide-mcp-session-connection instance) 'connected)
      (user-error "OpenCode is disconnected"))
    (let* ((id (opencode-ide-mcp-session-v2-id instance))
           (generation (opencode-ide-mcp-session-generation instance))
           (binding (opencode-ide-mcp-session-binding-generation instance))
           (revision opencode-ide-composer-revision)
           (ticket (list 'rewind))
           (text (opencode-ide-prompt-text))
           (saved (opencode-ide-rewind--capture instance
						(if (member (string-trim text) '("/undo" "/redo")) "" text)))
           (deadline (+ (float-time) 15)) boundary inbox timers)
      (setq opencode-ide-rewind--pending ticket)
      (cl-labels
       ((current ()
          (and (buffer-live-p buffer)
               (not (opencode-ide-mcp-session-cleanup-done instance))
               (equal id (opencode-ide-mcp-session-v2-id instance))
               (equal generation (opencode-ide-mcp-session-generation instance))
               (equal binding (opencode-ide-mcp-session-binding-generation instance))
               (eq ticket (buffer-local-value 'opencode-ide-rewind--pending buffer))))
        (release ()
          (dolist (timer timers)
            (cancel-timer timer)
            (setf (opencode-ide-mcp-session-controller-timers instance)
                  (delq timer (opencode-ide-mcp-session-controller-timers instance))))
          (setq timers nil)
          (when (buffer-live-p buffer)
            (with-current-buffer buffer
              (when (eq ticket opencode-ide-rewind--pending)
                (setq opencode-ide-rewind--pending nil)))))
        (finish (error)
          (when (current)
            (when error (opencode-ide-transcript-notice instance error)))
          (release))
        (checked (next)
          (lambda (value error)
            (if (not (current)) (release)
              (if error (finish error)
                (condition-case failure (funcall next value)
                  (error (finish (error-message-string failure))))))))
        (unchanged ()
          (and (current)
               (= revision (buffer-local-value 'opencode-ide-composer-revision buffer))))
        (publish (kind data)
          (opencode-ide-session-dispatch instance
					 (make-opencode-ide-event :kind kind :source 'local :conversation-id id
								  :message-id (plist-get data :inbox-id) :data data) t))
        (complete (draft)
          (with-current-buffer buffer
            (if (unchanged)
                (opencode-ide-rewind--restore instance draft)
              (opencode-ide-transcript-notice instance
					      "Conversation updated; your newer draft was kept. M-p recalls the removed prompt.")))
          (finish nil))
        (stage (message)
          (unless (unchanged) (user-error "Draft changed while preparing rewind; try again"))
          (let* ((mid (opencode-ide-message-id message))
                 (pending (cl-find mid inbox :key (lambda (item) (plist-get item :id)) :test #'equal))
                 (metadata (alist-get 'opencodeIde (opencode-ide-message-metadata message)))
                 (draft (list :text (or (alist-get 'displayText metadata) (opencode-ide-message-text message))
                              :origin (opencode-ide-message-origin message)
                              :files (copy-tree (plist-get (opencode-ide-message-details message) :files))
                              :agents (copy-tree (plist-get (opencode-ide-message-details message) :agents))
                              :skills (copy-tree (plist-get (opencode-ide-message-details message) :skills)))))
            (funcall
             (if pending
                 (lambda (done) (opencode-ide-client-cancel-input instance id mid done))
               (lambda (done)
                 (opencode-ide-client-call instance "POST" (opencode-ide-client-path id "revert" "stage")
					   (list (cons 'messageID mid) '(files . :json-false)) done #'opencode-ide-client-data)))
             (checked
              (lambda (revert)
                (if pending
                    (publish 'prompt-cancelled (list :inbox-id mid))
                  (unless (equal mid (alist-get 'messageID revert))
                    (error "Unexpected rewind response; inspect the conversation before retrying"))
                  (publish 'revert-staged (list :revert revert)))
                (with-current-buffer buffer
                  (unless (and opencode-ide-rewind--draft
                               (equal id (plist-get opencode-ide-rewind--draft :conversation)))
                    (setq opencode-ide-rewind--draft saved)))
                (cl-pushnew (plist-get draft :text) (opencode-ide-mcp-session-history instance) :test #'equal)
                (setf (opencode-ide-mcp-session-history-index instance) -1)
                (complete draft))))))
        (seek (cursor)
          (opencode-ide-client-list-messages instance id
					     (checked
					      (lambda (page)
						(let* ((candidates (append (mapcar (lambda (item) (plist-get item :message)) inbox)
									   (plist-get page :items)))
						       (message (car (sort
								      (cl-remove-if-not
								       (lambda (m) (and m (eq (opencode-ide-message-kind m) 'user)
											(not (string-empty-p (string-trim (or (opencode-ide-message-text m) ""))))
											(or (not boundary) (string< (opencode-ide-message-id m) boundary)))) candidates)
								      (lambda (a b) (string< (opencode-ide-message-id b) (opencode-ide-message-id a)))))))
						  (cond (message (stage message))
							((plist-get page :next) (seek (plist-get page :next)))
							(t (finish "No previous prompt to edit")))))) :cursor cursor :limit 50))
        (ready ()
          (unless (unchanged) (user-error "Draft changed while preparing rewind; try again"))
          (if redo
              (opencode-ide-client-call instance "DELETE" (opencode-ide-client-path id "revert") nil
					(checked (lambda (_)
						   (publish 'revert-cleared nil)
						   (let ((draft (with-current-buffer buffer
								  (prog1 (and (equal id (plist-get opencode-ide-rewind--draft :conversation))
									      opencode-ide-rewind--draft)
								    (setq opencode-ide-rewind--draft nil)))))
						     (complete draft)))))
            (opencode-ide-client-list-inbox instance id
					    (checked (lambda (items) (setq inbox items) (seek nil))))))
        (wait-idle ()
          (opencode-ide-client-get-status instance
					  (checked (lambda (active)
                          (cond ((not (member id active))
                                 (publish 'execution-status '(:state idle))
                                 (ready))
							   ((> (float-time) deadline) (finish "OpenCode is still running; retry editing after it stops"))
							   (t (let ((timer (run-at-time 0.1 nil
											(lambda () (if (current) (wait-idle) (release))))))
								(push timer timers)
								(push timer (opencode-ide-mcp-session-controller-timers instance))))))))))
       (opencode-ide-client-get-session instance id
					(checked
					 (lambda (info)
					   (let ((revert (plist-get info :revert)))
					     (setq boundary (alist-get 'messageID revert))
					     (when (alist-get 'files revert)
					       (user-error "This rewind includes file restoration; finish or cancel it in its original frontend"))
					     (when (and redo (not boundary)) (user-error "There is no staged prompt edit to cancel"))
					     (publish 'session-updated (plist-put info :revert revert))
					     (opencode-ide-client-interrupt instance id (checked (lambda (_) (wait-idle))))))))))))

(defun opencode-ide-edit-previous-prompt ()
  "Rewind the conversation and edit its most recent user prompt.
Submitting commits the replacement.  Repeat to edit an earlier prompt.
Existing files are preserved; use `opencode-ide-cancel-prompt-edit' to redo."
  (interactive)
  (opencode-ide-rewind--run nil))

(defun opencode-ide-cancel-prompt-edit ()
  "Cancel a staged prompt replacement and restore the conversation."
  (interactive)
  (opencode-ide-rewind--run t))

(provide 'opencode-ide-rewind)
;;; opencode-ide-rewind.el ends here
