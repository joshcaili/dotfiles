;;; canvas-filter-query-test.el --- Second picker filter tests -*- lexical-binding: t; -*-
(require 'ert)
(require 'cl-lib)
(require 'canvas-filter-query)

(defmacro canvas-filter-query-test--tree (&rest body)
  (declare (indent 0))
  `(let* ((root (file-name-as-directory (make-temp-file "cfq-test-" t)))
          (state (dfm--make root (selected-window)))
          (buffer (dfm--state-buffer state)))
     (unwind-protect
         (save-window-excursion
           (cl-letf (((symbol-function 'minifiles--avatar-p) (lambda (&rest _) nil))
                     ((symbol-function 'minifiles--icon) (lambda (&rest _) "")))
             ,@body))
       (dfm--cleanup state)
       (delete-directory root t))))

(defun canvas-filter-query-test--file (root name)
  (let ((path (concat root name)))
    (make-directory (file-name-directory path) t)
    (write-region "test" nil path nil 'silent)
    path))

(defun canvas-filter-query-test--rows (buffer)
  (with-current-buffer buffer
    (let (rows)
      (save-excursion
        (goto-char (point-min))
        (while (< (point) (point-max))
          (when-let ((path (minifiles--current-path))) (push path rows))
          (forward-line 1)))
      (nreverse rows))))

(ert-deftest dfm-render-requires-both-names-and-path-filter ()
  (canvas-filter-query-test--tree
    (let ((a1 (canvas-filter-query-test--file root "alpha-1"))
          (a2 (canvas-filter-query-test--file root "alpha-2"))
          (b (canvas-filter-query-test--file root "beta")))
      (setf (dfm--state-path-filter state) (lambda (path) (member path (list a2 b))))
      (dfm--render state (list a1 a2 b) (dfm--compile-query "alpha"))
      (should (equal (list a2) (canvas-filter-query-test--rows buffer)))
      (dfm--render state (list a1 a2 b) nil)
      (should (equal (list a2 b) (canvas-filter-query-test--rows buffer))))))

(ert-deftest dfm-prompt-shows-inactive-filter-only-when-it-has-text ()
  (canvas-filter-query-test--tree
    (setf (dfm--state-secondary state) canvas-filter-query-dfm-filter)
    (should (equal "Move sources: " (substring-no-properties (dfm--prompt state))))
    (setf (dfm--state-secondary-query state) ":Tag{name:x}")
    (should (equal "[query: :Tag{name:x}] Move sources: "
                   (substring-no-properties (dfm--prompt state))))
    (setf (dfm--state-filter-mode state) 'secondary)
    (should (equal "Move sources (query): " (substring-no-properties (dfm--prompt state))))
    (setf (dfm--state-query state) "  ")
    (should (equal "Move sources (query): " (substring-no-properties (dfm--prompt state))))
    (setf (dfm--state-query state) "notes")
    (should (equal "[names: notes] Move sources (query): "
                   (substring-no-properties (dfm--prompt state))))
    (setf (dfm--state-stage state) 'destination (dfm--state-filter-mode state) 'names)
    (should (equal "[query: :Tag{name:x}] Move to directory: "
                   (substring-no-properties (dfm--prompt state))))))

(ert-deftest dfm-backtab-opens-without-second-filter ()
  (canvas-filter-query-test--tree
    (let ((dfm--current state) thrown)
      (setf (dfm--state-reading state) t)
      (with-current-buffer buffer
        (setq thrown (catch 'dfm-event (dfm-backtab) 'none)))
      (should (eq 'open (car-safe thrown))))))

(ert-deftest dfm-pick-one-s-tab-switches-filters-and-keeps-both-texts ()
  (require 'dforderless)
  (let* ((root (file-name-as-directory (make-temp-file "cfq-pick-" t)))
         (file (canvas-filter-query-test--file root "a.txt"))
         (modes nil) (step 0)
         (dfm-secondary-filter (list :name "query" :read #'ignore :changed #'ignore)))
    (unwind-protect
        (cl-letf (((symbol-function 'minifiles--avatar-p) (lambda (&rest _) nil))
                  ((symbol-function 'minifiles--icon) (lambda (&rest _) ""))
                  ((symbol-function 'dfm--read-event)
                   (lambda (picker)
                     (push (dfm--state-filter-mode picker) modes)
                     (pcase (cl-incf step)
                       (1 (setf (dfm--state-query picker) "a") 'toggle-filter)
                       (2 (setf (dfm--state-secondary-query picker) ":Tag") 'toggle-filter)
                       (3 (should (equal "a" (dfm--state-query picker)))
                          (should (equal ":Tag" (dfm--state-secondary-query picker)))
                          'quit)))))
          (should-not (dforderless-minifiles-relative-picker-mv-pick-one root 'source))
          (should (equal '(names secondary names) (nreverse modes))))
      (ignore file)
      (delete-directory root t))))

(ert-deftest canvas-filter-query-path-predicate-uses-vault-root ()
  (let* ((my/house-obsidian-sync-vault-root "/vault/")
         (match (canvas-filter-query--path-predicate '("House/box" "notes/a.md"))))
    (should (funcall match "/vault/House/box"))
    (should (funcall match "/vault/notes/a.md"))
    (should-not (funcall match "/vault/House"))
    (should-not (funcall match "/elsewhere/notes/a.md"))))

(defmacro canvas-filter-query-test--completion (&rest body)
  "Run BODY with an owned completion buffer and an explicit input key."
  (declare (indent 0))
  `(let* ((data (canvas-filter-query--session-create :id "t" :active t))
          (owner (generate-new-buffer " *cfq-completion-owner*"))
          (key '("x AND Alpha}" 8 "x AND Al"))
          (canvas-filter-query-local-completions nil)
          (canvas-filter-query-completion-debounce 0))
     (setf (canvas-filter-query--session-completion-buffer data) owner)
     (with-current-buffer owner (setq-local canvas-filter-query--data data))
     (unwind-protect
         (cl-letf (((symbol-function 'canvas-filter-query--completion-context)
                    (lambda (_data &optional prefix)
                      (if prefix (list (nth 0 key) (nth 1 key) prefix) key)))
                   ((symbol-function 'canvas-filter-query--call)
                    (lambda (&rest _) (ert-fail "Automatic completion blocked on Obsidian"))))
           ,@body)
       (canvas-filter-query--cancel-completion data)
       (when (buffer-live-p owner) (kill-buffer owner)))))

(defun canvas-filter-query-test--wait-completion (data)
  "Wait for a fake asynchronous completion request, failing on a leak."
  (let ((deadline (+ (float-time) 3)))
    (while (and (or (canvas-filter-query--session-completion-timer data)
                    (canvas-filter-query--session-completion-process data))
                (< (float-time) deadline))
      (accept-process-output nil 0.01)))
  (should-not (canvas-filter-query--session-completion-process data))
  (should-not (canvas-filter-query--session-completion-timer data)))

(ert-deftest canvas-filter-query-table-uses-token-boundaries-and-plugin-order ()
  (canvas-filter-query-test--completion
    (let ((table (canvas-filter-query--table data)) requests)
      (cl-letf (((symbol-function 'canvas-filter-query--start)
                 (lambda (request buffer sentinel)
                   (push request requests)
                   (make-process
                    :name "cfq-fake-complete" :buffer buffer :noquery t
                    :command '("printf" "=> {\"ok\":true,\"from\":5,\"items\":[{\"label\":\"Zed\",\"detail\":\"person\"},{\"label\":\"Alpha\",\"detail\":\"Tag\"},{\"label\":\"Alpha\",\"detail\":\"person\"}]}")
                    :sentinel sentinel))))
        ;; The completion table never waits for a process, even on its first call.
        (should (equal '(8 . 3) (completion-boundaries "x AND Al" table nil "pha}")))
        (should-not (all-completions "x AND Al" table nil))
        (should-not requests)
        (canvas-filter-query-test--wait-completion data)
        (should (equal '(5 . 3) (completion-boundaries "x AND Al" table nil "pha}")))
        (should (equal '("Zed" "Alpha" "Alpha [person]")
                       (all-completions "x AND Al" table nil)))
        (should (= 1 (length requests)))
        (should (equal "x AND Alpha}" (alist-get 'text (car requests))))
        (should (= 8 (alist-get 'cursor (car requests))))
        (should (equal "  person"
                       (substring-no-properties
                        (canvas-filter-query--annotate data "Alpha [person]"))))
        (setf (canvas-filter-query--session-active data) nil)
        (should-not (all-completions "x AND Alp" table nil))))))

(ert-deftest canvas-filter-query-completion-context-includes-suffix-and-cursor ()
  (with-temp-buffer
    (insert "alpha beta")
    (goto-char 6)
    (let ((data (canvas-filter-query--session-create)))
      (setq-local canvas-filter-query--data data)
      (setf (canvas-filter-query--session-completion-buffer data) (current-buffer))
      (cl-letf (((symbol-function 'minibuffer-contents-no-properties) #'buffer-string)
                ((symbol-function 'minibuffer-prompt-end) (lambda () 1)))
        (should (equal (canvas-filter-query--completion-context data)
                       '("alpha beta" 5 "alpha")))
        (goto-char 7)
        (should (equal (canvas-filter-query--completion-context data)
                       '("alpha beta" 6 "alpha ")))))))

(ert-deftest canvas-filter-query-obsolete-completion-cannot-replace-newer-input ()
  (canvas-filter-query-test--completion
    (let ((processes nil) callbacks)
      (cl-letf (((symbol-function 'canvas-filter-query--start)
                 (lambda (_request buffer sentinel)
                   (let ((process (make-pipe-process :name "cfq-held-complete" :buffer buffer :noquery t)))
                     (push process processes)
                     (push sentinel callbacks)
                     process)))
                ((symbol-function 'canvas-filter-query--response)
                 (lambda (_) '((ok . t) (from . 0) (items ((label . "obsolete")))))))
        (canvas-filter-query--completions data (nth 2 key))
        (canvas-filter-query--complete-start
         data (canvas-filter-query--session-completion-generation data) key)
        (let ((old (car processes))
              (old-key key)
              (old-generation (canvas-filter-query--session-completion-generation data)))
          (setq key '("x AND beta" 10 "x AND beta"))
          (canvas-filter-query--completions data (nth 2 key))
          (should-not (process-live-p old))
          (canvas-filter-query--completion-finished data old-generation old-key old)
          (should-not (canvas-filter-query--session-memo data))
          (should (equal key (canvas-filter-query--session-completion-key data))))
        (dolist (process processes) (when (process-live-p process) (delete-process process)))))))

(ert-deftest canvas-filter-query-completion-cancel-does-not-cancel-evaluation ()
  (canvas-filter-query-test--completion
    (let ((evaluation (make-pipe-process :name "cfq-evaluation" :noquery t))
          (generation (canvas-filter-query--session-generation data)))
      (unwind-protect
          (progn
            (setf (canvas-filter-query--session-process data) evaluation)
            (canvas-filter-query--completions data (nth 2 key))
            (canvas-filter-query--cancel-completion data)
            (should (process-live-p evaluation))
            (should (= generation (canvas-filter-query--session-generation data)))
            (should-not (canvas-filter-query--session-completion-timer data)))
        (delete-process evaluation)))))

(ert-deftest canvas-filter-query-completion-timeout-cleans-up-without-waiting ()
  (canvas-filter-query-test--completion
    (let ((canvas-filter-query-completion-timeout 0.01))
      (cl-letf (((symbol-function 'canvas-filter-query--start)
                 (lambda (_request buffer _sentinel)
                   (make-pipe-process :name "cfq-held-complete" :buffer buffer :noquery t))))
        (canvas-filter-query--completions data (nth 2 key))
        (canvas-filter-query-test--wait-completion data)
        (should-not (canvas-filter-query--session-completion-deadline data))
        (should (equal key (car (canvas-filter-query--session-memo data))))))))

(ert-deftest canvas-filter-query-stale-descriptor-is-never-applied ()
  (require 'vertico)
  (canvas-filter-query-test--completion
    (with-current-buffer owner
      (let ((vertico--input '("x AND Alpha}" . 8))
            (vertico--index 0)
            (vertico--candidates '("Alpha"))
            (descriptors (make-hash-table :test 'equal)))
        (puthash "Alpha" '((label . "Alpha")) descriptors)
        (setf (canvas-filter-query--session-memo data)
              (cons key (list :descriptors descriptors)))
        (should (canvas-filter-query--selected-descriptor))
        (setq key '("x AND beta" 10 "x AND beta"))
        (should-not (canvas-filter-query--selected-descriptor))))))

(ert-deftest canvas-filter-query-dead-owner-discards-completion-and-cancels-cleanly ()
  (let* ((data (canvas-filter-query--session-create :active t))
         (owner (generate-new-buffer " *cfq-dead-owner*"))
         (key '("a" 1 "a")))
    (setf (canvas-filter-query--session-completion-buffer data) owner
          (canvas-filter-query--session-completion-key data) key)
    (kill-buffer owner)
    (should-not (canvas-filter-query--completion-current-p data 0 key))
    (canvas-filter-query--cancel-completion data)
    (should-not (canvas-filter-query--session-completion-key data))))

(ert-deftest canvas-filter-query-completion-refresh-preserves-input-point-and-focus ()
  (require 'vertico)
  (save-window-excursion
    (let ((owner (generate-new-buffer " *cfq-refresh-owner*"))
          (other (generate-new-buffer " *cfq-refresh-other*")))
      (unwind-protect
          (progn
            (delete-other-windows)
            (switch-to-buffer owner)
            (insert "unchanged input")
            (goto-char 4)
            (let* ((owner-window (selected-window))
                   (other-window (split-window-below)))
              (set-window-buffer other-window other)
              (select-window other-window)
              (cl-letf (((symbol-function 'active-minibuffer-window) (lambda () owner-window))
                        ((symbol-function 'vertico--exhibit)
                         (lambda ()
                           (should (eq (selected-window) owner-window))
                           ;; Even a UI redraw that moves point must not move the user's caret.
                           (goto-char (point-max)))))
                (canvas-filter-query--refresh-vertico owner))
              (should (eq (selected-window) other-window))
              (with-current-buffer owner
                (should (= (point) 4))
                (should (equal (buffer-string) "unchanged input")))))
        (kill-buffer owner)
        (kill-buffer other)))))

(ert-deftest canvas-filter-query-backspace-invalidates-displayed-suggestions ()
  (canvas-filter-query-test--completion
    (with-current-buffer owner
      (setf (canvas-filter-query--session-active data) nil
            (canvas-filter-query--session-memo data) (cons key '(:candidates ("old"))))
      (canvas-filter-query--after-change 2 2 1)
      (should (canvas-filter-query--session-active data))
      (should-not (canvas-filter-query--session-memo data)))))

(ert-deftest canvas-filter-query-cleanup-cancels-completion-and-evaluation ()
  (canvas-filter-query-test--completion
    (let* ((output (generate-new-buffer " *cfq-cleanup-output*"))
           (completion (make-pipe-process :name "cfq-completion" :buffer output :noquery t))
           (evaluation (make-pipe-process :name "cfq-evaluation" :noquery t))
           (state (dfm--state-create :secondary-data data :secondary-query "")))
      (unwind-protect
          (progn
            (setf (canvas-filter-query--session-process data) evaluation
                  (canvas-filter-query--session-completion-process data) completion
                  (canvas-filter-query--session-completion-timer data)
                  (run-with-timer 30 nil #'ignore))
            (canvas-filter-query--cleanup state)
            (should-not (process-live-p evaluation))
            (should-not (process-live-p completion))
            (should-not (buffer-live-p output))
            (should-not (canvas-filter-query--session-completion-buffer data))
            (should-not (canvas-filter-query--session-completion-timer data)))
        (when (process-live-p completion) (delete-process completion))
        (when (process-live-p evaluation) (delete-process evaluation))
        (when (buffer-live-p output) (kill-buffer output))))))

(ert-deftest canvas-filter-query-catalog-survives-typing-and-is-disposed ()
  "Typing changes only suggestions; one snapshot serves the entire picker."
  (canvas-filter-query-test--completion
    (let ((canvas-filter-query-local-completions t)
          (canvas-filter-query--catalogs (make-hash-table :test 'equal))
          (requests 0) catalog process file)
      (cl-letf (((symbol-function 'executable-find) (lambda (_) "/node"))
                ((symbol-function 'canvas-filter-query--start)
                 (lambda (request buffer _sentinel)
                   (should (equal "catalog" (alist-get 'op request)))
                   (cl-incf requests)
                   (setq process (make-pipe-process :name "cfq-catalog" :buffer buffer :noquery t))))
                ((symbol-function 'canvas-filter-query--response)
                 (lambda (_) '((ok . t) (catalog . "{\"nodes\":[]}")))))
        (unwind-protect
            (progn
              (setq catalog (canvas-filter-query--ensure-catalog data))
              (canvas-filter-query--completions data (nth 2 key))
              (canvas-filter-query--complete-start
               data (canvas-filter-query--session-completion-generation data) key)
              (canvas-filter-query--cancel-completion data)
              (should (process-live-p process))
              (should (eq catalog (canvas-filter-query--ensure-catalog data)))
              (should (= 1 requests))
              (canvas-filter-query--catalog-finished data catalog process)
              (setq file (canvas-filter-query--catalog-file catalog))
              (should (file-exists-p file))
              (should (= #o600 (logand #o777 (file-modes file))))
              (should (equal file (alist-get 'catalogFile
                                   (canvas-filter-query--completion-request data '((op . "complete"))))))
              (canvas-filter-query--cleanup (dfm--state-create :secondary-data data :secondary-query ""))
              (should-not (file-exists-p file))
              (should-not (gethash "t" canvas-filter-query--catalogs)))
          (canvas-filter-query--cancel-catalog data)
          (when (process-live-p process) (delete-process process)))))))

(ert-deftest canvas-filter-query-catalog-failure-falls-back-to-obsidian ()
  (canvas-filter-query-test--completion
    (let ((canvas-filter-query-local-completions t)
          (canvas-filter-query--catalogs (make-hash-table :test 'equal))
          (requests 0))
      (cl-letf (((symbol-function 'executable-find) (lambda (_) "/node"))
                ((symbol-function 'canvas-filter-query--start)
                 (lambda (request buffer sentinel)
                   (cl-incf requests)
                   (should-not (alist-get 'catalogFile request))
                   (make-process :name "cfq-fallback" :buffer buffer :noquery t
                                 :command (if (equal "catalog" (alist-get 'op request))
                                              '("printf" "{\"ok\":false,\"error\":\"no catalog\"}")
                                            '("printf" "{\"ok\":true,\"from\":5,\"items\":[{\"label\":\"Alpha\"}]}"))
                                 :sentinel sentinel))))
        (unwind-protect
            (progn
              (canvas-filter-query--completions data (nth 2 key))
              (canvas-filter-query-test--wait-completion data)
              ;; A catalog fetch can finish after the suggestion timer yielded.
              (let ((deadline (+ (float-time) 3)))
                (while (and (not (canvas-filter-query--session-memo data)) (< (float-time) deadline))
                  (accept-process-output nil 0.01)))
              (should (= 2 requests))
              (should (equal '("Alpha") (plist-get (cdr (canvas-filter-query--session-memo data)) :candidates))))
          (canvas-filter-query--cancel-catalog data))))))

(ert-deftest canvas-filter-query-local-node-completes-and-applies-without-obsidian ()
  "Use the real Gallery module, preserving labels, quoting, suffixes and booleans."
  (skip-unless (and (executable-find "node")
                    (file-exists-p (expand-file-name "src/ui/search/gallery-search-completions.js"
                                                     canvas-filter-query-plugin-directory))))
  (let* ((file (make-temp-file "cfq-local-test-" nil ".json"))
         (data (canvas-filter-query--session-create :id "local-test"))
         (canvas-filter-query--catalogs (make-hash-table :test 'equal)))
    (unwind-protect
        (progn
          (write-region "{\"nodes\":[{\"name\":\"café basket\",\"labels\":[\"Tag\"],\"matchLabels\":[\"Tag\"],\"primaryLabel\":\"Tag\",\"entityType\":\"tag\",\"properties\":{\"name\":\"café basket\",\"enabled\":false}}]}"
                        nil file nil 'silent)
          (puthash "local-test" (canvas-filter-query--catalog-create :file file) canvas-filter-query--catalogs)
          (cl-letf (((symbol-function 'canvas-filter-query--start-obsidian)
                     (lambda (&rest _) (ert-fail "Local suggestions contacted Obsidian"))))
            (let* ((result (canvas-filter-query--call
                            (canvas-filter-query--completion-request
                             data '((op . "complete") (text . "basket AND other") (cursor . 6))) 5))
                   (item (car (alist-get 'items result)))
                   (edit (canvas-filter-query--call
                          (canvas-filter-query--completion-request
                           data `((op . "apply") (text . "basket AND other") (cursor . 6) (descriptor . ,item))) 5)))
              (should (equal "café basket" (alist-get 'label item)))
              (should (equal ":Tag{name:\"café basket\"} AND other" (alist-get 'text edit))))
            (let ((result (canvas-filter-query--call
                           (canvas-filter-query--completion-request
                            data '((op . "complete") (text . ":Tag{enabled:") (cursor . 13))) 5)))
              (should (equal "false" (alist-get 'insert (car (alist-get 'items result))))))))
      (canvas-filter-query--cancel-catalog data))))

(ert-deftest canvas-filter-query-catalog-ready-resumes-only-latest-input ()
  (canvas-filter-query-test--completion
    (let ((canvas-filter-query-local-completions t)
          (canvas-filter-query--catalogs (make-hash-table :test 'equal))
          requests)
      (cl-letf (((symbol-function 'executable-find) (lambda (_) "/node"))
                ((symbol-function 'canvas-filter-query--start)
                 (lambda (request buffer sentinel)
                   (push request requests)
                   (make-process :name "cfq-latest" :buffer buffer :noquery t
                                 :command (list "printf" "%s"
                                                (if (equal "catalog" (alist-get 'op request))
                                                    "{\"ok\":true,\"catalog\":\"{\\\"nodes\\\":[]}\"}"
                                                  "{\"ok\":true,\"from\":0,\"items\":[{\"label\":\"new\"}]}"))
                                 :sentinel sentinel))))
        (unwind-protect
            (progn
              (canvas-filter-query--ensure-catalog data)
              (canvas-filter-query--completions data (nth 2 key))
              (setq key '("new" 3 "new"))
              (canvas-filter-query--completions data "new")
              (let ((deadline (+ (float-time) 3)))
                (while (and (not (canvas-filter-query--session-memo data)) (< (float-time) deadline))
                  (accept-process-output nil 0.01)))
              (should (= 2 (length requests)))
              (should (equal "new" (alist-get 'text (car requests))))
              (should (alist-get 'catalogFile (car requests)))
              (should (equal key (car (canvas-filter-query--session-memo data)))))
          (canvas-filter-query--cancel-catalog data))))))

(ert-deftest canvas-filter-query-catalog-timeout-and-stale-callback-are-safe ()
  (canvas-filter-query-test--completion
    (let ((canvas-filter-query-local-completions t)
          (canvas-filter-query--catalogs (make-hash-table :test 'equal))
          catalog process)
      (cl-letf (((symbol-function 'executable-find) (lambda (_) "/node"))
                ((symbol-function 'canvas-filter-query--start)
                 (lambda (_request buffer _sentinel)
                   (setq process (make-pipe-process :name "cfq-catalog-timeout" :buffer buffer :noquery t)))))
        (unwind-protect
            (progn
              (setq catalog (canvas-filter-query--ensure-catalog data))
              (canvas-filter-query--catalog-timed-out data catalog)
              (should-not (process-live-p process))
              (should (canvas-filter-query--catalog-failed (gethash "t" canvas-filter-query--catalogs)))
              (should-not (alist-get 'catalogFile (canvas-filter-query--completion-request data '((op . "complete")))))
              (canvas-filter-query--cancel-catalog data)
              ;; An already queued timeout must not resurrect a closed session.
              (canvas-filter-query--catalog-timed-out data catalog)
              (should-not (gethash "t" canvas-filter-query--catalogs)))
          (canvas-filter-query--cancel-catalog data))))))

(ert-deftest canvas-filter-query-evaluation-narrows-then-clears ()
  (canvas-filter-query-test--tree
    (let* ((my/house-obsidian-sync-vault-root root)
           (canvas-filter-query-debounce 0)
           (a (canvas-filter-query-test--file root "House/a"))
           (b (canvas-filter-query-test--file root "House/b")))
      (setf (dfm--state-secondary state) canvas-filter-query-dfm-filter)
      (dfm--set-static-candidates state (list a b))
      (dfm--await-results state)
      (should (equal (list a b) (canvas-filter-query-test--rows buffer)))
      (cl-letf (((symbol-function 'canvas-filter-query--start)
                 (lambda (request buffer sentinel)
                   (should (equal ":Tag{name:a}" (alist-get 'query request)))
                   (make-process :name "cfq-fake" :buffer buffer :noquery t
                                 :command '("printf" "=> {\"ok\":true,\"entries\":1,\"paths\":[\"House/a\"]}")
                                 :sentinel sentinel))))
        (canvas-filter-query--changed state ":Tag{name:a}")
        (should-not (dfm--state-ready state))
        (let ((deadline (+ (float-time) 5)))
          (while (and (not (dfm--state-path-filter state)) (< (float-time) deadline))
            (accept-process-output nil 0.02))))
      (dfm--await-results state)
      (should (equal (list a) (canvas-filter-query-test--rows buffer)))
      (should (equal "1 file" (dfm--state-secondary-status state)))
      (should (dfm--state-ready state))
      (canvas-filter-query--changed state "  ")
      (dfm--await-results state)
      (should-not (dfm--state-path-filter state))
      (should (equal (list a b) (canvas-filter-query-test--rows buffer))))))

(ert-deftest canvas-filter-query-failed-evaluation-keeps-last-result ()
  (canvas-filter-query-test--tree
    (let* ((my/house-obsidian-sync-vault-root root)
           (a (canvas-filter-query-test--file root "a"))
           (b (canvas-filter-query-test--file root "b")))
      (setf (dfm--state-secondary state) canvas-filter-query-dfm-filter
            (dfm--state-path-filter state) (lambda (path) (equal path a)))
      (dfm--set-static-candidates state (list a b))
      (dfm--await-results state)
      (cl-letf (((symbol-function 'canvas-filter-query--start)
                 (lambda (_request buffer sentinel)
                   (make-process :name "cfq-fake" :buffer buffer :noquery t
                                 :command '("printf" "=> {\"ok\":false,\"error\":\"Unexpected end of query\"}")
                                 :sentinel sentinel))))
        (canvas-filter-query--evaluate state ":Tag{")
        (let ((deadline (+ (float-time) 5)))
          (while (and (not (dfm--state-secondary-status state)) (< (float-time) deadline))
            (accept-process-output nil 0.02))))
      (dfm--await-results state)
      (should (equal "Unexpected end of query" (dfm--state-secondary-status state)))
      (should (equal (list a) (canvas-filter-query-test--rows buffer)))
      (should (dfm--state-ready state)))))

(ert-deftest my-file-flow-pickers-offer-the-canvas-query-filter ()
  (require 'my-file-flow)
  (let (seen)
    (cl-letf (((symbol-function 'dforderless-minifiles-relative-picker-mv-pick-one)
               (lambda (&rest _) (setq seen dfm-secondary-filter) nil)))
      (my-file-flow--fd-choose temporary-file-directory 'source)
      (should (eq seen canvas-filter-query-dfm-filter))
      (let ((my-file-flow-second-filter nil))
        (my-file-flow--fd-choose temporary-file-directory 'source)
        (should-not seen)))))

(provide 'canvas-filter-query-test)
;;; canvas-filter-query-test.el ends here
