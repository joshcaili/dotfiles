;;; opencode-ide-review-recovery.el --- Durable unfinished proposals -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'json)
(require 'cl-lib)
(require 'opencode-ide-client)
(require 'opencode-ide-layout)
(defvar opencode-ide-v2--reviews)
(defvar opencode-ide-v2--pending-reviews)
(defvar opencode-ide-v2--active-review)
(defvar ediff-current-difference)
(defvar ediff-number-of-differences)
(defvar opencode-ide-review-display-mode)
(declare-function opencode-ide-session-family "opencode-ide-session")
(declare-function opencode-ide-transcript-schedule "opencode-ide-transcript")
(declare-function opencode-ide-review-display-mode "opencode-ide-review-display")
(declare-function opencode-ide-v2--review-status "opencode-ide-v2" (session data))
(declare-function ediff-jump-to-difference "ediff-util")
(declare-function opencode-ide-browser-query-backend "opencode-ide-browser" (directory))
(declare-function opencode-ide-browser-show-owner "opencode-ide-browser" (owner))
(declare-function opencode-ide-session-owner-by-id "opencode-ide-session" (id &optional exclude))
(declare-function opencode-ide-session-recover "opencode-ide-session" (instance callback))
(declare-function opencode-ide-session-prepare-async "opencode-ide-startup" (session callback))
(declare-function opencode-ide-session-resume "opencode-ide-session" (instance id callback))
(declare-function opencode-ide-open-native "opencode-ide-native" (&optional session no-display))
(declare-function opencode-ide--cleanup-session "opencode-ide" (session &optional buffer-dying))
(declare-function opencode-ide-v2-show-review "opencode-ide-v2" (key))
(declare-function opencode-ide-context-file-buffer-p "opencode-ide-context" (buffer))

(defgroup opencode-ide-review-recovery nil
  "Recovery of unfinished OpenCode proposals." :group 'opencode-ide)
(defcustom opencode-ide-review-recovery-enabled t
  "Save unfinished proposals on normal exit and restore them on chat resume."
  :type 'boolean :group 'opencode-ide-review-recovery)
(defcustom opencode-ide-review-recovery-on-file-open t
  "Reopen pending proposals when their files are visited in an editor window.
Restore the original conversation and editable review without submitting a
prompt or accepting changes.  Background file reads do not open reviews."
  :type 'boolean :group 'opencode-ide-review-recovery)
(defcustom opencode-ide-review-recovery-directory
  (expand-file-name "opencode-ide/reviews/" user-emacs-directory)
  "Directory containing private, data-only review journals."
  :type 'directory :group 'opencode-ide-review-recovery)
(defvar opencode-ide-review-recovery--operations (make-hash-table :test 'equal))
(defvar opencode-ide-review-recovery--loaded nil)
(defvar opencode-ide-review-recovery--scans (make-hash-table :test 'eq))
(defvar opencode-ide-review-recovery--shutting-down nil)
(defvar opencode-ide-review-recovery--file-timer nil)
(defvar opencode-ide-review-recovery--last-buffer nil)
(defvar opencode-ide-review-recovery--opening (make-hash-table :test 'equal))

(defun opencode-ide-review-recovery--file (record)
  "Return the journal filename for RECORD without trusting its ID as a path."
  (expand-file-name (concat (secure-hash 'sha256
                                         (format "%s\0%s\0%s" (alist-get 'directory record)
                                                 (alist-get 'sessionID record) (alist-get 'id record))) ".json")
                    opencode-ide-review-recovery-directory))

(defun opencode-ide-review-recovery--valid-p (record)
  "Whether RECORD is a supported complete operation."
  (and (equal (alist-get 'version record) 1)
       (cl-every (lambda (key) (stringp (alist-get key record)))
                 '(id directory sessionID status))
       (file-name-absolute-p (alist-get 'directory record))
       (member (alist-get 'tool record) '("write" "edit" "patch"))
       (listp (alist-get 'input record))
       (consp (alist-get 'changes record))
       (consp (alist-get 'snapshots record))
       (<= (length (alist-get 'accepted record)) (length (alist-get 'changes record)))
       (cl-every #'stringp (alist-get 'accepted record))
       (cl-every (lambda (item)
                   (and (stringp (alist-get 'path item))
                        (file-name-absolute-p (alist-get 'path item))
                        (stringp (alist-get 'before item)) (stringp (alist-get 'after item))))
                 (alist-get 'changes record))))

(defun opencode-ide-review-recovery--write (record)
  "Atomically save RECORD, signaling failures before teardown can proceed."
  (when opencode-ide-review-recovery-enabled
    (make-directory opencode-ide-review-recovery-directory t)
    (set-file-modes opencode-ide-review-recovery-directory #o700)
    (let ((temporary (make-temp-file (expand-file-name ".review-" opencode-ide-review-recovery-directory)))
          (value (copy-tree record))
          (coding-system-for-write 'utf-8-unix))
      (unwind-protect
          (progn
            (dolist (key '(changes snapshots accepted))
              (setf (alist-get key value) (vconcat (alist-get key record))))
            (set-file-modes temporary #o600)
            (with-temp-file temporary (insert (json-encode value)))
            (rename-file temporary (opencode-ide-review-recovery--file record) t))
        (when (file-exists-p temporary) (delete-file temporary))))))

(defun opencode-ide-review-recovery--mutable (record)
  "Ensure updates to RECORD mutate its shared cells rather than a local head."
  (dolist (key '(drafts reason accepted reportDone))
    (unless (assq key record) (nconc record (list (list key)))))
  record)

(defun opencode-ide-review-recovery--load ()
  "Load journals once per configured directory without evaluating their contents."
  (when (and opencode-ide-review-recovery-enabled
             (not (equal opencode-ide-review-recovery--loaded opencode-ide-review-recovery-directory)))
    (setq opencode-ide-review-recovery--loaded opencode-ide-review-recovery-directory)
    (when (file-directory-p opencode-ide-review-recovery-directory)
      (dolist (file (directory-files opencode-ide-review-recovery-directory t "\\.json\\'"))
        (condition-case failure
            (let ((record (with-temp-buffer
                            (insert-file-contents file)
                            (json-parse-buffer :object-type 'alist :array-type 'list
                                               :null-object nil :false-object :json-false))))
              (unless (and (opencode-ide-review-recovery--valid-p record)
                           (equal file (opencode-ide-review-recovery--file record)))
                (error "Unsupported or invalid review journal"))
              (unless (gethash (alist-get 'id record) opencode-ide-review-recovery--operations)
                (puthash (alist-get 'id record) (list :record (opencode-ide-review-recovery--mutable record)
                                                      :recovered t :session nil :ticket nil)
                         opencode-ide-review-recovery--operations)))
          (error (message "OpenCode: cannot recover %s: %s" file (error-message-string failure))))))))

(defun opencode-ide-review-recovery-register (session record)
  "Register complete RECORD owned by SESSION before its first review."
  (unless (opencode-ide-review-recovery--valid-p record) (error "Invalid recovery operation"))
  (unless (equal (directory-file-name (expand-file-name (alist-get 'directory record)))
                 (directory-file-name (expand-file-name (opencode-ide-mcp-session-project-dir session))))
    (error "Recovery project does not match editor instance"))
  (opencode-ide-review-recovery--mutable record)
  (let* ((id (alist-get 'id record)) (entry (gethash id opencode-ide-review-recovery--operations)))
    (when (and entry (not (eq session (plist-get entry :session))))
      (error "Recovery operation belongs to another editor instance"))
    ;; The bridge must not open Ediff until its proposal is durable.  A failed
    ;; write rejects registration and leaves any earlier entry untouched.
    (opencode-ide-review-recovery--write record)
    (puthash id (list :session session :record record :recovered (plist-get entry :recovered)
                      :ticket (plist-get entry :ticket)) opencode-ide-review-recovery--operations))
  '((ok . t)))

(defun opencode-ide-review-recovery--registered-p (session item)
  "Whether ITEM has a registered operation owned by SESSION."
  (when-let* ((id (alist-get 'operationID item))
              (entry (gethash id opencode-ide-review-recovery--operations)))
    (eq session (plist-get entry :session))))

(defun opencode-ide-review-recovery--unregistered-review ()
  "Return the key of a pending review without a recoverable operation."
  (when (and opencode-ide-review-recovery-enabled
             (boundp 'opencode-ide-v2--reviews))
    (let (missing)
      (maphash
       (lambda (key review)
         (when (and (equal (alist-get 'status (plist-get review :result)) "pending")
                    (not (opencode-ide-review-recovery--registered-p
                          (plist-get review :session) (plist-get review :item))))
           (setq missing key)))
       opencode-ide-v2--reviews)
      missing)))

(defun opencode-ide-review-recovery-get (session id)
  "Read ID only after it has been claimed by SESSION during recovery."
  (let ((entry (gethash id opencode-ide-review-recovery--operations)))
    (unless (and entry (eq session (plist-get entry :session))) (error "Unknown recovery operation"))
    (plist-get entry :record)))

(defun opencode-ide-review-recovery-owns-conversation-p (session conversation)
  "Whether SESSION claimed a recovered proposal in CONVERSATION."
  (let (owned)
    (maphash
     (lambda (_id entry)
       (when (and (plist-get entry :recovered)
                  (eq session (plist-get entry :session))
                  (equal conversation (alist-get 'sessionID (plist-get entry :record))))
         (setq owned t)))
     opencode-ide-review-recovery--operations)
    owned))

(defun opencode-ide-review-recovery--restore-files (session record)
  "Rebuild Changes metadata and private previews from recovered RECORD."
  (when (fboundp 'opencode-ide-v2--review-status)
    (let ((accepted (alist-get 'accepted record))
          (drafts (alist-get 'drafts record))
          (tool-id (or (alist-get 'toolID record) (alist-get 'id record)))
          (index 0) files previews)
      (dolist (change (alist-get 'changes record))
        (let* ((path (alist-get 'path change))
               (destination (alist-get 'destination change))
               (draft (alist-get (intern (number-to-string index)) drafts))
               (after (or (nth index accepted) (alist-get 'text draft)
                          (alist-get 'after change)))
               (kind (alist-get 'kind change)))
          (push `((path . ,path) (destination . ,destination) (kind . ,kind)) files)
          (push `((path . ,path) (destination . ,destination)
                  (before . ,(alist-get 'before change)) (after . ,after)
                  (operationID . ,(alist-get 'id record)) (fileIndex . ,index)
                  (kind . ,kind)) previews)
          (cl-incf index)))
      (opencode-ide-v2--review-status
       session `((id . ,tool-id)
                 (sessionID . ,(alist-get 'sessionID record))
                 (toolID . ,tool-id)
                 (status . "proposed") (files . ,(nreverse files))
                 (previews . ,(nreverse previews)))))))

(defun opencode-ide-review-recovery--forget (id)
  "Remove resolved operation ID and its journal."
  (when-let* ((entry (gethash id opencode-ide-review-recovery--operations)))
    (let ((file (opencode-ide-review-recovery--file (plist-get entry :record))))
      (when (file-exists-p file) (delete-file file)))
    (remhash id opencode-ide-review-recovery--operations)))

(defun opencode-ide-review-recovery--notice (session text)
  "Publish recovery TEXT for SESSION."
  (cl-pushnew text (opencode-ide-mcp-session-notices session) :test #'equal)
  (message "%s" text)
  (when (fboundp 'opencode-ide-transcript-schedule) (opencode-ide-transcript-schedule session)))

(defun opencode-ide-review-recovery-progress (session data)
  "Record required operation progress DATA from SESSION's native tool wrapper."
  (unless opencode-ide-review-recovery--shutting-down
    (let* ((id (alist-get 'operationID data))
           (entry (gethash id opencode-ide-review-recovery--operations))
           (record (opencode-ide-review-recovery-get session id))
           (status (alist-get 'status data)))
      (setf (alist-get 'status record) status)
      (when (assq 'accepted data) (setf (alist-get 'accepted record) (alist-get 'accepted data)))
      (when (assq 'reason data) (setf (alist-get 'reason record) (alist-get 'reason data)))
      (cond
       ((member status '("applied" "unchanged" "rejected" "cancelled"))
        ;; Persist the outcome before removing the record. A failed report can
        ;; be retried on resume without ever replaying the mutation.
        (when (plist-get entry :recovered)
          (opencode-ide-review-recovery--write record)
          (opencode-ide-review-recovery--report session record))
        (unless (plist-get entry :recovered) (opencode-ide-review-recovery--forget id)))
       ((or (plist-get entry :recovered)
            (file-exists-p (opencode-ide-review-recovery--file record)))
        (opencode-ide-review-recovery--write record)))
      (when (member status '("failed" "conflicting" "uncertain"))
        (when (plist-get entry :recovered) (opencode-ide-review-recovery--report session record))
        (opencode-ide-review-recovery--notice
         session
         (format "OpenCode saved review %s: %s — %s. Proposal retained in %s"
                 id status (or (alist-get 'reason record) "Inspect before retrying")
                 (opencode-ide-review-recovery--file record))))))
  '((ok . t)))

(defun opencode-ide-review-recovery--report (session record)
  "Persist RECORD's outcome in its chat without starting generation."
  (let* ((id (alist-get 'id record))
         (text (format "Recovered Emacs proposal %s: %s%s. Files: %s. The interrupted agent turn was not restarted."
                       id (alist-get 'status record)
                       (if (alist-get 'reason record) (concat " — " (alist-get 'reason record)) "")
                       (mapconcat (lambda (item) (alist-get 'path item)) (alist-get 'changes record) ", "))))
    (opencode-ide-review-recovery--notice session text)
    (opencode-ide-client-submit-prompt
     session (alist-get 'sessionID record)
     ;; A repaired pre-application failure can later be accepted.  Keep
     ;; retries of one outcome idempotent without reusing its failed report.
     `((id . ,(concat "msg_recovery_" (replace-regexp-in-string "-" "" id)
                      "_" (alist-get 'status record)))
       (text . ,text) (resume . :json-false)
       (metadata . ((opencodeIde . ((version . 1)
                                    (instanceID . ,(opencode-ide-mcp-session-session-id session))
                                    (materialized . t) (displayText . ,text)
                                    (origin . ,(make-hash-table)))))))
     (lambda (_value failure)
       ;; An explicit Stop may have discarded this operation during admission.
       (when (gethash id opencode-ide-review-recovery--operations)
         (cond
          (failure
           (opencode-ide-review-recovery--notice
            session (format "OpenCode recovery result saved locally; chat report failed: %s"
                            (opencode-ide-error-text failure))))
          ((member (alist-get 'status record) '("applied" "unchanged" "rejected" "cancelled"))
           (opencode-ide-review-recovery--forget id))
          (t
           (setf (alist-get 'reportDone record) t)
           (opencode-ide-review-recovery--write record))))))))

(defun opencode-ide-review-recovery-review-finished (item status content)
  "Capture ITEM's accepted CONTENT before its comparison buffers disappear."
  (unless opencode-ide-review-recovery--shutting-down
    (when-let* ((id (alist-get 'operationID item))
                (entry (gethash id opencode-ide-review-recovery--operations)))
      (let* ((record (plist-get entry :record)) (index (alist-get 'fileIndex item))
             (accepted (alist-get 'accepted record)))
        (if (and (equal status "accepted") (= index (length accepted)))
            (setf (alist-get 'accepted record) (append accepted (list content)))
          (unless (equal status "accepted") (setf (alist-get 'status record) "rejected")))))))

(defun opencode-ide-review-recovery-capture ()
  "Capture current Buffer B text and presentation for every unfinished review."
  (when (boundp 'opencode-ide-v2--reviews)
    (maphash
     (lambda (key review)
       (let* ((item (plist-get review :item)) (id (alist-get 'operationID item))
              (entry (gethash id opencode-ide-review-recovery--operations))
              (record (plist-get entry :record))
              (session (plist-get review :session))
              (info (and session (gethash key (opencode-ide-mcp-session-active-diffs session))))
              (buffer (alist-get 'buffer-B info)) (control (alist-get 'control-buffer info)))
         (when (and record (buffer-live-p buffer)
                    (equal (alist-get 'status (plist-get review :result)) "pending"))
           (let ((view `((point . ,(with-current-buffer buffer (point)))
                         (difference . ,(when (buffer-live-p control)
                                          (buffer-local-value 'ediff-current-difference control)))
                         (aligned . ,(if (and (buffer-live-p control)
                                              (buffer-local-value 'opencode-ide-review-display-mode control)) t :json-false)))))
             (setf (alist-get (intern (number-to-string (alist-get 'fileIndex item))) (alist-get 'drafts record))
                   `((text . ,(with-current-buffer buffer
                                (save-restriction (widen) (buffer-substring-no-properties (point-min) (point-max)))))
                     (view . ,view))))))) opencode-ide-v2--reviews))
  (when (fboundp 'opencode-ide-review-actions-capture)
    (opencode-ide-review-actions-capture)))

(defun opencode-ide-review-recovery-restore-view (item info)
  "Restore ITEM's saved view after INFO's fresh Ediff has started.
Return a notice if its selected difference could not be restored."
  (when-let* ((view (alist-get 'view item)) (control (alist-get 'control-buffer info))
              ((buffer-live-p control)))
    (let (notice)
      (with-current-buffer control
        (when (eq (alist-get 'aligned view) :json-false) (opencode-ide-review-display-mode -1))
        (let ((difference (alist-get 'difference view)))
          (when (and (integerp difference) (>= difference 0) (< difference ediff-number-of-differences))
            (if-let* ((window (get-buffer-window control t)))
                ;; Ediff's recentering restores the selected window's buffer.
                ;; Selecting only the current buffer loses its control state
                ;; when focus is still on the OpenCode sidebar.
                (with-selected-window window
                  (ediff-jump-to-difference (1+ difference)))
              (setq notice "OpenCode restored the proposal, but could not restore its selected difference: the Ediff control window is not visible.")))))
      (when-let* ((buffer (alist-get 'buffer-B info)) ((buffer-live-p buffer))
                  (position (alist-get 'point view)))
        (with-current-buffer buffer (goto-char (max (point-min) (min position (point-max))))))
      notice)))

(defun opencode-ide-review-recovery-save ()
  "Checkpoint unfinished operations; do not remove unrelated saved chats."
  (when opencode-ide-review-recovery-enabled
    (opencode-ide-review-recovery-capture)
    (maphash (lambda (_ entry) (opencode-ide-review-recovery--write (plist-get entry :record)))
             opencode-ide-review-recovery--operations)))

(defun opencode-ide-review-recovery-query-exit ()
  "Prevent normal exit if a proposal checkpoint cannot be saved."
  (condition-case failure
      (progn
        (when-let* ((key (opencode-ide-review-recovery--unregistered-review)))
          (error "Review %s has no recovery record; finish it or restart the OpenCode backend after rejecting it" key))
        (opencode-ide-review-recovery-save) t)
    (error (message "OpenCode: exit cancelled: %s" (error-message-string failure)) nil)))

(defun opencode-ide-review-recovery-suspend ()
  "Checkpoint before the existing kill-emacs cleanup and suppress its verdicts."
  (opencode-ide-review-recovery-save)
  (setq opencode-ide-review-recovery--shutting-down t))

(defun opencode-ide-review-recovery-stop (session)
  "Discard SESSION's unfinished operations on explicit Stop, except at shutdown."
  (unless opencode-ide-review-recovery--shutting-down
    (let (ids)
      (maphash (lambda (id entry) (when (eq session (plist-get entry :session)) (push id ids)))
               opencode-ide-review-recovery--operations)
      (dolist (id ids) (opencode-ide-review-recovery--forget id)))))

(defun opencode-ide-review-recovery--current-p (session identity)
  "Whether SESSION still owns backend/binding IDENTITY."
  (and (not (opencode-ide-mcp-session-cleanup-done session))
       (equal identity (list (opencode-ide-mcp-session-generation session)
                             (opencode-ide-mcp-session-binding-generation session)
                             (opencode-ide-mcp-session-v2-id session)))))

(defun opencode-ide-review-recovery--start (session entry callback)
  "Start a claimed ENTRY for SESSION, invoking CALLBACK after dispatch."
  (let* ((record (plist-get entry :record)) (id (alist-get 'id record))
         (status (alist-get 'status record)))
    (setf (plist-get entry :session) session)
    (cond
     ((member status '("applied" "unchanged" "rejected" "cancelled"))
      (opencode-ide-review-recovery--report session record)
      (funcall callback))
     ((not (equal status "pending"))
      (unless (alist-get 'reportDone record) (opencode-ide-review-recovery--report session record))
      (opencode-ide-review-recovery--notice
       session (format "OpenCode retained review %s (%s): %s. Inspect %s; it will not replay automatically."
                       id status (or (alist-get 'reason record) "Application may be incomplete")
                       (opencode-ide-review-recovery--file record)))
      (funcall callback))
     (t
      (condition-case failure
          (opencode-ide-review-recovery--restore-files session record)
        (error (opencode-ide-review-recovery--notice
                session (format "OpenCode could not restore Changes for review %s: %s"
                                id (error-message-string failure)))))
      (opencode-ide-protocol-request
       session "POST"
       (concat "/api/rpc/emacs.ide.recovery/start?location%5Bdirectory%5D="
               (url-hexify-string (directory-file-name (opencode-ide-mcp-session-project-dir session))))
       `((input . ((operationID . ,id))))
       (lambda (_response failure)
         (when (and failure (not (opencode-ide-mcp-session-cleanup-done session)))
           (opencode-ide-review-recovery--notice
            session (format "OpenCode saved review could not restart: %s" (opencode-ide-error-text failure))))
         (funcall callback)))))))

(defun opencode-ide-review-recovery--next (session candidates identity)
  "Dispatch CANDIDATES in order while SESSION still has IDENTITY."
  (if (or (not candidates) (not (opencode-ide-review-recovery--current-p session identity)))
      (when (equal identity (gethash session opencode-ide-review-recovery--scans))
        (remhash session opencode-ide-review-recovery--scans))
    (let* ((entry (car candidates)) (rest (cdr candidates))
           (conversation (alist-get 'sessionID (plist-get entry :record)))
           (next (lambda () (opencode-ide-review-recovery--next session rest identity))))
      (if (plist-get entry :ticket) (funcall next)
        (setf (plist-get entry :ticket) t)
        (opencode-ide-session-family
         session conversation
         (lambda (belongs)
           (cond
            ((not (opencode-ide-review-recovery--current-p session identity))
             (setf (plist-get entry :ticket) nil) (funcall next))
            ((not belongs) (setf (plist-get entry :ticket) nil) (funcall next))
            (t (opencode-ide-review-recovery--start session entry next)))))))))

(defun opencode-ide-review-recovery-resume (session &rest _)
  "Recover SESSION's saved family once its backend and conversation are ready."
  (when (and opencode-ide-review-recovery-enabled
             (not opencode-ide-review-recovery--shutting-down)
             (not (opencode-ide-mcp-session-cleanup-done session))
             (opencode-ide-mcp-session-v2-id session)
             (process-live-p (opencode-ide-mcp-session-v2-process session)))
    (opencode-ide-review-recovery--load)
    (let ((identity (list (opencode-ide-mcp-session-generation session)
                          (opencode-ide-mcp-session-binding-generation session)
                          (opencode-ide-mcp-session-v2-id session)))
          candidates)
      ;; Connection and binding notifications can overlap an asynchronous family
      ;; lookup. Share the ordered scan so a later operation cannot jump ahead.
      (unless (equal identity (gethash session opencode-ide-review-recovery--scans))
        (puthash session identity opencode-ide-review-recovery--scans)
        (maphash
         (lambda (_ entry)
           (when (and (plist-get entry :recovered) (not (plist-get entry :ticket))
                      (equal (directory-file-name (alist-get 'directory (plist-get entry :record)))
                             (directory-file-name (expand-file-name (opencode-ide-mcp-session-project-dir session)))))
             (push entry candidates)))
         opencode-ide-review-recovery--operations)
        (setq candidates
              (sort candidates (lambda (a b)
                                 (< (or (alist-get 'createdAt (plist-get a :record)) 0)
                                    (or (alist-get 'createdAt (plist-get b :record)) 0)))))
        (opencode-ide-review-recovery--next session candidates identity)))))

(defun opencode-ide-review-recovery--notify (session event &rest _)
  "Schedule restoration after conversation bindings and connection recovery."
  (when (memq (opencode-ide-event-kind event) '(session-bound connection-changed))
    (run-at-time 0 nil #'opencode-ide-review-recovery-resume session)))

(defun opencode-ide-review-recovery--change-matches-file-p (change file)
  "Whether local FILE is a source or destination in CHANGE."
  (cl-some (lambda (path)
             (and (stringp path) (not (file-remote-p path))
                  (equal (file-truename file) (file-truename path))))
           (list (alist-get 'path change) (alist-get 'destination change))))

(defun opencode-ide-review-recovery--open-conversation (entry buffer)
  "Reopen ENTRY's exact conversation for a file visit in BUFFER."
  (let* ((record (plist-get entry :record))
         (directory (alist-get 'directory record))
         (conversation (alist-get 'sessionID record))
         (key (cons directory conversation)))
    (unless (gethash key opencode-ide-review-recovery--opening)
      (require 'opencode-ide-browser)
      (puthash key t opencode-ide-review-recovery--opening)
      (let* ((owner (or (let ((claimed (plist-get entry :session)))
                         (and (opencode-ide-core-live-p claimed) claimed))
                       (opencode-ide-session-owner-by-id conversation)))
             backend)
        (cl-labels
            ((finish (instance failure)
               (remhash key opencode-ide-review-recovery--opening)
               (when (and backend (or failure (not (eq instance backend))))
                 (opencode-ide--cleanup-session backend))
               (if failure
                   (message "OpenCode: could not reopen saved proposal: %s"
                            (opencode-ide-error-text failure))
                 (when (and (opencode-ide-core-live-p instance)
                            (eq entry (gethash (alist-get 'id record)
                                               opencode-ide-review-recovery--operations))
                            (equal (alist-get 'status record) "pending"))
                   ;; File visits restore review state, not an explicit request
                   ;; to show or focus the conversation.
                   (when (or (eq instance backend)
                             (not (buffer-live-p (opencode-ide-mcp-session-buffer instance))))
                     (opencode-ide-open-native instance t))
                   (when (fboundp 'opencode-ide-sidebar-recover)
                     (opencode-ide-sidebar-recover instance))
                   (opencode-ide-review-recovery-resume instance)))))
          (condition-case failure
              (if owner
                  (opencode-ide-session-recover owner #'finish)
                (setq backend (opencode-ide-browser-query-backend directory))
                (opencode-ide-session-prepare-async
                 backend
                 (lambda (_prepared error)
                   (cond
                    (error (finish nil error))
                    ;; Do not open a UI for a file that was only previewed
                    ;; briefly while its backend was starting.
                    ((not (and (buffer-live-p buffer)
                               (eq buffer (window-buffer (selected-window)))))
                     (remhash key opencode-ide-review-recovery--opening)
                     (opencode-ide--cleanup-session backend))
                    ((opencode-ide-core-live-p backend)
                     (opencode-ide-session-resume backend conversation #'finish))))))
            (error (finish nil (error-message-string failure)))))))))

(defun opencode-ide-review-recovery-open-file (buffer)
  "Restore a pending review associated with the local file in BUFFER."
  (when (and opencode-ide-review-recovery-enabled
             opencode-ide-review-recovery-on-file-open
             (not opencode-ide-review-recovery--shutting-down)
             (opencode-ide-context-file-buffer-p buffer))
    (opencode-ide-review-recovery--load)
    (let ((file (buffer-file-name buffer)) candidates review-key)
      (maphash
       (lambda (key review)
         (when (and (equal (alist-get 'status (plist-get review :result)) "pending")
                    (opencode-ide-review-recovery--change-matches-file-p
                     (plist-get review :item) file))
           (setq review-key key)))
       opencode-ide-v2--reviews)
      (if review-key
          (let* ((review (gethash review-key opencode-ide-v2--reviews))
                 (session (plist-get review :session))
                 (info (gethash review-key (opencode-ide-mcp-session-active-diffs session))))
            ;; Reuse Buffer B, including unsaved draft edits.  A queued review
            ;; still waits its turn; visiting its file must not reorder it.
            (when (and (buffer-live-p (alist-get 'control-buffer info))
                       (not (and (get-buffer-window (alist-get 'buffer-A info))
                                 (get-buffer-window (alist-get 'buffer-B info)))))
              (opencode-ide-v2-show-review review-key)))
        (maphash
         (lambda (_id entry)
           (let ((record (plist-get entry :record)))
             (when (and (equal (alist-get 'status record) "pending")
                        (not (file-remote-p (alist-get 'directory record)))
                        (cl-some
                         (lambda (change)
                           (opencode-ide-review-recovery--change-matches-file-p change file))
                         (nthcdr (length (alist-get 'accepted record))
                                 (alist-get 'changes record))))
               (push entry candidates))))
         opencode-ide-review-recovery--operations)
        (when candidates
          (setq candidates (sort candidates
                                 (lambda (a b)
                                   (< (or (alist-get 'createdAt (plist-get a :record)) 0)
                                      (or (alist-get 'createdAt (plist-get b :record)) 0)))))
          (opencode-ide-review-recovery--open-conversation (car candidates) buffer))))))

(defun opencode-ide-review-recovery--visit-selected-file ()
  "Inspect the selected file after file visiting and window restoration finish."
  (setq opencode-ide-review-recovery--file-timer nil)
  (unless (active-minibuffer-window)
    ;; Desktop may have selected a dead review or Changes pane instead of
    ;; its surviving source file.  Reconcile that layout before choosing the
    ;; file to recover, including when OpenCode loads after Desktop did.
    (opencode-ide-layout-cleanup)
    (let ((buffer (window-buffer (selected-window))))
      (unless (eq buffer opencode-ide-review-recovery--last-buffer)
        (setq opencode-ide-review-recovery--last-buffer buffer)
        (condition-case failure
            (opencode-ide-review-recovery-open-file buffer)
          (error (message "OpenCode: could not restore file review: %s"
                          (error-message-string failure))))))))

(defun opencode-ide-review-recovery--file-selected (&rest _)
  "Defer automatic review display until Emacs is idle after a file visit."
  (when (and (not noninteractive) opencode-ide-review-recovery-enabled
             opencode-ide-review-recovery-on-file-open
             (not opencode-ide-review-recovery--shutting-down)
             (not (timerp opencode-ide-review-recovery--file-timer)))
    (setq opencode-ide-review-recovery--file-timer
          (run-with-idle-timer 0.2 nil #'opencode-ide-review-recovery--visit-selected-file))))

(add-hook 'find-file-hook #'opencode-ide-review-recovery--file-selected)
(add-hook 'window-buffer-change-functions #'opencode-ide-review-recovery--file-selected)
(add-hook 'window-selection-change-functions #'opencode-ide-review-recovery--file-selected)
(add-hook 'kill-emacs-query-functions #'opencode-ide-review-recovery-query-exit)
;; Negative depth ensures this runs before OpenCode destroys its reviews.
(add-hook 'kill-emacs-hook #'opencode-ide-review-recovery-suspend -90)
(with-eval-after-load 'opencode-ide-session
  (advice-add 'opencode-ide-session-notify :after #'opencode-ide-review-recovery--notify))
(with-eval-after-load 'opencode-ide
  (advice-add 'opencode-ide-session-bind :after #'opencode-ide-review-recovery-resume))
(provide 'opencode-ide-review-recovery)
;;; opencode-ide-review-recovery.el ends here
