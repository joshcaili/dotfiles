;;; opencode-ide-event.el --- Normalize the pinned v2 contract -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'opencode-ide-core)
(require 'seq)

(defun opencode-ide-event-record (object)
  "Normalize JSON OBJECT keys to keyword fields, retaining arbitrary values."
  (let ((case-fold-search nil) result)
    (dolist (pair object (nreverse result))
      (let* ((name (format "%s" (car pair)))
             (name (replace-regexp-in-string "\\([a-z]\\)\\([A-Z]\\)" "\\1-\\2" name)))
        (push (intern (concat ":" (downcase name))) result)
        (push (copy-tree (cdr pair)) result)))))

(defun opencode-ide-event-normalize-interaction (item)
  "Normalize a permission or form ITEM."
  (let ((record (opencode-ide-event-record item)))
    (setq record (plist-put record :conversation-id (alist-get 'sessionID item)))
    (when (assq 'fields item)
      (setq record (plist-put record :fields
                             (mapcar #'opencode-ide-event-record (alist-get 'fields item)))))
    record))

(defun opencode-ide-event-make-segment-id (conversation message kind ordinal)
  "Make an unambiguous identity from CONVERSATION, MESSAGE, KIND and ORDINAL."
  (list conversation message kind ordinal))

(defun opencode-ide-event-error (wire)
  "Normalize a session/tool error WIRE, preserving its diagnostic code."
  (when wire
    (make-opencode-ide-error :category 'execution :code (alist-get '_tag wire)
                            :message (or (alist-get 'message wire) (format "%S" wire))
                            :retryable (eq (alist-get 'isRetryable wire) t))))
(defun opencode-ide-event-origin (wire)
  "Normalize durable origin WIRE without resolving live editor buffers."
  (when wire (make-opencode-ide-origin :path (alist-get 'filePath wire) :cursor (copy-tree (alist-get 'cursor wire))
     :selection (copy-tree (alist-get 'selection wire)) :revision (alist-get 'revision wire)
     :unavailable (eq (alist-get 'sourceUnavailable wire) t) :context (copy-tree wire))))

(defun opencode-ide-event-normalize-message (item conversation)
  "Normalize a history ITEM belonging to CONVERSATION."
  (unless (stringp (alist-get 'id item)) (error "OpenCode message response has no ID"))
  (let ((counts (make-hash-table :test 'eq)) segments)
    (dolist (part (alist-get 'content item))
      (let* ((kind (intern (or (alist-get 'type part) "unknown")))
             (ordinal (gethash kind counts 0)) (state (alist-get 'state part)))
        (puthash kind (1+ ordinal) counts)
        (push (make-opencode-ide-segment
               :id (opencode-ide-event-make-segment-id conversation (alist-get 'id item) kind
                                                (if (eq kind 'tool) (alist-get 'id part) ordinal))
               :kind kind :ordinal ordinal :tool-id (alist-get 'id part) :name (alist-get 'name part)
               :text (alist-get 'text part) :input (copy-tree (alist-get 'input state))
               :status (if (eq kind 'tool)
                           (intern (or (alist-get 'status state) "pending"))
                         ;; Reasoning state contains provider metadata, not a
                         ;; tool lifecycle status (e.g. reasoningField only).
                         (if (or (alist-get 'completed (alist-get 'time part))
                                 (alist-get 'completed (alist-get 'time item)))
                             'completed 'running))
               :metadata (copy-tree (alist-get 'metadata state)) :content (copy-tree (alist-get 'content state))
               :executed (alist-get 'executed part) :error (opencode-ide-event-error (alist-get 'error state))
               :time (opencode-ide-event-record (alist-get 'time part))) segments)))
    (make-opencode-ide-message
     :id (alist-get 'id item) :conversation-id conversation :kind (intern (or (alist-get 'type item) "unknown"))
     :text (or (alist-get 'text item) (alist-get 'command item) (alist-get 'summary item))
     :segments (nreverse segments) :time (opencode-ide-event-record (alist-get 'time item))
     :metadata (copy-tree (alist-get 'metadata item)) :agent (alist-get 'agent item)
     :model (copy-tree (alist-get 'model item)) :finish (or (alist-get 'finish item) (alist-get 'outcome item))
     :error (opencode-ide-event-error (alist-get 'error item)) :retry (opencode-ide-event-record (alist-get 'retry item))
      :snapshot (copy-tree (alist-get 'snapshot item))
     :details (opencode-ide-event-record
               (cl-remove-if (lambda (p) (memq (car p) '(id type text content time metadata agent model finish error retry snapshot))) item))
     :origin (opencode-ide-event-origin (alist-get 'origin (alist-get 'opencodeIde (alist-get 'metadata item)))))))

(defun opencode-ide-event-normalize-snapshot (instance conversation kind value &optional revision)
  "Make a normalized snapshot event for INSTANCE, CONVERSATION, KIND and VALUE.
REVISION is the controller's read barrier, independent of the wire shape."
  (make-opencode-ide-event :kind 'snapshot-loaded :instance-id (opencode-ide-mcp-session-session-id instance)
                          :conversation-id conversation :source 'snapshot
                          :data (list :kind kind :value value :revision revision)))

(defun opencode-ide-event-normalize (instance wire &optional generation)
  "Translate WIRE into frontend-neutral events for INSTANCE at GENERATION."
  (let* ((type (alist-get 'type wire)) (data (alist-get 'data wire))
         (conversation (or (alist-get 'sessionID data) (alist-get 'sessionID (alist-get 'form data))))
         (message (or (alist-get 'assistantMessageID data) (alist-get 'messageID data)))
         (kind (cond ((string-prefix-p "session.text." type) 'text)
                     ((string-prefix-p "session.reasoning." type) 'reasoning)))
         (event (make-opencode-ide-event
                 :instance-id (opencode-ide-mcp-session-session-id instance) :conversation-id conversation
                 :message-id message :tool-id (alist-get 'id data)
                 :source-id (alist-get 'id wire) :sequence (copy-tree (alist-get 'durable wire))
                 :created (alist-get 'created wire) :source 'live :generation generation
                 :data (opencode-ide-event-record data))))
    (cl-labels ((emit (name &optional payload)
                 (setf (opencode-ide-event-kind event) name)
                 (when payload (setf (opencode-ide-event-data event) payload))
                 (when (plist-get (opencode-ide-event-data event) :error)
                   (setf (opencode-ide-event-data event) (plist-put (opencode-ide-event-data event) :error
                     (opencode-ide-event-error (plist-get (opencode-ide-event-data event) :error)))))
                 (list event)))
      (cond
       ((equal type "server.connected") (emit 'connection-changed '(:state connected :hydrate t)))
       ((member type '("session.text.started" "session.reasoning.started" "session.text.delta" "session.reasoning.delta" "session.text.ended" "session.reasoning.ended"))
        (setf (opencode-ide-event-segment-id event)
              (opencode-ide-event-make-segment-id conversation message kind (or (alist-get 'ordinal data) 0)))
        (emit (cond ((string-suffix-p ".started" type) 'segment-started)
                    ((string-suffix-p ".delta" type) 'segment-delta) (t 'segment-replaced))
              (append (list :kind kind :ordinal (or (alist-get 'ordinal data) 0))
                      (opencode-ide-event-data event))))
       ((member type '("session.revert.staged" "session.revert.cleared" "session.revert.committed"))
        (emit (pcase type ("session.revert.staged" 'revert-staged)
                          ("session.revert.cleared" 'revert-cleared) (_ 'revert-committed))))
       ((equal type "session.step.started") (emit 'step-started))
       ((equal type "session.step.streamed") (emit 'step-streamed))
       ((member type '("session.step.ended" "session.step.failed"))
        (emit 'step-finished (append (list :outcome (if (string-suffix-p ".failed" type) 'failed 'succeeded)) (opencode-ide-event-data event))))
       ((string-prefix-p "session.tool." type)
        (setf (opencode-ide-event-segment-id event) (opencode-ide-event-make-segment-id conversation message 'tool (alist-get 'id data)))
        (emit (pcase type
                ("session.tool.input.started" 'tool-started) ("session.tool.input.delta" 'tool-input-delta)
                ("session.tool.input.ended" 'tool-input-replaced)
                ((or "session.tool.called" "session.tool.progress") 'tool-updated)
                ((or "session.tool.success" "session.tool.failed") 'tool-finished) (_ 'unknown))
              (append (list :status (pcase type ("session.tool.called" 'running)
                                          ("session.tool.success" 'completed) ("session.tool.failed" 'error)))
                      (opencode-ide-event-data event))))
       ((equal type "session.execution.started") (emit 'execution-started))
       ((member type '("session.execution.succeeded" "session.execution.failed" "session.execution.interrupted"))
        (let* ((outcome (intern (car (last (split-string type "\\.")))))
               (payload (append (list :outcome outcome) (opencode-ide-event-data event)))
               (ended (car (emit 'execution-ended payload))))
          (if (equal (alist-get 'reason data) "shutdown") (list ended)
            (let ((turn (copy-opencode-ide-event ended)))
              (setf (opencode-ide-event-kind turn) 'turn-finished)
              (list ended turn)))))
       ((equal type "session.status")
        (emit 'execution-status (list :state (pcase (alist-get 'type (alist-get 'status data))
                                               ("busy" 'running) ("retry" 'retrying) (_ 'idle)))))
       ((equal type "session.idle") (emit 'status-hint))
       ((equal type "session.retry.scheduled") (emit 'retry-scheduled))
       ((equal type "permission.asked")
        (setf (opencode-ide-event-interaction-id event) (alist-get 'id data))
        (emit 'permission-requested (opencode-ide-event-normalize-interaction data)))
       ((equal type "permission.replied")
        (setf (opencode-ide-event-interaction-id event) (alist-get 'requestID data)) (emit 'permission-resolved))
       ((equal type "form.created")
        (setf (opencode-ide-event-interaction-id event) (alist-get 'id (alist-get 'form data)))
        (emit 'question-requested (opencode-ide-event-normalize-interaction (alist-get 'form data))))
       ((member type '("form.replied" "form.cancelled"))
        (setf (opencode-ide-event-interaction-id event) (alist-get 'id data)) (emit 'question-resolved))
       ((string-prefix-p "session.inbox." type)
        (setf (opencode-ide-event-message-id event) (alist-get 'inboxID data))
        (emit (pcase type ("session.inbox.enqueued" 'prompt-admitted) ("session.inbox.delivered" 'prompt-delivered)
                     ("session.inbox.cancelled" 'prompt-cancelled) (_ 'inbox-updated))
              (append (opencode-ide-event-data event)
                      (when (alist-get 'item data)
                        (list :item-record (opencode-ide-event-record (alist-get 'item data))
                              :message (when (equal (alist-get 'type (alist-get 'item data)) "user")
                                (opencode-ide-event-normalize-message
                                  (append (list (cons 'id (alist-get 'inboxID data)) '(type . "user")
                                                (cons 'time (list (cons 'created (alist-get 'created wire)))))
                                          (alist-get 'payload (alist-get 'item data))) conversation)))))))
       ((member type '("session.created" "session.renamed" "session.moved" "session.model.selected" "session.agent.selected"))
        (emit 'session-updated (append (when (alist-get 'location data) (list :location (opencode-ide-event-record (alist-get 'location data)))) (list :change type) (opencode-ide-event-data event))))
       (t (emit 'unknown (list :type type :location (copy-tree (alist-get 'location wire)))))))))

(provide 'opencode-ide-event)
