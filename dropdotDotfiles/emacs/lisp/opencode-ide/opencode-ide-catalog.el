;;; opencode-ide-catalog.el --- Location-scoped catalogs and selections -*- lexical-binding: t; -*-
;;; Code:
(require 'opencode-ide-session)
(defvar opencode-ide-catalog--cache (make-hash-table :test 'equal))
(defvar opencode-ide-catalog--selections (make-hash-table :test 'eq))
(defvar opencode-ide-catalog--selection-timers (make-hash-table :test 'eq))
(defvar opencode-ide-catalog--reading nil)
(declare-function opencode-ide-transcript-notice "opencode-ide-transcript")
(defun opencode-ide-catalog-key (instance kind)
  "Return a backend/location identity for INSTANCE's KIND catalog."
  (list (opencode-ide-mcp-session-session-id instance)
        (opencode-ide-mcp-session-generation instance)
        (opencode-ide-mcp-session-v2-url instance)
        (opencode-ide-session-project-directory instance) kind))
(defun opencode-ide-catalog-items (instance kind)
  "Read cached KIND entries without performing I/O."
  (plist-get (gethash (opencode-ide-catalog-key instance kind) opencode-ide-catalog--cache) :items))
(defun opencode-ide-catalog-load (instance kind callback &optional force)
  "Load KIND for INSTANCE, coalescing reads and notifying CALLBACK."
  (let* ((key (opencode-ide-catalog-key instance kind))
         (entry (gethash key opencode-ide-catalog--cache)))
    (cond
     ((plist-get entry :pending)
      (puthash key (plist-put entry :callbacks (append (plist-get entry :callbacks) (list callback))) opencode-ide-catalog--cache))
     ((and entry (not force)) (funcall callback (plist-get entry :items) (plist-get entry :error)))
     (t
      (puthash key (list :pending t :callbacks (list callback)) opencode-ide-catalog--cache)
      (opencode-ide-client-catalog instance kind (opencode-ide-session-project-directory instance)
       (lambda (items error)
         (let ((callbacks (plist-get (gethash key opencode-ide-catalog--cache) :callbacks)))
           (puthash key (list :items items :error error) opencode-ide-catalog--cache)
           (when (equal key (opencode-ide-catalog-key instance kind))
             (dolist (consumer callbacks) (funcall consumer items error))))))))))
(defun opencode-ide-catalog-warm (instance)
  "Prepare completion catalogs outside redisplay and completion."
  (dolist (kind '("model" "agent" "command" "skill"))
    (opencode-ide-catalog-load instance kind (lambda (_items _error) nil))))
(defun opencode-ide-catalog-model-choices (items)
  "Create collision-free model labels from ITEMS."
  (mapcar (lambda (item)
            (cons (format "%s / %s [%s]" (plist-get item :provider-id)
                          (or (plist-get item :name) (plist-get item :id)) (plist-get item :id)) item)) items))
(defun opencode-ide-catalog-variant (item)
  "Choose one advertised variant of ITEM, or the default variant."
  (let* ((variants (plist-get item :variants))
         (names (delq nil (mapcar (lambda (entry) (alist-get 'id entry)) variants)))
         (choice (completing-read "Variant: " (cons "default variant" names) nil t nil nil "default variant")))
    (unless (member choice '("" "default variant")) choice)))
(defun opencode-ide-catalog-report (instance failure)
  "Report FAILURE once, keeping local UI errors out of conversation notices."
  (cond
   ((null failure) nil)
   ((and (consp failure) (memq (car failure) '(quit minibuffer-quit))) nil)
   ((and (consp failure) (eq (car failure) 'user-error))
    (message "%s" (error-message-string failure)))
   (t (opencode-ide-transcript-notice instance failure))))

(defun opencode-ide-catalog-select (kind &optional variant-only done)
  "Select KIND asynchronously, deferring dialogs until the minibuffer is free."
  (let* ((instance opencode-ide--session)
         (conversation (and instance (opencode-ide-mcp-session-v2-id instance)))
         (binding (and instance (opencode-ide-mcp-session-binding-generation instance)))
         (generation (and instance (opencode-ide-mcp-session-generation instance)))
         (buffer (and instance (opencode-ide-mcp-session-native-buffer instance)))
         (ticket (list kind)) completed)
    (unless conversation (user-error "No bound OpenCode conversation"))
    (when-let* ((timer (gethash instance opencode-ide-catalog--selection-timers)))
      (cancel-timer timer) (remhash instance opencode-ide-catalog--selection-timers))
    (puthash instance ticket opencode-ide-catalog--selections)
    (cl-labels
        ((current ()
           (and (not completed)
                (not (opencode-ide-mcp-session-cleanup-done instance))
                (or (not buffer) (buffer-live-p buffer))
                (eq ticket (gethash instance opencode-ide-catalog--selections))
                (equal generation (opencode-ide-mcp-session-generation instance))
                (equal binding (opencode-ide-mcp-session-binding-generation instance))
                (equal conversation (opencode-ide-mcp-session-v2-id instance))))
         (finish (failure)
           (when (current)
             (setq completed t)
             (remhash instance opencode-ide-catalog--selections)
             (opencode-ide-catalog-report instance failure)
             (when done (funcall done failure))))
         (choose (items failure)
           (when (current)
             (cond
              (failure (finish failure))
              ((or opencode-ide-catalog--reading (active-minibuffer-window))
               (puthash instance
                        (run-at-time 0.1 nil
                                     (lambda ()
                                       (when (eq ticket (gethash instance opencode-ide-catalog--selections))
                                         (remhash instance opencode-ide-catalog--selection-timers)
                                         (choose items nil))))
                        opencode-ide-catalog--selection-timers))
              (t
               (condition-case error
                   (let* ((opencode-ide-catalog--reading t)
                          (choices
                           (if (equal kind "model") (opencode-ide-catalog-model-choices items)
                             (mapcar (lambda (item) (cons (or (plist-get item :name) (plist-get item :id)) item))
                                     (cl-remove-if (lambda (item) (or (eq (plist-get item :hidden) t)
                                                                     (equal (plist-get item :mode) "subagent"))) items))))
                          (state (opencode-ide-state-conversation (opencode-ide-session-init instance) conversation))
                          (model (and state (opencode-ide-conversation-state-model state)))
                          (selected
                           (if variant-only
                               (cl-find-if (lambda (item)
                                             (and (equal (plist-get item :id) (alist-get 'id model))
                                                  (equal (plist-get item :provider-id) (alist-get 'providerID model)))) items)
                             (unless choices (user-error "No %ss are available; refresh the catalog and try again" kind))
                             (let ((default (if (equal kind "model")
                                                (car (cl-find-if (lambda (entry)
                                                                  (and (equal (plist-get (cdr entry) :id) (alist-get 'id model))
                                                                       (equal (plist-get (cdr entry) :provider-id) (alist-get 'providerID model)))) choices))
                                              (car (rassoc (and state (opencode-ide-conversation-state-agent state)) choices)))))
                               (cdr (assoc (completing-read (concat "Select " kind ": ") choices nil t nil nil
                                                            (or default (caar choices))) choices)))))
                          value)
                     ;; Validate the choice before attempting a second dialog.
                     (unless selected
                       (user-error "The selected model or agent is unavailable; refresh the catalog or use /model"))
                     (when (current)
                       (setq value (if (equal kind "model")
                                       (append (list (cons 'id (plist-get selected :id))
                                                     (cons 'providerID (plist-get selected :provider-id)))
                                               (when-let* ((variant (opencode-ide-catalog-variant selected)))
                                                 (list (cons 'variant variant))))
                                     (plist-get selected :id)))
                       (when (current)
                         (funcall (if (equal kind "model") #'opencode-ide-client-select-model #'opencode-ide-client-select-agent)
                                  instance conversation value
                                  (lambda (_response error)
                                    (when (current)
                                      (unless error
                                        ;; The POST confirms this exact selection.
                                        ;; Publish it before the follow-up GET/SSE
                                        ;; so chrome and /variant need not wait.
                                        ;; A local property revision also prevents
                                        ;; older in-flight snapshots undoing it.
                                        (when (equal kind "model")
                                          (opencode-ide-session-dispatch instance
                                            (make-opencode-ide-event :kind 'session-updated :source 'local
                                              :conversation-id conversation :data (list :model (copy-tree value))) t))
                                        (opencode-ide-session-read-info instance conversation))
                                      (finish error)))))))
                 ((error quit minibuffer-quit) (finish error))))))))
      (opencode-ide-catalog-load instance kind #'choose)) t))
(defun opencode-ide-select-variant ()
  "Select a variant for the conversation's current provider/model."
  (interactive) (opencode-ide-catalog-select "model" t))
(defun opencode-ide-catalog-lifecycle (instance kind)
  "Release INSTANCE's cached catalogs and pending selector ownership on stop."
  (when (memq kind '(transport-stopped server-exited))
    (let (keys)
      (maphash (lambda (key _entry) (when (equal (car key) (opencode-ide-mcp-session-session-id instance)) (push key keys))) opencode-ide-catalog--cache)
      (dolist (key keys) (remhash key opencode-ide-catalog--cache)))
    (when-let* ((timer (gethash instance opencode-ide-catalog--selection-timers)))
      (cancel-timer timer) (remhash instance opencode-ide-catalog--selection-timers))
    (remhash instance opencode-ide-catalog--selections)))
(add-hook 'opencode-ide-session-lifecycle-hook #'opencode-ide-catalog-lifecycle)
(provide 'opencode-ide-catalog)
