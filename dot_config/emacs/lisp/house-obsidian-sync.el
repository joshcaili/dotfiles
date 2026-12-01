;;; house-obsidian-sync.el --- Deterministic House mutations through Obsidian -*- lexical-binding: t; -*-

;;; Commentary:

;; Coordinates Dired and Wdired mutations beneath House with Canvas Tag
;; Studio.  The filesystem operation remains Dired's responsibility, but it is
;; bracketed by a synchronous, acknowledged transaction in the running
;; Obsidian plugin so filesystem watcher timing is never used as the source of
;; truth.

;;; Code:

(require 'cl-lib)
(require 'dired)
(require 'dired-aux)
(require 'json)
(require 'subr-x)
(require 'wdired)

(defgroup my/house-obsidian-sync nil
  "Synchronize House filesystem mutations with Canvas Tag Studio."
  :group 'dired)

(defcustom my/house-obsidian-sync-vault-root
  "/Users/jesh/PermaDownload/SharedVault/"
  "Absolute root of the Obsidian vault containing House."
  :type 'directory)

(defcustom my/house-obsidian-sync-house-root
  "/Users/jesh/PermaDownload/SharedVault/House/"
  "Absolute root of the managed House hierarchy."
  :type 'directory)

(defcustom my/house-obsidian-sync-vault "SharedVault"
  "Vault name passed to the official Obsidian CLI."
  :type 'string)

(defcustom my/house-obsidian-sync-cli-program "obsidian"
  "Official Obsidian CLI executable."
  :type 'string)

(defcustom my/house-obsidian-sync-prepare-timeout 10
  "Seconds to wait for a transaction preflight response."
  :type 'number)

(defcustom my/house-obsidian-sync-commit-timeout 30
  "Seconds to wait for a transaction commit response."
  :type 'number)

(defcustom my/house-obsidian-sync-commit-attempts 3
  "Number of idempotent commit attempts after Dired succeeds."
  :type 'integer)

(defvar my/house-obsidian-sync--suppress-primitive-advice nil)
(defvar my/house-obsidian-sync--transport-function
  #'my/house-obsidian-sync--invoke-cli)

(defun my/house-obsidian-sync--expanded (path)
  "Return normalized absolute PATH without a trailing slash."
  (directory-file-name (expand-file-name path)))

(defun my/house-obsidian-sync--path-scope (path)
  "Classify PATH as `root', `inside', or `outside' House."
  (let ((path (my/house-obsidian-sync--expanded path))
        (root (my/house-obsidian-sync--expanded
               my/house-obsidian-sync-house-root)))
    (cond ((string-equal path root) 'root)
          ((file-in-directory-p path (file-name-as-directory root)) 'inside)
          (t 'outside))))

(defun my/house-obsidian-sync--vault-path (path)
  "Convert absolute PATH to a slash-separated vault-relative path."
  (let ((relative (file-relative-name
                   (my/house-obsidian-sync--expanded path)
                   (file-name-as-directory
                    (expand-file-name my/house-obsidian-sync-vault-root)))))
    (replace-regexp-in-string "\\\\" "/" relative t t)))

(defun my/house-obsidian-sync--kind (path)
  "Return the protocol kind for existing PATH."
  (if (file-directory-p path) "folder" "file"))

(defun my/house-obsidian-sync--transaction-id ()
  "Create a process-local transaction identifier."
  (format "emacs-%d-%d-%06x"
          (emacs-pid)
          (truncate (* 1000000 (float-time)))
          (random #x1000000)))

(defun my/house-obsidian-sync--field (key object)
  "Return KEY from parsed JSON alist OBJECT."
  (or (alist-get key object)
      (alist-get (symbol-name key) object nil nil #'string-equal)))

(defun my/house-obsidian-sync--decode-response (output)
  "Decode the Obsidian eval OUTPUT, including a JSON-encoded JSON string."
  (let* ((trimmed (string-trim output))
         (trimmed (if (string-prefix-p "=> " trimmed)
                      (string-trim (substring trimmed 3))
                    trimmed))
         (parsed (condition-case nil
                     (json-parse-string trimmed :object-type 'alist
                                        :array-type 'list
                                        :null-object nil
                                        :false-object nil)
                   (error nil))))
    (when (stringp parsed)
      (setq parsed (condition-case nil
                       (json-parse-string parsed :object-type 'alist
                                          :array-type 'list
                                          :null-object nil
                                          :false-object nil)
                     (error nil))))
    (or parsed
        (let* ((lines (reverse (split-string trimmed "\n" t "[[:space:]]+")))
               (json-line (cl-find-if
                           (lambda (line)
                             (or (string-prefix-p "=> " line)
                                 (string-prefix-p "{" line)
                                 (string-prefix-p "\"{" line)))
                           lines)))
          (and json-line
               (not (string-equal json-line trimmed))
               (my/house-obsidian-sync--decode-response json-line)))
        (error "Obsidian CLI returned an unreadable response: %s" trimmed))))

(defun my/house-obsidian-sync--eval-code (payload)
  "Build safe Obsidian eval code for JSON PAYLOAD."
  (let* ((json (json-encode payload))
         (encoded (base64-encode-string
                   (encode-coding-string json 'utf-8) t)))
    (concat
     "(async()=>{const p=app.plugins.plugins['canvas-filter'];"
     "if(!p||typeof p.handleHouseCliRequest!=='function')return JSON.stringify({ok:false,error:{code:'plugin_unavailable',message:'Canvas Tag Studio CLI endpoint is unavailable.'}});"
     "const bytes=Uint8Array.from(atob('"
     encoded
     "'),c=>c.charCodeAt(0));"
     "return JSON.stringify(await p.handleHouseCliRequest(JSON.parse(new TextDecoder().decode(bytes))));})()")))

(defun my/house-obsidian-sync--invoke-cli (payload timeout)
  "Send PAYLOAD through the official Obsidian CLI within TIMEOUT seconds."
  (unless (executable-find my/house-obsidian-sync-cli-program)
    (error "Obsidian CLI executable `%s' is unavailable"
           my/house-obsidian-sync-cli-program))
  (let* ((buffer (generate-new-buffer " *house-obsidian-cli*"))
         (command (list my/house-obsidian-sync-cli-program
                        (concat "vault=" my/house-obsidian-sync-vault)
                        "eval"
                        (concat "code="
                                (my/house-obsidian-sync--eval-code payload))))
         (process (make-process :name "house-obsidian-cli"
                                :buffer buffer
                                :command command
                                :connection-type 'pipe
                                :noquery t))
         (deadline (+ (float-time) timeout)))
    (unwind-protect
        (progn
          (while (and (process-live-p process)
                      (< (float-time) deadline))
            (accept-process-output process 0.05))
          (when (process-live-p process)
            (delete-process process)
            (error "Obsidian CLI timed out after %.1f seconds" timeout))
          (let ((status (process-exit-status process))
                (output (with-current-buffer buffer (buffer-string))))
            (unless (zerop status)
              (error "Obsidian CLI failed (%d): %s" status
                     (string-trim output)))
            (my/house-obsidian-sync--decode-response output)))
      (when (process-live-p process) (delete-process process))
      (kill-buffer buffer))))

(defun my/house-obsidian-sync--request (phase transaction-id
                                              &optional operations timeout)
  "Send PHASE for TRANSACTION-ID and optional OPERATIONS."
  (funcall my/house-obsidian-sync--transport-function
           `((version . 1)
             (transactionId . ,transaction-id)
             (phase . ,phase)
             ,@(when operations `((operations . ,operations))))
           (or timeout
               (if (string-equal phase "commit")
                   my/house-obsidian-sync-commit-timeout
                 my/house-obsidian-sync-prepare-timeout))))

(defun my/house-obsidian-sync--require-ok (response action)
  "Return RESPONSE or signal a user error describing failed ACTION."
  (unless (my/house-obsidian-sync--field 'ok response)
    (let* ((error-object (my/house-obsidian-sync--field 'error response))
           (message (or (my/house-obsidian-sync--field 'message error-object)
                        "Unknown Canvas Tag Studio error")))
      (user-error "House %s blocked: %s" action message)))
  response)

(defun my/house-obsidian-sync--abort (transaction-id)
  "Best-effort abort of TRANSACTION-ID."
  (condition-case nil
      (my/house-obsidian-sync--request "abort" transaction-id nil
                                       my/house-obsidian-sync-prepare-timeout)
    (error nil)))

(defun my/house-obsidian-sync--commit (transaction-id)
  "Commit TRANSACTION-ID, retrying idempotently before failing."
  (let ((attempt 0)
        response
        last-error)
    (while (and (< attempt (max 1 my/house-obsidian-sync-commit-attempts))
                (not (and response
                          (my/house-obsidian-sync--field 'ok response))))
      (setq attempt (1+ attempt))
      (setq response nil)
      (condition-case error-data
          (setq response
                (my/house-obsidian-sync--request
                 "commit" transaction-id nil
                 my/house-obsidian-sync-commit-timeout))
        ;; Once Dired has changed the filesystem, a keyboard quit must not
        ;; bypass recovery.  The CLI transaction is idempotent, so discard the
        ;; interrupted process and retry the same transaction ID.
        ((error quit) (setq last-error error-data)))
      (unless (or (and response
                       (my/house-obsidian-sync--field 'ok response))
                  (= attempt my/house-obsidian-sync-commit-attempts))
        (condition-case error-data
            (sleep-for 0.15)
          (quit (setq last-error error-data)))))
    (cond
     ((and response (my/house-obsidian-sync--field 'ok response)) response)
     (response (my/house-obsidian-sync--require-ok response "commit"))
     (t (signal (car last-error) (cdr last-error))))))

(defun my/house-obsidian-sync--run-transaction (operations operation)
  "Run filesystem OPERATION inside a transaction for OPERATIONS."
  (let ((transaction-id (my/house-obsidian-sync--transaction-id))
        result)
    (let ((prepare-response
           (condition-case error-data
               (my/house-obsidian-sync--request
                "prepare" transaction-id operations
                my/house-obsidian-sync-prepare-timeout)
             ((error quit)
              (user-error "House mutation blocked: %s"
                          (error-message-string error-data))))))
      (my/house-obsidian-sync--require-ok prepare-response "mutation"))
    (condition-case error-data
        (setq result (funcall operation))
      ((error quit)
       (my/house-obsidian-sync--abort transaction-id)
       (signal (car error-data) (cdr error-data))))
    ;; Do not abort after the filesystem succeeds: the prepared transaction is
    ;; the recovery handle if all idempotent commit attempts fail.
    (condition-case error-data
        (my/house-obsidian-sync--commit transaction-id)
      ((error quit)
       (display-warning
        'my/house-obsidian-sync
        (format "House filesystem mutation succeeded, but Ladybug recovery failed for transaction %s: %s"
                transaction-id (error-message-string error-data))
        :emergency)
       (signal (car error-data) (cdr error-data))))
    result))

(defun my/house-obsidian-sync--operation (type from &optional to)
  "Build a protocol operation TYPE from absolute FROM and optional TO."
  `((type . ,type)
    (kind . ,(my/house-obsidian-sync--kind from))
    (from . ,(my/house-obsidian-sync--vault-path from))
    ,@(when to `((to . ,(my/house-obsidian-sync--vault-path to))))))

(defun my/house-obsidian-sync--rename-a (original from to ok-if-exists)
  "Advise Dired rename ORIGINAL from FROM to TO."
  (let ((scope (my/house-obsidian-sync--path-scope from)))
    (cond
     (my/house-obsidian-sync--suppress-primitive-advice
      (funcall original from to ok-if-exists))
     ((eq scope 'root)
      (user-error "Renaming the House root is not supported"))
     ((eq scope 'outside)
      (funcall original from to ok-if-exists))
     ((not (eq (my/house-obsidian-sync--path-scope to) 'inside))
      (user-error "Moving a managed House path outside House is not supported"))
     (t
      (my/house-obsidian-sync--run-transaction
       (list (my/house-obsidian-sync--operation "rename" from to))
       (lambda () (funcall original from to ok-if-exists)))))))

(defun my/house-obsidian-sync--wdired-renames-a (original renames)
  "Advise Wdired batch ORIGINAL for final RENAMES alist."
  (let (operations)
    (dolist (rename renames)
      (let* ((from (car rename))
             (to (cdr rename))
             (scope (my/house-obsidian-sync--path-scope from)))
        (when (eq scope 'root)
          (user-error "Renaming the House root is not supported"))
        (when (eq scope 'inside)
          (unless (eq (my/house-obsidian-sync--path-scope to) 'inside)
            (user-error "Moving a managed House path outside House is not supported"))
          (push (my/house-obsidian-sync--operation "rename" from to)
                operations))))
    (if (null operations)
        (funcall original renames)
      (my/house-obsidian-sync--run-transaction
       (nreverse operations)
       (lambda ()
         (let ((my/house-obsidian-sync--suppress-primitive-advice t))
           (funcall original renames)))))))

(defun my/house-obsidian-sync--delete-a (original file &optional recursive trash)
  "Advise Dired delete ORIGINAL for FILE, RECURSIVE, and TRASH."
  (let ((scope (my/house-obsidian-sync--path-scope file)))
    (cond
     (my/house-obsidian-sync--suppress-primitive-advice
      (funcall original file recursive trash))
     ((eq scope 'root)
      (user-error "Deleting the House root is not supported"))
     ((eq scope 'outside)
      (funcall original file recursive trash))
     (t
      (my/house-obsidian-sync--run-transaction
       (list (my/house-obsidian-sync--operation "delete" file))
       (lambda () (funcall original file recursive trash)))))))

;;;###autoload
(defun my/house-obsidian-sync-health-check ()
  "Verify the Obsidian CLI and Canvas Tag Studio transaction endpoint."
  (interactive)
  (let* ((transaction-id (my/house-obsidian-sync--transaction-id))
         (response (my/house-obsidian-sync--request
                    "health" transaction-id nil
                    my/house-obsidian-sync-prepare-timeout)))
    (my/house-obsidian-sync--require-ok response "health check")
    (unless (my/house-obsidian-sync--field 'databaseReady response)
      (user-error "House health check failed: LadybugDB is not ready"))
    (unless (= (or (my/house-obsidian-sync--field 'version response) -1) 1)
      (user-error "House health check failed: expected protocol 1, received %s"
                  (my/house-obsidian-sync--field 'version response)))
    (message "House Obsidian synchronization is healthy (protocol %s, %s)"
             (my/house-obsidian-sync--field 'version response)
             (my/house-obsidian-sync--field 'housePath response))))

(unless (advice-member-p #'my/house-obsidian-sync--rename-a
                         #'dired-rename-file)
  (advice-add 'dired-rename-file :around
              #'my/house-obsidian-sync--rename-a))
(unless (advice-member-p #'my/house-obsidian-sync--wdired-renames-a
                         #'wdired-do-renames)
  (advice-add 'wdired-do-renames :around
              #'my/house-obsidian-sync--wdired-renames-a))
(unless (advice-member-p #'my/house-obsidian-sync--delete-a
                         #'dired-delete-file)
  (advice-add 'dired-delete-file :around
              #'my/house-obsidian-sync--delete-a))

(provide 'house-obsidian-sync)
;;; house-obsidian-sync.el ends here
