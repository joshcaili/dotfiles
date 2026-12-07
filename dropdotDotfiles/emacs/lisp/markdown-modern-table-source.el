;;; markdown-modern-table-source.el --- Raw table rows at point -*- lexical-binding: t; -*-

(require 'markdown-modern)

(defvar my/markdown-modern-table-source-point nil
  "Real editing point while the renderer scans table source.")

(defvar my/markdown-modern-table-source-width-active nil
  "Non-nil when the table being rendered contains the edited source row.")

(defun my/markdown-modern-table-source-table (original elem)
  "Scope editable source widths to the table represented by ELEM."
  (let ((my/markdown-modern-table-source-width-active
         (and markdown-modern--revealed-region
              (<= (markdown-modern-node-start elem) (car markdown-modern--revealed-region))
              (< (car markdown-modern--revealed-region) (markdown-modern-node-end elem)))))
    (funcall original elem)))

(defun my/markdown-modern-table-source-render (original &rest args)
  "Preserve the real cursor location while ORIGINAL renders ARGS."
  (let ((my/markdown-modern-table-source-point (point)))
    (apply original args)))

(defun my/markdown-modern-table-source-cells (bol eol)
  "Return source segments for each pipe-delimited cell in BOL..EOL.
Each segment is (TEXT START END); HTML break tags remain on the preceding line."
  (save-excursion
    (goto-char bol)
    (let (pipes cells (case-fold-search t))
      (while (search-forward "|" eol t)
        (unless (eq (char-before (1- (point))) ?\\)
          (push (1- (point)) pipes)))
      (setq pipes (nreverse pipes))
      (while (cdr pipes)
        (let ((start (1+ (car pipes))) (end (cadr pipes)) segments)
          (goto-char start)
          (while (re-search-forward "<br[ \t]*/?>" end t)
            (let ((finish (match-end 0)))
              (push (list (buffer-substring-no-properties start finish) start finish) segments)
              (setq start finish)))
          (push (list (buffer-substring-no-properties start end) start end) segments)
          (push (nreverse segments) cells))
        (setq pipes (cdr pipes)))
      (nreverse cells))))

(defun my/markdown-modern-table-source-widths (widths)
  "Include visible br tags when sizing the currently edited table row."
  (if (not (and my/markdown-modern-table-source-width-active
                markdown-modern--revealed-region
                (markdown-modern--table-row-region-p markdown-modern--revealed-region)))
      widths
    (let* ((bol (car markdown-modern--revealed-region))
           (eol (cdr markdown-modern--revealed-region)))
      (if (not (string-match-p "<br[ \t]*/?>"
                               (buffer-substring-no-properties bol eol)))
          widths
        (let ((result (copy-sequence widths)) (col 0))
          (dolist (cell (my/markdown-modern-table-source-cells bol eol))
            (when (nth col result)
              (setf (nth col result)
                    (max (nth col result)
                         (apply #'max (mapcar (lambda (segment)
                                                (string-width (string-trim (car segment)))) cell)))))
            (setq col (1+ col)))
          result)))))

(defun my/markdown-modern-table-source-cursor (ov)
  "Place OV's display cursor at the character corresponding to real point."
  (let ((display (copy-sequence (overlay-get ov 'display)))
        (nearest nil) (distance most-positive-fixnum)
        (pos-at-point (or my/markdown-modern-table-source-point (point))))
    (remove-text-properties 0 (length display) '(cursor nil) display)
    (dotimes (i (length display))
      (when-let* ((pos (get-text-property i 'markdown-modern-source-position display)))
        (let ((delta (abs (- pos pos-at-point))))
          (when (< delta distance)
            (setq nearest i distance delta)))))
    (when nearest
      ;; The integer covers every source position concealed by the display.
      (put-text-property nearest (1+ nearest) 'cursor
                         (1+ (- (overlay-end ov) (overlay-start ov))) display))
    (overlay-put ov 'display display)))

(defun my/markdown-modern-table-source-update-cursor (&rest _)
  "Refresh the cursor mapping after movement within a multiline source row."
  (when (derived-mode-p 'markdown-modern-mode)
    (dolist (ov (overlays-at (point)))
      (when (eq (overlay-get ov 'markdown-modern-type) 'table-edit-multiline)
        ;; Keep logical motion/editing inside the substituted display region.
        ;; Emacs resets this flag before reading the next command.
        (setq disable-point-adjustment t)
        (my/markdown-modern-table-source-cursor ov)))))

(defun my/markdown-modern-table-source-layout (cells widths face)
  "Lay out CELLS as aligned source lines using WIDTHS and FACE.
Attach source positions to displayed text so editing keeps its real cursor."
  (let (lines)
    (dotimes (line (apply #'max (mapcar #'length cells)))
      (let ((text (copy-sequence "|")) (col 0))
        (when (= line 0)
          (put-text-property 0 1 'markdown-modern-source-position
                             (1- (nth 1 (caar cells))) text))
        (dolist (cell cells)
          (let* ((segment (nth line cell))
                 (raw (or (car segment) ""))
                 (content (string-trim raw))
                 (start (and segment
                             (+ (nth 1 segment) (- (length raw) (length (string-trim-left raw)))))))
            (when start
              (dotimes (i (length content))
                (put-text-property i (1+ i) 'markdown-modern-source-position (+ start i) content)))
            (let ((leading (copy-sequence " "))
                  (padding (make-string (1+ (max 0 (- (nth col widths) (string-width content)))) ?\s))
                  (pipe (copy-sequence "|")))
              (when segment
                (put-text-property 0 1 'markdown-modern-source-position (nth 1 segment) leading)
                (put-text-property 0 1 'markdown-modern-source-position
                                   (- (nth 2 segment) (- (length raw) (length (string-trim-right raw)))) padding)
                (when (= line (1- (length cell)))
                  (put-text-property 0 1 'markdown-modern-source-position (nth 2 segment) pipe)))
              (setq text (concat text leading content padding pipe)
                    col (1+ col)))))
        (push (propertize text 'face face) lines)))
    (mapconcat #'identity (nreverse lines) "\n")))

(defun my/markdown-modern-table-source-row (bol eol is-header widths)
  "Show BOL..EOL as editable Markdown with visual breaks after HTML br tags.
Keep source characters intact for Evil motions and valid Markdown on disk."
  (let ((ov (markdown-modern-render--get-overlay bol eol)))
    (overlay-put ov 'face (if is-header 'markdown-modern-table-header
                           'markdown-modern-table))
    (overlay-put ov 'priority 200)
    (overlay-put ov 'markdown-modern-type 'table-edit)
    (let ((case-fold-search t))
      (when (string-match-p "<br[ \t]*/?>" (buffer-substring-no-properties bol eol))
        (overlay-put ov 'display
                     (my/markdown-modern-table-source-layout
                      (my/markdown-modern-table-source-cells bol eol) widths
                      (if is-header 'markdown-modern-table-header 'markdown-modern-table)))
        (overlay-put ov 'markdown-modern-type 'table-edit-multiline)
        (my/markdown-modern-table-source-cursor ov)))))

(advice-add 'markdown-modern-render--table-column-widths :filter-return
            #'my/markdown-modern-table-source-widths)
(advice-add 'markdown-modern-render--table :around
            #'my/markdown-modern-table-source-table)
(advice-add 'markdown-modern-render--render-region :around
            #'my/markdown-modern-table-source-render)
(advice-add 'markdown-modern--update-reveal :after
            #'my/markdown-modern-table-source-update-cursor)

;; Remove the former normal-state suppression, including on config reload.
(advice-remove 'markdown-modern--markup-element-at
               'my/markdown-modern-table-navigation)
(advice-add 'markdown-modern-render--table-row-edit :override
            #'my/markdown-modern-table-source-row)

(defun my/markdown-modern-header-only-table (original rows row-info widths)
  "Render a header-only table without an extra empty box below it.
Use its delimiter row as the bottom border, or show just that row's source
when it is being edited.  Leave tables containing data rows unchanged."
  (if (not (and (= (length row-info) 2)
                (nth 3 (car row-info))
                (string-match-p
                 "\\`[ \t]*|[ \t]*[-:][-:| \t]*|[ \t]*\\'"
                 (buffer-substring-no-properties
                  (nth 0 (cadr row-info)) (nth 1 (cadr row-info))))))
      (funcall original rows row-info widths)
    (let* ((delimiter (cadr row-info))
           (bol (nth 0 delimiter))
           (eol (nth 1 delimiter))
           ;; Also recognize separators with spaces, such as | --- |.
           (info (list (car row-info) (list bol eol t nil))))
      (prog1 (funcall original rows info widths)
        ;; `overlays-at' omits zero-length overlays on some Emacs versions.
        (dolist (ov (copy-sequence markdown-modern-render--overlays))
          (when (and (eq (overlay-get ov 'markdown-modern-type) 'table-grid-line)
                     (= (overlay-start ov) eol)
                     (overlay-get ov 'after-string))
            (setq markdown-modern-render--overlays
                  (delq ov markdown-modern-render--overlays))
            (delete-overlay ov)))
        (dolist (ov (overlays-in bol eol))
          (when (and (eq (overlay-get ov 'markdown-modern-type) 'table)
                     (= (overlay-start ov) bol) (= (overlay-end ov) eol))
            (overlay-put
             ov 'display
             (propertize
              (concat "└" (mapconcat (lambda (w) (make-string (+ w 2) ?─)) widths "┴") "┘")
              'face 'markdown-modern-table))))))))

(advice-add 'markdown-modern-render--table-create-overlays :around
            #'my/markdown-modern-header-only-table)

(defun my/markdown-modern-table-header-borders (_rows row-info widths)
  "Keep rendered header grid characters in the normal table face.
Only header text should be bold.  Use column boundaries rather than matching
all vertical bars, since a cell can itself contain a box-drawing character."
  (dolist (info row-info)
    (when (nth 3 info)
      (dolist (ov (overlays-in (nth 0 info) (nth 1 info)))
        (when (and (eq (overlay-get ov 'markdown-modern-type) 'table)
                   (= (overlay-start ov) (nth 0 info))
                   (= (overlay-end ov) (nth 1 info)))
          (let ((display (copy-sequence (overlay-get ov 'display)))
                (line-start 0))
            (while (< line-start (length display))
              (let ((border line-start)
                    (column 0)
                    (target 0))
                (put-text-property border (1+ border) 'face 'markdown-modern-table display)
                (dolist (width widths)
                  (setq target (+ target width 3))
                  (while (< column target)
                    (setq column (+ column (char-width (aref display border)))
                          border (1+ border)))
                  (put-text-property border (1+ border) 'face 'markdown-modern-table display))
                (setq line-start (or (and (string-match "\n" display line-start)
                                         (1+ (match-beginning 0)))
                                    (length display)))))
            (overlay-put ov 'display display)))))))

(advice-add 'markdown-modern-render--table-create-overlays :after
            #'my/markdown-modern-table-header-borders)

(defun my/markdown-modern-table-line-move (original count &optional noerror)
  "Move through source rows without whole-row display substitutions.
Temporarily clear tables at the origin and destination so logical line
movement can retain the source column, then restore the rendered grid."
  (if (or (not (derived-mode-p 'markdown-modern-mode)) line-move-visual)
      (funcall original count noerror)
    (let ((regions nil))
      (dolist (pos (list (point)
                        (save-excursion (forward-line count) (point))))
        (when-let* ((row (markdown-modern--markup-element-at pos))
                    ((markdown-modern--table-row-region-p row)))
          (cl-pushnew (markdown-modern--extend-region-to-blocks
                      (car row) (cdr row)) regions :test #'equal)))
      (if (not regions)
          (funcall original count noerror)
        (dolist (region regions)
          (markdown-modern-render--clear-region (car region) (cdr region)))
        (unwind-protect
            (let* ((column (or goal-column
                               (and (memq last-command '(next-line previous-line
                                                        evil-next-line evil-previous-line))
                                    (numberp temporary-goal-column)
                                    temporary-goal-column)
                               (current-column)))
                   (origin (point)))
              ;; GUI line-move measures display pixels, including grid strings.
              ;; Source-column movement must use buffer characters instead.
              (setq this-command (if (< count 0) 'previous-line 'next-line)
                    temporary-goal-column column)
              (forward-line count)
              (move-to-column column)
              (when (and (= origin (point)) (not noerror) (/= count 0))
                (signal (if (< count 0) 'beginning-of-buffer 'end-of-buffer) nil)))
          (setq markdown-modern--revealed-region
                (markdown-modern--markup-element-at (point)))
          (dolist (region regions)
            (markdown-modern-render--render-region (car region) (cdr region))))))))

(with-eval-after-load 'evil
  (advice-add 'evil-line-move :around #'my/markdown-modern-table-line-move))

(provide 'markdown-modern-table-source)
;;; markdown-modern-table-source.el ends here
