;;; my-emacs-everywhere-vivaldi.el --- Capture and restore macOS input -*- lexical-binding: t; -*-

(require 'emacs-everywhere)
(require 'cl-lib)
(require 'json)
(require 'subr-x)

(defconst my/emacs-everywhere-macos-helper-source
  (expand-file-name "my-emacs-everywhere-macos.swift"
                    (file-name-directory load-file-name)))

(defconst my/emacs-everywhere-macos-script
  (expand-file-name "my-emacs-everywhere-vivaldi.applescript"
                    (file-name-directory load-file-name)))

(defvar my/emacs-everywhere-source-captures (make-hash-table :test #'equal)
  "Source text and return destination waiting for their editing buffer.")

(defvar my/emacs-everywhere-capture-selection nil
  "Whether the current launch should seed a temporary buffer.")

(defvar my/emacs-everywhere-captured-field nil
  "Source information from the current launch.")

(defvar-local my/emacs-everywhere-return-target nil)
(defvar-local my/emacs-everywhere-return-title nil)
(defvar-local my/emacs-everywhere-return-process nil)
(defvar-local my/emacs-everywhere-return-window nil)
(defvar-local my/emacs-everywhere-browser-capture nil)

(defvar my/emacs-everywhere-helper-directory nil)
(defvar my/emacs-everywhere-helper-build nil)
(defvar my/emacs-everywhere-helper-executable nil)
(defvar my/emacs-everywhere-helper-process nil)
(defvar my/emacs-everywhere-helper-request-id 0)

(defun my/emacs-everywhere-helper-filter (process chunk)
  "Read a newline-delimited JSON reply from PROCESS."
  (let ((id (process-get process 'request-id)))
    (let ((output (concat (process-get process 'output) chunk))
          (start 0)
          newline)
      (while (setq newline (string-search "\n" output start))
        (let ((reply (ignore-errors
                       (json-parse-string (substring output start newline)
                                          :object-type 'alist :array-type 'list))))
          (when-let* ((reply-id (alist-get 'id reply)))
            (if (eql reply-id id)
                (process-put process 'reply reply)
              (my/emacs-everywhere-async-reply process reply-id reply))))
        (setq start (1+ newline)))
      (process-put process 'output (substring output start)))))

(defun my/emacs-everywhere-async-reply (process id reply)
  (let* ((waiting (process-get process 'callbacks))
         (entry (assq id waiting)))
    (when entry
      (process-put process 'callbacks (delq entry waiting))
      (cancel-timer (nth 2 entry))
      (run-at-time 0 nil (nth 1 entry) reply))))

(defun my/emacs-everywhere-request-async (process timeout callback &rest args)
  "Send ARGS and deliver a reply to CALLBACK without blocking macOS window events."
  (if (not (process-live-p process))
      (funcall callback nil)
    (let* ((id (cl-incf my/emacs-everywhere-helper-request-id))
           (timer (run-at-time timeout nil #'my/emacs-everywhere-async-reply process id nil)))
      (process-put process 'callbacks (cons (list id callback timer) (process-get process 'callbacks)))
      (condition-case nil
          (process-send-string
           process (concat (json-serialize (append (list :id id :expiresAt (+ (float-time) timeout)) args))
                           "\n"))
        (error (my/emacs-everywhere-async-reply process id nil))))))

(defun my/emacs-everywhere-start-helper ()
  "Return the native capture process, or start its build in the background."
  (cond
   ((process-live-p my/emacs-everywhere-helper-process)
    my/emacs-everywhere-helper-process)
   (my/emacs-everywhere-helper-executable
    (let ((default-directory my/emacs-everywhere-helper-directory))
      (setq my/emacs-everywhere-helper-process
            (make-process :name "emacs-everywhere-capture"
                          :command (list my/emacs-everywhere-helper-executable)
                          :connection-type 'pipe
                          :coding 'utf-8-unix
                          :noquery t
                          :stderr (get-buffer-create " *emacs-everywhere-capture-stderr*")
                          :filter #'my/emacs-everywhere-helper-filter))))
   ((and (not my/emacs-everywhere-helper-directory)
         (eq system-type 'darwin) (not noninteractive) (fboundp 'ns-do-applescript)
         (file-readable-p my/emacs-everywhere-macos-helper-source)
         (file-executable-p "/usr/bin/swiftc"))
    (setq my/emacs-everywhere-helper-directory
          (make-temp-file "emacs-everywhere-capture-" t))
    (let ((default-directory my/emacs-everywhere-helper-directory))
      ;; The swiftc stub can open an installer dialog when no toolchain is selected.
      (when (eq 0 (call-process "/usr/bin/xcode-select" nil nil nil "-p"))
        (let ((executable (expand-file-name "capture" default-directory))
              (log (get-buffer-create " *emacs-everywhere-capture-build*")))
          (setq my/emacs-everywhere-helper-build
                (make-process
                 :name "emacs-everywhere-capture-build"
                 :command (list "/usr/bin/swiftc" "-O" my/emacs-everywhere-macos-helper-source
                                "-o" executable)
                 :connection-type 'pipe
                 :buffer log
                 :noquery t
                 :sentinel
                 (lambda (process _event)
                   (when (and (eq (process-status process) 'exit)
                              (zerop (process-exit-status process)))
                     (setq my/emacs-everywhere-helper-executable executable)
                     (kill-buffer log)
                     (ignore-errors (my/emacs-everywhere-start-helper)))))))))
    nil)))

(defun my/emacs-everywhere-stop-helper ()
  "Close the helper and remove the build directory owned by this Emacs."
  (dolist (process (list my/emacs-everywhere-helper-process
                         my/emacs-everywhere-helper-build))
    (when (process-live-p process)
      (delete-process process)))
  (when (and my/emacs-everywhere-helper-directory
             (file-directory-p my/emacs-everywhere-helper-directory))
    (ignore-errors (delete-directory my/emacs-everywhere-helper-directory t)))
  (setq my/emacs-everywhere-helper-process nil
        my/emacs-everywhere-helper-build nil
        my/emacs-everywhere-helper-executable nil
        my/emacs-everywhere-helper-directory nil))

(defun my/emacs-everywhere-helper-request (process timeout &rest args)
  "Send ARGS to the native helper and wait up to TIMEOUT seconds."
  (when (process-live-p process)
    (unless (process-get process 'request-id)
      (let ((id (cl-incf my/emacs-everywhere-helper-request-id))
            (deadline (+ (float-time) timeout))
            remaining reply)
        (process-put process 'request-id id)
        (unwind-protect
            (ignore-errors
              (process-send-string
               process (concat (json-serialize (append (list :id id :expiresAt deadline) args))
                               "\n"))
              (while (and (not (setq reply (process-get process 'reply)))
                          (process-live-p process)
                          (> (setq remaining (- deadline (float-time))) 0))
                (accept-process-output process remaining nil 0))
              (when (consp reply) reply))
          ;; The helper honors the deadline before posting input. Keep other
          ;; live sessions and discard any late reply to this request.
          (dolist (property '(request-id reply))
            (process-put process property nil)))))))

(defun my/emacs-everywhere-launch (launch &optional file line column)
  "Run LAUNCH with source text capture enabled for temporary buffers."
  (let ((my/emacs-everywhere-capture-selection (null file))
        (my/emacs-everywhere-captured-field nil))
    (funcall launch file line column)))

(defun my/emacs-everywhere-call-macos-script (&rest args)
  "Run the macOS helper with ARGS and return its output on success."
  (with-temp-buffer
    (let ((coding-system-for-read 'utf-8-unix))
      (when (eq 0 (apply #'call-process "/usr/bin/osascript" nil '(t nil) nil
                         my/emacs-everywhere-macos-script args))
        (string-remove-suffix "\n" (buffer-string))))))

(defun my/emacs-everywhere-aerospace-window (app-id title)
  "Get the managed window ID when AeroSpace and macOS agree on the source."
  (when-let* ((program (executable-find "aerospace")))
    (with-temp-buffer
      (when (eq 0 (call-process program nil '(t nil) nil "list-windows" "--focused"
                                "--format" "%{window-id}\t%{app-bundle-id}\t%{window-title}"))
        (goto-char (point-min))
        (when (looking-at "\\([0-9]+\\)\t\\([^\t]+\\)\t")
          (let ((window (match-string 1))
                (bundle (match-string 2))
                (name (buffer-substring (match-end 0) (point-max))))
            (when (and (equal (concat "bundle:" bundle) app-id)
                       (equal (string-remove-suffix "\n" name) title))
              window)))))))

(defun my/emacs-everywhere-macos-app-info (app-info)
  "Capture the source before opening the frame, with AppleScript as fallback."
  (let* ((process (and my/emacs-everywhere-capture-selection
                       (ignore-errors (my/emacs-everywhere-start-helper))))
         (reply (my/emacs-everywhere-helper-request process 1.4)))
    (let-alist reply
      (cond
       ((equal .status "captureUnavailable")
        (user-error "Emacs Everywhere could not read the focused Vivaldi field"))
       ((and (equal .status "ok")
             (stringp .name) (stringp .appID) (stringp .title) (stringp .text)
             (or (null .geometry)
                 (and (proper-list-p .geometry) (= (length .geometry) 4)
                      (cl-every #'integerp .geometry))))
        (setq my/emacs-everywhere-captured-field
              (list :text .text :target .target :title .title
                    :browser (and .target (if (eq .address t) 'address 'page))
                    :process process
                    :window (and .target (my/emacs-everywhere-aerospace-window .appID .title))))
        (make-emacs-everywhere-app :id .appID :class .name :title .title :geometry .geometry))
       (t (my/emacs-everywhere-applescript-app-info app-info))))))

(defun my/emacs-everywhere-applescript-app-info (app-info)
  "Get macOS window details and optional source text in one AppleScript call."
  ;; A per-call separator lets titles and field contents contain line breaks.
  (let* ((separator (concat "\x1f" (make-temp-name "emacs-everywhere-") "\x1f"))
         (metadata (and my/emacs-everywhere-capture-selection
                        (my/emacs-everywhere-call-macos-script "metadata" separator)))
         (response (my/emacs-everywhere-call-macos-script
                    (if my/emacs-everywhere-capture-selection
                        (progn
                          (when (string-prefix-p "bundle:com.vivaldi.Vivaldi"
                                                 (or (nth 1 (and metadata (split-string metadata separator))) ""))
                            (user-error "Emacs Everywhere could not read the Vivaldi field. Try again from the field"))
                          "capture")
                      "metadata") separator)))
    (pcase (and response (split-string response (regexp-quote separator)))
      (`(,(and name (guard (not (string-empty-p name)))) ,id ,title ,geometry ,field)
       (when my/emacs-everywhere-capture-selection
         (setq my/emacs-everywhere-captured-field (list :text field :title title)))
       (make-emacs-everywhere-app :id id :class name :title title
                                  :geometry (mapcar #'string-to-number
                                                    (split-string geometry "," t))))
      (_ (funcall app-info)))))

(defun my/emacs-everywhere-vivaldi-capture (command-param app &optional file line column)
  "Stage APP's captured field for its temporary Emacs Everywhere buffer."
  (let ((args (funcall command-param app file line column)))
    (when (and (null file) my/emacs-everywhere-captured-field)
      (let ((key (cons (emacs-everywhere-app-id app) (file-truename (car (last args)))))
            (capture my/emacs-everywhere-captured-field))
        (puthash key capture my/emacs-everywhere-source-captures)
        (run-at-time 15 nil (lambda ()
                             (when (eq capture (gethash key my/emacs-everywhere-source-captures))
                               (remhash key my/emacs-everywhere-source-captures))))))
    args))

(defun my/emacs-everywhere-vivaldi-insert (_insert-selection)
  "Seed the buffer with text from its macOS source app."
  (let* ((id (and emacs-everywhere-current-app
                  (emacs-everywhere-app-id emacs-everywhere-current-app)))
         (file (and buffer-file-name (file-truename buffer-file-name)))
         (key (cons id file))
         (capture (gethash key my/emacs-everywhere-source-captures)))
    (remhash key my/emacs-everywhere-source-captures)
    (setq my/emacs-everywhere-return-target (plist-get capture :target)
          my/emacs-everywhere-return-title (plist-get capture :title)
          my/emacs-everywhere-return-process (plist-get capture :process)
          my/emacs-everywhere-return-window (plist-get capture :window)
          my/emacs-everywhere-browser-capture (plist-get capture :browser))
    (when-let* ((source-text
                 (or (plist-get capture :text)
                     (and id (my/emacs-everywhere-call-macos-script "selection" id)))))
      (insert source-text))
    (when (and (not (eq my/emacs-everywhere-browser-capture 'address))
               (eq major-mode 'org-mode)
               (emacs-everywhere-markdown-p)
               (executable-find "pandoc"))
      (apply #'call-process-region (point-min) (point-max) "pandoc" t t t
             emacs-everywhere-pandoc-md-args)
      (deactivate-mark)
      (goto-char (point-max)))
    (when (bound-and-true-p evil-local-mode)
      (evil-insert-state))))

(defun my/emacs-everywhere-restore-older-edit (id title original text)
  "Recover an older helper's selection failure in its verified source field."
  (let* ((process my/emacs-everywhere-helper-process)
         (capture (my/emacs-everywhere-helper-request process 1.4 :original original))
         (target (alist-get 'target capture))
         (source (alist-get 'text capture)))
    (when (and target (equal id (alist-get 'appID capture))
               (equal title (alist-get 'title capture)))
      (if (and (stringp source) (stringp original)
               (equal (string-trim-right source "\n+") (string-trim-right original "\n+")))
          (alist-get 'status (my/emacs-everywhere-helper-request
                              process 3.3 :target target :text text))
        (my/emacs-everywhere-helper-request process 1.4 :target target :text :null)
        nil))))

(defun my/emacs-everywhere-dispatch-return (id target title process paste text original window &optional retried)
  "Let Emacs process native window events while AeroSpace activates WINDOW."
  (let ((args (list id target title process paste text original))
        (program (and window (executable-find "aerospace"))))
    (if (not program)
        (apply #'my/emacs-everywhere-return args)
      (make-process
       :name "emacs-everywhere-focus" :noquery t :connection-type 'pipe
       :command (list program "focus" "--window-id" window)
       :sentinel (lambda (child _event)
                   (when (memq (process-status child) '(exit signal))
                     (apply #'run-at-time 0.08 nil #'my/emacs-everywhere-return
                            (append args (list (and (zerop (process-exit-status child)) window)
                                               retried)))))))))

(defun my/emacs-everywhere-return (id target title process paste text &optional original window retried)
  "Return focus after closing the client and deliver TEXT to the captured field."
  (let ((done (lambda (status)
                (my/emacs-everywhere-return-result status id target title process paste text original window retried))))
    (if target
        (progn
          (unless window (my/emacs-everywhere-call-macos-script "focus" id))
          (my/emacs-everywhere-request-async
           (or process (my/emacs-everywhere-start-helper)) 3.3
           (lambda (reply) (funcall done (alist-get 'status reply)))
           :target target :text (if paste text :null)))
      (funcall done (my/emacs-everywhere-call-macos-script
                     (if paste "focus-and-paste" "focus") id (or title ""))))))

(defun my/emacs-everywhere-return-result (status id target title process paste text original window retried)
  "Handle the native result once the browser has processed the edit."
  ;; A pre-upgrade helper can reject a valid whole-field selection. It
  ;; reports this before sending Paste, so a checked retry is safe here.
  (when (and paste original (equal status "selectionUnavailable")
             (not (eq process my/emacs-everywhere-helper-process)))
    (setq status (or (my/emacs-everywhere-restore-older-edit id title original text) status)))
  ;; Closing the popup can reselect Emacs after the manager acknowledges
  ;; its first focus request. This status is returned before sending input.
  (if (and paste window (not retried) (equal status "emacsFocused"))
      (run-at-time 0.15 nil #'my/emacs-everywhere-dispatch-return
                   id target title process paste text original window t)
    (when (and paste (not (equal status "pasted")))
      (message "Emacs Everywhere: %s. Your edit is on the clipboard"
               (pcase status
                 ("sourceChanged" "the source field changed while editing")
                 ("pasteUnconfirmed" "the browser did not confirm the replacement")
                 (_ (format "could not complete the paste (%s)" (or status "helper unavailable")))))))
  status)

(defun my/emacs-everywhere-browser-text ()
  "Prepare the text to paste while keeping the editable buffer intact."
  (if (eq my/emacs-everywhere-browser-capture 'address)
      (buffer-substring-no-properties (point-min) (point-max))
    (let ((group (prepare-change-group)))
      (unwind-protect
          (save-excursion
            (activate-change-group group)
            (run-hooks 'emacs-everywhere-final-hooks)
            (buffer-substring-no-properties (point-min) (point-max)))
        (cancel-change-group group)))))

(defun my/emacs-everywhere-finish-browser (finish id target title process original)
  "Copy the browser edit, close its frame, and restore the source field."
  (let* ((raw (my/emacs-everywhere-browser-text))
         (text (if (eq my/emacs-everywhere-browser-capture 'address)
                   (replace-regexp-in-string "[\r\n]+" " " (string-trim-right raw "[\r\n]+"))
                 raw))
         (frame (selected-frame))
         (window my/emacs-everywhere-return-window))
    (kill-new text)
    (gui-set-selection 'CLIPBOARD text)
    ;; Copy and conversion are complete. Let the package perform its normal
    ;; server cleanup without running its copy or paste handlers again.
    (funcall finish t)
    (when (and (frame-live-p frame) (frame-parameter frame 'emacs-everywhere-app))
      (delete-frame frame))
    ;; Returning synchronously leaves the native key event that closed this
    ;; frame on Emacs's stack. AppKit can activate its other frame on unwind.
    (run-at-time 0.2 nil #'my/emacs-everywhere-dispatch-return
                 id target title process t text original window)))

(defun my/emacs-everywhere-macos-finish (finish &optional abort)
  "Run FINISH before returning focus and optionally pasting to the source app."
  (let* ((id (and emacs-everywhere-mode emacs-everywhere-current-app
                  (emacs-everywhere-app-id emacs-everywhere-current-app)))
         (paste (and id (not abort) emacs-everywhere--paste-command
                     (frame-parameter nil 'emacs-everywhere-app)
                     (not (equal emacs-everywhere--contents (buffer-string)))))
         (target my/emacs-everywhere-return-target)
         (title my/emacs-everywhere-return-title)
         (process my/emacs-everywhere-return-process)
         (window my/emacs-everywhere-return-window)
         (text nil)
         (emacs-everywhere-final-hooks
          (if (and paste target (not my/emacs-everywhere-browser-capture))
              (append emacs-everywhere-final-hooks
                      (list (lambda () (setq text (buffer-substring-no-properties (point-min) (point-max))))))
            emacs-everywhere-final-hooks))
         (emacs-everywhere--window-focus-command nil))
    (if (and paste target my/emacs-everywhere-browser-capture)
        (my/emacs-everywhere-finish-browser finish id target title process emacs-everywhere--contents)
      (prog1 (funcall finish abort)
        (when id
          ;; Let any window events from deleting the frame settle first.
          (run-at-time 0.1 nil #'my/emacs-everywhere-dispatch-return id target title process paste text nil window))))))

(advice-add 'emacs-everywhere :around #'my/emacs-everywhere-launch)
(advice-add 'emacs-everywhere--app-info-osx :around #'my/emacs-everywhere-macos-app-info)
(advice-add 'emacs-everywhere-command-param :around #'my/emacs-everywhere-vivaldi-capture)
(advice-add 'emacs-everywhere-insert-selection :around #'my/emacs-everywhere-vivaldi-insert)
(advice-add 'emacs-everywhere-finish :around #'my/emacs-everywhere-macos-finish)
(add-hook 'kill-emacs-hook #'my/emacs-everywhere-stop-helper)
(ignore-errors (my/emacs-everywhere-start-helper))

(provide 'my-emacs-everywhere-vivaldi)
;;; my-emacs-everywhere-vivaldi.el ends here
