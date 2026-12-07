;;; magit-git-graph.el --- Git Graph display for native Magit logs -*- lexical-binding: t; -*-

;; Package-Requires: ((emacs "29.1") (magit "4.0"))
;; Version: 0.1.0
;; SPDX-License-Identifier: GPL-3.0-or-later

;;; Commentary:
;; Magit owns all text, sections, refs, commands, and history selection.
;; A pure Rust helper returns graph prefixes.  Only overlays are installed.
;; See README.md for building, supported views, and the compatibility contract.

;;; Code:
(require 'cl-lib)
(require 'json)
(require 'ansi-color)
(require 'magit-log)

(defgroup magit-git-graph nil
  "Display Git Graph lanes in native Magit log buffers."
  :group 'magit-log)

(defconst magit-git-graph--directory
  (file-name-directory (or load-file-name buffer-file-name))
  "Directory containing this extension and its helper.")

(defcustom magit-git-graph-executable
  (expand-file-name "helper/target/release/magit-git-graph-layout"
                    magit-git-graph--directory)
  "Path to the explicitly built layout helper."
  :type 'file)

(defcustom magit-git-graph-style "normal"
  "Graph characters, using Git Graph style names."
  :type '(choice (const "normal") (const "round") (const "bold")
                 (const "double") (const "ascii")))

(defcustom magit-git-graph-model "git-flow"
  "Branch model: git-flow, simple, none, or a Git Graph TOML filename.
Custom model files are read without changing Git Graph's configuration."
  :type '(choice (const "git-flow") (const "simple") (const "none") file))

(defcustom magit-git-graph-color t
  "Whether the graph uses the layout engine's branch colors."
  :type 'boolean)

(defcustom magit-git-graph-timeout 15
  "Maximum seconds for one metadata/layout request before native fallback."
  :type 'number)

(defvar-local magit-git-graph--overlays nil)
(defvar-local magit-git-graph--process nil)
(defvar-local magit-git-graph--timer nil)
(defvar-local magit-git-graph--generation 0)
(defvar-local magit-git-graph--native-graphs nil)
(defvar-local magit-git-graph--status "Disabled")
(defvar magit-git-graph-mode)

(defun magit-git-graph-status ()
  "Explain whether this buffer is decorated or using native Magit."
  (interactive)
  (message "Git Graph: %s" magit-git-graph--status))

;; The following two functions are the Magit-specific rendering adapter.
;; The washer exposes no graph-span metadata after insertion.  This read-only
;; before-advice records exact prefixes rather than guessing their boundaries
;; from subjects/labels.  It never changes washer arguments or native output.
(defun magit-git-graph--capture (style _args)
  "Record native graph prefixes before Magit washes STYLE log output."
  (when (and magit-git-graph-mode (eq major-mode 'magit-log-mode)
             (eq style 'log))
    (condition-case nil
        (progn
          (setq magit-git-graph--native-graphs (make-hash-table :test #'equal))
          (let ((raw (ansi-color-filter-apply
                      (buffer-substring-no-properties (point-min) (point-max))))
		(graphs magit-git-graph--native-graphs))
	    (with-temp-buffer
              (insert raw)
              (goto-char (point-min))
              (while (re-search-forward magit-log-heading-re nil t)
		(when-let* ((id (match-string-no-properties 1))
			    (graph (match-string-no-properties 4)))
		  (puthash id graph graphs))))))
      ;; This adapter must never prevent the original washer from running.
      (error (setq magit-git-graph--native-graphs nil)))))

(defun magit-git-graph--entries ()
  "Validate native sections and return their unmodified display spans.
Signal on any unfamiliar Magit rendering; callers retain native output."
  (let (entries)
    (dolist (section (oref magit-root-section children))
      (when (eq (oref section type) 'commit)
        (let* ((id (oref section value))
               (start (oref section start))
               (end (oref section end))
               (graph (and magit-git-graph--native-graphs
                           (gethash id magit-git-graph--native-graphs)))
               (prefix (concat id " " graph))
               (graph-start (+ start (length id) 1))
               (graph-end (+ start (length prefix)))
               (heading-end (save-excursion (goto-char start)
                                            (forward-line 1) (point))))
          (unless (and graph (not (string-empty-p graph))
                       ;; Nested lane expansion can put a backslash on the
                       ;; heading itself, as well as on continuation lines.
                       (string-match-p "\\`[-_/|\\\\*o<>. ]+\\'" graph)
                       (<= graph-end (1- heading-end))
                       (equal prefix (buffer-substring-no-properties start graph-end))
                       (eq section (magit-section-at start))
                       (null (oref section children))
                       (string-match-p "\\`[-_/|\\\\o<>. \n]*\\'"
                                       (buffer-substring-no-properties heading-end end)))
            (error "Unrecognized Magit commit/graph structure"))
          (push (list :id id :full-id nil :section section :start start :graph-start graph-start
                      :graph-end graph-end :heading-end heading-end :end end)
                entries))))
    (nreverse entries)))

(defun magit-git-graph--supported-p ()
  "Whether this view's topology can be rendered without changing semantics."
  (and (eq major-mode 'magit-log-mode)
       (not (file-remote-p default-directory))
       (null magit-buffer-log-files)
       (member "--graph" magit-buffer-log-args)
       (cl-every
        (lambda (arg)
          (or (member arg '("--graph" "--decorate" "--color"))
              (string-match-p
               "\\`\\(?:-n[0-9]+\\|--max-count=[0-9]+\\|++order=\\(?:topo\\|date\\|author-date\\)\\)\\'"
               arg)))
        magit-buffer-log-args)))

(defun magit-git-graph--clear ()
  "Remove only this extension's overlays."
  (mapc #'delete-overlay magit-git-graph--overlays)
  (setq magit-git-graph--overlays nil))

(defun magit-git-graph--cancel ()
  "Invalidate pending work and remove decoration."
  (cl-incf magit-git-graph--generation)
  (when (timerp magit-git-graph--timer) (cancel-timer magit-git-graph--timer))
  (setq magit-git-graph--timer nil)
  (when (process-live-p magit-git-graph--process)
    (delete-process magit-git-graph--process))
  (setq magit-git-graph--process nil)
  (magit-git-graph--clear))

(defun magit-git-graph--fingerprint ()
  "Return the input identity used to reject stale process results."
  (list (buffer-chars-modified-tick) major-mode default-directory
        (copy-tree magit-buffer-log-revisions) (copy-tree magit-buffer-log-args)
        (copy-tree magit-buffer-log-files) magit-root-section
        magit-git-graph-style magit-git-graph-model magit-git-graph-color))

(defun magit-git-graph--valid-p (generation fingerprint)
  "Whether GENERATION and FINGERPRINT still describe this buffer."
  (and magit-git-graph-mode (= generation magit-git-graph--generation)
       (equal fingerprint (magit-git-graph--fingerprint))))

(defun magit-git-graph--fallback (reason)
  "Keep native rendering and record REASON without interrupting Magit."
  (magit-git-graph--cancel)
  (setq magit-git-graph--status (concat "Native Magit: " reason)))

(defun magit-git-graph--spawn (command input generation fingerprint callback)
  "Run COMMAND with INPUT asynchronously, then call CALLBACK with stdout.
Discard results when GENERATION or FINGERPRINT is no longer current."
  (let* ((owner (current-buffer))
         (output (generate-new-buffer " *magit-git-graph-output*"))
         (stderr (generate-new-buffer " *magit-git-graph-stderr*"))
         (process
          (condition-case err
              (make-process
               :name "magit-git-graph" :buffer output :stderr stderr
               :command command :connection-type 'pipe :coding 'utf-8-unix :noquery t
               :sentinel
               (lambda (proc _event)
		 (when (memq (process-status proc) '(exit signal failed))
		   (unwind-protect
                       (when (buffer-live-p owner)
			 (with-current-buffer owner
			   (when (magit-git-graph--valid-p generation fingerprint)
                             (condition-case err
				 (if (= (process-exit-status proc) 0)
                                     (funcall callback (with-current-buffer output (buffer-string)))
				   (magit-git-graph--fallback "metadata or layout process failed"))
                               (error (magit-git-graph--fallback (error-message-string err)))))))
                     (when (buffer-live-p output) (kill-buffer output))
                     (when (buffer-live-p stderr) (kill-buffer stderr))))))
            (error
             (kill-buffer output)
             (kill-buffer stderr)
             (signal (car err) (cdr err))))))
    (setq magit-git-graph--process process)
    (process-send-string process input)
    (process-send-eof process)))

(defun magit-git-graph--refs ()
  "Read branch and peeled tag metadata in one Git call."
  (let (refs)
    (dolist (line (magit-git-lines "for-each-ref"
                                   "--format=%(objectname)%00%(*objectname)%00%(refname)"
                                   "refs/heads" "refs/remotes" "refs/tags"))
      (pcase (split-string line "\0")
        (`(,object ,peeled ,name)
         (let* ((tag (string-prefix-p "refs/tags/" name))
                (remote (string-prefix-p "refs/remotes/" name))
                (short (substring name (if remote 13 11))))
           (unless (string-suffix-p "/HEAD" name)
             (push `((id . ,(if (string-empty-p peeled) object peeled))
                     (name . ,(if tag (concat "tags/" (substring name 10)) short))
                     (kind . ,(cond (tag "tag") (remote "remote") (t "local"))))
                   refs))))))
    (vconcat (nreverse refs))))

(defun magit-git-graph--request (entries metadata)
  "Build a helper request from ENTRIES and batch METADATA."
  (let ((by-id (make-hash-table :test #'equal))
        (abbreviations (make-hash-table :test #'equal))
        (lengths (delete-dups (mapcar (lambda (e) (length (plist-get e :id))) entries)))
        commits)
    (dolist (line (split-string metadata "\n" t))
      (pcase (split-string line "\0")
        (`(,id ,parents ,summary)
         (puthash id `((id . ,id) (parents . ,(vconcat (split-string parents " " t)))
                       (summary . ,summary)) by-id))
        (_ (error "Unrecognized Git metadata"))))
    (maphash (lambda (full _value)
               (dolist (len lengths)
                 (let ((short (substring full 0 len)))
                   (puthash short (cons full (gethash short abbreviations)) abbreviations))))
             by-id)
    (dolist (entry entries)
      (let* ((short (plist-get entry :id))
             (matches (gethash short abbreviations)))
        (unless (= (length matches) 1) (error "Missing or ambiguous commit metadata"))
        (setf (plist-get entry :full-id) (car matches))
        (push (gethash (car matches) by-id) commits)))
    `((version . 1) (commits . ,(vconcat (nreverse commits)))
      (refs . ,(magit-git-graph--refs))
      (style . ,magit-git-graph-style)
      (model . ,magit-git-graph-model)
      ,@(unless (member magit-git-graph-model '("git-flow" "simple" "none"))
          `((model_toml . ,(with-temp-buffer
                             (insert-file-contents magit-git-graph-model)
                             (buffer-string))))))))

(defun magit-git-graph--color (index)
  "Convert an xterm color INDEX to a face foreground."
  (cond ((< index 16)
         (aref ["#000000" "#800000" "#008000" "#808000" "#000080" "#800080" "#008080" "#c0c0c0"
                "#808080" "#ff0000" "#00ff00" "#ffff00" "#0000ff" "#ff00ff" "#00ffff" "#ffffff"] index))
        ((>= index 232) (let ((v (+ 8 (* 10 (- index 232))))) (format "#%02x%02x%02x" v v v)))
        (t (let* ((n (- index 16)) (levels [0 95 135 175 215 255]))
             (format "#%02x%02x%02x" (aref levels (/ n 36))
                     (aref levels (% (/ n 6) 6)) (aref levels (% n 6)))))))

(defun magit-git-graph--face (index)
  "Use themed ANSI faces for basic colors and xterm RGB for larger INDEX."
  (if (< index 16)
      ;; ANSI color faces define BOTH foreground and background.  Inheriting
      ;; them would draw solid rectangles instead of graph glyphs.
      (let* ((face (aref [ansi-color-black ansi-color-red ansi-color-green ansi-color-yellow
					   ansi-color-blue ansi-color-magenta ansi-color-cyan ansi-color-white
					   ansi-color-bright-black ansi-color-bright-red ansi-color-bright-green
					   ansi-color-bright-yellow ansi-color-bright-blue ansi-color-bright-magenta
					   ansi-color-bright-cyan ansi-color-bright-white] index))
             (window (get-buffer-window (current-buffer) t))
             (frame (and window (window-frame window))))
        (list :foreground (or (face-foreground face frame t)
                              (magit-git-graph--color index))))
    `(:foreground ,(magit-git-graph--color index))))

(defun magit-git-graph--line (cells section)
  "Validate graph CELLS and build a display string belonging to SECTION."
  (unless (and (vectorp cells) (> (length cells) 0)) (error "Invalid graph cells"))
  (let ((text
         (mapconcat
          (lambda (cell)
            (let ((text (alist-get 'text cell)) (color (alist-get 'color cell)))
              (unless (and (stringp text)
                           (string-match-p "\\`[ ●○│─┼└┌┐┘┤├┴┬<>╰╭╮╯┃━╋┗┏┓┛┫┣┻┳║═╬╚╔╗╝╣╠╩╦*o|+.'-]*\\'" text)
                           (or (null color) (and (integerp color) (<= 0 color 255))))
                (error "Invalid graph character or color"))
              (if (and color magit-git-graph-color)
                  (propertize text 'face (magit-git-graph--face color)) text)))
          cells "")))
    (when (> (string-width text) 4096) (error "Graph too wide"))
    (propertize text 'magit-section section 'keymap (oref section keymap)
                'mouse-face 'magit-section-highlight)))

(defun magit-git-graph--overlay (start end &rest properties)
  "Create an owned overlay from START to END with PROPERTIES."
  (let ((overlay (make-overlay start end nil nil nil)))
    (push overlay magit-git-graph--overlays)
    (overlay-put overlay 'magit-git-graph t)
    (while properties (overlay-put overlay (pop properties) (pop properties)))
    overlay))

(defun magit-git-graph--apply (entries response)
  "Validate complete RESPONSE before decorating native ENTRIES."
  (let* ((data (json-parse-string response :object-type 'alist :null-object nil :false-object nil))
         (rows (alist-get 'rows data)) prepared)
    (unless (and (eql (alist-get 'version data) 1) (equal (alist-get 'status data) "ok")
                 (vectorp rows) (= (length rows) (length entries)))
      (error "%s" (or (alist-get 'message data) "Invalid layout response")))
    (cl-mapc
     (lambda (entry row)
       (unless (and (equal (alist-get 'id row) (plist-get entry :full-id))
                    (vectorp (alist-get 'lines row))
                    (<= 1 (length (alist-get 'lines row)) 256))
         (error "Layout rows do not match native commits"))
       (let* ((section (plist-get entry :section))
              (lines (mapcar (lambda (cells) (magit-git-graph--line cells section))
                             (alist-get 'lines row))))
         (push (list entry (concat (car lines) " ")
                     (and (cdr lines) (concat "\n" (mapconcat #'identity (cdr lines) "\n"))))
               prepared))) entries rows)
    (magit-git-graph--clear)
    (condition-case err
        (dolist (item (nreverse prepared))
          (pcase-let* ((`(,entry ,prefix ,connectors) item)
                       (start (plist-get entry :start))
                       (heading-end (plist-get entry :heading-end)))
            (magit-git-graph--overlay start (1+ start) 'before-string prefix)
            (magit-git-graph--overlay (plist-get entry :graph-start) (plist-get entry :graph-end)
                                      'invisible t)
            (when (< heading-end (plist-get entry :end))
              (magit-git-graph--overlay heading-end (plist-get entry :end) 'invisible t))
            (when connectors
              ;; Put connectors BEFORE the heading's newline.  An after-string
              ;; at heading-end is swallowed by the hidden native graph lines.
              ;; This anchor also keeps connector clicks on the owning commit.
              (magit-git-graph--overlay (1- heading-end) heading-end 'before-string connectors))))
      (error (magit-git-graph--clear) (signal (car err) (cdr err))))
    (when (timerp magit-git-graph--timer) (cancel-timer magit-git-graph--timer))
    (setq magit-git-graph--timer nil
          magit-git-graph--status (format "Decorated %d native commit sections" (length entries)))))

(defun magit-git-graph--refresh ()
  "Request graph decoration after Magit has finished refreshing this buffer."
  (magit-git-graph--cancel)
  (when magit-git-graph-mode
    (condition-case err
        (cond
         ((not (magit-git-graph--supported-p)) (magit-git-graph--fallback "unsupported log options or mode"))
         ((not (file-executable-p magit-git-graph-executable)) (magit-git-graph--fallback "build the layout helper (see README.md)"))
         (t
          (let* ((entries (magit-git-graph--entries))
                 (generation magit-git-graph--generation)
                 (fingerprint (magit-git-graph--fingerprint))
                 (owner (current-buffer)))
            (setq magit-git-graph--status "Waiting for graph layout")
            (if (null entries) (setq magit-git-graph--status "Empty native log")
              (setq magit-git-graph--timer
                    (run-at-time
                     magit-git-graph-timeout nil
                     (lambda ()
                       (when (buffer-live-p owner)
                         (with-current-buffer owner
                           ;; A changed option invalidates output, but must not
                           ;; exempt a hung process from its time limit.
                           (when (= generation magit-git-graph--generation)
                             (magit-git-graph--fallback "layout timed out")))))))
              (magit-git-graph--spawn
               (append (list (magit-git-executable-find magit-git-executable) "--no-pager")
                       magit-git-global-arguments
                       '("log" "--no-walk=unsorted" "--no-patch" "--no-show-signature"
                         "--no-notes" "--no-decorate" "--format=%H%x00%P%x00%s" "--stdin" "--"))
               (concat (mapconcat (lambda (e) (plist-get e :id)) entries "\n") "\n")
               generation fingerprint
               (lambda (metadata)
                 (let ((request (magit-git-graph--request entries metadata)))
                   (magit-git-graph--spawn
                    (list magit-git-graph-executable) (json-serialize request)
                    generation fingerprint
                    (lambda (response) (magit-git-graph--apply entries response))))))))))
      (error (magit-git-graph--fallback (error-message-string err))))))

;;;###autoload
(define-minor-mode magit-git-graph-mode
  "Display Git Graph geometry over this buffer's native Magit log.
No native text, sections, keymaps, or command arguments are replaced."
  :lighter nil :group 'magit-git-graph
  (if magit-git-graph-mode
      (progn
        (add-hook 'magit-refresh-buffer-hook #'magit-git-graph--refresh nil t)
        (add-hook 'kill-buffer-hook #'magit-git-graph--cancel nil t)
        (add-hook 'change-major-mode-hook #'magit-git-graph--cancel nil t)
        ;; A fresh native render is necessary to capture exact graph spans.
        ;; Mode hooks run before Magit's initial refresh; avoid nesting it.
        (when magit-root-section (magit-refresh-buffer)))
    (remove-hook 'magit-refresh-buffer-hook #'magit-git-graph--refresh t)
    (remove-hook 'kill-buffer-hook #'magit-git-graph--cancel t)
    (remove-hook 'change-major-mode-hook #'magit-git-graph--cancel t)
    (magit-git-graph--cancel)
    (setq magit-git-graph--status "Disabled")))

(defun magit-git-graph--turn-on ()
  "Enable decoration only in regular Magit log buffers."
  (when (eq major-mode 'magit-log-mode) (magit-git-graph-mode 1)))

;;;###autoload
(define-globalized-minor-mode global-magit-git-graph-mode
  magit-git-graph-mode magit-git-graph--turn-on
  :group 'magit-git-graph)

(advice-add 'magit-log-wash-log :before #'magit-git-graph--capture)

(defun magit-git-graph-unload-function ()
  "Remove all owned state before unloading the extension."
  (global-magit-git-graph-mode -1)
  (dolist (buffer (buffer-list))
    (with-current-buffer buffer
      (when magit-git-graph-mode (magit-git-graph-mode -1))))
  (advice-remove 'magit-log-wash-log #'magit-git-graph--capture)
  nil)

(provide 'magit-git-graph)
;;; magit-git-graph.el ends here
