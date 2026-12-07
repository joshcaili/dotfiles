;;; canvas-filter-query.el --- Canvas Tag Studio queries as a picker filter -*- lexical-binding: t; -*-

;;; Commentary:

;; A second filter for `dforderless-minifiles-relative-picker-mv-pick-one'
;; (see `dfm-secondary-filter'): the Gallery search language of the
;; Canvas Tag Studio Obsidian plugin (`canvas-filter').
;;
;; Query evaluation runs inside Obsidian through the official CLI.  Suggestions
;; use a session catalog in local Node processes, keeping them independent of
;; slow evaluations.  Both load the plugin's own source modules through
;; `canvas-filter-query.js', so completions and matches are the Gallery's:
;;
;; - Typing debounces an asynchronous evaluation.  The matching Entries'
;;   vault files become the picker's path predicate.  An invalid, half-typed
;;   query keeps the previous result and reports the error in the header.
;; - The Gallery's dropdown completions are a context-aware completion table
;;   displayed by Vertico.  Like the Gallery, typing opens the list, RET
;;   applies the selected completion (label and property completions keep
;;   the list open for the next step), and RET with nothing selected -- or
;;   C-RET at any time -- accepts the picker row.  C-SPC reopens the list.

;;; Code:

(require 'cl-lib)
(require 'json)
(require 'subr-x)
(require 'house-obsidian-sync)
(require 'dforderless-minifiles-relative-picker-mv)

(defvar vertico--input)
(defvar vertico--index)
(defvar vertico--candidates)
(declare-function vertico--exhibit "vertico" ())

(defgroup canvas-filter-query nil
  "Canvas Tag Studio queries as a picker filter."
  :group 'my/house-obsidian-sync)

(defcustom canvas-filter-query-plugin-directory
  (expand-file-name ".obsidian/plugins/canvas-filter/" my/house-obsidian-sync-vault-root)
  "Canvas Tag Studio plugin directory.
Its `src/' modules define the query language and its completions."
  :type 'directory)

(defcustom canvas-filter-query-debounce 0.25
  "Seconds after the last query edit before evaluating it."
  :type 'number)

(defcustom canvas-filter-query-completion-debounce 0.03
  "Seconds after the last edit before requesting query suggestions.
This is independent of the slower file-result evaluation."
  :type 'number)

(defcustom canvas-filter-query-local-completions t
  "Use Node and a session catalog for suggestions outside Obsidian.
The catalog is fetched once per picker session; matching and insertion use
the plugin's own completion module.  Without Node, use the Obsidian CLI."
  :type 'boolean)

(defcustom canvas-filter-query-completion-timeout 3
  "Seconds to wait for completions from Obsidian."
  :type 'number)

(defcustom canvas-filter-query-evaluation-timeout 20
  "Seconds to wait for a query evaluation from Obsidian."
  :type 'number)

(defconst canvas-filter-query--js-file
  (expand-file-name "canvas-filter-query.js"
                    (file-name-directory (or load-file-name buffer-file-name))))

(defvar canvas-filter-query-history nil)

(cl-defstruct (canvas-filter-query--session (:constructor canvas-filter-query--session-create))
  id timer process (generation 0) active memo applying
  completion-buffer completion-key completion-process completion-timer completion-deadline
  (completion-generation 0))

(defvar-local canvas-filter-query--data nil
  "`canvas-filter-query--session' of the query minibuffer.")

(cl-defstruct (canvas-filter-query--catalog (:constructor canvas-filter-query--catalog-create))
  file process deadline failed)
(defvar canvas-filter-query--catalogs (make-hash-table :test 'equal)
  "Local completion catalogs keyed by picker session id.")

;;; --- Obsidian transport ---------------------------------------------------

(defun canvas-filter-query--mtime (file)
  (if-let ((attributes (file-attributes file)))
      (format-time-string "%s.%N" (file-attribute-modification-time attributes))
    "0"))

(defun canvas-filter-query--code (request)
  "Return Obsidian eval code handing REQUEST to `canvas-filter-query.js'.
The module and the plugin sources it loads are re-required whenever either
file changes on disk, rather than staying cached until Obsidian restarts."
  (let* ((plugin (file-name-as-directory (expand-file-name canvas-filter-query-plugin-directory)))
         (version (concat (canvas-filter-query--mtime canvas-filter-query--js-file) ":"
                          (canvas-filter-query--mtime (expand-file-name "main.js" plugin))))
         (json (json-encode (cons (cons 'pluginDir plugin) request))))
    (concat
     "(async()=>{const F=" (json-encode canvas-filter-query--js-file)
     ",D=" (json-encode (concat plugin "src/"))
     ",V=" (json-encode version)
     ",K='__emacsCanvasFilterQuery';let h=globalThis[K];"
     "if(!h||h.v!==V){for(const k of Object.keys(require.cache)){if(k===F||k.startsWith(D))delete require.cache[k];}"
     "h={v:V,m:require(F)};globalThis[K]=h;}"
     "const r=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob('"
     (base64-encode-string (encode-coding-string json 'utf-8) t)
     "'),c=>c.charCodeAt(0))));"
     "return JSON.stringify(await h.m.handle(app,r));})()")))

(defun canvas-filter-query--start (request buffer sentinel)
  (if (alist-get 'catalogFile request)
      (let ((process (make-process
                      :name "canvas-filter-query local" :buffer buffer
                      :command (list "node" canvas-filter-query--js-file)
                      :coding 'utf-8-unix :connection-type 'pipe :noquery t
                      :sentinel sentinel)))
        (process-send-string process (json-encode request))
        (process-send-eof process)
        process)
    (canvas-filter-query--start-obsidian request buffer sentinel)))

(defun canvas-filter-query--start-obsidian (request buffer sentinel)
  (unless (executable-find my/house-obsidian-sync-cli-program)
    (error "Obsidian CLI `%s' is unavailable" my/house-obsidian-sync-cli-program))
  (make-process :name "canvas-filter-query" :buffer buffer
                :command (list my/house-obsidian-sync-cli-program
                               (concat "vault=" my/house-obsidian-sync-vault)
                               "eval" (concat "code=" (canvas-filter-query--code request)))
                :connection-type 'pipe :noquery t :sentinel sentinel))

(defun canvas-filter-query--response (process)
  "Return the decoded, successful response of finished PROCESS or signal."
  (let ((output (with-current-buffer (process-buffer process) (buffer-string))))
    (unless (zerop (process-exit-status process))
      (error "Obsidian CLI failed: %s" (string-trim output)))
    (let ((response (my/house-obsidian-sync--decode-response output)))
      (unless (my/house-obsidian-sync--field 'ok response)
        (error "%s" (or (my/house-obsidian-sync--field 'error response)
                        "Canvas Tag Studio query failed")))
      response)))

(defun canvas-filter-query--call (request timeout)
  "Send REQUEST to Obsidian and wait up to TIMEOUT seconds for its response."
  (let* ((buffer (generate-new-buffer " *canvas-filter-query*"))
         (process (canvas-filter-query--start request buffer #'ignore))
         (deadline (+ (float-time) timeout)))
    (unwind-protect
        (progn
          (while (and (process-live-p process) (< (float-time) deadline))
            (accept-process-output process 0.02 nil t))
          (when (process-live-p process)
            (error "Obsidian CLI timed out after %s seconds" timeout))
          (canvas-filter-query--response process))
      (when (process-live-p process) (delete-process process))
      (kill-buffer buffer))))

;;; --- Evaluation: the picker's path predicate --------------------------------

(defun canvas-filter-query--data-of (state)
  (or (dfm--state-secondary-data state)
      (setf (dfm--state-secondary-data state)
            (canvas-filter-query--session-create
             :id (format "%s-%s" (emacs-pid) (random most-positive-fixnum))))))

(defun canvas-filter-query--cancel (data)
  (cl-incf (canvas-filter-query--session-generation data))
  (when (timerp (canvas-filter-query--session-timer data))
    (cancel-timer (canvas-filter-query--session-timer data)))
  (setf (canvas-filter-query--session-timer data) nil)
  (when-let ((process (canvas-filter-query--session-process data)))
    (when (process-live-p process) (delete-process process))
    (when (buffer-live-p (process-buffer process)) (kill-buffer (process-buffer process))))
  (setf (canvas-filter-query--session-process data) nil))

(defun canvas-filter-query--path-predicate (paths)
  "Return a predicate matching the absolute forms of vault-relative PATHS."
  (let ((table (make-hash-table :test 'equal :size (max 16 (length paths)))))
    (dolist (path paths)
      (puthash (directory-file-name (expand-file-name path my/house-obsidian-sync-vault-root))
               t table))
    (lambda (path) (gethash path table))))

(defun canvas-filter-query--finished (state data generation process)
  (unwind-protect
      (when (and (= generation (canvas-filter-query--session-generation data))
                 (not (dfm--state-closing state)))
        (setf (canvas-filter-query--session-process data) nil
              (dfm--state-secondary-pending state) nil)
        (condition-case err
            (let* ((response (canvas-filter-query--response process))
                   (paths (my/house-obsidian-sync--field 'paths response)))
              (dfm-set-path-filter state (canvas-filter-query--path-predicate paths)
                                   (format "%d %s" (length paths)
                                           (if (= (length paths) 1) "file" "files"))))
          (error
           ;; Keep the last good predicate while a query is half-typed.
           (setf (dfm--state-secondary-status state) (error-message-string err))
           (dfm--filter-current state))))
    (when (buffer-live-p (process-buffer process))
      (kill-buffer (process-buffer process)))))

(defun canvas-filter-query--evaluate (state text)
  (let* ((data (canvas-filter-query--data-of state))
         (generation (canvas-filter-query--session-generation data)))
    (setf (canvas-filter-query--session-timer data) nil)
    (condition-case err
        (setf (canvas-filter-query--session-process data)
              (canvas-filter-query--start
               `((op . "evaluate") (query . ,text))
               (generate-new-buffer " *canvas-filter-query eval*")
               (lambda (process _event)
                 (when (memq (process-status process) '(exit signal))
                   (canvas-filter-query--finished state data generation process)))))
      (error (setf (dfm--state-secondary-status state) (error-message-string err)
                   (dfm--state-secondary-pending state) nil)
             (dfm--filter-current state)))))

(defun canvas-filter-query--changed (state text)
  "Debounce an evaluation of query TEXT for STATE, or clear an empty query."
  (let ((data (canvas-filter-query--data-of state)))
    (canvas-filter-query--cancel data)
    (if (string-blank-p text)
        (progn
          (setf (dfm--state-secondary-pending state) nil)
          (dfm-set-path-filter state nil nil))
      (dfm-set-secondary-status state "evaluating…" t)
      (setf (canvas-filter-query--session-timer data)
            (run-with-timer canvas-filter-query-debounce nil
                            #'canvas-filter-query--evaluate state text)))))

(defun canvas-filter-query--cleanup (state)
  (when-let ((data (dfm--state-secondary-data state)))
    (canvas-filter-query--cancel data)
    (canvas-filter-query--cancel-completion data)
    (canvas-filter-query--cancel-catalog data)
    (setf (canvas-filter-query--session-completion-buffer data) nil))
  (let ((text (string-trim (dfm--state-secondary-query state))))
    (unless (string-empty-p text)
      (add-to-history 'canvas-filter-query-history text))))

;;; --- Completions: a Vertico-displayed completion table ----------------------

(defun canvas-filter-query--cancel-catalog (data)
  "Dispose of DATA's catalog process and private temporary snapshot."
  (let* ((id (canvas-filter-query--session-id data))
         (catalog (gethash id canvas-filter-query--catalogs)))
    (remhash id canvas-filter-query--catalogs)
    (when catalog
      (when (timerp (canvas-filter-query--catalog-deadline catalog))
        (cancel-timer (canvas-filter-query--catalog-deadline catalog)))
      (when-let ((process (canvas-filter-query--catalog-process catalog)))
        (set-process-sentinel process #'ignore)
        (when (process-live-p process) (delete-process process))
        (when (buffer-live-p (process-buffer process)) (kill-buffer (process-buffer process))))
      (when-let ((file (canvas-filter-query--catalog-file catalog)))
        (delete-file file)))))

(defun canvas-filter-query--catalog-finished (data catalog process)
  "Save DATA's catalog response and resume the latest suggestion request."
  (unwind-protect
      (when (eq catalog (gethash (canvas-filter-query--session-id data)
                               canvas-filter-query--catalogs))
        (when (timerp (canvas-filter-query--catalog-deadline catalog))
          (cancel-timer (canvas-filter-query--catalog-deadline catalog)))
        (setf (canvas-filter-query--catalog-process catalog) nil
              (canvas-filter-query--catalog-deadline catalog) nil)
        (condition-case nil
            (let* ((response (canvas-filter-query--response process))
                   (json (my/house-obsidian-sync--field 'catalog response)))
              (unless (stringp json) (error "Missing completion catalog"))
              (setf (canvas-filter-query--catalog-file catalog)
                    (make-temp-file "canvas-filter-query-" nil ".json"))
              (let ((coding-system-for-write 'utf-8-unix))
                (write-region json nil (canvas-filter-query--catalog-file catalog) nil 'silent)))
          (error (setf (canvas-filter-query--catalog-failed catalog) t)))
        (when-let ((key (canvas-filter-query--session-completion-key data)))
          (unless (canvas-filter-query--session-completion-timer data)
            (canvas-filter-query--complete-start
             data (canvas-filter-query--session-completion-generation data) key))))
    (when (buffer-live-p (process-buffer process)) (kill-buffer (process-buffer process)))))

(defun canvas-filter-query--ensure-catalog (data)
  "Start fetching DATA's catalog once, independently of changing query text."
  (when (and canvas-filter-query-local-completions (executable-find "node"))
    (let ((id (canvas-filter-query--session-id data)))
      (or (gethash id canvas-filter-query--catalogs)
          (let ((catalog (canvas-filter-query--catalog-create))
                (output (generate-new-buffer " *canvas-filter-query catalog*")))
            (puthash id catalog canvas-filter-query--catalogs)
            (condition-case nil
                (setf (canvas-filter-query--catalog-process catalog)
                      (canvas-filter-query--start
                       `((op . "catalog") (session . ,id)) output
                       (lambda (process _event)
                         (when (memq (process-status process) '(exit signal))
                           (canvas-filter-query--catalog-finished data catalog process))))
                      (canvas-filter-query--catalog-deadline catalog)
                      (run-with-timer
                       canvas-filter-query-evaluation-timeout nil
                       #'canvas-filter-query--catalog-timed-out data catalog))
              (error (kill-buffer output)
                     (setf (canvas-filter-query--catalog-failed catalog) t)))
            catalog)))))

(defun canvas-filter-query--catalog-timed-out (data catalog)
  "Fall back to Obsidian if DATA's live CATALOG fetch expires."
  (let ((id (canvas-filter-query--session-id data)))
    (when (eq catalog (gethash id canvas-filter-query--catalogs))
      (canvas-filter-query--cancel-catalog data)
      (puthash id (canvas-filter-query--catalog-create :failed t) canvas-filter-query--catalogs)
      (when-let ((key (canvas-filter-query--session-completion-key data)))
        (canvas-filter-query--complete-start
         data (canvas-filter-query--session-completion-generation data) key)))))

(defun canvas-filter-query--completion-request (data request)
  "Route REQUEST through DATA's local catalog when it is available."
  (let ((catalog (gethash (canvas-filter-query--session-id data) canvas-filter-query--catalogs)))
    (if (and catalog (canvas-filter-query--catalog-file catalog)
             (not (canvas-filter-query--catalog-failed catalog)))
        (append request `((catalogFile . ,(canvas-filter-query--catalog-file catalog))
                          (pluginDir . ,canvas-filter-query-plugin-directory)))
      request)))

(defun canvas-filter-query--cancel-completion (data)
  "Cancel DATA's suggestion request without disturbing result evaluation."
  (cl-incf (canvas-filter-query--session-completion-generation data))
  (dolist (timer (list (canvas-filter-query--session-completion-timer data)
                       (canvas-filter-query--session-completion-deadline data)))
    (when (timerp timer) (cancel-timer timer)))
  (setf (canvas-filter-query--session-completion-timer data) nil
        (canvas-filter-query--session-completion-deadline data) nil
        (canvas-filter-query--session-completion-key data) nil
        (canvas-filter-query--session-memo data) nil)
  (when-let ((process (canvas-filter-query--session-completion-process data)))
    (set-process-sentinel process #'ignore)
    (when (process-live-p process) (delete-process process))
    (when (buffer-live-p (process-buffer process)) (kill-buffer (process-buffer process))))
  (setf (canvas-filter-query--session-completion-process data) nil))

(defun canvas-filter-query--completion-context (data &optional prefix)
  "Return DATA's current (TEXT CURSOR PREFIX) completion identity.
PREFIX is the token-prefix input supplied by the completion table."
  (when-let ((buffer (canvas-filter-query--session-completion-buffer data)))
    (when (buffer-live-p buffer)
      (with-current-buffer buffer
        (when (eq canvas-filter-query--data data)
          (let* ((text (minibuffer-contents-no-properties))
                 (cursor (max 0 (min (length text) (- (point) (minibuffer-prompt-end))))))
            (list text cursor (or prefix (substring text 0 cursor)))))))))

(defun canvas-filter-query--completion-current-p (data generation key)
  "Whether DATA still owns suggestion request GENERATION for KEY."
  (and (canvas-filter-query--session-active data)
       (= generation (canvas-filter-query--session-completion-generation data))
       (equal key (canvas-filter-query--session-completion-key data))
       (equal key (canvas-filter-query--completion-context data))))

(defun canvas-filter-query--completion-result (response)
  "Convert plugin RESPONSE to ordered candidates and their descriptors."
  (let ((descriptors (make-hash-table :test 'equal)) candidates)
    (dolist (item (my/house-obsidian-sync--field 'items response))
      (let* ((label (alist-get 'label item))
             (candidate (if (gethash label descriptors)
                            (format "%s [%s]" label (alist-get 'detail item)) label)))
        (unless (gethash candidate descriptors)
          (puthash candidate item descriptors)
          (push candidate candidates))))
    (list :from (my/house-obsidian-sync--field 'from response)
          :candidates (nreverse candidates) :descriptors descriptors)))

(defun canvas-filter-query--completion-error (data message)
  "Report a completion MESSAGE in DATA's owning picker, if still live."
  (when-let ((buffer (canvas-filter-query--session-completion-buffer data)))
    (when (buffer-live-p buffer)
      (with-current-buffer buffer
        (when (and dfm--state (not (dfm--state-closing dfm--state)))
          (dfm-set-secondary-status dfm--state message))))))

(defun canvas-filter-query--completion-finished (data generation key process)
  "Cache a completed suggestion PROCESS only for DATA's current input."
  (unwind-protect
      (when (canvas-filter-query--completion-current-p data generation key)
        (when (timerp (canvas-filter-query--session-completion-deadline data))
          (cancel-timer (canvas-filter-query--session-completion-deadline data)))
        (setf (canvas-filter-query--session-completion-process data) nil
              (canvas-filter-query--session-completion-deadline data) nil)
        (condition-case failure
            (setf (canvas-filter-query--session-memo data)
                  (cons key (canvas-filter-query--completion-result
                             (canvas-filter-query--response process))))
          (error
           ;; Memoize failure too: redisplay must not repeatedly spawn a failed request.
           (setf (canvas-filter-query--session-memo data) (cons key nil))
           (canvas-filter-query--completion-error data (error-message-string failure))))
        (canvas-filter-query--refresh-vertico
         (canvas-filter-query--session-completion-buffer data)))
    (when (buffer-live-p (process-buffer process)) (kill-buffer (process-buffer process)))))

(defun canvas-filter-query--completion-timed-out (data generation key process)
  "Stop an expired suggestion PROCESS without blocking keyboard input."
  (when (canvas-filter-query--completion-current-p data generation key)
    (set-process-sentinel process #'ignore)
    (when (process-live-p process) (delete-process process))
    (when (buffer-live-p (process-buffer process)) (kill-buffer (process-buffer process)))
    (setf (canvas-filter-query--session-completion-process data) nil
          (canvas-filter-query--session-completion-deadline data) nil
          (canvas-filter-query--session-memo data) (cons key nil))
    (canvas-filter-query--completion-error
     data (format "Obsidian completions timed out after %s seconds"
                  canvas-filter-query-completion-timeout))
    (canvas-filter-query--refresh-vertico
     (canvas-filter-query--session-completion-buffer data))))

(defun canvas-filter-query--complete-start (data generation key)
  "Start DATA's asynchronous suggestion request for GENERATION and KEY."
  (when (canvas-filter-query--completion-current-p data generation key)
    (setf (canvas-filter-query--session-completion-timer data) nil)
    (let ((catalog (canvas-filter-query--ensure-catalog data)))
      ;; The catalog callback resumes only the latest input.  Typing does not
      ;; cancel or restart the shared fetch, even before the first result.
      (unless (and catalog (canvas-filter-query--catalog-process catalog))
	(let ((output (generate-new-buffer " *canvas-filter-query complete*")))
	  (condition-case failure
              (let ((process
                     (canvas-filter-query--start
                      (canvas-filter-query--completion-request
                       data `((op . "complete") (text . ,(nth 0 key)) (cursor . ,(nth 1 key))
                              (session . ,(canvas-filter-query--session-id data))))
                      output
                      (lambda (process _event)
			(when (memq (process-status process) '(exit signal))
			  (canvas-filter-query--completion-finished data generation key process))))))
		(setf (canvas-filter-query--session-completion-process data) process
                      (canvas-filter-query--session-completion-deadline data)
                      (run-with-timer canvas-filter-query-completion-timeout nil
                                      #'canvas-filter-query--completion-timed-out
                                      data generation key process)))
            (error
             (kill-buffer output)
             (setf (canvas-filter-query--session-memo data) (cons key nil))
             (canvas-filter-query--completion-error data (error-message-string failure)))))))))

(defun canvas-filter-query--completions (data text)
  "Return cached suggestions for TEXT immediately; schedule missing results."
  (when (canvas-filter-query--session-active data)
    (when-let ((key (canvas-filter-query--completion-context data text)))
      (unless (equal key (canvas-filter-query--session-completion-key data))
        (canvas-filter-query--cancel-completion data)
        (setf (canvas-filter-query--session-completion-key data) key
              (canvas-filter-query--session-completion-timer data)
              (run-with-timer canvas-filter-query-completion-debounce nil
                              #'canvas-filter-query--complete-start data
                              (canvas-filter-query--session-completion-generation data) key)))
      (when (equal key (car (canvas-filter-query--session-memo data)))
        (cdr (canvas-filter-query--session-memo data))))))

(defun canvas-filter-query--token-end (suffix)
  "Return how far the query token at point extends into SUFFIX."
  (if (string-match "[[:space:]\"'=<>:{},()]" suffix) (match-beginning 0) (length suffix)))

(defun canvas-filter-query--annotate (data candidate)
  (when-let* ((result (cdr (canvas-filter-query--session-memo data)))
              (item (gethash candidate (plist-get result :descriptors)))
              (detail (alist-get 'detail item)))
    (concat "  " (propertize detail 'face 'completions-annotations))))

(defun canvas-filter-query--table (data)
  "Completion table over the Gallery completions for the token before point."
  (lambda (string _pred action)
    (pcase action
      ('metadata
       `(metadata (category . canvas-filter-query)
                  (display-sort-function . identity)
                  (cycle-sort-function . identity)
                  (annotation-function
                   . ,(lambda (candidate) (canvas-filter-query--annotate data candidate)))))
      (`(boundaries . ,suffix)
       `(boundaries ,(or (plist-get (canvas-filter-query--completions data string) :from)
                         (length string))
                    . ,(canvas-filter-query--token-end suffix)))
      ('t (copy-sequence (plist-get (canvas-filter-query--completions data string) :candidates)))
      ('nil string)
      (_ nil))))

;; The plugin already fuzzy-ranks candidates for the token; a normal
;; completion style would re-filter and re-sort them against the whole input.
(defun canvas-filter-query--style-try (string _table _pred point)
  (cons string point))

(defun canvas-filter-query--style-all (string table pred point)
  (let* ((before (substring string 0 point))
         (base (car (completion-boundaries before table pred "")))
         (all (all-completions before table pred)))
    (and all (nconc all base))))

(add-to-list 'completion-styles-alist
             '(canvas-filter-query-passthrough
               canvas-filter-query--style-try canvas-filter-query--style-all
               "Show Canvas Tag Studio completions in the plugin's own order."))

(defun canvas-filter-query--after-change (beg end _length)
  (when-let ((data canvas-filter-query--data))
    (ignore beg end)
    (unless (canvas-filter-query--session-applying data)
      (canvas-filter-query--cancel-completion data)
      (setf (canvas-filter-query--session-active data) t))))

(defun canvas-filter-query--refresh-vertico (&optional buffer)
  "Refresh suggestions in BUFFER without altering input, point, or focus."
  (with-current-buffer (or buffer (current-buffer))
    (when (boundp 'vertico--input) (setq vertico--input nil))
    (when-let ((window (active-minibuffer-window)))
      (when (and (eq (window-buffer window) (current-buffer))
                 (fboundp 'vertico--exhibit))
        (with-selected-window window
          (save-excursion (vertico--exhibit)))))))

(defun canvas-filter-query--completion-observe ()
  "Invalidate old suggestions when cursor movement changes their context."
  (when-let ((data canvas-filter-query--data))
    (when (canvas-filter-query--session-active data)
      (let ((key (canvas-filter-query--completion-context data)))
        (when key (canvas-filter-query--completions data (nth 2 key)))))))

(defun canvas-filter-query--selected-descriptor ()
  (when-let* ((data canvas-filter-query--data)
              ((canvas-filter-query--session-active data))
              ((bound-and-true-p vertico--input))
              ((>= vertico--index 0))
              (candidate (nth vertico--index vertico--candidates))
              ((equal (car (canvas-filter-query--session-memo data))
                      (canvas-filter-query--completion-context data)))
              (result (cdr (canvas-filter-query--session-memo data))))
    (gethash (substring-no-properties candidate) (plist-get result :descriptors))))

(defun canvas-filter-query-show-completions ()
  "Open the completion list for the query token before point."
  (interactive)
  (when-let ((data canvas-filter-query--data))
    (canvas-filter-query--cancel-completion data)
    (setf (canvas-filter-query--session-active data) t
          (canvas-filter-query--session-memo data) nil)
    (canvas-filter-query--refresh-vertico)))

(defun canvas-filter-query-complete-or-accept ()
  "Apply the selected completion like the Gallery, or accept the picker row."
  (interactive)
  (if-let ((descriptor (canvas-filter-query--selected-descriptor)))
      (let* ((data canvas-filter-query--data)
             (response (canvas-filter-query--call
                        (canvas-filter-query--completion-request
                         data `((op . "apply") (text . ,(minibuffer-contents-no-properties))
                                (cursor . ,(- (point) (minibuffer-prompt-end)))
                                (descriptor . ,descriptor)))
                        canvas-filter-query-completion-timeout)))
        (setf (canvas-filter-query--session-applying data) t)
        (unwind-protect
            (progn
              (delete-minibuffer-contents)
              (insert (my/house-obsidian-sync--field 'text response))
              (goto-char (min (point-max)
                              (+ (minibuffer-prompt-end)
                                 (my/house-obsidian-sync--field 'cursor response)))))
          (setf (canvas-filter-query--session-applying data) nil))
        ;; Label/property completions chain into the next step; values close.
        (canvas-filter-query--cancel-completion data)
        (setf (canvas-filter-query--session-active data) (alist-get 'chain descriptor)
              (canvas-filter-query--session-memo data) nil)
        (canvas-filter-query--refresh-vertico))
    (dfm-accept)))

(defvar canvas-filter-query-minibuffer-map
  (let ((map (make-sparse-keymap)))
    (dolist (binding '(("RET" . canvas-filter-query-complete-or-accept)
                       ("<return>" . canvas-filter-query-complete-or-accept)
                       ("C-<return>" . dfm-accept) ("C-c C-c" . dfm-accept)
                       ("C-SPC" . canvas-filter-query-show-completions)
                       ("C-c C-b" . dfm-back)
                       ("TAB" . dfm-toggle-focus) ("<tab>" . dfm-toggle-focus)
                       ("<backtab>" . dfm-toggle-filter-mode) ("S-TAB" . dfm-toggle-filter-mode)))
      (define-key map (kbd (car binding)) (cdr binding)))
    map)
  "Query minibuffer keys, layered over Vertico's map.")

(defun canvas-filter-query--read (state prompt initial)
  "Read STATE's query with Vertico-displayed completions, starting from INITIAL."
  (require 'vertico nil t)
  (let ((data (canvas-filter-query--data-of state)))
    (canvas-filter-query--cancel-completion data)
    (setf (canvas-filter-query--session-active data) nil
          (canvas-filter-query--session-memo data) nil)
    (canvas-filter-query--ensure-catalog data)
    (unwind-protect
        (minibuffer-with-setup-hook
            (lambda ()
              ;; Runs after Vertico's own setup, which replaces the local map.
              (setq-local canvas-filter-query--data data)
              (setf (canvas-filter-query--session-completion-buffer data) (current-buffer))
              (setq-local completion-styles '(canvas-filter-query-passthrough))
              (setq-local completion-category-overrides
                          '((canvas-filter-query (styles canvas-filter-query-passthrough))))
              (add-hook 'after-change-functions #'canvas-filter-query--after-change nil t)
              (add-hook 'post-command-hook #'canvas-filter-query--completion-observe nil t)
              (use-local-map (make-composed-keymap canvas-filter-query-minibuffer-map
                                                   (current-local-map))))
          (completing-read prompt (canvas-filter-query--table data) nil nil initial
                           'canvas-filter-query-history))
      (canvas-filter-query--cancel-completion data)
      (when-let ((buffer (canvas-filter-query--session-completion-buffer data)))
        (when (buffer-live-p buffer)
          (with-current-buffer buffer
            (remove-hook 'after-change-functions #'canvas-filter-query--after-change t)
            (remove-hook 'post-command-hook #'canvas-filter-query--completion-observe t)
            (setq canvas-filter-query--data nil))))
      (setf (canvas-filter-query--session-completion-buffer data) nil
            (canvas-filter-query--session-active data) nil))))

(defconst canvas-filter-query-dfm-filter
  (list :name "query"
        :read #'canvas-filter-query--read
        :changed #'canvas-filter-query--changed
        :cleanup #'canvas-filter-query--cleanup)
  "Canvas Tag Studio query filter for `dfm-secondary-filter'.")

(provide 'canvas-filter-query)
;;; canvas-filter-query.el ends here
