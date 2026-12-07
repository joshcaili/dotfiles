;;; markdown-image-paste.el --- Paste and resize images from CleanShot X & clipboard in Markdown -*- lexical-binding: t; -*-

;; Author: Antigravity Assistant
;; Keywords: markdown, media, clipboard, cleanshot, obsidian
;; Version: 1.0.0

;;; Commentary:
;; This package provides seamless pasting of images from the macOS clipboard
;; (including CleanShot X file URLs and raw PNG clipboard data) into Markdown buffers.
;; It calculates image dimensions, supports Obsidian-style formatting `![|WIDTHxHEIGHT](path)`,
;; saves files to a configurable directory, and provides interactive resizing tools.

;;; Code:

(require 'cl-lib)
(require 'subr-x)

(defgroup markdown-image-paste nil
  "Paste and resize images from CleanShot X and clipboard in Markdown."
  :group 'markdown
  :prefix "markdown-image-paste-")

(defcustom markdown-image-paste-dir "assets"
  "Directory relative to the current buffer to store pasted images."
  :type 'string
  :group 'markdown-image-paste)

(defcustom markdown-image-paste-format "![|%wx%h](%p)"
  "Format string for inserted Markdown image.
%w - image pixel width
%h - image pixel height
%p - relative path to image
%f - filename only"
  :type 'string
  :group 'markdown-image-paste)

(defcustom markdown-image-paste-filename-format "%Y-%m-%d_%H-%M-%S"
  "Format string passed to `format-time-string` for saved image filenames.
Defaults to yyyy-MM-dd_HH-mm-ss format."
  :type 'string
  :group 'markdown-image-paste)

;;;###autoload
(defun markdown-image-paste-get-clipboard-image ()
  "Retrieve image path or data from macOS clipboard (supports CleanShot X)."
  (if (not (eq system-type 'darwin))
      (error "markdown-image-paste currently supports macOS clipboard")
    (let ((file-path (markdown-image-paste--get-furl-path)))
      (if (and file-path (file-exists-p file-path))
          file-path
        ;; Fallback to raw PNG bytes from clipboard
        (markdown-image-paste--save-raw-png)))))

(defun markdown-image-paste--get-furl-path ()
  "Get POSIX path from macOS clipboard if it contains a file URL (CleanShot X)."
  (let ((script "try
    get POSIX path of (the clipboard as «class furl»)
on error
    return \"\"
end try"))
    (let ((res (string-trim (shell-command-to-string (format "osascript -e %s" (shell-quote-argument script))))))
      (when (and (> (length res) 0)
                 (file-exists-p res)
                 (string-match-p "\\.\\(png\\|jpg\\|jpeg\\|gif\\|webp\\|svg\\)$" res))
        res))))

(defun markdown-image-paste--save-raw-png ()
  "Save raw PNG/TIFF clipboard data to a temporary file."
  (let ((tmp-file (make-temp-file "paste_img_" nil ".png"))
        (pngpaste-bin (executable-find "pngpaste")))
    (if (and pngpaste-bin
             (zerop (call-process pngpaste-bin nil nil nil (expand-file-name tmp-file)))
             (file-exists-p tmp-file)
             (> (file-attribute-size (file-attributes tmp-file)) 0))
        tmp-file
      ;; Fallback using osascript with TIFF/PNG support & sips
      (let* ((script "try
    set png_data to (the clipboard as «class PNGf»)
    set fp to open for access (POSIX file \"%s\") with write permission
    set eof fp to 0
    write png_data to fp
    close access fp
    return \"OK\"
on error
    try
        set tiff_data to (the clipboard as «class TIFF»)
        set fp to open for access (POSIX file \"%s\") with write permission
        set eof fp to 0
        write tiff_data to fp
        close access fp
        return \"TIFF\"
    on error errStr
        try
            close access (POSIX file \"%s\")
        end try
        return errStr
    end try
end try")
             (cmd-script (format script tmp-file tmp-file tmp-file))
             (res (string-trim (shell-command-to-string (format "osascript -e %s" (shell-quote-argument cmd-script))))))
        (cond
         ((string-equal res "OK")
          tmp-file)
         ((string-equal res "TIFF")
          (call-process "sips" nil nil nil "-s" "format" "png" (expand-file-name tmp-file) "--out" (expand-file-name tmp-file))
          tmp-file)
         (t
          (when (file-exists-p tmp-file) (delete-file tmp-file))
          nil))))))

(defun markdown-image-paste--get-dimensions (file-path)
  "Return cons (WIDTH . HEIGHT) for FILE-PATH using macOS `sips`."
  (let ((cmd (format "sips -g pixelWidth -g pixelHeight %s" (shell-quote-argument file-path))))
    (let ((out (shell-command-to-string cmd))
          (w nil)
          (h nil))
      (when (string-match "pixelWidth:[ \t]*\\([0-9]+\\)" out)
        (setq w (string-to-number (match-string 1 out))))
      (when (string-match "pixelHeight:[ \t]*\\([0-9]+\\)" out)
        (setq h (string-to-number (match-string 1 out))))
      (if (and w h)
          (cons w h)
        (cons 400 300))))) ; Default fallback

;;;###autoload
(defun markdown-image-paste-clipboard ()
  "Paste a clipboard image in Obsidian format, or yank clipboard text."
  (interactive)
  (let ((src-file (when (eq system-type 'darwin)
                    (markdown-image-paste-get-clipboard-image))))
    (if (not src-file)
        (call-interactively #'clipboard-yank)
      (let* ((buf-dir (file-name-directory (or (buffer-file-name) default-directory)))
             (target-dir (expand-file-name markdown-image-paste-dir buf-dir))
             (_ (make-directory target-dir t))
             (ext (or (file-name-extension src-file) "png"))
             (formatted-time (format-time-string markdown-image-paste-filename-format))
             (clean-name (if (file-name-extension formatted-time)
                             formatted-time
                           (format "%s.%s" formatted-time ext)))
             (dest-file (expand-file-name clean-name target-dir))
             (rel-path (file-relative-name dest-file buf-dir)))
      
	;; Copy file if not already at destination
	(unless (string-equal (expand-file-name src-file) (expand-file-name dest-file))
          (copy-file src-file dest-file t))

	;; Get dimensions
	(let* ((dims (markdown-image-paste--get-dimensions dest-file))
               (w (car dims))
               (h (cdr dims))
               (formatted-tag markdown-image-paste-format))
        
          ;; Replace placeholders
          (setq formatted-tag (replace-regexp-in-string "%w" (number-to-string w) formatted-tag))
          (setq formatted-tag (replace-regexp-in-string "%h" (number-to-string h) formatted-tag))
          (setq formatted-tag (replace-regexp-in-string "%p" rel-path formatted-tag))
          (setq formatted-tag (replace-regexp-in-string "%f" clean-name formatted-tag))
        
          ;; Insert into buffer
          (insert formatted-tag)
          (message "Pasted image: %s [%dx%d]" rel-path w h))))))

;;;###autoload
(defun markdown-image-paste-resize-at-point (&optional new-size)
  "Interactively resize Markdown image tag at point.
NEW-SIZE can be string like \"400x200\" or integer width."
  (interactive)
  (save-excursion
    (let ((bol (line-beginning-position))
          (eol (line-end-position)))
      (goto-char bol)
      (if (re-search-forward "!\\[\\([^]]*\\)\\](\\([^)]+\\))" eol t)
          (let* ((alt (match-string 1))
                 (path (match-string 2))
                 (tag-start (match-beginning 0))
                 (tag-end (match-end 0))
                 (current-size (if (string-match "|?\\([0-9]+\\)x?\\([0-9]*\\)" alt)
                                   (if (string-empty-p (match-string 2 alt))
                                       (match-string 1 alt)
                                     (format "%sx%s" (match-string 1 alt) (match-string 2 alt)))
                                 "400x300"))
                 (input (or new-size (read-string (format "New size (WIDTHxHEIGHT or WIDTH) [current %s]: " current-size) nil nil current-size))))
            (when (and input (not (string-empty-p input)))
              (let ((new-alt (format "|%s" input)))
                (delete-region tag-start tag-end)
                (insert (format "![%s](%s)" new-alt path))
                (message "Resized image to %s" input))))
        (message "No Markdown image link found on current line")))))

;;;###autoload
(defun markdown-image-paste-adjust-width (delta)
  "Adjust image width at point by DELTA pixels (e.g. +50 or -50)."
  (interactive "nWidth delta (e.g. 50 or -50): ")
  (save-excursion
    (let ((bol (line-beginning-position))
          (eol (line-end-position)))
      (goto-char bol)
      (when (re-search-forward "!\\[|?\\([0-9]+\\)\\(?:x\\([0-9]+\\)\\)?\\](\\([^)]+\\))" eol t)
        (let* ((w (string-to-number (match-string 1)))
               (h-str (match-string 2))
               (path (match-string 3))
               (tag-start (match-beginning 0))
               (tag-end (match-end 0))
               (new-w (max 50 (+ w delta))))
          (delete-region tag-start tag-end)
          (if (and h-str (not (string-empty-p h-str)))
              (let* ((h (string-to-number h-str))
                     (ratio (/ (float h) (max 1 w)))
                     (new-h (round (* new-w ratio))))
                (insert (format "![|%dx%d](%s)" new-w new-h path))
                (message "Resized image to %dx%d" new-w new-h))
            (progn
              (insert (format "![|%d](%s)" new-w path))
              (message "Resized image width to %d" new-w))))))))

;;; Minor Mode

(defvar markdown-image-paste-mode-map
  (let ((map (make-sparse-keymap)))
    (define-key map (kbd "s-v") #'markdown-image-paste-clipboard)
    map)
  "Keymap for `markdown-image-paste-mode'.")

;;;###autoload
(define-minor-mode markdown-image-paste-mode
  "Minor mode for CleanShot X clipboard pasting and resizing in Markdown."
  :lighter " MD-Img"
  :keymap markdown-image-paste-mode-map)

;; Evil's state maps take precedence over ordinary minor-mode maps, so give
;; the Markdown-only paste binding the same priority in every editing state.
(with-eval-after-load 'evil
  (evil-define-minor-mode-key '(normal insert visual motion operator replace emacs)
    'markdown-image-paste-mode
    (kbd "s-v") #'markdown-image-paste-clipboard))

(provide 'markdown-image-paste)
;;; markdown-image-paste.el ends here
