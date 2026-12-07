;;; opencode-ide-session.el --- Frontend-neutral session controller -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'opencode-ide-core)
(require 'opencode-ide-client)
(require 'opencode-ide-state)
(require 'opencode-ide-backend)
(require 'opencode-ide-startup)
(defvar opencode-ide-session-recovering (make-hash-table :test 'eq))
(defun opencode-ide-session-connected-p (instance)
  "Whether INSTANCE has a healthy backend and connected event stream."
  (and (process-live-p (opencode-ide-mcp-session-v2-process instance))
       (opencode-ide-mcp-session-v2-url instance)
       (process-live-p (opencode-ide-mcp-session-stream instance))
       (eq (opencode-ide-mcp-session-connection instance) 'connected)))
(defun opencode-ide-session-recover (instance callback)
  "Restore INSTANCE's connection without submitting prompts.
CALLBACK receives INSTANCE and an optional error.  Share pending recovery."
  (let ((pending (gethash instance opencode-ide-session-recovering)))
    (cond
     (pending (setcdr pending (append (cdr pending) (list callback))))
     ((or (opencode-ide-session-connected-p instance)
          (and (process-live-p (opencode-ide-mcp-session-v2-process instance))
               (process-live-p (opencode-ide-mcp-session-stream instance))
               (memq (opencode-ide-mcp-session-connection instance) '(connecting reconnecting))))
      (funcall callback instance nil))
     (t
      (let ((generation (opencode-ide-mcp-session-generation instance))
            (binding (opencode-ide-mcp-session-binding-generation instance))
            (id (opencode-ide-mcp-session-v2-id instance))
            (entry (list 'pending callback)))
        (puthash instance entry opencode-ide-session-recovering)
        (opencode-ide-session-prepare-async instance
         (lambda (_prepared error)
           (when (eq entry (gethash instance opencode-ide-session-recovering))
             (remhash instance opencode-ide-session-recovering)
             (when (and (opencode-ide-core-live-p instance)
                        (equal generation (opencode-ide-mcp-session-generation instance))
                        (equal binding (opencode-ide-mcp-session-binding-generation instance))
                        (equal id (opencode-ide-mcp-session-v2-id instance)))
               (if error
                   (opencode-ide-protocol-state instance 'failed error)
                 (opencode-ide-protocol-connect instance))
               (dolist (listener (cdr entry))
                 (funcall listener instance error)))))))))))
(defun opencode-ide-session-init (instance)
  "Initialize shared INSTANCE state, without loading a frontend."
  (unless (opencode-ide-mcp-session-model instance)
    (let ((state (opencode-ide-state-create (opencode-ide-mcp-session-v2-id instance))))
      (setf (opencode-ide-state-connection state) (or (opencode-ide-mcp-session-connection instance) 'disconnected)
            (opencode-ide-mcp-session-model instance) state)))
  (unless (opencode-ide-mcp-session-family-cache instance)
    (setf (opencode-ide-mcp-session-family-cache instance) (make-hash-table :test 'equal)))
  (opencode-ide-mcp-session-model instance))
(defun opencode-ide-session-subscribe (instance callback)
  "Subscribe CALLBACK(INSTANCE EVENT CHANGES); return CALLBACK as subscription."
  (cl-pushnew callback (opencode-ide-mcp-session-subscribers instance) :test #'eq)
  callback)
(defun opencode-ide-session-unsubscribe (instance callback)
  "Release CALLBACK's subscription without changing backend ownership."
  (setf (opencode-ide-mcp-session-subscribers instance) (delq callback (opencode-ide-mcp-session-subscribers instance))))
(defun opencode-ide-session-model-catalog-key (instance directory)
  "Identify INSTANCE's catalog by backend generation and DIRECTORY."
  (list (opencode-ide-mcp-session-generation instance) (opencode-ide-mcp-session-v2-url instance) directory))
(defun opencode-ide-session-models (instance directory)
  "Read cached models for DIRECTORY, without performing I/O."
  (when-let* ((cache (opencode-ide-mcp-session-model-catalog instance))
              (entry (gethash (opencode-ide-session-model-catalog-key instance directory) cache)))
    (plist-get entry :models)))
(defun opencode-ide-session-refresh-models (instance id &optional force)
  "Cache the catalog for conversation ID; FORCE refreshes settled entries."
  (let* ((conversation (opencode-ide-state-conversation (opencode-ide-session-init instance) id))
         (directory (or (and conversation (plist-get (opencode-ide-conversation-state-location conversation) :directory))
                        (opencode-ide-mcp-session-project-dir instance)))
         (key (opencode-ide-session-model-catalog-key instance directory))
         (generation (opencode-ide-mcp-session-generation instance))
         (cache (or (opencode-ide-mcp-session-model-catalog instance)
                    (setf (opencode-ide-mcp-session-model-catalog instance) (make-hash-table :test 'equal))))
         (entry (gethash key cache)))
    (when (and directory (not (plist-get entry :pending)) (or force (not entry)))
      (puthash key (list :pending t :models (plist-get entry :models)) cache)
      (opencode-ide-client-list-models instance directory
       (lambda (models error)
         (when (equal generation (opencode-ide-mcp-session-generation instance))
           (puthash key (list :models (if error (plist-get entry :models) models) :error error) cache)
           (opencode-ide-session-notify instance (make-opencode-ide-event :kind 'model-catalog-updated
             :source 'local :conversation-id id) '(model-catalog-updated))))))))
(defun opencode-ide-session-notify (instance event changes)
  "Notify independent subscribers of INSTANCE's EVENT and CHANGES."
  (dolist (subscriber (copy-sequence (opencode-ide-mcp-session-subscribers instance)))
    (funcall subscriber instance event changes)))
(defun opencode-ide-session-dispatch (instance event &optional suppress-effects)
  "Reduce EVENT, notify subscribers and execute read effects for INSTANCE."
  (let* ((result (opencode-ide-state-reduce (opencode-ide-session-init instance) event))
         (changes (nth 1 result)))
    (setf (opencode-ide-mcp-session-model instance) (car result))
    (when changes (opencode-ide-session-notify instance event changes))
    (unless suppress-effects
      (dolist (effect (nth 2 result))
        (pcase effect
          (`(:hydrate ,id) (when id (opencode-ide-session-hydrate instance id)))
          (`(:info ,id) (opencode-ide-session-read-info instance id))
          (`(:message ,id ,message) (opencode-ide-session-read-message instance id message)))))
    (when (and (not suppress-effects) (eq (opencode-ide-event-kind event) 'session-updated))
      (opencode-ide-session-refresh-models instance (opencode-ide-event-conversation-id event)))
    (when (and (not suppress-effects) (equal (plist-get (opencode-ide-event-data event) :type) "model.updated"))
      (opencode-ide-session-refresh-models instance (opencode-ide-state-bound-id (car result)) t))
    result))
(defun opencode-ide-session-error (instance failure)
  "Publish bounded FAILURE diagnostics without retrying mutations."
  (opencode-ide-session-dispatch instance (make-opencode-ide-event :kind 'operation-failed :source 'local
    :data (list :error failure :message (opencode-ide-error-text failure))) t))
(defun opencode-ide-session-read-info (instance id)
  "Refresh conversation ID's canonical properties."
  (let* ((generation (opencode-ide-mcp-session-generation instance))
         (conversation (opencode-ide-state-conversation (opencode-ide-session-init instance) id))
         (barrier (if conversation (opencode-ide-conversation-state-revision conversation) 0)))
    (opencode-ide-client-get-session instance id
     (lambda (info error)
       (when (equal generation (opencode-ide-mcp-session-generation instance))
         (if error (opencode-ide-session-error instance error)
           (when (<= (or (and (opencode-ide-state-conversation (opencode-ide-mcp-session-model instance) id)
                             (gethash 'properties (opencode-ide-conversation-state-revisions
                                                   (opencode-ide-state-conversation (opencode-ide-mcp-session-model instance) id)))) 0) barrier)
             (opencode-ide-session-dispatch instance (make-opencode-ide-event :kind 'session-updated :source 'snapshot
               :conversation-id id :data info) t)
             (opencode-ide-session-refresh-models instance id))))))))
(defun opencode-ide-session-read-message (instance id message)
  "Reconcile MESSAGE without overwriting newer terminal events."
  (unless (opencode-ide-mcp-session-reconcile-pending instance)
    (setf (opencode-ide-mcp-session-reconcile-pending instance) (make-hash-table :test 'equal)))
  (let* ((pending (opencode-ide-mcp-session-reconcile-pending instance)) (key (list id message))
         (marker (list 'pending))
         (state (opencode-ide-session-init instance)) (conversation (opencode-ide-state-conversation state id))
         (barrier (if conversation (opencode-ide-conversation-state-revision conversation) 0))
         (generation (opencode-ide-mcp-session-generation instance)))
    (unless (gethash key pending)
      (puthash key marker pending)
      (opencode-ide-client-get-message instance id message
     (lambda (item error)
       (when (eq (gethash key pending) marker) (remhash key pending))
       (when (equal generation (opencode-ide-mcp-session-generation instance))
         (unless error
           (opencode-ide-session-dispatch instance (opencode-ide-event-normalize-snapshot instance id 'messages (list item) barrier) t)
           (when (plist-get (opencode-ide-message-time item) :completed)
             (let ((conversation (opencode-ide-state-conversation (opencode-ide-mcp-session-model instance) id)))
               (setf (opencode-ide-conversation-state-uncertain conversation)
                     (delete message (copy-sequence (opencode-ide-conversation-state-uncertain conversation)))))))))))))
(defun opencode-ide-session-reconcile-active (instance)
  "Poll gap-bearing messages with one bounded controller timer per INSTANCE."
  (when (and (not (timerp (opencode-ide-mcp-session-hydration-timer instance)))
             (let (pending) (maphash (lambda (_ c) (when (opencode-ide-conversation-state-uncertain c) (setq pending t)))
                                    (opencode-ide-state-conversations (opencode-ide-session-init instance))) pending))
    (let ((generation (opencode-ide-mcp-session-generation instance)))
      (setf (opencode-ide-mcp-session-hydration-timer instance)
            (run-at-time 0.5 nil
             (lambda ()
               (setf (opencode-ide-mcp-session-hydration-timer instance) nil)
               (when (equal generation (opencode-ide-mcp-session-generation instance))
                 (maphash (lambda (id c) (dolist (message (opencode-ide-conversation-state-uncertain c))
                                          (opencode-ide-session-read-message instance id message)))
                          (opencode-ide-state-conversations (opencode-ide-session-init instance)))
                 (opencode-ide-session-reconcile-active instance))))))))
(defun opencode-ide-session-hydrate (instance &optional id cursor)
  "Hydrate INSTANCE's conversation ID, or load an older opaque CURSOR."
  (let* ((id (or id (opencode-ide-mcp-session-v2-id instance)))
         (state (opencode-ide-session-init instance))
         (conversation (or (opencode-ide-state-conversation state id) (opencode-ide-state-new-conversation id)))
         (barrier (opencode-ide-conversation-state-revision conversation))
         (epoch (1+ (or (opencode-ide-conversation-state-hydration-generation conversation) 0)))
         (generation (opencode-ide-mcp-session-generation instance))
         (binding (opencode-ide-mcp-session-binding-generation instance))
         (remaining (if cursor 1 6)) failed)
    (puthash id conversation (opencode-ide-state-conversations state))
    (setf (opencode-ide-conversation-state-hydration-generation conversation) epoch
          (opencode-ide-state-syncing state) t)
    (cl-labels ((current ()
                 (and (equal generation (opencode-ide-mcp-session-generation instance))
                      (equal binding (opencode-ide-mcp-session-binding-generation instance))
                      (= epoch (opencode-ide-conversation-state-hydration-generation
                                (opencode-ide-state-conversation (opencode-ide-session-init instance) id)))))
                (done (kind value error)
                 (when (current)
                   (if error (progn (setq failed t) (opencode-ide-session-error instance error))
                     (if (eq kind 'info)
                         (when (<= (gethash 'properties (opencode-ide-conversation-state-revisions
                                   (opencode-ide-state-conversation (opencode-ide-mcp-session-model instance) id)) 0) barrier)
                           (opencode-ide-session-dispatch instance (make-opencode-ide-event :kind 'session-updated :source 'snapshot :conversation-id id :data value) t)
                           (opencode-ide-session-refresh-models instance id t))
                       (opencode-ide-session-dispatch instance (opencode-ide-event-normalize-snapshot instance id kind value barrier) t)))
                   (cl-decf remaining)
                   (when (zerop remaining)
                     (setf (opencode-ide-state-syncing (opencode-ide-mcp-session-model instance)) (if failed 'degraded nil))
                     (opencode-ide-session-reconcile-active instance)))))
      (opencode-ide-client-list-messages instance id
       (lambda (page error)
         (when (current)
           (unless error
             (setf (opencode-ide-conversation-state-cursor
                    (opencode-ide-state-conversation (opencode-ide-mcp-session-model instance) id)) (plist-get page :next)))
           (done 'messages (plist-get page :items) error))) :cursor cursor)
      (unless cursor
        (opencode-ide-client-get-session instance id (lambda (v e) (done 'info v e)))
        (opencode-ide-client-get-status instance (lambda (v e) (done 'status (if (member id v) 'running 'idle) e)))
        (opencode-ide-client-list-permissions instance id (lambda (v e) (done 'permissions v e)))
        (opencode-ide-client-list-questions instance id (lambda (v e) (done 'questions v e)))
        (opencode-ide-client-list-inbox instance id (lambda (v e) (done 'inbox v e)))))))
(defun opencode-ide-session-family (instance id callback &optional seen)
  "Resolve ID's ancestry to INSTANCE's root; invoke CALLBACK once."
  (let ((root (opencode-ide-state-root-id (opencode-ide-session-init instance))))
    (cond ((equal id root) (funcall callback t))
          ((or (null id) (member id seen)) (funcall callback nil))
          (t (opencode-ide-client-get-session instance id
               (lambda (info error)
                 (if error (funcall callback nil)
                   (opencode-ide-session-family instance (plist-get info :parent-id) callback (cons id seen)))))))))
(defun opencode-ide-session-event (instance wire)
  "Normalize and route WIRE on INSTANCE's public event stream."
  (dolist (event (opencode-ide-event-normalize instance wire (opencode-ide-mcp-session-stream-generation instance)))
    (let* ((state (opencode-ide-session-init instance)) (id (opencode-ide-event-conversation-id event))
           (cache (opencode-ide-mcp-session-family-cache instance)) (known (gethash id cache)))
      (cond
       ((eq (opencode-ide-event-kind event) 'connection-changed)
        (maphash (lambda (_ c)
                   (dolist (mid (opencode-ide-conversation-state-order c))
                     (let ((m (gethash mid (opencode-ide-conversation-state-messages c))))
                       (when (and (eq (opencode-ide-message-kind m) 'assistant) (not (plist-get (opencode-ide-message-time m) :completed)))
                         (cl-pushnew mid (opencode-ide-conversation-state-uncertain c) :test #'equal)))))
                 (opencode-ide-state-conversations state))
        (opencode-ide-session-dispatch instance event))
       ((or (equal id (opencode-ide-state-root-id state)) (equal id (opencode-ide-state-bound-id state)) (eq known 'member)
            (and (equal id "global") (equal (directory-file-name (or (alist-get 'directory (alist-get 'location wire)) ""))
                                           (directory-file-name (opencode-ide-mcp-session-project-dir instance)))))
        (opencode-ide-session-dispatch instance event))
       ((and id (not (eq known 'excluded)))
        (if (>= (length (opencode-ide-mcp-session-family-queue instance)) 1024)
            (progn (setf (opencode-ide-mcp-session-family-queue instance) nil)
                   (opencode-ide-session-hydrate instance))
          (push (cons id event) (opencode-ide-mcp-session-family-queue instance)))
        (unless known
          (puthash id 'pending cache)
          (let ((binding (opencode-ide-mcp-session-binding-generation instance)) (backend (opencode-ide-mcp-session-generation instance)))
            (opencode-ide-session-family instance id
             (lambda (belongs)
               (when (and (equal binding (opencode-ide-mcp-session-binding-generation instance)) (equal backend (opencode-ide-mcp-session-generation instance)))
                 (puthash id (if belongs 'member 'excluded) cache)
                 (let ((waiting (cl-remove-if-not (lambda (pair) (equal (car pair) id)) (reverse (opencode-ide-mcp-session-family-queue instance)))))
                   (setf (opencode-ide-mcp-session-family-queue instance)
                         (cl-remove-if (lambda (pair) (equal (car pair) id)) (opencode-ide-mcp-session-family-queue instance)))
                   (when belongs
                     (dolist (pair waiting) (opencode-ide-session-dispatch instance (cdr pair) t))
                     (opencode-ide-session-hydrate instance id)))))))))))))
(defun opencode-ide-session-owner-by-id (id &optional exclude)
  "Find the registered owner of native ID, ignoring view visibility and EXCLUDE."
  (let (owner)
    (maphash (lambda (_ instance)
               (when (and (not (eq instance exclude)) (opencode-ide-core-live-p instance)
                          (or (equal id (opencode-ide-mcp-session-v2-id instance))
                              (and (opencode-ide-mcp-session-model instance)
                                   (opencode-ide-state-conversation (opencode-ide-mcp-session-model instance) id))))
                 (setq owner instance))) opencode-ide-mcp--sessions)
    owner))
(defun opencode-ide-session-owner (instance)
  "Find another registry owner of INSTANCE's currently bound conversation."
  (opencode-ide-session-owner-by-id (opencode-ide-mcp-session-v2-id instance) instance))
(defun opencode-ide-session-bind-async (instance id callback &optional guard)
  "Validate ID and bind asynchronously; CALLBACK receives the registry owner.
GUARD protects interactive ownership.  A newer binding invalidates older reads."
  (if-let* ((owner (opencode-ide-session-owner-by-id id instance)))
      (opencode-ide-session-bind-async owner id callback guard)
    (let* ((generation (opencode-ide-mcp-session-generation instance))
           (binding (1+ (or (opencode-ide-mcp-session-binding-generation instance) 0))))
      (setf (opencode-ide-mcp-session-binding-generation instance) binding)
      (cl-labels ((current () (and (equal generation (opencode-ide-mcp-session-generation instance))
                                  (equal binding (opencode-ide-mcp-session-binding-generation instance))
                                  (or (not guard) (funcall guard))))
                  (commit (info root)
                   (when (current)
                     (if-let* ((owner (opencode-ide-session-owner-by-id id instance)))
                         (funcall callback owner nil)
                       (setf (opencode-ide-mcp-session-v2-id instance) id (opencode-ide-mcp-session-family-queue instance) nil)
                       (clrhash (opencode-ide-mcp-session-family-cache instance))
                       (opencode-ide-session-dispatch instance (make-opencode-ide-event :kind 'session-bound :source 'local :conversation-id id :data (list :root-id root)) t)
                       (opencode-ide-session-dispatch instance (make-opencode-ide-event :kind 'session-updated :source 'snapshot :conversation-id id :data info) t)
                       (funcall callback instance nil)
                       (opencode-ide-session-hydrate instance id)))))
        (opencode-ide-client-get-session instance id
         (lambda (info error)
           (when (current)
             (if error (funcall callback nil error)
               (let ((root (opencode-ide-state-root-id (opencode-ide-session-init instance)))
                     (parent (plist-get info :parent-id)))
                 (if (and root parent (not (equal root id)))
                     (opencode-ide-session-family instance parent
                      (lambda (belongs) (commit info (if belongs root id))))
                   (commit info id)))))))))))
(defun opencode-ide-session-continue (instance callback)
  "Bind INSTANCE to its project's most recently updated root conversation.
Reuse its existing owner.  Empty history is an error, never a new conversation.
Ignore results after a stop, restart, or newer conversation binding."
  (let ((generation (opencode-ide-mcp-session-generation instance))
        (binding (opencode-ide-mcp-session-binding-generation instance)))
    (opencode-ide-client-list-sessions instance
     (lambda (page error)
       (when (and (opencode-ide-core-live-p instance)
                  (equal generation (opencode-ide-mcp-session-generation instance))
                  (equal binding (opencode-ide-mcp-session-binding-generation instance)))
         (if error (funcall callback nil error)
           (if-let* ((id (plist-get (car (plist-get page :items)) :id)))
               (if-let* ((owner (opencode-ide-session-owner-by-id id instance)))
                   (opencode-ide-session-recover owner
                    (lambda (recovered failure)
                      (when (and (opencode-ide-core-live-p instance)
                                 (equal generation (opencode-ide-mcp-session-generation instance))
                                 (equal binding (opencode-ide-mcp-session-binding-generation instance)))
                        (cond (failure (funcall callback recovered failure))
                              ((equal id (opencode-ide-mcp-session-v2-id recovered))
                               (funcall callback recovered nil))
                              (t (opencode-ide-session-bind-async recovered id callback))))))
                 (opencode-ide-session-bind-async instance id callback))
             (funcall callback nil
                      (make-opencode-ide-error :category 'not-found
                       :message "No saved OpenCode conversations in this project; use Start new"))))))
     :directory (directory-file-name (opencode-ide-mcp-session-project-dir instance))
     :parent-id "null" :order "desc" :limit 1)))
(defun opencode-ide-session-resume (instance id callback)
  "Resume explicit ID via binding and history hydration; never replay prompts."
  (opencode-ide-session-bind-async instance id callback))
(defun opencode-ide-session-project-directory (instance)
  "Read native location for INSTANCE, falling back to its backend startup cwd."
  (let* ((state (opencode-ide-mcp-session-model instance))
         (conversation (and state (opencode-ide-state-conversation state (opencode-ide-state-bound-id state)))))
    (or (and conversation (plist-get (opencode-ide-conversation-state-location conversation) :directory))
        (opencode-ide-mcp-session-project-dir instance))))
(cl-defun opencode-ide-session-resolve (&key target source (intent 'auto) chooser force visible)
  "Return (INSTANCE ERROR) using explicit TARGET and initiating SOURCE.
SOURCE is a plist containing :instance and :project.  CHOOSER and VISIBLE are
frontend callbacks; no minibuffer or window operation occurs in this layer."
  (let* ((explicit (if (opencode-ide-mcp-session-p target) target
                     (or (gethash target opencode-ide-mcp--sessions) (and target (opencode-ide-session-owner-by-id target)))))
         (backpointer (plist-get source :instance)) (project (plist-get source :project)) candidates chosen)
    (maphash (lambda (_ s)
               (when (and (opencode-ide-core-live-p s) (not (eq (opencode-ide-mcp-session-frontend s) 'query)) project
                          (equal (directory-file-name (file-truename (expand-file-name project)))
                                 (directory-file-name (file-truename (expand-file-name (opencode-ide-session-project-directory s))))))
                 (push s candidates))) opencode-ide-mcp--sessions)
    (setq chosen
          (cond (explicit explicit) ((and (not force) backpointer) backpointer)
                ((and force chooser candidates) (funcall chooser candidates))
                ((not (cdr candidates)) (car candidates))
                (t (let ((shown (and visible (cl-remove-if-not visible candidates))))
                     (cond ((and shown (not (cdr shown))) (car shown))
                           ((and (eq intent 'prompt) chooser) (funcall chooser candidates))
                           ((eq intent 'auto) (car (sort candidates (lambda (a b) (> (or (opencode-ide-mcp-session-last-used a) 0)
                                                                                              (or (opencode-ide-mcp-session-last-used b) 0)))))))))))
    (list chosen (unless chosen (make-opencode-ide-error :category 'routing :code 'no-session :message "No OpenCode session for this project")))))
(defun opencode-ide-session-reconcile-submission (instance callback)
  "Resolve INSTANCE's frozen pending admission without resubmitting it."
  (let* ((submission (opencode-ide-mcp-session-submitting instance))
         (id (plist-get submission :id)) (conversation (or (plist-get submission :conversation-id) (opencode-ide-mcp-session-v2-id instance))))
    (opencode-ide-client-get-message instance conversation id
     (lambda (message error)
       (if (not error) (progn (setf (opencode-ide-mcp-session-submitting instance) nil)
                              (funcall callback (list :id id :message message) nil))
         (if (not (eq (opencode-ide-error-status error) 404)) (funcall callback nil error)
           (opencode-ide-client-list-inbox instance conversation
            (lambda (items failure)
              (let ((item (cl-find id items :key (lambda (x) (plist-get x :id)) :test #'equal)))
                (unless failure (setf (opencode-ide-mcp-session-submitting instance) nil))
                (funcall callback item failure))))))))))
(defun opencode-ide-session-submit (instance payload callback)
  "Submit immutable PAYLOAD, reconciling ambiguous admission before CALLBACK."
  (when (opencode-ide-mcp-session-submitting instance) (user-error "A prompt is awaiting admission or reconciliation"))
  (let* ((conversation (opencode-ide-mcp-session-v2-id instance))
         (frozen (copy-tree payload)) (id (alist-get 'id frozen))
         (generation (opencode-ide-mcp-session-generation instance)))
    (setf (opencode-ide-mcp-session-submitting instance)
          (list :id id :body frozen :conversation-id conversation :text (alist-get 'text frozen)))
    (opencode-ide-client-submit-prompt instance conversation frozen
     (lambda (item error)
       (cond ((not (equal generation (opencode-ide-mcp-session-generation instance))) (funcall callback nil error))
             ((not error) (setf (opencode-ide-mcp-session-submitting instance) nil)
              (opencode-ide-session-record-admission instance conversation item)
              (funcall callback item nil))
             ((opencode-ide-error-may-have-committed error)
              (opencode-ide-session-dispatch instance (make-opencode-ide-event :kind 'admission-uncertain :source 'local :conversation-id conversation :message-id id) t)
              (opencode-ide-session-reconcile-submission instance
               (lambda (admitted failure)
                 (when admitted (opencode-ide-session-record-admission instance conversation admitted))
                 (funcall callback admitted (or failure (unless admitted error))))))
             (t (setf (opencode-ide-mcp-session-submitting instance) nil) (funcall callback nil error)))))))
(defun opencode-ide-session-record-admission (instance conversation item)
  "Import confirmed ITEM before frontend callbacks; tolerate earlier delivery."
  (when (plist-get item :delivery)
    (opencode-ide-session-dispatch instance
      (make-opencode-ide-event :kind 'prompt-admitted :source 'local :conversation-id conversation
        :message-id (plist-get item :id) :data (list :item-record item :message (plist-get item :message))) t)))
(defun opencode-ide-session-stop-controller (instance &optional _kind)
  "Release INSTANCE's hydration/family resources, retaining read state."
  (remhash instance opencode-ide-session-recovering)
  (when (opencode-ide-mcp-session-reconcile-pending instance) (clrhash (opencode-ide-mcp-session-reconcile-pending instance)))
  (when (timerp (opencode-ide-mcp-session-hydration-timer instance)) (cancel-timer (opencode-ide-mcp-session-hydration-timer instance)))
  (dolist (timer (opencode-ide-mcp-session-controller-timers instance)) (when (timerp timer) (cancel-timer timer)))
  (setf (opencode-ide-mcp-session-hydration-timer instance) nil
        (opencode-ide-mcp-session-controller-timers instance) nil (opencode-ide-mcp-session-family-queue instance) nil))
(defun opencode-ide-session-lifecycle (instance kind)
  "Handle frontend-neutral transport lifecycle for INSTANCE and KIND."
  (when (memq kind '(transport-stopped server-exited))
    (opencode-ide-session-stop-controller instance)
    (opencode-ide-session-dispatch instance (make-opencode-ide-event :kind 'connection-changed :source 'local
      :data (list :state (if (eq kind 'server-exited) 'failed 'stopped))) t)))
(add-hook 'opencode-ide-session-lifecycle-hook #'opencode-ide-session-lifecycle)
(defun opencode-ide-session-connection (instance state reason)
  "Apply transport STATE and REASON to INSTANCE's neutral model."
  (opencode-ide-session-dispatch instance (make-opencode-ide-event :kind 'connection-changed :source 'local
    :data (list :state state :reason reason)) t))
(setq opencode-ide-protocol-event-function #'opencode-ide-session-event
      opencode-ide-protocol-state-function #'opencode-ide-session-connection)
(provide 'opencode-ide-session)
