;;; opencode-ide-renderer.el --- Native transcript presentation -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Commentary:
;; Presentation helpers following the visual conventions of Emacs Codex IDE:
;; prompt bands, unlabelled assistant prose, muted detail rows and tool summaries.
;; This module has no dependency on Codex IDE or on the OpenCode transport.
;;; Code:
(require 'button)
(require 'cl-lib)
(require 'color)
(require 'face-remap)
(require 'json)
(require 'subr-x)
(require 'opencode-ide-navigation)

(defface opencode-ide-user-prompt-face
  '((t :inherit default :extend t)) "Submitted and editable prompts."
  :group 'opencode-ide)
(defface opencode-ide-prompt-placeholder-face
  '((t :inherit shadow :slant italic)) "Empty prompt hint."
  :group 'opencode-ide)
(defface opencode-ide-prompt-prefix-face
  '((t :inherit (opencode-ide-prompt-placeholder-face opencode-ide-user-prompt-face)))
  "The visible > prompt prefix." :group 'opencode-ide)
(defface opencode-ide-item-summary-face
  '((t :inherit font-lock-function-name-face)) "Compact tool and activity rows."
  :group 'opencode-ide)
(defface opencode-ide-item-detail-face
  '((t :inherit shadow)) "Secondary transcript information."
  :group 'opencode-ide)
(defface opencode-ide-output-separator-face
  '((t :inherit shadow)) "Rules separating prompts and responses."
  :group 'opencode-ide)
(defface opencode-ide-command-output-face
  '((t :inherit fixed-pitch :extend t)) "Code and tool output."
  :group 'opencode-ide)
(defface opencode-ide-approval-header-face
  '((t :inherit font-lock-warning-face :weight bold)) "Pending user interactions."
  :group 'opencode-ide)
(defface opencode-ide-header-line-face
  '((t :inherit (header-line font-lock-comment-face) :weight light :height 0.9))
  "Quiet session header." :group 'opencode-ide)
(defface opencode-ide-status-idle-face
  '((t :inherit success :weight semibold)) "Idle session indicator."
  :group 'opencode-ide)
(defface opencode-ide-status-running-face
  '((t :inherit mode-line-emphasis :weight bold)) "Running session indicator."
  :group 'opencode-ide)
(defface opencode-ide-status-busy-face
  '((t :inherit warning :weight bold)) "Connecting or waiting session indicator."
  :group 'opencode-ide)
(defface opencode-ide-status-error-face
  '((t :inherit error :weight bold)) "Failed session or tool indicator."
  :group 'opencode-ide)

(defvar-local opencode-ide-renderer--prompt-remap nil)
(defvar-local opencode-ide-renderer--separator-remap nil)
(defvar-local opencode-ide-renderer--colors nil)

(defun opencode-ide-renderer--blend-colors (background foreground amount)
  "Blend BACKGROUND toward FOREGROUND by AMOUNT, as in Codex IDE."
  (apply #'format "#%02x%02x%02x"
         (cl-mapcar (lambda (b f)
                      (round (/ (+ (* amount f) (* (- 1 amount) b)) 257.0)))
                    (color-values background) (color-values foreground))))

(defun opencode-ide-renderer-refresh-faces ()
  "Match Codex IDE's prompt and separator colors using buffer-local faces."
  (let* ((background (face-attribute 'default :background nil t))
         (foreground (face-attribute 'default :foreground nil t))
         (colors (list background foreground)))
    (unless (equal colors opencode-ide-renderer--colors)
      (setq opencode-ide-renderer--colors colors)
      (when opencode-ide-renderer--prompt-remap
        (face-remap-remove-relative opencode-ide-renderer--prompt-remap)
        (setq opencode-ide-renderer--prompt-remap nil))
      (when opencode-ide-renderer--separator-remap
        (face-remap-remove-relative opencode-ide-renderer--separator-remap)
        (setq opencode-ide-renderer--separator-remap nil))
      (when-let* ((bg (ignore-errors (color-name-to-rgb background)))
                  (fg (ignore-errors (color-name-to-rgb foreground))))
        (let ((dark (< (apply #'+ bg) 1.5)))
          (setq opencode-ide-renderer--prompt-remap
                (face-remap-add-relative
                 'opencode-ide-user-prompt-face
                 :background (opencode-ide-renderer--blend-colors
                              background foreground (if dark 0.12 0.05)))
                opencode-ide-renderer--separator-remap
                (face-remap-add-relative
                 'opencode-ide-output-separator-face
                 :foreground (opencode-ide-renderer--blend-colors
                              background foreground (if dark 0.35 0.22)))))))))

(defun opencode-ide-renderer-detail (text &optional face)
  "Insert a muted tree detail row containing TEXT, optionally using FACE."
  (insert (propertize (concat "  └ " text "\n")
                      'face (or face 'opencode-ide-item-detail-face))))

(defun opencode-ide-renderer-separator ()
  "Insert the subtle rule used between prompt and output sections."
  (insert (propertize (concat (make-string 72 ?-) "\n")
                      'face 'opencode-ide-output-separator-face)))

(defun opencode-ide-renderer-prompt (text)
  "Insert a submitted prompt band containing TEXT."
  (insert (propertize "\n" 'face 'opencode-ide-user-prompt-face)
          (propertize "> " 'face 'opencode-ide-prompt-prefix-face)
          (propertize text 'face 'opencode-ide-user-prompt-face)
          (propertize "\n\n" 'face 'opencode-ide-user-prompt-face)))

(defun opencode-ide-renderer-payload (value)
  "Return readable JSON for arbitrary tool VALUE, falling back to Lisp."
  (if (stringp value) value
    (condition-case nil
        (let ((json-encoding-pretty-print t)) (json-encode value))
      (error (format "%S" value)))))

(defun opencode-ide-renderer-code (text)
  "Insert tool output TEXT with a muted left rail."
  (let ((start (point)))
    (insert (propertize
             (mapconcat (lambda (line) (concat "    │ " line))
                        (split-string (string-trim-right text) "\n") "\n")
             'face 'opencode-ide-command-output-face)
            "\n")
    (save-excursion
      (goto-char start)
      (while (re-search-forward "^    │ " nil t)
        (put-text-property (match-beginning 0) (match-end 0)
                           'face 'opencode-ide-item-detail-face)))))

(defun opencode-ide-renderer--prose-p (start end)
  "Whether START..END contains no fenced or inline code."
  (not (text-property-not-all start end 'opencode-ide-code nil)))

(defconst opencode-ide-renderer--emphasis-patterns
  '(("\\(^\\|[^*]\\)\\(\\*\\*\\([^*\n ]\\(?:[^*\n]*[^*\n ]\\)?\\)\\*\\*\\)" bold)
    ("\\(^\\|[^_]\\)\\(__\\([^_\n ]\\(?:[^\n]*?[^_\n ]\\)?\\)__\\)" bold t)
    ("\\(^\\|[^*]\\)\\(\\*\\([^*\n ]\\(?:[^*\n]*[^*\n ]\\)?\\)\\*\\)" italic)
    ("\\(^\\|[^_]\\)\\(_\\([^_\n ]\\(?:[^_\n]*[^_\n ]\\)?\\)_\\)" italic t))
  "Codex IDE emphasis patterns, faces, and underscore-boundary requirements.
Group 2 contains delimiters and content; group 3 contains only content.")

(defun opencode-ide-renderer--emphasis (start end)
  "Style Markdown emphasis in START..END while preserving source text."
  (dolist (spec opencode-ide-renderer--emphasis-patterns)
    (goto-char start)
    (while (re-search-forward (car spec) end t)
      (let ((beg (match-beginning 2)) (fin (match-end 2))
            (content-start (match-beginning 3)) (content-end (match-end 3)))
        (when (and (opencode-ide-renderer--prose-p beg fin)
                   (not (get-text-property beg 'display))
                   (not (get-text-property (1- fin) 'display))
                   (or (not (nth 2 spec))
                       (and (not (and (char-before beg)
                                      (string-match-p "[[:alnum:]_]" (char-to-string (char-before beg)))))
                            (not (and (char-after fin)
                                      (string-match-p "[[:alnum:]_]" (char-to-string (char-after fin))))))))
          (put-text-property beg content-start 'display "")
          (add-face-text-property content-start content-end (cadr spec) 'append)
          (put-text-property content-end fin 'display ""))))))

(defun opencode-ide-renderer-markdown (text)
  "Insert TEXT with lightweight Markdown display, retaining its source bytes.
Only transcript output is styled.  Incomplete streamed markup stays visible.
Large responses retain plain text to bound presentation work."
  (let ((start (point)))
    (insert text)
    (unless (string-suffix-p "\n" text) (insert "\n"))
    (when (< (length text) 30000)
      (let ((end (point)) fence)
        (save-excursion
          (goto-char start)
          ;; Code is marked before prose, so literal Markdown in code stays literal.
          (while (< (point) end)
            (let ((beg (point)) (eol (line-end-position)))
              (cond
               ((looking-at "[ \t]*\\(```+\\|~~~+\\)\\(.*\\)$")
                (let* ((delimiter (match-string 1)) (language (string-trim (match-string 2)))
                       (closing (and fence (eq (car fence) (aref delimiter 0))
                                     (>= (length delimiter) (cdr fence)) (string-empty-p language))))
                  (when (or (not fence) closing)
                    (setq fence (unless closing (cons (aref delimiter 0) (length delimiter))))
                    (put-text-property beg eol 'display (if closing "" (concat "  " language)))
                    (put-text-property beg eol 'face 'opencode-ide-item-detail-face))
                  (put-text-property beg (min end (1+ eol)) 'opencode-ide-code t)))
               (fence
                (add-text-properties beg (min end (1+ eol))
                                     '(face opencode-ide-command-output-face opencode-ide-code t)))))
            (forward-line 1))
          (goto-char start)
          (while (re-search-forward "`\\([^`\n]+\\)`" end t)
            (when (opencode-ide-renderer--prose-p (match-beginning 0) (match-end 0))
              (add-text-properties (match-beginning 0) (match-end 0)
                                   '(face font-lock-keyword-face opencode-ide-code t))
              (put-text-property (match-beginning 0) (match-beginning 1) 'display "")
              (put-text-property (match-end 1) (match-end 0) 'display "")))
          (goto-char start)
          (while (re-search-forward "^\\(#+ \\)\\(.+\\)$" end t)
            (when (opencode-ide-renderer--prose-p (match-beginning 0) (match-end 0))
              (put-text-property (match-beginning 1) (match-end 1) 'display "")
              (put-text-property (match-beginning 2) (match-end 2) 'face 'bold)))
          (opencode-ide-renderer--emphasis start end)
          (goto-char start)
          (while (re-search-forward "\\[\\([^]\n]+\\)\\](\\([^ )\n]+\\))" end t)
            (when (opencode-ide-renderer--prose-p (match-beginning 0) (match-end 0))
              (let ((target (match-string-no-properties 2)))
                ;; Only web links are activated here; arbitrary tool output is data.
                (when (string-match-p "\\`https?://" target)
                  (put-text-property (match-beginning 0) (match-beginning 1) 'display "")
                  (put-text-property (match-end 1) (match-end 0) 'display "")
                  (make-text-button (match-beginning 1) (match-end 1)
                                    'follow-link t 'help-echo target
                                    'action (lambda (_button) (browse-url target))))))))))
    (when (< (length text) 30000)
      (opencode-ide-navigation-rich start (point) default-directory))))

(provide 'opencode-ide-renderer)
;;; opencode-ide-renderer.el ends here
