;;; opencode-ide-tool-view.el --- Readable transcript tool activity -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
;;; Code:
(require 'opencode-ide-renderer)
(require 'seq)
(require 'diff-mode)
(defvar opencode-ide-native--expanded)
(defvar opencode-ide-native--folded)
(declare-function opencode-ide-native-button "opencode-ide-native" (label function))
(declare-function opencode-ide-native-toggle-detail "opencode-ide-native" (session key &optional folded))
(declare-function opencode-ide-native-content-text "opencode-ide-native" (content))
(declare-function opencode-ide-native-error-label "opencode-ide-native" (error))

(defun opencode-ide-tool-view-kind (part)
  "Return a presentation action for tool PART, preserving unknown tool names."
  (let ((name (or (alist-get 'name part) "tool")))
    (pcase (string-remove-prefix "emacs-ide_" name)
      ((or "read" "get_buffer_text" "get_buffer_slice" "get_region_text") 'read)
      ((or "patch" "apply_patch" "edit") 'edit)
      ("write" 'write)
      ((or "grep" "search_buffers") 'search)
      ("glob" 'find)
      ("bash" 'run)
      (_ name))))

(defun opencode-ide-tool-view-path (path)
  "Return PATH relative to the conversation directory when possible."
  (when (and (stringp path) (not (string-empty-p path)))
    (save-match-data
      (if (and (file-name-absolute-p path)
               (string-prefix-p (file-name-as-directory default-directory) path))
          (file-relative-name path default-directory)
        (abbreviate-file-name path)))))

(defun opencode-ide-tool-view-files (part)
  "Return recorded file result metadata for PART as a list."
  (let ((files (alist-get 'files (alist-get 'metadata (alist-get 'state part)))))
    (if (vectorp files) (append files nil) files)))

(defun opencode-ide-tool-view-target (part)
  "Describe PART's target, including editor tools and multi-file patches."
  (let* ((input (alist-get 'input (alist-get 'state part)))
         (path (and (listp input) (or (alist-get 'filePath input) (alist-get 'path input)
                                            (alist-get 'target input))))
         (patch (and (listp input) (or (alist-get 'patchText input) (alist-get 'patch input))))
         (files (delq nil (mapcar (lambda (file) (opencode-ide-tool-view-path
                                  (or (alist-get 'file file) (alist-get 'filePath file)
                                      (alist-get 'path file))))
                                (opencode-ide-tool-view-files part)))))
    (cond
     (path (opencode-ide-tool-view-path path))
     (files (string-join (delete-dups files) ", "))
     ((stringp patch)
      (let ((start 0) paths)
        (while (string-match "^\\*\\*\\* \\(?:Update\\|Add\\|Delete\\) File: \\(.+\\)$" patch start)
          (push (opencode-ide-tool-view-path (match-string 1 patch)) paths)
          (setq start (match-end 0)))
        (string-join (delete-dups (nreverse paths)) ", ")))
     ((listp input) (or (alist-get 'command input) (alist-get 'pattern input))))))

(defun opencode-ide-tool-view-summary (part)
  "Describe PART with a friendly action, target and accurate completion state."
  (let* ((state (alist-get 'state part))
         (status (alist-get 'status state))
         (done (and (not (alist-get 'error state)) (member status '("completed" "success"))))
         (kind (opencode-ide-tool-view-kind part))
         (unchanged (and done (string-prefix-p "No changes after Emacs review."
                               (opencode-ide-native-content-text (alist-get 'content state)))))
         (file-status (and (= (length (opencode-ide-tool-view-files part)) 1)
                           (alist-get 'status (car (opencode-ide-tool-view-files part)))))
         (verb (pcase kind
                 ('read "Read") ('edit (cond (unchanged "Reviewed") ((not done) "Edit")
                                            ((equal file-status "added") "Created")
                                            ((equal file-status "deleted") "Deleted")
                                            ((equal file-status "renamed") "Renamed") (t "Edited")))
                 ('write (if done "Wrote" "Write")) ('search "Search")
                 ('find "Find files") ('run "Run") (_ kind)))
         (target (opencode-ide-tool-view-target part)))
    (concat verb (if (and (stringp target) (not (string-empty-p target)))
                     (concat " " (truncate-string-to-width
                                   (replace-regexp-in-string "[\n\r]+" " " target) 100 nil nil "…"))
                   "")
            (if unchanged " · no changes" ""))))

(defun opencode-ide-tool-view-clean-diff (diff &optional multiple)
  "Remove redundant patch scaffolding from DIFF; keep file headers for MULTIPLE."
  (let (in-hunk lines)
    (dolist (line (split-string diff "\n"))
      (when (string-prefix-p "@@" line) (setq in-hunk t))
      (unless (or (string-prefix-p "Index: " line)
                  (string-match-p "\\`=+\\'" line)
                  (and (not multiple) (not in-hunk)
                       (string-match-p "\\`\\(?:---\\|+++\\) " line)))
        (push line lines)))
    (string-join (nreverse lines) "\n")))

(defun opencode-ide-tool-view-read-text (raw)
  "Extract source text from known editor envelopes in RAW without evaluating Lisp.
Support saved line-oriented Lisp responses and JSON records.  Unknown results
remain literal so no tool output is silently discarded."
  (or (when (string-prefix-p "{" (string-trim-left raw))
        (condition-case nil
            (let ((text (alist-get 'text (json-parse-string raw :object-type 'alist))))
              (and (stringp text) text))
          (error nil)))
      (when (and (string-prefix-p "(name . " raw)
                 (string-match "^(revision \\. [0-9]+)$" raw)
                 (string-match "^(text \\. " raw)
                 (string-suffix-p ")" raw))
        (substring raw (match-end 0) -1))
      raw))

(defun opencode-ide-tool-view-diff (part)
  "Return PART's recorded applied diff, never reconstructing it from disk."
  (let* ((metadata (alist-get 'metadata (alist-get 'state part)))
         (diff (or (alist-get 'diff metadata) (alist-get 'patch metadata)))
         (files (opencode-ide-tool-view-files part)))
    (or (and (stringp diff) (not (string-empty-p diff)) diff)
        (let ((patches (delq nil (mapcar
                                 (lambda (file)
                                   (let ((patch (or (alist-get 'patch file) (alist-get 'diff file))))
                                     (when (and (stringp patch) (not (string-empty-p patch))) patch))) files))))
          (and patches (string-join patches "\n"))))))

(defun opencode-ide-tool-view-requested-diff (part)
  "Return a fallback requested diff for PART, separately labelled by the caller."
  (let* ((input (alist-get 'input (alist-get 'state part)))
         (old (and (listp input) (alist-get 'oldString input)))
         (new (and (listp input) (alist-get 'newString input)))
         (patch (and (listp input) (or (alist-get 'patchText input) (alist-get 'patch input)))))
    (or (and (stringp patch) patch)
        (and (stringp old) (stringp new)
             (concat (mapconcat (lambda (line) (concat "-" line))
                                (split-string (string-remove-suffix "\n" old) "\n") "\n")
                     "\n"
                     (mapconcat (lambda (line) (concat "+" line))
                                (split-string (string-remove-suffix "\n" new) "\n") "\n"))))))

(defun opencode-ide-tool-view-code (text &optional diff)
  "Insert TEXT as readable code; color DIFF additions and removals."
  (let ((start (point)))
    (opencode-ide-renderer-code text)
    (when diff
      (save-excursion
        (goto-char start)
        (while (re-search-forward "^    │ \\([+-].*\\)$" nil t)
          (unless (string-match-p "\\`\\(?:---\\|+++\\) " (match-string 1))
            (put-text-property (match-beginning 1) (match-end 1) 'face
                               (if (eq (char-after (match-beginning 1)) ?+) 'diff-added 'diff-removed))))))))

(defun opencode-ide-tool-view-preview (session key text &optional diff inline)
  "Render a bounded TEXT preview for SESSION and KEY.
DIFF colors changes.  INLINE shows short edit results without expansion."
  (let* ((lines (split-string (string-trim-right text) "\n"))
         (count (if (string-empty-p text) 0 (length lines)))
         (expanded (gethash (list key 'preview) opencode-ide-native--expanded))
         (folded (gethash key opencode-ide-native--folded (not inline)))
         (show (not folded)))
    (when (> count 0)
      (when show
        (opencode-ide-tool-view-code
         (if expanded text
           (let ((preview (string-join (seq-take lines 12) "\n")))
             (substring preview 0 (min 2000 (length preview))))) diff))
      (insert "  └ ")
      (opencode-ide-native-button
       (format "%s %s · %d lines"
               (if show "▾" "▸")
               (if diff "Changes" "Preview") count)
       (lambda ()
         (puthash key folded opencode-ide-native--folded)
         (opencode-ide-native-toggle-detail session key t)))
      (when (and show (or (> count 12) (> (length text) 2000)))
        (opencode-ide-native-button
         (if expanded "[Show less]" "[Show complete result]")
         (lambda () (opencode-ide-native-toggle-detail session (list key 'preview)))))
      (opencode-ide-native-button "[Copy result]" (lambda () (kill-new text) (message "Result copied")))
      (insert "\n"))))

(defun opencode-ide-tool-view-render (session part &optional identity)
  "Render PART for SESSION with readable previews and separate raw diagnostics."
  (let* ((key (or identity (alist-get 'id part)))
         (state (alist-get 'state part))
         (status (or (alist-get 'status state) "pending"))
         (error (alist-get 'error state))
         (failed (or error (member status '("error" "failed" "cancelled" "canceled"))))
         (done (member status '("completed" "success")))
         (kind (opencode-ide-tool-view-kind part))
         (raw (opencode-ide-native-content-text (alist-get 'content state)))
         (diff (and done (not failed) (memq kind '(edit write)) (opencode-ide-tool-view-diff part)))
         (requested (and done (not failed) (eq kind 'edit) (not diff)
                         (not (string-match-p "No changes" raw))
                         (opencode-ide-tool-view-requested-diff part)))
         (text (cond (diff (opencode-ide-tool-view-clean-diff diff
                            (/= (length (opencode-ide-tool-view-files part)) 1)))
                     (requested requested)
                     ((eq kind 'read) (opencode-ide-tool-view-read-text raw)) (t raw)))
         (inline (and diff (<= (length text) 2000)
                      (<= (length (split-string (string-trim-right text) "\n")) 12)))
         (raw-key (list key 'raw)))
    (insert (propertize (concat (cond (failed "✗ ") (done "✓ ") (t "● "))
                               (opencode-ide-tool-view-summary part))
                        'face (if failed 'opencode-ide-status-error-face 'opencode-ide-item-summary-face)))
    (unless (and done (not failed))
      (insert (propertize (format " · %s" status) 'face 'opencode-ide-item-detail-face)))
    (insert "\n")
    (when failed
      (opencode-ide-renderer-detail (if error (opencode-ide-native-error-label error) status) 'error))
    (when requested (opencode-ide-renderer-detail "Requested changes (applied diff unavailable)"))
    (when (and (eq kind 'read)
               (or (eq (alist-get 'truncated (alist-get 'metadata state)) t)
                   (string-match-p "^(truncated \\. t)$" raw)))
      (opencode-ide-renderer-detail "Partial file contents returned by tool"))
    ;; A small applied diff opens by default; its normal toggle still collapses it.
    (opencode-ide-tool-view-preview session (list key 'content) text (or diff requested) inline)
    (insert "  └ ")
    (opencode-ide-native-button
     (concat (if (gethash raw-key opencode-ide-native--expanded) "▾" "▸") " Raw details")
     (lambda () (opencode-ide-native-toggle-detail session raw-key)))
    (insert "\n")
    (when (gethash raw-key opencode-ide-native--expanded)
      (opencode-ide-renderer-detail "Input")
      (opencode-ide-renderer-code (opencode-ide-renderer-payload (alist-get 'input state)))
      (when (alist-get 'metadata state)
        (opencode-ide-renderer-detail "Metadata")
        (opencode-ide-renderer-code (opencode-ide-renderer-payload (alist-get 'metadata state))))
      (unless (string-empty-p raw)
        (opencode-ide-renderer-detail "Raw result")
        ;; Keep even diagnostic output bounded unless explicitly expanded.
        (opencode-ide-tool-view-preview session raw-key raw nil t)))
    (insert "\n")))

(provide 'opencode-ide-tool-view)
;;; opencode-ide-tool-view.el ends here
