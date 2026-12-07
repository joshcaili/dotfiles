;;; opencode-ide-inspect.el --- Bounded read-only editor MCP tools -*- lexical-binding: t; -*-
;;; Code:
(require 'opencode-ide-mcp-server)
(require 'thingatpt)
(require 'cl-lib)
(defconst opencode-ide-inspect-limit 32000)
(defun opencode-ide-inspect-context ()
  "Return the requesting editor instance's context."
  (gethash opencode-ide-mcp-server--current-session-id opencode-ide-mcp--sessions))
(defun opencode-ide-inspect-buffer (target)
  "Resolve explicit TARGET as an existing buffer name or visited file."
  (or (get-buffer target) (find-buffer-visiting (expand-file-name target))
      (user-error "Buffer is not open: %s" target)))
(defun opencode-ide-inspect-info (buffer)
  "Describe BUFFER including its unsaved revision."
  (with-current-buffer buffer
    (list (cons 'name (buffer-name)) (cons 'file buffer-file-name)
          (cons 'mode (symbol-name major-mode)) (cons 'modified (if (buffer-modified-p) t :json-false))
          (cons 'revision (buffer-chars-modified-tick)) (cons 'size (buffer-size)))))
(defun opencode-ide-inspect-list-buffers ()
  "List real file buffers in the requesting project."
  (let* ((instance (opencode-ide-inspect-context))
         (root (and instance (opencode-ide-mcp-session-project-dir instance))))
    (vconcat (mapcar #'opencode-ide-inspect-info
      (cl-remove-if-not (lambda (buffer)
        (let ((file (buffer-local-value 'buffer-file-name buffer)))
          (and root file (file-in-directory-p file root)))) (buffer-list))))))
(defun opencode-ide-inspect-buffer-info (target)
  (opencode-ide-inspect-info (opencode-ide-inspect-buffer target)))
(defun opencode-ide-inspect-slice (target &optional start end)
  "Return unsaved TARGET text with bounded 1-based character START/END."
  (with-current-buffer (opencode-ide-inspect-buffer target)
    (save-restriction
      (widen)
      (let* ((begin (max (point-min) (min (or start (point-min)) (point-max))))
             (requested (max begin (min (or end (point-max)) (point-max))))
             (finish (min requested (+ begin opencode-ide-inspect-limit))))
        (append (opencode-ide-inspect-info (current-buffer))
          (list (cons 'start begin) (cons 'end finish) (cons 'truncated (if (< finish requested) t :json-false))
                (cons 'text (buffer-substring-no-properties begin finish))))))))
(defun opencode-ide-inspect-region (target)
  "Read TARGET's active region with its unsaved revision."
  (with-current-buffer (opencode-ide-inspect-buffer target)
    (unless (use-region-p) (user-error "Buffer has no active region"))
    (opencode-ide-inspect-slice target (region-beginning) (region-end))))
(defun opencode-ide-inspect-search (pattern &optional target)
  "Search unsaved buffers for literal PATTERN; bulk scope is the project."
  (when (string-empty-p pattern) (user-error "Search pattern is empty"))
  (let ((buffers (if target (list (opencode-ide-inspect-buffer target))
                   (mapcar (lambda (info) (get-buffer (alist-get 'name info))) (append (opencode-ide-inspect-list-buffers) nil))))
        (count 0) matches)
    (dolist (buffer buffers)
      (with-current-buffer buffer
        (save-excursion (save-restriction (widen) (goto-char (point-min))
          (while (and (< count 100) (search-forward pattern nil t))
            (cl-incf count)
            (push (list (cons 'buffer (buffer-name)) (cons 'file buffer-file-name)
                        (cons 'revision (buffer-chars-modified-tick)) (cons 'line (line-number-at-pos))
                        (cons 'position (match-beginning 0))
                        (cons 'text (buffer-substring-no-properties (line-beginning-position) (min (line-end-position) (+ (line-beginning-position) 300))))) matches))))))
    (list (cons 'matches (vconcat (nreverse matches))) (cons 'limited (if (= count 100) t :json-false)))))
(defun opencode-ide-inspect-current-context ()
  "Return the requesting instance's assigned editor context."
  (when-let* ((instance (opencode-ide-inspect-context))) (copy-tree (opencode-ide-mcp-session-context instance))))
(defun opencode-ide-inspect-symbol (target &optional position)
  "Inspect a symbol at POSITION without evaluating user code."
  (with-current-buffer (opencode-ide-inspect-buffer target)
    (save-excursion
      (when position (goto-char (max (point-min) (min position (point-max)))))
      (let* ((name (thing-at-point 'symbol t)) (symbol (and name (intern-soft name)))
             (documentation (and symbol (ignore-errors (or (documentation symbol t) (documentation-property symbol 'variable-documentation t))))))
        (list (cons 'symbol name) (cons 'position (point)) (cons 'revision (buffer-chars-modified-tick))
              (cons 'documentation (and documentation (substring documentation 0 (min 8000 (length documentation))))))))))
(defun opencode-ide-inspect-parens (target)
  "Check Lisp syntax in unsaved TARGET without evaluating it."
  (with-current-buffer (opencode-ide-inspect-buffer target)
    (save-mark-and-excursion
      (condition-case error (progn (check-parens) '((ok . t)))
        (error (list '(ok . :json-false) (cons 'position (point)) (cons 'message (error-message-string error))))))))
(defun opencode-ide-inspect-messages ()
  "Read bounded recent Emacs messages."
  (when (get-buffer "*Messages*")
    (with-current-buffer "*Messages*" (opencode-ide-inspect-slice "*Messages*" (max (point-min) (- (point-max) 8000))))))
(defun opencode-ide-inspect-windows ()
  "Describe visible windows without selecting or changing them."
  (vconcat (mapcar (lambda (window) (list (cons 'buffer (buffer-name (window-buffer window)))
                       (cons 'point (window-point window)) (cons 'start (window-start window))
                       (cons 'selected (if (eq window (selected-window)) t :json-false)))) (window-list))))
(defun opencode-ide-inspect-minibuffer ()
  "Describe active minibuffer state without its potentially sensitive contents."
  (list (cons 'active (if (active-minibuffer-window) t :json-false))
        (cons 'depth (minibuffer-depth))
        (cons 'prompt (when (active-minibuffer-window) (with-current-buffer (window-buffer (active-minibuffer-window)) (minibuffer-prompt))))))
(defun opencode-ide-inspect-setup ()
  "Register bounded editor inspection tools alongside existing tools."
  (dolist (spec '((opencode-ide-inspect-list-buffers "get_all_buffers" nil)
                 (opencode-ide-inspect-buffer-info "get_buffer_info" ("target"))
                 (opencode-ide-inspect-slice "get_buffer_text" ("target"))
                 (opencode-ide-inspect-slice "get_buffer_slice" ("target" "start" "end"))
                 (opencode-ide-inspect-region "get_region_text" ("target"))
                 (opencode-ide-inspect-search "search_buffers" ("pattern" "target"))
                 (opencode-ide-inspect-current-context "get_current_context" nil)
                 (opencode-ide-inspect-symbol "describe_symbol" ("target" "position"))
                 (opencode-ide-inspect-symbol "get_symbol_at_point" ("target" "position"))
                 (opencode-ide-inspect-parens "lisp_check_parens" ("target"))
                 (opencode-ide-inspect-messages "get_messages" nil)
                 (opencode-ide-inspect-windows "get_all_windows" nil)
                 (opencode-ide-inspect-minibuffer "get_minibuffer_state" nil)))
    (opencode-ide-make-tool :function (car spec) :name (cadr spec)
      :description (or (documentation (car spec)) "Read bounded editor state")
      :args (mapcar (lambda (name) (list :name name :type (if (member name '("start" "end" "position")) 'number 'string)
                                :description name :optional (or (member name '("start" "end" "position"))
                                                              (and (eq (car spec) 'opencode-ide-inspect-search) (equal name "target"))))) (nth 2 spec)))))
(provide 'opencode-ide-inspect)
