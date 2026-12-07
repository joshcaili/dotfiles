;;; bootstrap.el --- Run the user's configuration with a browser display -*- lexical-binding: t; -*-
(require 'cl-lib)
(defvar canvas-browser-face-overrides (make-hash-table :test #'eq))
(defvar canvas-browser-root (file-name-directory load-file-name))
(setq user-emacs-directory (file-name-as-directory
                           (expand-file-name (or (getenv "CANVAS_EMACS_CONFIG") "~/.config/emacs")))
      user-init-file (expand-file-name "init.el" user-emacs-directory))

(defun canvas-browser--record-face (original face frame &rest attrs)
  "Retain font metrics that terminal Emacs cannot display itself."
  (let ((stored (gethash face canvas-browser-face-overrides))
        (tty-font (or (equal (plist-get attrs :font) "tty")
                      (equal (plist-get attrs :family) "tty"))))
    (cl-loop for (key value) on attrs by #'cddr
             ;; Theme/frame initialization can copy the TTY's cell metrics
             ;; over the configured fonts. Those values are not browser fonts.
             unless (or (and tty-font (memq key '(:font :family :foundry :width :height :weight :slant)))
                        (and (memq key '(:font :family))
                             (member value '("tty" "default" "unspecified")))
                        (and (eq key :height) (equal value 1)))
             do (setq stored (plist-put stored key value)))
    (when (and (not tty-font) (stringp (plist-get attrs :font)))
      (setq stored (plist-put stored :family (plist-get attrs :font))))
    (puthash face stored canvas-browser-face-overrides))
  (apply original face frame attrs))
(advice-add 'set-face-attribute :around #'canvas-browser--record-face)

;; These adapters affect only this dedicated process. They never alter init.el,
;; the user's ordinary Emacs server, or shared desktop/bookmark state.
(defun canvas-browser--no-frame (&rest _)
  (user-error "This Canvas editor uses a browser display; native frames are disabled"))
(advice-add 'make-frame :override #'canvas-browser--no-frame)
(require 'desktop)
(advice-add 'desktop-read :override #'ignore)
(advice-add 'desktop-save :override #'ignore)
(advice-add 'desktop-save-mode :override #'ignore)
(require 'server)
(advice-add 'server-start :override #'ignore)

;; -Q prevents automatic initialization; load the actual files in order, then
;; finish the package queues that a normal after-init hook would process.
(let ((early (expand-file-name "early-init.el" user-emacs-directory)))
  (when (file-exists-p early) (load early nil t)))
(load user-init-file nil t)
(when (fboundp 'elpaca-wait) (elpaca-wait))
(run-hooks 'after-init-hook)
(when (fboundp 'elpaca-wait) (elpaca-wait))

;; Keep this session's persistence separate from the user's desktop/session.
;; History is already read by the real init; future history saves stay private.
(let ((private (file-name-directory (or (getenv "CANVAS_BROWSER_SOCKET")
                                       (expand-file-name "canvas-browser/input.sock" temporary-file-directory)))))
  (setq savehist-file (expand-file-name "history" private)
        recentf-save-file (expand-file-name "recentf" private)
        bookmark-default-file (expand-file-name "bookmarks" private)
        desktop-save-mode nil
        bufferlo-bookmarks-save-at-emacs-exit nil
        bufferlo-bookmarks-auto-save-interval 0
        bufferlo-bookmark-frame-save-on-delete nil))
(setq inhibit-startup-screen t confirm-kill-emacs nil)
(require 'markdown-modern)
(load (expand-file-name "headless.el" canvas-browser-root) nil t)
