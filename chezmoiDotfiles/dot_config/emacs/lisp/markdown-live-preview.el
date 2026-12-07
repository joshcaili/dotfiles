;;; markdown-live-preview.el --- Reveal markdown markup on cursor  -*- lexical-binding: t; -*-

;;; Commentary:
;; Provides `markdown-live-preview-mode`, a minor mode that hooks into
;; `post-command-hook` to temporarily strip `invisible` and `display`
;; text properties from the current line. This creates an Obsidian/Typora
;; style WYSIWYG editing experience where markdown syntax is hidden until
;; your cursor moves over it.

;;; Code:

(defvar-local markdown-live-preview--last-marker nil
  "A marker pointing to the beginning of the line that was last revealed.")

(defun markdown-live-preview--reveal-line ()
  "Reveal hidden markdown syntax on the current line."
  (when (and (derived-mode-p 'markdown-mode)
             markdown-hide-markup)
    (let ((current-line (line-number-at-pos)))
      (unless (and markdown-live-preview--last-marker
                   (marker-position markdown-live-preview--last-marker)
                   (= (line-number-at-pos markdown-live-preview--last-marker) current-line))
        ;; The cursor moved to a new line. Re-hide the old line.
        (when (and markdown-live-preview--last-marker
                   (marker-position markdown-live-preview--last-marker))
          (save-excursion
            (goto-char markdown-live-preview--last-marker)
            (font-lock-flush (line-beginning-position) (line-end-position))))
        ;; Update the marker to current line
        (unless markdown-live-preview--last-marker
          (setq markdown-live-preview--last-marker (make-marker)))
        (set-marker markdown-live-preview--last-marker (line-beginning-position)))
      
      ;; Forcefully strip `invisible` and `display` properties from current line.
      ;; We do this on *every* post-command-hook to combat JIT font-lock re-hiding it
      ;; while the user types on this line.
      (with-silent-modifications
        (remove-text-properties (line-beginning-position) (line-end-position)
                                '(invisible nil display nil))))))

;;;###autoload
(define-minor-mode markdown-live-preview-mode
  "Minor mode to dynamically reveal hidden markdown markup on the current line."
  :init-value nil
  :lighter " MD-Live"
  (if markdown-live-preview-mode
      (progn
        (setq-local markdown-live-preview--last-marker nil)
        (add-hook 'post-command-hook #'markdown-live-preview--reveal-line nil t))
    (remove-hook 'post-command-hook #'markdown-live-preview--reveal-line t)
    ;; Re-hide the current line on exit
    (when (and markdown-live-preview--last-marker
               (marker-position markdown-live-preview--last-marker))
      (save-excursion
        (goto-char markdown-live-preview--last-marker)
        (font-lock-flush (line-beginning-position) (line-end-position)))
      (set-marker markdown-live-preview--last-marker nil)
      (setq-local markdown-live-preview--last-marker nil))))

(provide 'markdown-live-preview)
;;; markdown-live-preview.el ends here
