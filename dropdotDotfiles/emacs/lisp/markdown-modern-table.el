;;; markdown-modern-table.el --- Markdown table editing -*- lexical-binding: t; -*-

(require 'markdown-modern)
(require 'markdown-mode)

(declare-function evil-get-auxiliary-keymap "evil-core" (map state &optional create ignore-parent))
(declare-function evil-make-intercept-map "evil-core" (keymap &optional state aux))
(declare-function evil-normalize-keymaps "evil-core" (&optional state))

(defvar markdown-modern-table-mode)

(defun markdown-modern-table--at-point-p ()
  "Return non-nil on a pipe-table row outside Markdown code blocks."
  (and (derived-mode-p 'markdown-modern-mode)
       (save-match-data
         (save-excursion
           (beginning-of-line)
           (and (looking-at-p markdown-table-line-regexp)
                (let ((block (markdown-modern-ts--containing-block (point))))
                  ;; Incomplete and blank rows can sit in parser ERROR nodes.
                  ;; They remain editable, but code blocks never do.
                  (not (and block
                            (memq (markdown-modern-node-type block)
                                  '(code-block code-block-indented))))))))))

(defun markdown-modern-table--binding (command)
  "Expose COMMAND only while this minor mode is enabled on a table row."
  (when (and markdown-modern-table-mode
             (markdown-modern-table--at-point-p))
    command))

(defun markdown-modern-table--run (command)
  "Run table COMMAND and redraw its affected block, even after an error."
  (unless (markdown-modern-table--at-point-p)
    (user-error "Not at a Markdown table"))
  (let* ((markdown-table-align-p t)
         (markdown-table-at-point-p-function #'markdown-modern-table--at-point-p)
         (start (copy-marker (markdown-table-begin)))
         (end (copy-marker (markdown-table-end) t)))
    (unwind-protect
        (call-interactively command)
      (unwind-protect
          (save-excursion
            ;; The old row bounds may be stale after alignment or insertion.
            (setq markdown-modern--revealed-region
                  (or (markdown-modern--markup-element-at (point))
                      (when (markdown-modern-table--at-point-p)
                        (cons (line-beginning-position) (line-end-position)))))
            (markdown-modern--jit-fontify start end))
        (set-marker start nil)
        (set-marker end nil)))))

(defun markdown-modern-table-next-cell ()
  "Align the Markdown table and move to its next cell."
  (interactive)
  (markdown-modern-table--run #'markdown-table-forward-cell))

(defun markdown-modern-table-next-row ()
  "Align the Markdown table and move to the next row in the same column."
  (interactive)
  (markdown-modern-table--run #'markdown-table-next-row))

(defun markdown-modern-table-insert-break ()
  "Insert an HTML line break at point inside the current table cell."
  (interactive)
  (markdown-modern-table--run
   (lambda ()
     (interactive)
     (when (markdown--is-delimiter-row
            (buffer-substring-no-properties (line-beginning-position) (line-end-position)))
       (user-error "Line breaks belong in table cells, not the separator row"))
     ;; Keep the inserted tag between pipes when point is on a row boundary.
     (when (save-excursion (skip-chars-backward " \t") (bolp))
       (skip-chars-forward " \t")
       (when (eq (char-after) ?|) (forward-char 1)))
     (when (eolp)
       (skip-chars-backward " \t")
       (when (eq (char-before) ?|) (backward-char 1)))
     (insert "<br>"))))

(defconst markdown-modern-table--break-regexp "<br[ \t]*/?>"
  "HTML line breaks supported inside Markdown table cells.")

(defun markdown-modern-table--break-lines (text)
  "Split TEXT on HTML breaks, retaining empty continuation lines."
  (let ((case-fold-search t))
    (split-string text markdown-modern-table--break-regexp nil)))

(defun markdown-modern-table--display-breaks (content)
  "Turn HTML breaks in cell CONTENT into display-only newlines."
  (let ((case-fold-search t))
    (replace-regexp-in-string markdown-modern-table--break-regexp "\n" content t t)))

(defun markdown-modern-table--break-widths (original rows)
  "Calculate widths from the individual hard lines in ROWS."
  (funcall original
           (cl-mapcan
            (lambda (row)
              (let ((cells (mapcar #'markdown-modern-table--break-lines row)))
                (cl-loop for i below (apply #'max (mapcar #'length cells))
                         collect (mapcar (lambda (cell) (or (nth i cell) "")) cells))))
            rows)))

(defun markdown-modern-table--wrap-breaks (original content width)
  "Wrap each explicit line in CONTENT to WIDTH and honor the total line cap."
  (let* ((cap markdown-modern-table-max-cell-lines)
         (lines (let ((markdown-modern-table-max-cell-lines nil))
                  (cl-mapcan (lambda (line) (funcall original line width))
                             (split-string content "\n" nil)))))
    (if (and cap (> cap 0) (> (length lines) cap))
        (let ((kept (cl-subseq lines 0 cap)))
          (setf (nth (1- cap) kept)
                (markdown-modern-render--table-truncate-to-width
                 (concat (nth (1- cap) kept) "…") width))
          kept)
      lines)))

(advice-add 'markdown-modern-render--table-cell-content :filter-return
            #'markdown-modern-table--display-breaks)
(advice-add 'markdown-modern-render--table-column-widths :around
            #'markdown-modern-table--break-widths)
(advice-add 'markdown-modern-render--table-wrap-cell :around
            #'markdown-modern-table--wrap-breaks)

(defun markdown-modern-table-align ()
  "Align the current Markdown table and refresh its rendering."
  (interactive)
  (markdown-modern-table--run #'markdown-table-align))

(defun markdown-modern-table-convert-region (begin end &optional separator)
  "Convert selected lines to a Markdown table, using the first as its header.
BEGIN and END delimit the selected text.  SEPARATOR has the same meaning
as in `markdown-table-convert-region', including its prefix arguments.
Insert the required Markdown header separator if none is present."
  (interactive
   (progn
     (unless (derived-mode-p 'markdown-modern-mode)
       (user-error "Switch to a Markdown Modern buffer before converting text"))
     (unless (use-region-p)
       (user-error "Select the text to convert to a Markdown table first"))
     (list (region-beginning) (region-end) current-prefix-arg)))
  (unless (derived-mode-p 'markdown-modern-mode)
    (user-error "This command requires Markdown Modern"))
  (when (= begin end)
    (user-error "Select the text to convert to a Markdown table first"))
  (let* ((start (copy-marker (min begin end)))
         (finish (copy-marker (max begin end) t))
         (markdown-table-align-p t)
         (markdown-table-at-point-p-function #'markdown-modern-table--at-point-p))
    (unwind-protect
        (atomic-change-group
          ;; Close every row before alignment: this backend version can omit
          ;; final pipes, and its aligner then drops one-character last cells.
          (let ((markdown-table-align-p nil))
            (markdown-table-convert-region begin end separator))
          ;; The backend makes pipe rows but does not add a header separator.
          (beginning-of-line)
          (set-marker start (point))
          (save-excursion
            (while (< (point) finish)
              (end-of-line)
              (unless (save-excursion
                        (skip-chars-backward " \t" (line-beginning-position))
                        (and (eq (char-before) ?|)
                             (not (eq (char-before (1- (point))) ?\\))))
                (insert " |"))
              (forward-line 1)))
          (let ((columns (length (markdown--table-line-to-columns
                                  (buffer-substring-no-properties
                                   (line-beginning-position) (line-end-position)))))
                (indent (buffer-substring-no-properties
                         (line-beginning-position)
                         (save-excursion (back-to-indentation) (point)))))
            (save-excursion
              (forward-line 1)
              (unless (markdown--is-delimiter-row
                       (buffer-substring-no-properties
                        (line-beginning-position) (line-end-position)))
                ;; A one-line selection at EOF may have no trailing newline.
                (unless (bolp) (insert "\n"))
                (insert indent "|" (mapconcat (lambda (_) " --- |")
                                              (number-sequence 1 columns) "") "\n"))))
          (markdown-modern-table-align))
      (unwind-protect
          (save-excursion
            (markdown-modern--update-reveal)
            (markdown-modern--jit-fontify start finish))
        (set-marker start nil)
        (set-marker finish nil)))))

(defvar markdown-modern-table-mode-map
  (let ((map (make-sparse-keymap))
        (prefix (make-sparse-keymap)))
    (dolist (key '("TAB" "<tab>"))
      (define-key map (kbd key)
                  '(menu-item "Next table cell" markdown-modern-table-next-cell
                              :filter markdown-modern-table--binding)))
    (dolist (key '("RET" "<return>"))
      (define-key map (kbd key)
                  '(menu-item "Insert cell line break" markdown-modern-table-insert-break
                              :filter markdown-modern-table--binding)))
    (define-key prefix (kbd "C-c") #'markdown-modern-table-align)
    (define-key map (kbd "C-c")
                `(menu-item "Table" ,prefix :filter markdown-modern-table--binding))
    map)
  "Conditional table bindings; absent outside table rows.")

;; `defvar' preserves an existing map on reload; update RET in live buffers too.
(dolist (key '("RET" "<return>"))
  (define-key markdown-modern-table-mode-map (kbd key)
              '(menu-item "Insert cell line break" markdown-modern-table-insert-break
                          :filter markdown-modern-table--binding)))

;;;###autoload
(define-minor-mode markdown-modern-table-mode
  "Edit Markdown tables with Org-style navigation in Markdown Modern."
  :lighter " MdTbl"
  :keymap markdown-modern-table-mode-map
  (when (and markdown-modern-table-mode
             (not (derived-mode-p 'markdown-modern-mode)))
    (setq markdown-modern-table-mode nil)
    (user-error "This mode requires Markdown Modern"))
  (when (fboundp 'evil-normalize-keymaps)
    (evil-normalize-keymaps)))

(with-eval-after-load 'evil
  (dolist (state '(normal insert))
    (let ((map (evil-get-auxiliary-keymap markdown-modern-table-mode-map state t)))
      (set-keymap-parent map markdown-modern-table-mode-map)
      (evil-make-intercept-map markdown-modern-table-mode-map state t))))

(provide 'markdown-modern-table)
;;; markdown-modern-table.el ends here
