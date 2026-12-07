;;; opencode-ide-browser.el --- Asynchronous live and saved session browsers -*- lexical-binding: t; -*-
;;; Code:
(require 'tabulated-list)
(require 'opencode-ide-session)
(require 'opencode-ide-startup)
(declare-function evil-normal-state "evil-states" (&optional arg))
(declare-function evil-define-key* "evil-core" (state keymap key def &rest bindings))
(declare-function opencode-ide--get-working-directory "opencode-ide")
(declare-function opencode-ide--ensure-cli "opencode-ide")
(declare-function opencode-ide--generate-session-id "opencode-ide")
(declare-function opencode-ide--cleanup-session "opencode-ide")
(declare-function opencode-ide-mcp-create-session "opencode-ide-v2")
(declare-function opencode-ide-mcp-server-session-started "opencode-ide-mcp-server")
(declare-function opencode-ide-open-native "opencode-ide-native")
(declare-function opencode-ide-native-create "opencode-ide-native")
(declare-function opencode-ide-protocol-connect "opencode-ide-protocol")
(declare-function opencode-ide-mcp--sessions-for-project "opencode-ide-mcp")
(declare-function opencode-ide-native-stop "opencode-ide-native")
(declare-function opencode-ide-native-close "opencode-ide-native")
(declare-function opencode-ide-continue "opencode-ide")
(declare-function opencode-ide "opencode-ide")
(declare-function opencode-ide--display-buffer-in-side-window "opencode-ide")
(defcustom opencode-ide-browser-default-scope 'project
  "Remembered project scope for the session manager and saved history.
Changed and saved automatically when toggling scope with C-a."
  :type '(choice (const :tag "Current project" project)
                 (const :tag "All projects" all))
  :group 'opencode-ide)
(defvar-local opencode-ide-browser-kind 'history)
(defvar-local opencode-ide-browser-scope 'project)
(defvar-local opencode-ide-browser-origin-project nil)
(defvar-local opencode-ide-browser-backend nil)
(defvar-local opencode-ide-browser-lease nil)
(defvar-local opencode-ide-browser-generation 0)
(defvar-local opencode-ide-browser-query "")
(defvar-local opencode-ide-browser-next nil)
(defvar-local opencode-ide-browser-records nil)
(defvar-local opencode-ide-browser-request nil)
(defvar-local opencode-ide-browser-cancel-start nil)
(defvar-local opencode-ide-browser-preview-buffer nil)
(defvar-local opencode-ide-browser-overlay-frame nil)
(defvar-local opencode-ide-browser-return-window nil)
;; Remove the previous hints-only popup when reloading this implementation.
(remove-hook 'post-command-hook 'opencode-ide-browser-update-hints)
(remove-hook 'window-size-change-functions 'opencode-ide-browser-update-hints)
(when (boundp 'opencode-ide-browser-hints-frame)
  (let ((frame (symbol-value 'opencode-ide-browser-hints-frame)))
    (when (frame-live-p frame) (delete-frame frame))))
(defun opencode-ide-browser-release-overlay ()
  "Close this browser's child frame and restore its initiating window."
  (let ((frame opencode-ide-browser-overlay-frame)
        (window opencode-ide-browser-return-window))
    (setq opencode-ide-browser-overlay-frame nil
          opencode-ide-browser-return-window nil)
    (when (frame-live-p frame) (delete-frame frame))
    (when (window-live-p window)
      (select-frame-set-input-focus (window-frame window))
      (select-window window))))
(defun opencode-ide-browser-frame-deleted (frame)
  "Release the browser owned by externally deleted child FRAME."
  (dolist (buffer (buffer-list))
    (with-current-buffer buffer
      (when (eq opencode-ide-browser-overlay-frame frame)
        ;; FRAME is already being deleted; do not recursively delete it.
        (setq opencode-ide-browser-overlay-frame nil)
        (kill-buffer buffer)))))
(defun opencode-ide-browser-window-changed (frame)
  "Dismiss FRAME's browser if its child window no longer shows it."
  (dolist (buffer (buffer-list))
    (with-current-buffer buffer
      (when (and (eq opencode-ide-browser-overlay-frame frame)
                 (frame-live-p frame)
                 (not (eq (window-buffer (frame-root-window frame)) buffer)))
        (opencode-ide-browser-release-overlay)
        (kill-buffer buffer)))))
(add-hook 'delete-frame-functions #'opencode-ide-browser-frame-deleted)
(add-hook 'window-buffer-change-functions #'opencode-ide-browser-window-changed)
(defun opencode-ide-browser-quit ()
  "Dismiss the session picker and return to the previous window."
  (interactive)
  (if (frame-live-p opencode-ide-browser-overlay-frame)
      (kill-buffer (current-buffer))
    (quit-window t)))
(defun opencode-ide-browser-dismiss-overlay ()
  "Dismiss a graphical picker before opening the selected conversation."
  (when (frame-live-p opencode-ide-browser-overlay-frame)
    (opencode-ide-browser-quit)))
(defun opencode-ide-browser-display (buffer)
  "Display BUFFER in a focused, centered child frame on graphical displays."
  (if (not (display-graphic-p))
      (pop-to-buffer buffer '(display-buffer-pop-up-window))
    (let* ((parent (selected-frame))
           (origin (selected-window))
           (width (max 40 (min 112 (floor (* 0.9 (frame-width parent))))))
           (height (max 8 (min 26 (floor (* 0.75 (frame-height parent))))))
           (frame (make-frame
                   `((parent-frame . ,parent) (minibuffer . t)
                     (name . "OpenCode sessions")
                     (visibility . nil) (undecorated . t)
                     (no-accept-focus . nil) (no-focus-on-map . nil)
                     (skip-taskbar . t) (desktop-dont-save . t)
                     (internal-border-width . 10) (child-frame-border-width . 1)
                     (left-fringe . 0) (right-fringe . 0)
                     (menu-bar-lines . 0) (tool-bar-lines . 0) (tab-bar-lines . 0)
                     (vertical-scroll-bars . nil) (horizontal-scroll-bars . nil)
                     (width . ,width) (height . ,height)
                     (min-width . 40) (min-height . 8)
                     (user-position . t) (user-size . t)))))
      (with-current-buffer buffer
        (setq opencode-ide-browser-overlay-frame frame
              opencode-ide-browser-return-window origin
              mode-line-format '(" " (:eval (opencode-ide-browser-header)) " · close esc"))
        (let* ((project-width (max 10 (floor (* width 0.2))))
               (title-width (max 10 (- width project-width 16 18 8))))
          (setq tabulated-list-format
                `[("Project" ,project-width t) ("Title" ,title-width t)
                  ("State" 16 t) ("Updated" 18 opencode-ide-browser-time-less-p)]))
        (tabulated-list-init-header)
        (opencode-ide-browser-draw))
      (set-window-buffer (frame-root-window frame) buffer)
      (set-frame-position frame
                          (max 0 (/ (- (frame-pixel-width parent) (frame-pixel-width frame)) 2))
                          (max 0 (/ (- (frame-pixel-height parent) (frame-pixel-height frame)) 2)))
      (make-frame-visible frame)
      (select-frame-set-input-focus frame)
      (select-window (frame-root-window frame)))))
(defun opencode-ide-browser-release ()
  "Release requests and a browser-owned query backend only."
  (unwind-protect
      (progn
        (cl-incf opencode-ide-browser-generation)
        (when (opencode-ide-request-p opencode-ide-browser-request)
          (opencode-ide-protocol-cancel-request opencode-ide-browser-request))
        (when opencode-ide-browser-cancel-start
          (funcall opencode-ide-browser-cancel-start))
        (when (and opencode-ide-browser-lease opencode-ide-browser-backend
                   (eq (opencode-ide-mcp-session-frontend opencode-ide-browser-backend) 'query))
          (opencode-ide--cleanup-session opencode-ide-browser-backend)))
    ;; Backend cleanup must never leave an uncloseable child frame behind.
    (opencode-ide-browser-release-overlay)))
(define-derived-mode opencode-ide-browser-mode tabulated-list-mode "OpenCode-Sessions"
  "Manage sessions and saved conversations.
RET visits; P previews; C-r renames; C-d permanently deletes.
C-a toggles projects.
k stops the selected live instance; r and d also rename and delete.
H opens project history; c continues its most recent conversation; + starts new."
  (setq opencode-ide-browser-scope opencode-ide-browser-default-scope
        tabulated-list-format [("Project" 25 t) ("Title" 32 t) ("State" 22 t) ("Updated" 18 opencode-ide-browser-time-less-p)]
        tabulated-list-padding 2
        tabulated-list-sort-key '("Updated" . t))
  (tabulated-list-init-header)
  (add-hook 'kill-buffer-hook #'opencode-ide-browser-release nil t)
  (remove-hook 'kill-buffer-hook #'opencode-ide-browser-release-overlay t))
(define-key opencode-ide-browser-mode-map (kbd "<escape>") #'opencode-ide-browser-quit)
(define-key opencode-ide-browser-mode-map (kbd "C-g") #'opencode-ide-browser-quit)
(define-key opencode-ide-browser-mode-map (kbd "q") #'opencode-ide-browser-quit)
(define-key opencode-ide-browser-mode-map (kbd "g") #'opencode-ide-browser-refresh)
(define-key opencode-ide-browser-mode-map (kbd "/") #'opencode-ide-browser-search)
(define-key opencode-ide-browser-mode-map (kbd "n") #'opencode-ide-browser-more)
(define-key opencode-ide-browser-mode-map (kbd "P") #'opencode-ide-browser-preview)
(define-key opencode-ide-browser-mode-map (kbd "r") #'opencode-ide-browser-rename)
(define-key opencode-ide-browser-mode-map (kbd "d") #'opencode-ide-browser-delete)
(define-key opencode-ide-browser-mode-map (kbd "RET") #'opencode-ide-browser-visit)
(define-key opencode-ide-browser-mode-map (kbd "k") #'opencode-ide-browser-stop)
(define-key opencode-ide-browser-mode-map (kbd "H") #'opencode-ide-browser-history)
(define-key opencode-ide-browser-mode-map (kbd "c") #'opencode-ide-browser-continue)
(define-key opencode-ide-browser-mode-map (kbd "+") #'opencode-ide-browser-new)
(defun opencode-ide-browser-header ()
  "Show the same session action hints as the OpenCode CLI footer."
  (format "rename ctrl+r · delete ctrl+d · %s ctrl+a"
          (if (eq opencode-ide-browser-scope 'all) "current directory" "all projects")))
(defun opencode-ide-browser-toggle-scope ()
  "Toggle current-project and all-project sessions, retaining the search."
  (interactive)
  (setq opencode-ide-browser-scope (if (eq opencode-ide-browser-scope 'all) 'project 'all))
  (customize-save-variable 'opencode-ide-browser-default-scope opencode-ide-browser-scope)
  (opencode-ide-browser-refresh))
(define-key opencode-ide-browser-mode-map (kbd "C-r") #'opencode-ide-browser-rename)
(define-key opencode-ide-browser-mode-map (kbd "C-d") #'opencode-ide-browser-delete)
(define-key opencode-ide-browser-mode-map (kbd "C-a") #'opencode-ide-browser-toggle-scope)
(with-eval-after-load 'evil
  (evil-define-key* '(normal motion visual) opencode-ide-browser-mode-map
    (kbd "C-r") #'opencode-ide-browser-rename
    (kbd "C-d") #'opencode-ide-browser-delete
    (kbd "C-a") #'opencode-ide-browser-toggle-scope
    (kbd "<escape>") #'opencode-ide-browser-quit
    (kbd "C-g") #'opencode-ide-browser-quit
    "q" #'opencode-ide-browser-quit
    (kbd "RET") #'opencode-ide-browser-visit))
(defun opencode-ide-browser-updated (item)
  "Return ITEM's last activity in milliseconds, or nil."
  (let* ((time (plist-get item :time))
         (owner (opencode-ide-session-owner-by-id (plist-get item :id))))
    (or (alist-get 'updated time) (alist-get 'created time)
        (and owner (opencode-ide-mcp-session-last-used owner)
             (* 1000 (opencode-ide-mcp-session-last-used owner))))))
(defun opencode-ide-browser-relative-time (updated)
  "Format millisecond timestamp UPDATED as an elapsed age."
  (if (not (numberp updated)) "—"
    (let ((age (max 0 (- (float-time) (/ updated 1000.0)))))
      (if (< age 60) "just now"
        (let* ((unit (cond ((< age 3600) '(60 . "minute"))
                           ((< age 86400) '(3600 . "hour"))
                           (t '(86400 . "day"))))
               (count (floor (/ age (car unit)))))
          (format "%d %s%s ago" count (cdr unit) (if (= count 1) "" "s")))))))
(defun opencode-ide-browser-time-less-p (left right)
  "Compare LEFT and RIGHT using their numeric activity timestamps."
  (< (or (get-text-property 0 'opencode-updated (aref (cadr left) 3)) 0)
     (or (get-text-property 0 'opencode-updated (aref (cadr right) 3)) 0)))
(defun opencode-ide-browser-project ()
  "Return the selected row's project, falling back to the browser's project."
  (let ((item (cl-find (tabulated-list-get-id) opencode-ide-browser-records
                       :key (lambda (record) (plist-get record :id)) :test #'equal)))
    (file-name-as-directory
     (or (plist-get (plist-get item :location) :directory) default-directory))))
(defun opencode-ide-browser-project-action (command)
  "Run COMMAND in the selected project without inheriting a session backpointer."
  (let ((default-directory (opencode-ide-browser-project))
        (opencode-ide--session nil))
    (opencode-ide-browser-dismiss-overlay)
    (call-interactively command)))
(defun opencode-ide-browser-history ()
  "Browse saved conversations for the selected project."
  (interactive) (opencode-ide-browser-project-action #'opencode-ide-history))
(defun opencode-ide-browser-continue ()
  "Continue the selected project's most recently updated conversation."
  (interactive) (opencode-ide-browser-project-action #'opencode-ide-continue))
(defun opencode-ide-browser-new ()
  "Start a new conversation in the selected project."
  (interactive) (opencode-ide-browser-project-action #'opencode-ide))
(defun opencode-ide-browser-show-owner (owner)
  "Show OWNER's current view, preserving its frontend and draft."
  (opencode-ide-browser-dismiss-overlay)
  (let ((buffer (opencode-ide-mcp-session-buffer owner)))
    (if (buffer-live-p buffer)
        (select-window (opencode-ide--display-buffer-in-side-window buffer))
      (opencode-ide-open-native owner))))
(defun opencode-ide-browser-stop ()
  "Stop only the selected live instance; retain saved conversation history."
  (interactive)
  (let* ((id (or (tabulated-list-get-id) (user-error "Choose a conversation")))
         (owner (or (opencode-ide-session-owner-by-id id)
                    (user-error "This conversation has no live instance"))))
    (when (y-or-n-p (format "Stop OpenCode %s? Saved history is retained. " id))
      (opencode-ide-native-stop owner)
      (opencode-ide-browser-refresh))))
(defun opencode-ide-browser-row (item)
  "Build a display row for saved or attached ITEM."
  (let* ((id (plist-get item :id)) (owner (opencode-ide-session-owner-by-id id))
         (updated (opencode-ide-browser-updated item))
         (project (or (plist-get (plist-get item :location) :directory) "")))
    (list id (vector (abbreviate-file-name project) (or (plist-get item :title) id)
       (if owner (format "%s/%s" (opencode-ide-mcp-session-connection owner) (opencode-ide-mcp-session-execution owner)) "saved")
       (propertize (opencode-ide-browser-relative-time updated) 'opencode-updated updated)))))
(defun opencode-ide-browser-draw ()
  "Render cached rows only."
  (setq tabulated-list-entries (mapcar #'opencode-ide-browser-row opencode-ide-browser-records))
  (tabulated-list-print t)
  (setq mode-line-process (format " %d sessions%s" (length opencode-ide-browser-records) (if opencode-ide-browser-next " · n: more" ""))))
(defun opencode-ide-browser-fetch (&optional cursor)
  "Fetch a page, rejecting obsolete search callbacks."
  (let ((buffer (current-buffer)) (epoch opencode-ide-browser-generation)
        (backend opencode-ide-browser-backend))
    (setq opencode-ide-browser-request
      (opencode-ide-client-list-sessions backend
       (lambda (page error)
         (when (and (buffer-live-p buffer) (= epoch (buffer-local-value 'opencode-ide-browser-generation buffer)))
           (with-current-buffer buffer
             (if error (message "OpenCode history: %s" (opencode-ide-error-text error))
               (setq opencode-ide-browser-records
                     (cl-remove-duplicates (append (when cursor opencode-ide-browser-records) (plist-get page :items))
                       :key (lambda (record) (plist-get record :id)) :test #'equal)
                     opencode-ide-browser-next (plist-get page :next))
               (opencode-ide-browser-draw)))))
       :directory (when (eq opencode-ide-browser-scope 'project)
                    (directory-file-name (or opencode-ide-browser-origin-project default-directory)))
       :cursor cursor :search (unless (string-empty-p opencode-ide-browser-query) opencode-ide-browser-query)))))
(defun opencode-ide-browser-refresh ()
  "Refresh the current browser."
  (interactive)
  (cl-incf opencode-ide-browser-generation)
  (when (opencode-ide-request-p opencode-ide-browser-request)
    (opencode-ide-protocol-cancel-request opencode-ide-browser-request))
  (setq opencode-ide-browser-next nil)
  (if (not (eq opencode-ide-browser-kind 'buffers))
      (progn
        (setq opencode-ide-browser-records nil)
        (opencode-ide-browser-draw)
        (when (and opencode-ide-browser-backend (opencode-ide-mcp-session-v2-url opencode-ide-browser-backend))
          (opencode-ide-browser-fetch)))
    (setq opencode-ide-browser-records nil)
    (maphash (lambda (_instance-id instance)
      (when (and (opencode-ide-core-live-p instance) (not (eq (opencode-ide-mcp-session-frontend instance) 'query))
                 (or (eq opencode-ide-browser-scope 'all)
                     (equal (directory-file-name (opencode-ide-mcp-session-project-dir instance))
                            (directory-file-name (or opencode-ide-browser-origin-project default-directory)))))
        (let* ((id (opencode-ide-mcp-session-v2-id instance))
               (conversation (and id (opencode-ide-state-conversation (opencode-ide-session-init instance) id))))
          (when id (push (list :id id :title (or (and conversation (opencode-ide-conversation-state-title conversation)) id)
                     :model (and conversation (opencode-ide-conversation-state-model conversation))
                     :location (list :directory (opencode-ide-mcp-session-project-dir instance))) opencode-ide-browser-records))))) opencode-ide-mcp--sessions)
    (setq opencode-ide-browser-records
          (sort (cl-remove-if-not (lambda (record) (string-match-p (regexp-quote opencode-ide-browser-query) (format "%S" record))) opencode-ide-browser-records)
            (lambda (left right) (string-lessp (plist-get (plist-get left :location) :directory) (plist-get (plist-get right :location) :directory)))))
    (opencode-ide-browser-draw)))
(defun opencode-ide-browser-search (query)
  "Search with QUERY without enumerating every history page."
  (interactive (list (read-string "Search conversations: " opencode-ide-browser-query)))
  (setq opencode-ide-browser-query query) (opencode-ide-browser-refresh))
(defun opencode-ide-browser-more ()
  (interactive) (when opencode-ide-browser-next (opencode-ide-browser-fetch opencode-ide-browser-next)))
(defun opencode-ide-browser-instance (id)
  "Resolve the read backend for ID without changing any binding."
  (or (opencode-ide-session-owner-by-id id) opencode-ide-browser-backend (user-error "No backend")))
(defun opencode-ide-browser-preview ()
  "Preview recent history without attaching or interrupting a conversation."
  (interactive)
  (let* ((id (or (tabulated-list-get-id) (user-error "Choose a conversation")))
         (instance (opencode-ide-browser-instance id)) (browser (current-buffer))
         (epoch (cl-incf opencode-ide-browser-generation))
         (preview (get-buffer-create "*opencode history preview*")))
    (setq opencode-ide-browser-preview-buffer preview)
    (opencode-ide-client-list-messages instance id
     (lambda (page error)
       (when (and (buffer-live-p browser) (= epoch (buffer-local-value 'opencode-ide-browser-generation browser)))
         (with-current-buffer preview
           (let ((inhibit-read-only t))
             (erase-buffer) (insert (format "Conversation %s\n\n" id))
             (if error (insert (opencode-ide-error-text error))
               (dolist (message (reverse (plist-get page :items)))
                 (insert (format "%s\n%s\n\n" (opencode-ide-message-kind message)
                      (or (opencode-ide-message-text message)
                          (mapconcat (lambda (segment) (or (opencode-ide-segment-text segment) "")) (opencode-ide-message-segments message) "\n"))))))
             (goto-char (point-min)) (special-mode)))
         (display-buffer preview))) :limit 30)))
(defun opencode-ide-browser-rename ()
  (interactive)
  (let* ((id (or (tabulated-list-get-id) (user-error "Choose a conversation")))
         (browser (current-buffer))
         (record (cl-find id opencode-ide-browser-records
                          :key (lambda (item) (plist-get item :id)) :test #'equal)))
    (opencode-ide-client-rename-session (opencode-ide-browser-instance id) id (read-string "Title: " (plist-get record :title))
     (lambda (_result error) (if error (message "%s" (opencode-ide-error-text error))
                              (when-let* ((owner (opencode-ide-session-owner-by-id id)))
                                (opencode-ide-session-read-info owner id))
                              (when (buffer-live-p browser) (with-current-buffer browser (opencode-ide-browser-refresh))))))))
(defun opencode-ide-browser-selected-ids ()
  "Return unique session IDs touched by the region, or the current row.
A region ending at the beginning of a row does not include that row."
  (let* ((visual (and (bound-and-true-p evil-local-mode)
                      (eq (bound-and-true-p evil-state) 'visual)))
         (bounds (cond (visual (cons (bound-and-true-p evil-visual-beginning)
                                     (bound-and-true-p evil-visual-end)))
                       ((use-region-p) (cons (region-beginning) (region-end)))))
         ids)
    (if bounds
        (let ((end (cdr bounds)))
          (save-excursion
            (goto-char (car bounds))
            (beginning-of-line)
            (while (< (point) end)
              (when-let* ((id (tabulated-list-get-id))) (push id ids))
              (forward-line 1))))
      (when-let* ((id (tabulated-list-get-id))) (push id ids)))
    (or (delete-dups (nreverse ids)) (user-error "Choose a conversation"))))
(defun opencode-ide-browser-delete ()
  "Permanently delete selected session rows and their saved history.
Confirm the entire selection once.  Without a region, delete the current row."
  (interactive)
  (let* ((ids (opencode-ide-browser-selected-ids))
         ;; Freeze targets before confirmation, callbacks, or redraws move point.
         (targets
          (mapcar (lambda (id)
                    (let ((record (cl-find id opencode-ide-browser-records
                                          :key (lambda (item) (plist-get item :id)) :test #'equal)))
                      (list :id id :title (or (plist-get record :title) id)
                            :instance (opencode-ide-browser-instance id)
                            :owner (opencode-ide-session-owner-by-id id)))) ids))
         (browser (current-buffer)) (total (length targets))
         (pending targets) (deleted 0) failures owners)
    (when (yes-or-no-p
           (if (= total 1)
               (format "Permanently delete OpenCode session %s and all its history? "
                       (plist-get (car targets) :title))
             (format "Permanently delete these %d OpenCode sessions and all their history (%s)? "
                     total (mapconcat (lambda (target) (plist-get target :title)) targets "; "))))
      (when (and (bound-and-true-p evil-local-mode)
                 (eq (bound-and-true-p evil-state) 'visual))
        (evil-normal-state))
      (deactivate-mark)
      (cl-labels
          ((finish ()
             ;; Defer owner cleanup so deleting a backend's own session cannot
             ;; stop the transport needed by later requests in this batch.
             (dolist (owner (delete-dups owners)) (opencode-ide-native-close owner))
             (when (and (> deleted 0) (buffer-live-p browser))
               (with-current-buffer browser (opencode-ide-browser-refresh)))
             (if failures
                 (message "Deleted %d/%d OpenCode sessions; failed: %s" deleted total
                          (string-join (nreverse failures) "; "))
               (message "Deleted %d OpenCode session%s" deleted (if (= deleted 1) "" "s"))))
           (next ()
             (if (not pending) (finish)
               (let* ((target (pop pending)) (id (plist-get target :id)))
                 (opencode-ide-client-delete-session
                  (plist-get target :instance) id
                  (lambda (_result error)
                    (if error
                        (push (format "%s: %s" (plist-get target :title)
                                      (opencode-ide-error-text error)) failures)
                      (cl-incf deleted)
                      (when-let* ((owner (plist-get target :owner))) (push owner owners)))
                    (next)))))))
        (next)))))
(defun opencode-ide-browser-visit ()
  "Visit an existing owner, or promote the query backend after binding."
  (interactive)
  (let* ((id (or (tabulated-list-get-id) (user-error "Choose a conversation")))
         (owner (opencode-ide-session-owner-by-id id)) (browser (current-buffer))
         (backend opencode-ide-browser-backend))
    (if owner (opencode-ide-browser-show-owner owner)
      (unless (eq (opencode-ide-mcp-session-frontend backend) 'query)
        (setq backend (opencode-ide-browser-query-backend (opencode-ide-mcp-session-project-dir backend))
              opencode-ide-browser-backend backend opencode-ide-browser-lease t))
      (opencode-ide-session-prepare-async backend
       (lambda (_prepared failure)
         (when (buffer-live-p browser)
           (if failure (message "%s" failure)
             (opencode-ide-session-resume backend id
              (lambda (instance error)
                (when (buffer-live-p browser)
                  (with-current-buffer browser
                    (if error (message "%s" (opencode-ide-error-text error))
                      (setq opencode-ide-browser-lease nil)
                      (unless (eq instance backend) (opencode-ide--cleanup-session backend))
                      (setf (opencode-ide-mcp-session-frontend instance) 'native)
                      (opencode-ide-browser-dismiss-overlay)
                      (opencode-ide-open-native instance)))))))))))))
(defun opencode-ide-browser-query-backend (directory)
  "Lease a bufferless instance excluded from normal project targeting."
  (unless (opencode-ide--ensure-cli) (user-error "OpenCode executable unavailable"))
  (let ((backend (opencode-ide-mcp-create-session directory (opencode-ide--generate-session-id directory) "history")))
    (opencode-ide-mcp-server-session-started (opencode-ide-mcp-session-session-id backend) directory nil)
    (setf (opencode-ide-mcp-session-frontend backend) 'query) backend))
(defun opencode-ide-browser-open (kind)
  "Open KIND browser; history leases a private read backend if needed."
  (let* ((directory (opencode-ide--get-working-directory))
         (source opencode-ide--session)
         (buffer (generate-new-buffer (format "*opencode %s*" kind))))
    (with-current-buffer buffer
      (opencode-ide-browser-mode)
      (setq opencode-ide-browser-kind kind default-directory directory
            opencode-ide-browser-origin-project directory
            opencode-ide-browser-scope (if (eq kind 'buffers) 'all opencode-ide-browser-default-scope))
      (if (eq kind 'buffers) (opencode-ide-browser-refresh)
        (let ((backend (or source (car (opencode-ide-mcp--sessions-for-project directory)))))
          (unless backend
            (setq backend (opencode-ide-browser-query-backend directory))
            (setq opencode-ide-browser-lease t))
          (setq opencode-ide-browser-backend backend
                opencode-ide-browser-cancel-start
                (opencode-ide-session-prepare-async backend
                 (lambda (_instance error)
                   (when (buffer-live-p buffer)
                     (with-current-buffer buffer
                       (if error (message "%s" error) (opencode-ide-browser-refresh))))))))))
    (opencode-ide-browser-display buffer) buffer))
(defun opencode-ide-status ()
  "Manage saved OpenCode conversations, including their live state."
  (interactive) (opencode-ide-browser-open 'status))
(defalias 'opencode-ide-manage-sessions #'opencode-ide-status)
(defun opencode-ide-session-buffer-list () (interactive) (opencode-ide-browser-open 'buffers))
(defun opencode-ide-history () (interactive) (opencode-ide-browser-open 'history))
(defun opencode-ide-browser-update (_kind _instance _event)
  "Refresh live dashboards from shared notifications without HTTP."
  (dolist (buffer (buffer-list))
    (with-current-buffer buffer
      (when (derived-mode-p 'opencode-ide-browser-mode)
        (if (eq opencode-ide-browser-kind 'buffers)
            (opencode-ide-browser-refresh)
          (opencode-ide-browser-draw))))))
(add-hook 'opencode-ide-session-event-hook #'opencode-ide-browser-update)
(provide 'opencode-ide-browser)
