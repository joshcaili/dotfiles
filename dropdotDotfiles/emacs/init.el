;; hello world
(setq use-package-compute-statistics t)
					; Silence native compilation warnings from popping up
(setq native-comp-async-report-warnings-errors 'silent)

;; Keep Ediff's control panel and comparison buffers in one frame.
(setq ediff-window-setup-function #'ediff-setup-windows-plain)
(with-eval-after-load 'ediff
  (add-to-list 'load-path (expand-file-name "lisp/opencode-ide" user-emacs-directory))
  (load (expand-file-name "lisp/my-ediff-display" user-emacs-directory)))

(defun my/reload-init-file ()
  "Save and reload the init file, then wait for Elpaca configuration.
Only save the buffer visiting the init file, if it has unsaved edits."
  (interactive)
  (let ((init-file (or user-init-file
                       (expand-file-name "init.el" user-emacs-directory))))
    (when-let* ((buffer (get-file-buffer init-file)))
      (with-current-buffer buffer
        (when (buffer-modified-p)
          (save-buffer))))
    (load-file init-file)
    ;; `load-file' queues Elpaca-managed use-package forms.  Starting the
    ;; queues alone can return before those settings have taken effect.
    (elpaca-wait)
    (message "Reloaded %s; Elpaca queues finished"
             (file-name-nondirectory init-file))))

(defun my/kill-other-buffers ()
  "Kill every other user-visible buffer.

Buffers with names beginning with a space are internal Emacs buffers and are
left alone.  Modified file buffers and buffers with running processes retain
Emacs's normal confirmation prompts."
  (interactive)
  (let ((current-buffer (current-buffer))
        (killed 0)
        (kept 0))
    (dolist (buffer (buffer-list))
      (when (and (not (eq buffer current-buffer))
                 (not (string-prefix-p " " (buffer-name buffer))))
        (if (kill-buffer buffer)
            (setq killed (1+ killed))
          (setq kept (1+ kept)))))
    (message "Killed %d other buffer%s%s"
             killed
             (if (= killed 1) "" "s")
             (if (> kept 0)
                 (format "; kept %d" kept)
               ""))))

;; Set up PATH for macOS (Homebrew)
(when (eq system-type 'darwin)
  (dolist (path '("/opt/homebrew/bin" "/usr/local/bin"))
    (when (and (file-directory-p path)
               (not (member path exec-path)))
      (add-to-list 'exec-path path)
      (setenv "PATH" (concat path ":" (getenv "PATH"))))))

;; Bootstrap Elpaca package manager
(define-advice warn (:around (orig-fun format-string &rest args) silence-elpaca-warning)
  "Silence the harmless elpaca self-activation warning."
  (unless (and (stringp format-string)
               (string-match-p "loaded before Elpaca activation" format-string)
               (memq 'elpaca args))
    (apply orig-fun format-string args)))

(defvar elpaca-installer-version 0.12)
(defvar elpaca-directory (expand-file-name "elpaca/" user-emacs-directory))
(defvar elpaca-builds-directory (expand-file-name "builds/" elpaca-directory))
(defvar elpaca-sources-directory (expand-file-name "sources/" elpaca-directory))
(defvar elpaca-order '(elpaca :repo "https://github.com/progfolio/elpaca.git"
                              :ref nil :depth 1 :inherit ignore
                              :files (:defaults "elpaca-test.el" (:exclude "extensions"))
                              :build (:not elpaca--activate-package)))
(let* ((repo  (expand-file-name "elpaca/" elpaca-sources-directory))
       (build (expand-file-name "elpaca/" elpaca-builds-directory))
       (order (cdr elpaca-order))
       (default-directory repo))
  (add-to-list 'load-path (if (file-exists-p build) build repo))
  (unless (file-exists-p repo)
    (make-directory repo t)
    (when (<= emacs-major-version 28) (require 'subr-x))
    (condition-case-unless-debug err
        (if-let* ((buffer (pop-to-buffer-same-window "*elpaca-bootstrap*"))
                  ((zerop (apply #'call-process `("git" nil ,buffer t "clone"
                                                  ,@(when-let* ((depth (plist-get order :depth)))
                                                      (list (format "--depth=%d" depth) "--no-single-branch"))
                                                  ,(plist-get order :repo) ,repo))))
                  ((zerop (call-process "git" nil buffer t "checkout"
                                        (or (plist-get order :ref) "--"))))
                  (emacs (concat invocation-directory invocation-name))
                  ((zerop (call-process emacs nil buffer nil "-Q" "-L" "." "--batch"
                                        "--eval" "(byte-recompile-directory \".\" 0 'force)")))
                  ((require 'elpaca))
                  ((elpaca-generate-autoloads "elpaca" repo)))
            (progn (message "%s" (buffer-string)) (kill-buffer buffer))
          (error "%s" (with-current-buffer buffer (buffer-string))))
      ((error) (warn "%s" err) (delete-directory repo 'recursive))))
  (unless (require 'elpaca-autoloads nil t)
    (require 'elpaca)
    (elpaca-generate-autoloads "elpaca" repo)))
(add-hook 'after-init-hook #'elpaca-process-queues)
(elpaca `(,@elpaca-order))




(elpaca elpaca-use-package
  ;; Enable :elpaca use-package keyword.
  (elpaca-use-package-mode)
  ;; Assume :elpaca t unless otherwise specified.
  (setq use-package-always-ensure t));; added by agy

;; Block until current queue processed.
(elpaca-wait)

;;When installing a package which modifies a form used at the top-level
;;(e.g. a package which adds a use-package key word),
;;use `elpaca-wait' to block until that package has been installed/configured.
;;For example:
;;(use-package general :demand t)
;;(elpaca-wait)




;; Expands to: (elpaca evil (use-package evil :demand t))
(use-package evil
  :demand t
  :init      ;; tweak evil's configuration before loading it
  (setq evil-want-integration t) ;; This is optional since it's already set to t by default.
  (setq evil-want-keybinding nil)
  (setq evil-want-minibuffer t)
  (setq evil-vsplit-window-right t)
  (setq evil-split-window-below t)
  (setq evil-echo-state nil)
  ;; Keep Emacs's universal prefix available outside Evil (and when Evil is
  ;; disabled).  `evil-want-C-u-scroll' below still makes C-u scroll in Evil
  ;; normal/motion states.
  (keymap-global-set "C-u" #'universal-argument)
  (setq evil-want-C-u-scroll t)
  (setq evil-undo-system 'undo-redo); jesh. by default it gives error of Customize 'evil-undo-system' for redo functionality

  :config
  (setq evil-respect-visual-line-mode nil) ;; Move by logical line numbers instead of visual screen lines
  (evil-mode 1)

  (evil-define-command my/evil-close-window-tab-or-frame ()
    "Close the selected split, tab, or frame."
    :repeat nil
    (interactive)
    (if-let* ((command (command-remapping 'evil-quit)))
        (call-interactively command)
      (if (or (window-parent)
              (and (bound-and-true-p tab-bar-mode)
                   (cdr (funcall tab-bar-tabs-function))))
          (evil-window-delete)
        (delete-frame))))
  (define-key evil-normal-state-map (kbd "ZQ") #'my/evil-close-window-tab-or-frame)
  
  ;; j/k move by logical line numbers (18 -> 19)
  (define-key evil-motion-state-map (kbd "j") 'evil-next-line)
  (define-key evil-motion-state-map (kbd "k") 'evil-previous-line)

  ;; Arrow keys move by visual screen lines
  (define-key evil-motion-state-map (kbd "<down>") 'evil-next-visual-line)
  (define-key evil-motion-state-map (kbd "<up>") 'evil-previous-visual-line))
(use-package evil-collection
  :after evil
  :config
  (setq evil-collection-mode-list '(dashboard dired ibuffer))
  (evil-collection-init))

;; Disable search labels, including when reloading an existing session.
(with-eval-after-load 'flash-isearch
  (when (bound-and-true-p flash-isearch-mode)
    (flash-isearch-mode -1)))

(use-package flash
  :ensure (:host github :repo "Prgebish/flash" :files ("*.el"))
  :commands (flash-jump flash-jump-continue flash-action flash-action-undo
             flash-treesitter)
  :custom
  (flash-multi-window t)
  :custom-face
  (flash-match ((t (:inherit lazy-highlight :underline nil))))
  :init
  (with-eval-after-load 'evil
    (require 'flash-evil)
    (flash-evil-setup t)
    ;; Use `s' for Flash jumps instead of the default `g s'.
    (dolist (state '(normal visual motion operator))
      (evil-global-set-key state (kbd "g s") nil)
      (evil-global-set-key state (kbd "s") #'flash-evil-jump))))

(use-package evil-motion-trainer
  :ensure (evil-motion-trainer
           :host github
           :repo "martinbaillie/evil-motion-trainer"
           :wait t)
  :after evil
  :defer 1
  :init
  ;; Permit exactly fourteen consecutive uncounted motion commands.
  (setq evil-motion-trainer-threshold 14)
  :config
  (require 'evil-motion-trainer-local
           (expand-file-name "lisp/evil-motion-trainer-local.el"
                             user-emacs-directory))
  (my/evil-motion-trainer-install)
  ;; Suggest the jump command actually configured in this setup.
  (emt-add-suggestion 'evil-next-line 'flash-jump)
  (global-evil-motion-trainer-mode 1))

;; (use-package evil-tutor)

;; Keep an active minibuffer/Vertico session on the frame where it was
;; opened.  Default t makes the minibuffer follow whichever frame you
;; select, which feels like all frames share one linked minibuffer.
(setq minibuffer-follows-selected-frame nil)
(setq resize-mini-windows t)

;; Vertico - Vertical completion UI
(use-package vertico
  :defer t 
  :custom
  ;; Keep the selected completion candidate at the viewport edge.
  (vertico-scroll-margin 0) ;not not the default
  :init
  (vertico-mode)
  :config
  ;; Reset any global SPC binding in vertico-map so typing spaces works normally
  (define-key vertico-map (kbd "SPC") nil)
  ;; Only bind SPC RET in evil normal mode for exact input exit
  (with-eval-after-load 'evil
    (evil-define-key 'normal vertico-map (kbd "SPC RET") #'vertico-exit-input))
  (require 'evil-vertico-navigation
           (expand-file-name "lisp/evil-vertico-navigation"
                             user-emacs-directory)))

;; Savehist - Save minibuffer history
(use-package savehist
  :ensure nil
  :init
  (savehist-mode))

;; Recentf - Track recently opened files
(use-package recentf
  :ensure nil
  :init
  (recentf-mode 1))

;; Marginalia - Rich annotations in minibuffer
(use-package marginalia
  :after vertico
  :init
  (marginalia-mode))

;; Orderless - Completion style for Vertico
(use-package orderless
  :custom
  (completion-styles '(orderless basic partial-completion))
  (completion-category-overrides '((file (styles basic partial-completion))))
  (orderless-matching-styles '(orderless-literal orderless-regexp)))

;; Consult - Search and navigation commands (replaces Counsel/Swiper)
(use-package consult)
:custom
(setq consult-project-function nil)

;; Embark - Act on minibuffer candidates
(use-package embark
  :ensure t
  :custom
  ;; Present actions in the active minibuffer (and thus Vertico) instead of
  ;; opening Embark's delayed verbose-actions buffer in another window.
  (embark-prompter #'embark-completing-read-prompter)
  (embark-indicators '(embark-minimal-indicator
                       embark-highlight-indicator
                       embark-isearch-highlight-indicator))
  :bind
  (("C-." . embark-act)         ;; bind this to an easy key
   ("C-;" . embark-dwim)        ;; good alternative to act
   ("C-h B" . embark-bindings)  ;; alternative for `describe-bindings'
   ;; Export a Consult file result set directly to a fully editable Dired
   ;; buffer, without first entering Embark's action picker.
   :map minibuffer-local-completion-map
   ("C-c e" . embark-export))
  :init
  ;; Optionally replace the key help with a completing-read interface
  (setq prefix-help-command #'embark-prefix-help-command)
  :config
  ;; Hide the mode line of the Embark live/completions buffers
  (add-to-list 'display-buffer-alist
               '("\\`\\*Embark Collect \\(Live\\|Completions\\)\\*"
                 nil
                 (window-parameters (mode-line-format . none)))))

;; Consult users will also want the embark-consult package.
(use-package embark-consult
  :ensure t
  :hook
  (embark-collect-mode . consult-preview-at-point-mode))

;; Consult-dir - Directory switching and insertion in minibuffer
(use-package consult-dir
  :ensure t
  :custom
  (consult-dir-shadow-filenames nil)
  :init
  (file-name-shadow-mode 1)
  :bind (("C-x C-d" . consult-dir)
         :map vertico-map
         ("C-x C-d" . consult-dir)
         ("C-x C-j" . consult-dir-jump-file)
         :map minibuffer-local-completion-map
         ("C-x C-d" . consult-dir)
         ("C-x C-j" . consult-dir-jump-file)
         :map minibuffer-local-filename-completion-map
         ("C-x C-d" . consult-dir)
         ("C-x C-j" . consult-dir-jump-file)))

;; These explicit interactive autoloads make the local commands valid before
;; General or Bufferlo inspect their bindings.  The implementation and its
;; heavier Consult/Dirvish dependencies still load only on first use.
(add-to-list 'load-path (expand-file-name "lisp/" user-emacs-directory))
(require 'image-avif-support)
(autoload 'dforderlessmv "dforderless" nil t)
(autoload 'dforderlessmv-embark "dforderless" nil t)
(autoload 'dforderless-jumper-picker "dforderless" nil t)
(autoload 'dforderless-jumper-mv "dforderless" nil t)
(autoload 'dforderless-relative-picker "dforderless" nil t)
(autoload 'dforderless-relative-mv "dforderless" nil t)
(autoload 'dforderless-minifiles-relative-picker-mv
  "dforderless-minifiles-relative-picker-mv" nil t)
(with-eval-after-load 'minifiles
  (add-to-list 'minifiles--buffer-commands
               'dforderless-minifiles-relative-picker-mv))
(autoload 'my-file-flow-global "my-file-flow" nil t)
(autoload 'my-file-flow-from-minifiles "my-file-flow" nil t)
(autoload 'my-file-flow-open-house-sidebar "my-file-flow" nil t)
(with-eval-after-load 'minifiles
  ;; `C-c m' is a chord, so it cannot collide with Evil's bare `m' (marker)
  ;; binding, which minifiles-mode deliberately leaves unbound.
  (define-key minifiles-mode-map (kbd "C-c m") #'my-file-flow-from-minifiles))
(autoload 'orderless-jumper-picker "orderless-jumper-picker" nil t)
(setq orderless-jumper-threshold-mode 'frecency
      orderless-jumper-frecency-threshold 0.3
      orderless-jumper-visit-threshold 0.3
      orderless-jumper-directory-visit-threshold 0.3
      orderless-jumper-file-visit-threshold 0.3)
(autoload 'minifiles "minifiles" nil t)
(autoload 'minifiles-buffer "minifiles" nil t)
(autoload 'minifiles-buffer-replace "minifiles" nil t)
(autoload 'minifiles-buffer-visit "minifiles" nil t)
(autoload 'minifiles-buffer-visit-tab "minifiles" nil t)
;; Allow local clients to open paths in this running Emacs instance.
(require 'server)
(unless (server-running-p) (server-start))
(autoload 'minifiles-buffer-mode "minifiles")
(autoload 'minifiles-buffer-bookmark-handler "minifiles")
(autoload 'minifiles-buffer-desktop-restore "minifiles")
(autoload 'minifiles--bufferlo-frame-restore "minifiles")
(autoload 'minifiles--bufferlo-frame-save "minifiles")
(with-eval-after-load 'desktop
  (add-to-list 'desktop-buffer-mode-handlers
               '(minifiles-buffer-mode . minifiles-buffer-desktop-restore))
  (add-to-list 'desktop-modes-not-to-save 'minifiles-mode)
  (unless (string-match-p "minifiles" desktop-buffers-not-to-save)
    (setq desktop-buffers-not-to-save
          (concat desktop-buffers-not-to-save
                  "\\|\\` ?\\*minifiles\\(?::\\| synchronization\\| recovery\\| help\\| preview\\| spacer\\)"))))
(with-eval-after-load 'bufferlo
  (dolist (command '(bufferlo-bookmark-frame-save bufferlo-bookmark-frame-save-current
						  bufferlo--bookmark-frame-save))
    (advice-add command :around #'minifiles--bufferlo-frame-save))
  (advice-add 'bufferlo--bookmark-frame-handler :around #'minifiles--bufferlo-frame-restore)
  (add-to-list 'bufferlo-bookmark-buffers-exclude-filters
               "\\` ?\\*minifiles\\(?::\\| synchronization\\| recovery\\| help\\| preview\\| spacer\\)")
  (add-to-list 'bufferlo-hidden-buffers "\\`\\*minifiles:")
  ;; Ephemeral buffers (leading space), e.g. " *which-key*", join the frame
  ;; list when shown in a side window and otherwise pollute bufferlo-snipe.
  (add-to-list 'bufferlo-hidden-buffers "\\` "))
(autoload 'bufferlo-snipe "bufferlo-snipe" nil t)
(setq minifiles-width-focus 60
      minifiles-width-nofocus 50
      minifiles-width-preview 40
      minifiles-preview nil)
(with-eval-after-load 'evil
  (evil-ex-define-cmd "minifiles" #'minifiles)
  (evil-ex-define-cmd "minifiles-buffer" #'minifiles-buffer)
  (evil-ex-define-cmd "minifiles-buffer-replace" #'minifiles-buffer-replace))
(with-eval-after-load 'embark
  (define-key embark-file-map (kbd "M") #'dforderlessmv-embark))

(use-package general
  :config
  (general-evil-setup)
  
  ;; set up 'SPC' as the global leader key
  (general-create-definer dt/leader-keys
    :states '(normal insert visual emacs)
    :keymaps 'override
    :prefix "SPC" ;; set leader
    :global-prefix "M-SPC") ;; access leader in insert mode

  (dt/leader-keys
    "SPC" '(execute-extended-command :wk "M-x")
    "." '(find-file :wk "Find file")
    "TAB TAB" '(comment-line :wk "Comment lines")
    "u" '(universal-argument :wk "Universal argument")
    "C-g" '(keyboard-quit :wk "Quit"))

  ;; Activities keybindings — disabled; replaced by bufferlo (SPC a …)
  ;; (dt/leader-keys
  ;;   "a" '(:ignore t :wk "Activities")
  ;;   "a a" '(activity-groups-resume-dwim :wk "Resume activity/group")
  ;;   "a d" '(activities-define :wk "Define/save activity")
  ;;   "a n" '(activities-new :wk "New empty activity")
  ;;   "a s" '(activities-suspend :wk "Suspend activity")
  ;;   "a k" '(activities-kill :wk "Kill activity")
  ;;   "a l" '(activities-list :wk "List activities")
  ;;   "a b" '(activities-switch-buffer :wk "Switch activity buffer")
  ;;   "a g" '(activities-revert :wk "Revert activity")
  ;;   "a RET" '(activities-switch :wk "Switch activity")
  ;;   "a G" '(activity-groups-define :wk "Define activity group"))

  ;; Bufferlo (replaces Activities + Beframe frame bookmarks / local buffers)
  (dt/leader-keys
    "a" '(:ignore t :wk "Bufferlo")
    "a a" '(bufferlo-load-dwim :wk "Resume bookmark/set")
    "a d" '(bufferlo-bm-frame-save :wk "Save frame bookmark")
    "a n" '(make-frame-command :wk "New empty frame")
    "a s" '(bufferlo-bm-frame-close-curr :wk "Close current frame bookmark")
    "a k" '(bufferlo-bms-close :wk "Close bookmark(s)")
    "a l" '(bufferlo-set-list :wk "List active sets")
    "a b" '(bufferlo-snipe :wk "Snipe local buffer")
    "a g" '(bufferlo-bm-frame-load-curr :wk "Reload current frame bookmark")
    "a RET" '(bufferlo-bm-raise :wk "Raise active bookmark")
    "a G" '(bufferlo-set-save :wk "Save bookmark set")
    "a L" '(bufferlo-set-load :wk "Load bookmark set")
    "a u" '(bufferlo-bm-frame-save-curr :wk "Update current frame bookmark"))

  ;; Beframe keybindings — disabled; replaced by bufferlo (SPC F …)
  ;; (dt/leader-keys
  ;;   "F" '(:ignore t :wk "Frames/Beframe")
  ;;   ;; "F b" '(beframe-switch-buffer :wk "Switch frame buffer") ;; moved to SPC b f
  ;;   "F B" '(beframe-switch-buffer-in-frame :wk "Switch buffer across frames")
  ;;   "F r" '(beframe-rename-current-frame :wk "Rename current frame")
  ;;   "F R" '(beframe-rename-frame :wk "Rename specific frame")
  ;;   "F m" '(beframe-buffer-menu :wk "Beframe buffer menu")
  ;;   "F k" '(beframe-kill-frame-buffers :wk "Kill frame buffers")
  ;;   "F a" '(beframe-assume-frame-buffers :wk "Assume buffers from frame")
  ;;   "F u" '(beframe-unassume-frame-buffers :wk "Unassume buffers from frame"))

  (dt/leader-keys
    "F" '(:ignore t :wk "Frames/Bufferlo")
    "F B" '(switch-to-buffer :wk "Switch buffer (global)")
    "F r" '((lambda ()
              (interactive)
              (set-frame-name (read-string "Frame name: " (frame-parameter nil 'name))))
            :wk "Rename current frame")
    "F m" '(bufferlo-list-buffers :wk "Local buffer menu")
    "F k" '(bufferlo-kill-buffers :wk "Kill local buffers")
    "F u" '(bufferlo-remove-non-exclusive-buffers :wk "Remove non-exclusive buffers")
    "F c" '(bufferlo-clear :wk "Clear local buffer list")
    "F i" '(bufferlo-ibuffer :wk "Ibuffer (local)"))

  (global-set-key (kbd "<escape>") 'keyboard-escape-quit)

  (dt/leader-keys
    "b" '(:ignore t :wk "Bookmarks/Buffers")
    "b b" '(switch-to-buffer :wk "Switch to buffer")
    "b f" '(bufferlo-snipe :wk "Snipe frame buffer")
    "b c" '(clone-indirect-buffer :wk "Create indirect buffer copy in a split")
    "b C" '(clone-indirect-buffer-other-window :wk "Clone indirect buffer in new window")
    "b d" '(bookmark-delete :wk "Delete bookmark")
    "b i" '(ibuffer :wk "Ibuffer")
    "b k" '(kill-current-buffer :wk "Kill current buffer")
    "b K" '(kill-some-buffers :wk "Kill multiple buffers")
    "b l" '(list-bookmarks :wk "List bookmarks")
    "b m" '(bookmark-set :wk "Set bookmark")
    "b n" '(next-buffer :wk "Next buffer")
    "b o" '(my/kill-other-buffers :wk "Kill other buffers")
    "b p" '(previous-buffer :wk "Previous buffer")
    "b r" '(revert-buffer :wk "Reload buffer")
    "b R" '(rename-buffer :wk "Rename buffer")
    "b s" '(basic-save-buffer :wk "Save buffer")
    "b S" '(save-some-buffers :wk "Save multiple buffers")
    "b w" '(bookmark-save :wk "Save current bookmarks to bookmark file"))

  (dt/leader-keys
    "m" '(:ignore t :wk "Move")
    "m j" '(orderless-jumper-picker :wk "Orderless Jumper")
    "m v" '(dforderlessmv :wk "DF Orderless move"))

  (dt/leader-keys
    "d" '(:ignore t :wk "Dired/Dirvish")
    "d d" '(dired :wk "Open dired")
    "d D" '(consult-dir :wk "Consult directory")
    "d h" '(my/house-avatar-ui :wk "House avatar UI")
    "d i" '(my/house-toggle-avatars :wk "Toggle House avatars")
    "d j" '(dired-jump :wk "Dired jump to current")
    "d n" '(neotree-dir :wk "Open directory in neotree")
    "d p" '(peep-dired :wk "Peep-dired")
    "d s" '(dirvish-side :wk "Dirvish sidebar")
    "d +" '(my/house-avatar-ui-thumbnail-increase :wk "Enlarge House thumbnails")
    "d =" '(my/house-avatar-ui-thumbnail-increase :wk "Enlarge House thumbnails")
    "d -" '(my/house-avatar-ui-thumbnail-decrease :wk "Shrink House thumbnails")
    "d 0" '(my/house-avatar-ui-thumbnail-reset :wk "Reset House thumbnails"))

  (dt/leader-keys
    "e" '(:ignore t :wk "Eshell/Evaluate")    
    "e b" '(eval-buffer :wk "Evaluate elisp in buffer")
    "e d" '(eval-defun :wk "Evaluate defun containing or after point")
    "e e" '(eval-expression :wk "Evaluate and elisp expression")
    "e h" '(consult-history :which-key "Eshell history")
    "e l" '(eval-last-sexp :wk "Evaluate elisp expression before point")
    "e r" '(eval-region :wk "Evaluate elisp in region")
    "e R" '(eww-reload :which-key "Reload current page in EWW")
    "e s" '(eshell :which-key "Eshell")
    "e w" '(eww :which-key "EWW emacs web wowser"))

  (dt/leader-keys
    "f" '(:ignore t :wk "Files")    
    "f c" '((lambda () (interactive)
              (find-file "~/.config/emacs/config.org")) 
            :wk "Open emacs config.org")
    "f e" '((lambda () (interactive)
              (dired "~/.config/emacs/")) 
            :wk "Open user-emacs-directory in dired")
    "f d" '(find-grep-dired :wk "Search for string in files in DIR")
    "f D" '(consult-dir :wk "Consult directory")
    "f g" '(consult-line :wk "Search for string current file")
    "f i" '((lambda () (interactive)
              (find-file "~/.config/emacs/init.el")) 
            :wk "Open emacs init.el")
    "f j" '(consult-find :wk "Jump to a file below current directory")
    "f l" '(consult-locate :wk "Locate a file")
    "f m" '(my-file-flow-global :wk "File-flow: pick/move")
    "f r" '(consult-recent-file :wk "Find recent files")
    "f s" '(:ignore t :wk "Live Dired search")
    "f s a" '(dirvish-live-search :wk "Files and directories")
    "f s d" '(dirvish-live-search-directories :wk "Directories only")
    "f s f" '(dirvish-live-search-files :wk "Files only")
    "f s r" '(dforderless-dired-relative-picker :wk "Relative fd + Wdired picker")
    "f u" '(sudo-edit-find-file :wk "Sudo find file")
    "f U" '(sudo-edit :wk "Sudo edit file"))

  (dt/leader-keys
    "g" '(:ignore t :wk "Git")    
    "g /" '(magit-displatch :wk "Magit dispatch")
    "g ." '(magit-file-displatch :wk "Magit file dispatch")
    "g b" '(magit-branch-checkout :wk "Switch branch")
    "g c" '(:ignore t :wk "Create") 
    "g c b" '(magit-branch-and-checkout :wk "Create branch and checkout")
    "g c c" '(magit-commit-create :wk "Create commit")
    "g c f" '(magit-commit-fixup :wk "Create fixup commit")
    "g C" '(magit-clone :wk "Clone repo")
    "g f" '(:ignore t :wk "Find") 
    "g f c" '(magit-show-commit :wk "Show commit")
    "g f f" '(magit-find-file :wk "Magit find file")
    "g f g" '(magit-find-git-config-file :wk "Find gitconfig file")
    "g F" '(magit-fetch :wk "Git fetch")
    "g g" '(magit-status :wk "Magit status")
    "g i" '(magit-init :wk "Initialize git repo")
    "g l" '(magit-log-buffer-file :wk "Magit buffer log")
    "g r" '(vc-revert :wk "Git revert file")
    "g s" '(magit-stage-file :wk "Git stage file")
    "g t" '(git-timemachine :wk "Git time machine")
    "g u" '(magit-stage-file :wk "Git unstage file"))

  (dt/leader-keys
    "h" '(:ignore t :wk "Help")
    "h a" '(consult-apropos :wk "Apropos")
    "h b" '(describe-bindings :wk "Describe bindings")
    "h c" '(describe-char :wk "Describe character under cursor")
    "h d" '(:ignore t :wk "Emacs documentation")
    "h d a" '(about-emacs :wk "About Emacs")
    "h d d" '(view-emacs-debugging :wk "View Emacs debugging")
    "h d f" '(view-emacs-FAQ :wk "View Emacs FAQ")
    "h d m" '(info-emacs-manual :wk "The Emacs manual")
    "h d n" '(view-emacs-news :wk "View Emacs news")
    "h d o" '(describe-distribution :wk "How to obtain Emacs")
    "h d p" '(view-emacs-problems :wk "View Emacs problems")
    "h d t" '(view-emacs-todo :wk "View Emacs todo")
    "h d w" '(describe-no-warranty :wk "Describe no warranty")
    "h e" '(view-echo-area-messages :wk "View echo area messages")
    "h f" '(describe-function :wk "Describe function")
    "h F" '(describe-face :wk "Describe face")
    "h g" '(describe-gnu-project :wk "Describe GNU Project")
    "h i" '(info :wk "Info")
    "h I" '(describe-input-method :wk "Describe input method")
    "h k" '(describe-key :wk "Describe key")
    "h l" '(view-lossage :wk "Display recent keystrokes and the commands run")
    "h L" '(describe-language-environment :wk "Describe language environment")
    "h m" '(describe-mode :wk "Describe mode")
    "h r" '(:ignore t :wk "Reload")
    "h r r" '(my/reload-init-file :wk "Reload emacs config")
    "h t" '(load-theme :wk "Load theme")
    "h v" '(describe-variable :wk "Describe variable")
    "h w" '(where-is :wk "Prints keybinding for command if set")
    "h x" '(describe-command :wk "Display full documentation for command"))

  (dt/leader-keys
    "m" '(:ignore t :wk "Org")
    "m a" '(org-agenda :wk "Org agenda")
    "m e" '(org-export-dispatch :wk "Org export dispatch")
    "m i" '(org-toggle-item :wk "Org toggle item")
    "m t" '(org-todo :wk "Org todo")
    "m B" '(org-babel-tangle :wk "Org babel tangle")
    "m T" '(org-todo-list :wk "Org todo list"))

  (dt/leader-keys
    "m b" '(:ignore t :wk "Tables")
    "m b -" '(org-table-insert-hline :wk "Insert hline in table"))

  (dt/leader-keys
    "m d" '(:ignore t :wk "Date/deadline")
    "m d t" '(org-time-stamp :wk "Org time stamp"))

  (dt/leader-keys
    "o" '(:ignore t :wk "Open")
    ;; "o d" '(dashboard-open :wk "Dashboard") ;; disabled with dashboard
    "o e" '(elfeed :wk "Elfeed RSS")
    "o f" '(make-frame :wk "Open buffer in new frame")
    "o F" '(select-frame-by-name :wk "Select frame by name"))

  ;; projectile-command-map already has a ton of bindings 
  ;; set for us, so no need to specify each individually.
  (dt/leader-keys
    "p" '(projectile-command-map :wk "Projectile"))

  (dt/leader-keys
    "s" '(:ignore t :wk "Search")
    "s d" '(dictionary-search :wk "Search dictionary")
    "s m" '(man :wk "Man pages")
    "s t" '(tldr :wk "Lookup TLDR docs for a command")
    "s w" '(woman :wk "Similar to man but doesn't require man"))

  (dt/leader-keys
    "t" '(:ignore t :wk "Toggle")
    "t c" '(my/toggle-evil-clipboard :wk "Toggle evil clipboard")
    "t e" '(eshell-toggle :wk "Toggle eshell")
    "t f" '(flycheck-mode :wk "Toggle flycheck")
    "t l" '(display-line-numbers-mode :wk "Toggle line numbers")
    "t n" '(neotree-toggle :wk "Toggle neotree file viewer")
    "t o" '(org-mode :wk "Toggle org mode")
    "t r" '(rainbow-mode :wk "Toggle rainbow mode")
    "t t" '(visual-line-mode :wk "Toggle truncated lines")
    "t g" '(my/ghostel-toggle :wk "Toggle Ghostel")
    "t v" '(vterm-toggle :wk "Toggle vterm"))
  (dt/leader-keys
    "w" '(:ignore t :wk "Windows")
    ;; Window splits
    "w c" '(evil-window-delete :wk "Close window")
    "w n" '(evil-window-new :wk "New window")
    "w s" '(evil-window-split :wk "Horizontal split window")
    "w v" '(evil-window-vsplit :wk "Vertical split window")
    ;; Window motions
    "w h" '(windmove-left :wk "Window left")
    "w j" '(windmove-down :wk "Window down")
    "w k" '(windmove-up :wk "Window up")
    "w l" '(windmove-right :wk "Window right")
    "w w" '(other-window :wk "Goto next window")
    ;; Move Windows
    "w H" '(windmove-swap-states-left :wk "Buffer move left")
    "w J" '(windmove-swap-states-down :wk "Buffer move down")
    "w K" '(windmove-swap-states-up :wk "Buffer move up")
    "w L" '(windmove-swap-states-right :wk "Buffer move right"))
  )

;;Turns off elpaca-use-package-mode current declartion
;;Note this will cause the declaration to be interpreted immediately (not deferred).
;;Useful for configuring built-in emacs features.

(defun my/toggle-evil-clipboard ()
  "Toggle system clipboard integration for Evil y/d/c operations."
  (interactive)
  (setq select-enable-clipboard (not select-enable-clipboard))
  (message "Evil system clipboard integration: %s" (if select-enable-clipboard "ON" "OFF")))

;; Ensure macOS ⌘V, ⌘C, ⌘X always operate directly on the macOS system pasteboard
(global-set-key (kbd "s-v") 'clipboard-yank)
(global-set-key (kbd "s-c") 'clipboard-kill-ring-save)
(global-set-key (kbd "s-x") 'clipboard-kill-region)

;; Use browser-style macOS shortcuts for Emacs tabs.
(require 'tab-bar)
(defun my/tab-bar-new-buffer ()
  "Return a fresh, empty Fundamental-mode buffer for a new tab."
  (generate-new-buffer "*untitled*"))

(setq tab-bar-select-tab-modifiers '(super)
      tab-bar-new-tab-choice #'my/tab-bar-new-buffer)
(tab-bar-mode 1)
(global-set-key (kbd "s-t") #'tab-bar-new-tab)
(global-set-key (kbd "s-w") #'tab-bar-close-tab)

(with-eval-after-load 'evil
  (define-key evil-normal-state-map (kbd "s-v") 'clipboard-yank)
  (define-key evil-insert-state-map (kbd "s-v") 'clipboard-yank)
  (define-key evil-visual-state-map (kbd "s-v") 'clipboard-yank)
  (define-key evil-normal-state-map (kbd "s-c") 'clipboard-kill-ring-save)
  (define-key evil-visual-state-map (kbd "s-c") 'clipboard-kill-ring-save)
  (define-key evil-normal-state-map (kbd "s-x") 'clipboard-kill-region)
  (define-key evil-visual-state-map (kbd "s-x") 'clipboard-kill-region))

;; Using RETURN to follow links in Org/Evil 
;; Unmap keys in 'evil-maps if not done, (setq org-return-follows-link t) will not work
(with-eval-after-load 'evil-maps
  (define-key evil-motion-state-map (kbd "SPC") nil)
  (define-key evil-motion-state-map (kbd "RET") nil)
  (define-key evil-motion-state-map (kbd "TAB") nil)
  ;; Move by logical line numbers (18 -> 19)
  (define-key evil-motion-state-map (kbd "j") 'evil-next-line)
  (define-key evil-motion-state-map (kbd "k") 'evil-previous-line)
  ;; Arrow keys move by visual screen lines
  (define-key evil-motion-state-map (kbd "<down>") 'evil-next-visual-line)
  (define-key evil-motion-state-map (kbd "<up>") 'evil-previous-visual-line))

;; Setting RETURN key in org-mode to follow links
(setq org-return-follows-link t)

(delete-selection-mode 1)    ;; You can select text and delete it by typing.
(electric-indent-mode -1)    ;; Turn off the weird indenting that Emacs does by default.
(electric-pair-mode 1)       ;; Turns on automatic parens pairing
;; The following prevents <> from auto-pairing when electric-pair-mode is on.
;; Otherwise, org-tempo is broken when you try to <s TAB...
(add-hook 'org-mode-hook (lambda ()
			   (setq-local electric-pair-inhibit-predicate
				       `(lambda (c)
					  (if (char-equal c ?<) t (,electric-pair-inhibit-predicate c))))))
(global-auto-revert-mode t)  ;; Automatically show changes if the file has changed
;; (setq display-line-numbers-type t)
(setq display-line-numbers-type 'relative)
(global-display-line-numbers-mode 1) ;; Display line numbers
(global-visual-line-mode t)  ;; Enable truncated lines
(menu-bar-mode -1)           ;; Disable the menu bar 
(scroll-bar-mode -1)         ;; Disable the scroll bar
(tool-bar-mode -1)           ;; Disable the tool bar
(setq org-edit-src-content-indentation 0) ;; Set src block automatic indent to 0 instead of 2.
(setq ring-bell-function 'ignore)
(global-hl-line-mode t)

;; Neovim-style scrolloff: move point and the viewport in one command instead
;; of letting redisplay perform a second, visibly separate margin correction.
(setq scroll-conservatively 101
      scroll-margin 0)

(use-package neovim-scrolloff
  :ensure nil
  :load-path "lisp/"
  :demand t
  :custom
  (my/neovim-scrolloff-margin 0)
  :config
  (my/neovim-scrolloff-mode 1))



(use-package which-key
  :defer 1
  :diminish
  :config
  (setq which-key-side-window-location 'left
	which-key-sort-order #'which-key-key-order-alpha
	which-key-allow-imprecise-window-fit nil
	which-key-sort-uppercase-first nil
	which-key-add-column-padding 1
	which-key-max-display-columns nil
	which-key-min-display-lines 6
	which-key-side-window-slot -10
	which-key-side-window-max-height 0.25
	which-key-side-window-max-width 40
	which-key-idle-delay 0.1
	which-key-max-description-length 25
	which-key-allow-imprecise-window-fit nil
	which-key-separator " → " )
  (which-key-mode 1)
  
  ;; Patch to prevent (wrong-type-argument wholenump -2) when window is too narrow
  (defun which-key--pad-column (col-keys avl-width)
    "Pad cells of COL-KEYS to AVL-WIDTH."
    (let* ((col-key-width  (+ which-key-add-column-padding
                              (which-key--max-len col-keys 0)))
           (col-sep-width  (which-key--max-len col-keys 1))
           (avl-width      (- avl-width col-key-width col-sep-width))
           (col-desc-width (min avl-width
                                (which-key--max-len
                                 col-keys 2
                                 which-key-min-column-description-width)))
           (col-width      (+ col-key-width col-sep-width col-desc-width))
           (col-format     (concat "%" (int-to-string col-key-width) "s%s%s")))
      (cons col-width
            (mapcar (pcase-lambda (`(,key ,sep ,desc ,_doc))
                      (concat
                       (format col-format key sep desc)
                       (make-string (max 0 (- col-desc-width (length desc))) ?\s)))
                    col-keys)))))

(use-package wdired
  :ensure nil
  :defer 1
  :custom
  (wdired-allow-to-change-permissions nil)   ; was t -- keep the editable surface to filenames only
  (wdired-allow-to-redirect-links nil)
  (wdired-create-parent-directories t)
  :config
  (evil-set-initial-state 'wdired-mode 'normal))

(use-package dired-basename-navigation
  :ensure nil
  :load-path "lisp/"
  :after dired
  :demand t)

(use-package wdired-basename-only
  :ensure nil
  :load-path "lisp/"
  :after wdired
  :demand t)

(use-package dirvish
  :ensure t
  :init
  (dirvish-override-dired-mode)
  :custom
  ;; Dirvish replaces ordinary Dired, so use its native icon attribute rather
  ;; than `nerd-icons-dired' overlays.  House Dired swaps this out for its
  ;; own avatar renderer.
  (dirvish-attributes '(nerd-icons file-size))
  (dirvish-quick-access-entries
   '(("h" "~/"                          "Home")
     ("d" "~/Downloads/"                "Downloads")
     ("D" "~/Documents/"                "Documents")
     ("e" "~/.config/emacs/"            "Emacs Config")
     ("t" "~/.Trash/"                   "Trash")))
  :config
  (setq delete-by-moving-to-trash t)
  (setq dired-listing-switches
        "-l --almost-all --human-readable --group-directories-first --no-group")
  (when (executable-find "gls")
    (setq insert-directory-program "gls"))
  :hook
  (dirvish-setup . (lambda ()
                     (when (bound-and-true-p nerd-icons-dired-mode)
                       (nerd-icons-dired-mode -1))))
  :bind
  (:map dirvish-mode-map
        ("a"   . dirvish-quick-access)
        ("f"   . dirvish-file-info-menu)
        ("y"   . dirvish-yank-menu)
        ("N"   . dirvish-narrow)
        ("^"   . my/dired-move-to-filename)
        ("h"   . dirvish-history-jump)
        ("s"   . dirvish-quicksort)
        ("v"   . dirvish-vc-menu)
        ("TAB" . dirvish-subtree-toggle)
        ("M-f" . dirvish-history-go-forward)
        ("M-b" . dirvish-history-go-backward)
        ("M-l" . dirvish-ls-subdirs-setup)
        ("M-m" . dirvish-mark-menu)
        ("M-t" . dirvish-layout-toggle)
        ("M-s" . dirvish-setup-menu)
        ("M-e" . dirvish-emerge-menu)))

(use-package dirvish-embark-export
  :ensure nil
  :load-path "lisp/"
  :after (dirvish embark)
  :demand t)

;;; Add our custom themes directory to the custom theme load path
(add-to-list 'custom-theme-load-path (expand-file-name "themes" user-emacs-directory))
;; Edit this setting to choose the theme used on every startup.
;; M-x load-theme changes only the current session.
(setq my/startup-theme 'modus-operandi-tinted)

;; Keep SynthWave isolated: Emacs otherwise stacks themes, allowing its
;; package faces to show through when another theme does not define them.
(defvar my/synthwave84-updating nil)

(defun my/synthwave84-heading-backgrounds ()
  "Preserve heading typography and use the active theme's heading colors."
  (let ((background (if (memq 'synthwave84 custom-enabled-themes)
                        'unspecified
                      "#98FB98")))
    (custom-theme-set-faces
     'user
     `(org-level-1 ((t (:background ,background :extend t :height 1.8 :family "JetBrains Mono"))))
     `(org-level-2 ((t (:background ,background :extend t :height 1.5))))
     `(org-level-3 ((t (:background ,background :extend t :height 1.3))))
     `(org-level-4 ((t (:background ,background :extend t :height 1.1 :family "Monospace")))))))

(defun my/synthwave84-theme-changed (theme)
  "Prevent SynthWave colors from leaking into other enabled themes."
  ;; Spacious Padding uses a synthetic theme for settings and computed faces.
  ;; Enabling it is not a request to switch the editor's color theme.
  (unless (or my/synthwave84-updating (eq theme 'spacious-padding))
    (let ((my/synthwave84-updating t))
      (when (and (memq theme custom-enabled-themes)
                 (memq 'synthwave84 custom-enabled-themes))
        (if (eq theme 'synthwave84)
            (dolist (other (copy-sequence custom-enabled-themes))
              (unless (memq other '(synthwave84 spacious-padding))
                (disable-theme other)))
          (disable-theme 'synthwave84)))
      (my/synthwave84-heading-backgrounds)
      ;; Recompute cached padding colors after removing the previous theme.
      (when (bound-and-true-p spacious-padding-mode)
        (spacious-padding-set-faces)))))

(add-hook 'enable-theme-functions #'my/synthwave84-theme-changed)
(add-hook 'disable-theme-functions #'my/synthwave84-theme-changed)

(defun my/load-startup-theme ()
  "Load `my/startup-theme' without stacking previously enabled color themes."
  (mapc #'disable-theme (copy-sequence custom-enabled-themes))
  (load-theme my/startup-theme t))

(use-package modus-themes
  :ensure t
  :init
  (setq modus-themes-italic-constructs t)
  :config
  (when (string-prefix-p "modus-" (symbol-name my/startup-theme))
    (my/load-startup-theme)))

;; Local themes do not need to wait for Modus package installation.
(unless (string-prefix-p "modus-" (symbol-name my/startup-theme))
  (my/load-startup-theme))

;; dired-preview is disabled in favor of dirvish's built-in preview
;; (use-package dired-preview
;;   :ensure (dired-preview :host github :repo "protesilaos/dired-preview")
;;   :config
;;   (setq dired-preview-delay 0)
;;   (dolist (cmd '(evil-next-line evil-previous-line next-line previous-line))
;;     (add-to-list 'dired-preview-trigger-commands cmd))
;;   ;; Spoof major-mode so dired-preview works in wdired
;;   (defun dired-preview-wdired-spoof-a (orig-fun &rest args)
;;     (let ((major-mode (if (eq major-mode 'wdired-mode) 'dired-mode major-mode)))
;;       (apply orig-fun args)))
;;   (dolist (fun '(dired-preview-trigger
;;                  dired-preview-enable-preview
;;                  dired-preview-disable-preview
;;                  dired-preview--close-previews-outside-dired
;;                  dired-preview--on))
;;     (advice-add fun :around #'dired-preview-wdired-spoof-a))
;;   (dired-preview-global-mode 1))

(use-package nerd-icons)
(use-package nerd-icons-dired
  :hook (dired-mode . (lambda ()
                        (unless (or (bound-and-true-p dirvish-override-dired-mode)
                                    (and (fboundp 'dirvish-curr) (dirvish-curr)))
                          (nerd-icons-dired-mode 1)))))

(use-package dired
  :ensure nil
  :custom
  (dired-dwim-target nil)
  :config
  (defun my/dired-other-window-target-directories ()
    "Return target directories from other visible Dired windows.
Signal a user error when no other Dired window is visible on the
current frame."
    (or (dired-dwim-target-next)
        (user-error "No other visible Dired window")))

  (defun my/dired-do-rename-to-other-window (&optional arg)
    "Rename marked files to the other visible Dired window.
With prefix argument ARG, select files as in `dired-do-rename'."
    (interactive "P")
    (let ((dired-dwim-target
           #'my/dired-other-window-target-directories))
      (dired-do-rename arg)))

  (defun my/dired-do-copy-to-other-window (&optional arg)
    "Copy marked files to the other visible Dired window.
With prefix argument ARG, select files as in `dired-do-copy'."
    (interactive "P")
    (let ((dired-dwim-target
           #'my/dired-other-window-target-directories))
      (dired-do-copy arg)))

  (defun my/dired-move-to-filename ()
    "Move point to the beginning of the filename on the current line."
    (interactive)
    (dired-move-to-filename))
  (defalias 'my-dired-move-to-filename #'my/dired-move-to-filename)

  (defun my/dired-move-with-consult-dir (&optional arg)
    "Move marked file(s) or file at point, choosing destination with `consult-dir`."
    (interactive "P")
    (minibuffer-with-setup-hook
        #'consult-dir
      (dired-do-rename arg)))
  (defalias 'my-dired-move-with-consult-dir #'my/dired-move-with-consult-dir)

  (evil-define-key '(normal motion) dired-mode-map
    (kbd "gr") #'wdired-change-to-wdired-mode
    (kbd "gR") #'my/dired-move-with-consult-dir
    (kbd "gC") #'my/dired-do-copy-to-other-window
    (kbd "^")  #'my/dired-move-to-basename
    (kbd "g^") #'my/dired-move-to-filename
    (kbd "j")  #'my/dired-next-line-to-basename
    (kbd "k")  #'my/dired-previous-line-to-basename
    (kbd "0")  #'my/dired-move-to-filename
    (kbd "_")  #'my/dired-move-to-filename)
  (evil-define-key '(normal motion) dirvish-mode-map
    (kbd "^")  #'my/dired-move-to-basename
    (kbd "g^") #'my/dired-move-to-filename
    (kbd "j")  #'my/dired-next-line-to-basename
    (kbd "k")  #'my/dired-previous-line-to-basename)
  ;; Wdired replaces the Dired/Dirvish local map wholesale, so it needs its
  ;; own Evil-state bindings rather than relying on either map above.
  (evil-define-key '(normal motion) wdired-mode-map
    (kbd "^") #'my/dired-move-to-basename
    (kbd "g^") #'my/dired-move-to-filename
    (kbd "j") #'my/dired-next-line-to-basename
    (kbd "k") #'my/dired-previous-line-to-basename
    (kbd "0") #'my/dired-move-to-filename
    (kbd "_") #'my/dired-move-to-filename))

(use-package house-obsidian-sync
  :ensure nil
  :load-path "lisp/"
  :after (dired wdired)
  :demand t)

(use-package house-avatar-ui
  :ensure nil
  :load-path "lisp/"
  :after (dirvish nerd-icons)
  :commands my/house-avatar-ui)

(use-package dirvish-live-search
  :ensure nil
  :load-path "lisp/"
  :after (dirvish orderless)
  :commands (dirvish-live-search
             dirvish-live-search-files
             dirvish-live-search-directories))

(use-package dforderless-dired-relative-picker
  :ensure nil
  :load-path "lisp/"
  :after (dirvish orderless)
  :commands dforderless-dired-relative-picker)

(use-package grease
  :ensure (:host github :repo "mwac-dev/grease.el")
  :commands (grease-open grease-toggle grease-here))

(use-package forge-cursor
  :defer t 
  :ensure (:host github :repo "barrulus/forge-cursor" :files ("*.el"))
  :config
  ;; forge-cursor enables comet-trail automatically. Disable it here:
  (remove-hook 'prog-mode-hook 'comet-trail-mode)
  (remove-hook 'text-mode-hook 'comet-trail-mode))

(use-package emacs-everywhere
  :ensure (:host github :repo "tecosaur/emacs-everywhere")
  :config
  (when (eq system-type 'darwin)
    (load (expand-file-name "lisp/my-emacs-everywhere-vivaldi" user-emacs-directory))))







(add-to-list 'load-path (expand-file-name "lisp" user-emacs-directory))

(use-package prot-modeline
  :ensure nil
  :config
  (when (boundp 'mode-line-compact)
    (setq mode-line-compact nil)) ; Emacs 28
  (when (boundp 'mode-line-right-align-edge)
    ;; Align to the window edge so margin/padding space stays usable for
    ;; right-side constructs (Bufferlo badge, Keycast) instead of looking empty.
    (setq mode-line-right-align-edge 'window)) ; Emacs 30
  
  (setq-default mode-line-format
                '("%e"
                  prot-modeline-kbd-macro
                  prot-modeline-narrow
                  prot-modeline-buffer-status
                  prot-modeline-input-method
                  prot-modeline-evil
                  ;; prot-modeline-activity ;; disabled with activities
                  prot-modeline-buffer-identification
                  "  "
                  prot-modeline-major-mode
                  prot-modeline-process
                  "  "
                  prot-modeline-vc-branch
                  "  "
                  prot-modeline-eglot
                  "  "
                  prot-modeline-flymake
                  "  "
                  mode-line-format-right-align ; Emacs 30
                  ;; Bookmark first on the right so keycast/misc truncate before it.
                  prot-modeline-bufferlo
                  " "
                  prot-modeline-notmuch-indicator
                  "  "
                  prot-modeline-misc-info
                  " "))
  ;; Some major modes replace the default mode line.  Preserve the frame
  ;; bookmark there, and give minifiles columns a compact bookmark line.
  (add-hook 'after-change-major-mode-hook #'prot-modeline-ensure-bufferlo)
  (dolist (buffer (buffer-list))
    (with-current-buffer buffer (prot-modeline-ensure-bufferlo)))

  ;; The Bufferlo label changes colour with frame focus, including when two
  ;; Emacs frames share a monitor.
  (defun my/prot-modeline-refresh-on-focus-change ()
    "Refresh modelines after Emacs learns that frame focus changed."
    (force-mode-line-update t))
  (add-function :after after-focus-change-function
                #'my/prot-modeline-refresh-on-focus-change)

  (with-eval-after-load 'spacious-padding
    (defun prot/modeline-spacious-indicators ()
      "Set box attribute to `'prot-modeline-indicator-button' if spacious-padding is enabled."
      (if (bound-and-true-p spacious-padding-mode)
          (set-face-attribute 'prot-modeline-indicator-button nil :box t)
        (set-face-attribute 'prot-modeline-indicator-button nil :box 'unspecified)))

    ;; Run it at startup and then afterwards whenever
    ;; `spacious-padding-mode' is toggled on/off.
    (prot/modeline-spacious-indicators)

    (add-hook 'spacious-padding-mode-hook #'prot/modeline-spacious-indicators)))

(use-package spacious-padding
  :ensure t
  :config
  (setq spacious-padding-widths
        '( :internal-border-width 15
           :header-line-width 4
           :mode-line-width 6
           :tab-width 4
           :right-divider-width 30
           :scroll-bar-width 8))

  ;; (setq spacious-padding-subtle-mode-line  ; so prot has single line clear modeline (no background color) but i like the colors
  ;;       '(:mode-line-active default :mode-line-inactive default))
  ;;       '(:mode-line-active default :mode-line-inactive vertical-border)) ;; hides the line

  (spacious-padding-mode 1))

(use-package keycast
  :ensure t
  :config
  (setq keycast-mode-line-format "%2s%k%c%R")
  ;; Insert after misc-info so Keycast sits to the right of the Bufferlo
  ;; bookmark; narrow windows truncate Keycast first, not [bookmark].
  (setq keycast-mode-line-insert-after 'prot-modeline-misc-info)
  (setq keycast-mode-line-window-predicate 'mode-line-window-selected-p)
  (setq keycast-mode-line-remove-tail-elements nil)

  (dolist (input '(self-insert-command org-self-insert-command))
    (add-to-list 'keycast-substitute-alist `(,input "." "Typing…")))

  (dolist (event '(mouse-event-p mouse-movement-p mwheel-scroll))
    (add-to-list 'keycast-substitute-alist `(,event nil)))

  (keycast-mode-line-mode 1))

;; (use-package ellam
;;   :ensure t
;;   :init
;;   (setopt ellama-keymap-prefix "C-c e")
;;   (setopt ellama-language "English")
;;   (require 'llm-ollama)
;;   (setopt ellama-provider
;;           (make-llm-ollama
;;            :chat-model "qwen2.5:7b"
;;            :Embedding-model "nomic-embed-text"))) ;; assumes you use nomic-embed-text or similar for embeddings

(use-package transient :ensure t)

(setq magit-define-global-key-bindings nil)
(use-package magit
  ;; Activate Magit independently of optional extensions on fresh startups.
  :ensure t
  :commands (magit-status)
  :config
  (add-to-list 'load-path
               (expand-file-name "lisp/magit-git-graph/" user-emacs-directory))
  (require 'magit-git-graph)
  (global-magit-git-graph-mode 1))

(use-package codex-ide
  :ensure (codex-ide :host github :repo "dgillis/emacs-codex-ide")
  :bind ("C-c C-;" . codex-ide-menu))

(with-eval-after-load 'codex-ide-header
  (defun my-codex-ide-hide-header-focus (&optional session)
    "Keep file focus beneath submitted prompts instead of in the header."
    (let* ((session (or session
                        (codex-ide--get-default-session-for-current-buffer)))
           (buffer (and session (codex-ide-session-buffer session))))
      (when (buffer-live-p buffer)
        (with-current-buffer buffer
          (when (and (stringp header-line-format)
                     (string-match "\\` Focus: .*?\\(?: | \\|\\'\\)"
                                   header-line-format))
            (setq header-line-format
                  (unless (= (match-end 0) (length header-line-format))
                    (concat (substring header-line-format 0 1)
                            (substring header-line-format (match-end 0))))))))))
  (advice-add 'codex-ide--update-header-line :after
              #'my-codex-ide-hide-header-focus))

(use-package ghostel
  :ensure t)

(use-package evil-ghostel
  :ensure t
  :after (ghostel evil)
  :hook (ghostel-mode . evil-ghostel-mode))

(defun my/ghostel-toggle ()
  "Toggle a project-scoped Ghostel terminal in a bottom split."
  (interactive)
  (require 'ghostel)
  (let* ((project (project-current nil))
         (buffers (cond
                   ((derived-mode-p 'ghostel-mode) (list (current-buffer)))
                   (project (ghostel-project-buffer-list))
                   (t (delq nil (list (get-buffer ghostel-buffer-name))))))
         (buffer (car buffers))
         (window (and buffer (get-buffer-window buffer))))
    (if window
        (quit-window nil window)
      ;; Ghostel normally prefers the current window.  Give its pop-to-buffer
      ;; action the same bottom-split behavior as `vterm-toggle'.
      (let ((display-buffer--same-window-action
             '((display-buffer-reuse-window display-buffer-at-bottom)
               (window-height . 0.4))))
        (if project
            (ghostel-project)
          (ghostel))))))

(defun my/opencode-ide-enable-file-recovery ()
  "Install file recovery after Elpaca has activated OpenCode's dependencies."
  (require 'opencode-ide)
  (opencode-ide-review-recovery--file-selected))

(use-package opencode-ide
  :ensure nil
  :load-path (lambda () (list (expand-file-name "lisp/opencode-ide" user-emacs-directory)))
  :commands (opencode-ide opencode-ide-continue opencode-ide-resume opencode-ide-toggle)
  :bind ("C-c C-'" . opencode-ide-menu)
  :init
  ;; Keep command autoloads available during startup; Transient is activated
  ;; asynchronously by Elpaca and must be ready before loading OpenCode.
  (if (bound-and-true-p elpaca-after-init-time)
      (my/opencode-ide-enable-file-recovery)
    (add-hook 'elpaca-after-init-hook #'my/opencode-ide-enable-file-recovery))
  :custom
  (opencode-ide-terminal-backend 'ghostel)
  (opencode-ide-window-side 'right)
  :config
  (opencode-ide-emacs-tools-setup))

;; Upstream Claude Code IDE, retained beside the OpenCode fork for comparison.
(use-package websocket
  :ensure t)

(use-package claude-code-ide
  :ensure nil
  :load-path (lambda () (list (expand-file-name "lisp/claude-code-ide" user-emacs-directory)))
  :commands (claude-code-ide claude-code-ide-continue claude-code-ide-resume)
  :bind ("C-c C-[" . claude-code-ide-menu)
  :custom
  (claude-code-ide-terminal-backend 'vterm)
  (claude-code-ide-window-side 'right)
  :config
  (claude-code-ide-emacs-tools-setup))

(use-package gptel
  :ensure t
  :config
  (setq gptel-model 'qwen2.5:7b
        gptel-backend (gptel-make-ollama "Ollama"
                        :host "localhost:11434"
                        :stream t
                        :models '(qwen2.5:7b))))
(custom-set-variables
 ;; custom-set-variables was added by Custom.
 ;; If you edit it by hand, you could mess it up, so be careful.
 ;; Your init file should contain only one such instance.
 ;; If there is more than one, they won't work right.
 '(codex-ide-new-session-split 'vertical)
 '(custom-safe-themes
   '("609ac5353f59d959468c69a5939daa3c4054fc904ab2097a6a27d93655f64964"
     "28f3ac0f5fade64dc7e27abe9d32e7d85576c40940977e8e319f25055d3a28b7"
     "967c23e9ba179b80560774419f081df22e7674aac23c5c550b817e4a1ce7d058"
     "138ed99a323c1b93c52f4b3726caf2bc634b79a76fa63a3d3aff76394db5f28f"
     "10e330880269244ae45ae9e02fe6f55766da9e15036e7c7f07d7ce228195deb5"
     default))
 '(my/house-avatar-ui-thumbnail-size 144)
 '(opencode-ide-cli-extra-flags "")
 '(opencode-ide-cli-path "opencode")
 '(opencode-ide-focus-on-open t)
 '(opencode-ide-focus-opencode-after-ediff t)
 '(opencode-ide-share-opened-file t)
 '(opencode-ide-show-opencode-window-in-ediff t)
 '(opencode-ide-switch-tab-on-ediff t)
 '(opencode-ide-system-prompt nil)
 '(opencode-ide-use-ide-diff t)
 '(opencode-ide-use-side-window t)
 '(opencode-ide-window-height 20)
 '(opencode-ide-window-side 'right nil nil "Customized with use-package opencode-ide")
 '(opencode-ide-window-width 100)
 '(package-selected-packages '(pulsar)))
(custom-set-faces
 ;; custom-set-faces was added by Custom.
 ;; If you edit it by hand, you could mess it up, so be careful.
 ;; Your init file should contain only one such instance.
 ;; If there is more than one, they won't work right.
 '(mark-graf-heading-1 ((t (:inherit org-level-1))))
 '(mark-graf-heading-2 ((t (:inherit org-level-2))))
 '(mark-graf-heading-3 ((t (:inherit org-level-3))))
 '(mark-graf-heading-4 ((t (:inherit org-level-4))))
 '(markdown-header-face-1 ((t (:inherit org-level-1))))
 '(markdown-header-face-2 ((t (:inherit org-level-2))))
 '(markdown-header-face-3 ((t (:inherit org-level-3))))
 '(markdown-header-face-4 ((t (:inherit org-level-4))))
 '(markdown-modern-bold ((t (:inherit nil :weight bold :background unspecified :foreground unspecified))))
 '(markdown-modern-bold-italic ((t (:inherit nil :weight bold :slant italic :background unspecified :foreground unspecified))))
 '(markdown-modern-heading-1 ((t (:inherit org-level-1))))
 '(markdown-modern-heading-2 ((t (:inherit org-level-2))))
 '(markdown-modern-heading-3 ((t (:inherit org-level-3))))
 '(markdown-modern-heading-4 ((t (:inherit org-level-4))))
 '(org-level-1 ((t (:background "#98FB98" :extend t :height 1.8 :family "JetBrains Mono"))))
 '(org-level-2 ((t (:background "#98FB98" :extend t :height 1.5))))
 '(org-level-3 ((t (:background "#98FB98" :extend t :height 1.3))))
 '(org-level-4 ((t (:background "#98FB98" :extend t :height 1.1 :family "Monospace")))))


(use-package vterm
  :defer t
  :config
  (setq shell-file-name "/bin/sh"
        vterm-max-scrollback 5000))


(use-package vterm-toggle
  :defer t
  :after vterm
  :config
  ;; When running programs in Vterm and in 'normal' mode, make sure that ESC
  ;; kills the program as it would in most standard terminal programs.
  (evil-define-key 'normal vterm-mode-map (kbd "<escape>") 'vterm--self-insert)
  (setq vterm-toggle-fullscreen-p nil)
  (setq vterm-toggle-scope 'project)
  (add-to-list 'display-buffer-alist
               '((lambda (buffer-or-name _)
                   (let ((buffer (get-buffer buffer-or-name)))
                     (with-current-buffer buffer
                       (or (equal major-mode 'vterm-mode)
                           (string-prefix-p vterm-buffer-name (buffer-name buffer))))))
                 (display-buffer-reuse-window display-buffer-at-bottom)
                 ;;(display-buffer-reuse-window display-buffer-in-direction)
                 ;;display-buffer-in-direction/direction/dedicated is added in emacs27
                 ;;(direction . bottom)
                 ;;(dedicated . t) ;dedicated is supported in emacs27
                 (reusable-frames . visible)
                 (window-height . 0.4))))


(use-package rainbow-delimiters
  :hook ((emacs-lisp-mode . rainbow-delimiters-mode)
         (clojure-mode . rainbow-delimiters-mode)))

(use-package rainbow-mode
  :diminish
  :hook org-mode prog-mode)
;; --- Disabled: beframe (replaced by bufferlo) ---
;; (use-package beframe
;;   :ensure t
;;   :demand t
;;   :init
;;   (beframe-mode 1)
;;   :config
;;   ;; Integrate with consult-buffer if consult is loaded
;;   (with-eval-after-load 'consult
;;     (defface beframe-buffer
;;       '((t :inherit font-lock-string-face))
;;       "Face for `consult' framed buffers.")
;;
;;     (defvar beframe-consult-source
;;       `(:name     "Frame-specific buffers (current frame)"
;; 		  :narrow   ?F
;; 		  :category buffer
;; 		  :face     beframe-buffer
;; 		  :history  buffer-name-history
;; 		  :state    ,#'consult--buffer-state
;; 		  :default  t
;; 		  :items    ,#'beframe-buffer-names))
;;
;;     (add-to-list 'consult-buffer-sources 'beframe-consult-source)))

;; --- Disabled: activities + activity-groups (replaced by bufferlo) ---
;; (use-package activities
;;   :ensure t
;;   :demand t
;;   :init
;;   (setq activities-resume-into-frame 'new)
;;   (activities-mode 1)
;;   ;; (activities-tabs-mode 1) ; use frames, not tab-bar
;;   :bind
;;   (("C-x C-a C-n" . activities-new)
;;    ("C-x C-a C-d" . activities-define)
;;    ("C-x C-a C-s" . activities-suspend)
;;    ("C-x C-a C-k" . activities-kill)
;;    ("C-x C-a RET" . activities-switch)
;;    ("C-x C-a b"   . activities-switch-buffer)
;;    ("C-x C-a g"   . activities-revert)
;;    ("C-x C-a l"   . activities-list)))
;;
;; (use-package activity-groups
;;   :ensure nil
;;   :load-path "lisp/"
;;   :after activities
;;   :demand t
;;   :bind
;;   (("C-x C-a C-a" . activity-groups-resume-dwim))
;;   :commands (activity-groups-define activity-groups-resume-dwim))

(use-package bufferlo
  :ensure t
  :demand t
  :init
  ;; Prefer frame bookmarks over tab-bar workflows
  (setq bufferlo-bookmarks-auto-save-interval 0) ; no timer auto-save
  (setq bufferlo-bookmark-frame-load-make-frame t) ; default nil
  ;; Persist all active frame/tab bookmarks (including bookmark-set members)
  ;; to the bookmark file when Emacs exits.
  (setq bufferlo-bookmarks-save-at-emacs-exit 'all)
  ;; Bufferlo defaults to `noload' at startup.  Restore saved bookmarks so
  ;; their frame/tab associations and local buffer sets resume with Desktop.
  (setq bufferlo-bookmarks-load-at-emacs-startup 'noload)
  (setq bufferlo-bookmark-frame-save-on-delete nil) ; save manually; never prompt on frame close
  ;; The modeline supplies the active frame bookmark as a purple [NAME]
  ;; indicator on the right; suppress Bufferlo's separate Bfl[F:NAME] item.
  (setq bufferlo-mode-line nil)
  :bind
  (("C-x C-a C-d" . bufferlo-bm-frame-save)
   ("C-x C-a C-n" . make-frame-command)
   ("C-x C-a C-s" . bufferlo-bm-frame-close-curr)
   ("C-x C-a C-k" . bufferlo-bms-close)
   ("C-x C-a RET" . bufferlo-bm-raise)
   ("C-x C-a b"   . bufferlo-snipe)
   ("C-x C-a g"   . bufferlo-bm-frame-load-curr)
   ("C-x C-a l"   . bufferlo-set-list)
   ("C-x C-a G"   . bufferlo-set-save)
   ("C-x C-a L"   . bufferlo-set-load))
  :config
  (bufferlo-mode 1)
  ;; Remove the old item too when this configuration is reloaded while
  ;; Bufferlo is already enabled.
  (bufferlo--reset-mode-line)
  (force-mode-line-update t)
  (bufferlo-anywhere-mode 1)
  ;; Local-first consult-buffer (same role as former beframe consult source)
  (with-eval-after-load 'consult
    (defvar my/bufferlo-consult--source-local-buffers
      (list :name "Bufferlo Local Buffers"
            :narrow ?l
            :category 'buffer
            :face 'consult-buffer
            :history 'buffer-name-history
            :state #'consult--buffer-state
            :default t
            :items (lambda ()
                     (consult--buffer-query
                      :predicate #'bufferlo-local-buffer-p
                      :sort 'visibility
                      :as #'buffer-name)))
      "Local Bufferlo buffers for `consult-buffer'.")
    (defvar my/bufferlo-consult--source-other-buffers
      (list :name "Bufferlo Other Buffers"
            :narrow ?o
            :category 'buffer
            :face 'consult-buffer
            :history 'buffer-name-history
            :state #'consult--buffer-state
            :items (lambda ()
                     (consult--buffer-query
                      :predicate #'bufferlo-non-local-buffer-p
                      :sort 'visibility
                      :as #'buffer-name)))
      "Non-local Bufferlo buffers for `consult-buffer'.")
    (add-to-list 'consult-buffer-sources 'my/bufferlo-consult--source-other-buffers)
    (add-to-list 'consult-buffer-sources 'my/bufferlo-consult--source-local-buffers)))

(use-package bufferlo-snipe
  :ensure nil
  :load-path "lisp/"
  :after (bufferlo evil)
  :commands bufferlo-snipe)

(use-package bufferlo-load-dwim
  :ensure nil
  :load-path "lisp/"
  :after bufferlo
  :demand t
  :bind
  (("C-x C-a C-a" . bufferlo-load-dwim))
  :commands bufferlo-load-dwim)

;; Session restore: frames, buffers, window layouts
(use-package desktop
  :ensure nil
  :init
  (setq desktop-restore-frames t
        desktop-load-locked-desktop t)
  (desktop-save-mode 1))

(global-set-key (kbd "C-=") 'global-text-scale-adjust)
(global-set-key (kbd "C--") 'global-text-scale-adjust)
;; Move buffer-local text scaling to the former global-scaling chord.
(global-set-key (kbd "C-x C-M-+") 'text-scale-adjust)
(global-set-key (kbd "C-x C-M-=") 'text-scale-adjust)
(global-set-key (kbd "C-x C-M--") 'text-scale-adjust)
(global-set-key (kbd "C-x C-M-0") 'text-scale-adjust)
;; (global-set-key (kbd "<S-wheel-up>") 'text-SCALE-increase); it actually needs to be lowercase c god damn it
;; (global-set-key (kbd "<S-wheel-down>") 'text-scale-decrease)
(global-set-key (kbd "<s-wheel-up>") 'text-scale-increase)
(global-set-key (kbd "<s-wheel-down>") 'text-scale-decrease)



;; (set-face-attribute 'default nil
;;   :font "JetBrainsMono Nerd Font"
;;   :height 130
;;   :weight 'medium)
;; (set-face-attribute 'variable-pitch nil
;;   :font "JetBrainsMono Nerd Font"
;;   :height 130
;;   :weight 'medium)
;; (set-face-attribute 'fixed-pitch nil
;;   :font "JetBrainsMono Nerd Font"
;;   :height 130
;;   :weight 'medium)

(defun my/set-font-faces ()
  "Set font faces for current and future frames."
  (interactive)
  (let ((font-name "Brass Mono Code")
        (font-height 130)
        (font-weight 'bold))
    (dolist (frame (list nil t)) ; nil = selected frame, t = future frames
      (set-face-attribute 'default frame
                          :font font-name :height font-height :weight font-weight)
      (set-face-attribute 'variable-pitch frame
                          :font font-name :height font-height :weight font-weight)
      (set-face-attribute 'fixed-pitch frame
                          :font font-name :height font-height :weight font-weight)
      (set-face-attribute 'font-lock-comment-face frame
                          :slant 'italic)
      (set-face-attribute 'font-lock-keyword-face frame
                          :slant 'italic))))

;; Apply fonts
(my/set-font-faces)

;; Canvas fonts belong only to their frame. Body/heading sizes are subsequently
;; supplied by Obsidian; never change standard or future Emacs frame defaults here.
(defun my/canvas-emacs-fonts (frame)
  (dolist (face '(default variable-pitch fixed-pitch))
    (set-face-attribute face frame :family "Brass Mono Code"
                        :height 130 :weight 'bold)))
(add-hook 'canvas-native-frame-setup-hook #'my/canvas-emacs-fonts)

;; This sets the default font on all graphical frames created after restarting Emacs.
;; Updated to match your Brass Mono Code settings so it doesn't conflict!
(add-to-list 'default-frame-alist '(font . "Brass Mono Code-13:weight=bold"))

;; Fallback for symbols to prevent missing glyphs (tofu boxes) in org-mode and others
(when (eq system-type 'darwin)
  (set-fontset-font t 'symbol "Apple Symbols")
  (set-fontset-font t 'symbol "Menlo" nil 'append))

;; Uncomment the following line if line spacing needs adjusting.
(setq-default line-spacing 0.12)

(add-hook 'dired-mode-hook #'dired-hide-details-mode)
(setq dired-kill-when-opening-new-dired-buffer t)
(setq delete-by-moving-to-trash t);dired


;; --- Disabled: dashboard (desktop-save-mode owns session restore) ---
;; (use-package dashboard
;;   :ensure t 
;;   :init
;;   (setq initial-buffer-choice 'dashboard-open)
;;   (setq dashboard-set-heading-icons t)
;;   (setq dashboard-set-file-icons t)
;;   (setq dashboard-banner-logo-title "Emacs Is More Than A Text Editor!")
;;   ;;(setq dashboard-startup-banner 'logo) ;; use standard emacs logo as banner
;;   (setq dashboard-startup-banner "~/.config/emacs/images/dtmacs-logo.png")  ;; use custom image as banner
;;   (setq dashboard-center-content nil) ;; set to 't' for centered content
;;   (setq dashboard-items '((recents . 5)
;;                           (agenda . 5 )
;;                           (bookmarks . 3)
;;                           (projects . 3)
;;                           (registers . 3)))
;;   :custom 
;;   (dashboard-modify-heading-icons '((recents . "file-text")
;; 				    (bookmarks . "book")))
;;   :config
;;   (dashboard-setup-startup-hook))



;; (use-package hardtime
;;   :vc (:url "https://github.com/ichernyshovvv/hardtime.el")
;;   :config
;;   ;; Define which Evil navigation commands to limit
;;   (defun evil-hardtime-check-command ()
;;     (memq this-command '(evil-next-line
;;                          evil-previous-line
;;                          evil-forward-char
;;                          evil-backward-char
;;                          evil-previous-visual-line
;;                          evil-next-visual-line)))
;;   :custom
;;   (hardtime-limit 3)                            ;; Max repeats before blocking
;;   (hardtime-predicate #'evil-hardtime-check-command)
;;   :hook
;;   (prog-mode . hardtime-mode))

;; (use-package org-modern
;;   :ensure t
;;   :config
;;   (with-eval-after-load 'org (global-org-modern-mode))
;;   :hook (org-mode . org-modern-mode)
;;   :hook (org-agenda-finalize . org-modern-agenda))




;;gemini pro gave this to me & this was a port from prime's neovim J K movi motion
(use-package drag-stuff
  :ensure t
  :config
  (drag-stuff-define-keys)
  (drag-stuff-global-mode 1))
(defun my/evil-move-visual-down ()
  "Move visual selection down 1 line, re-indent, and keep selection active."
  (interactive)
  (let ((count (prefix-numeric-value current-prefix-arg)))
    (drag-stuff-down count)
    (indent-region (region-beginning) (region-end))
    (setq deactivate-mark nil)))

(defun my/evil-move-visual-up ()
  "Move visual selection up 1 line, re-indent, and keep selection active."
  (interactive)
  (let ((count (prefix-numeric-value current-prefix-arg)))
    (drag-stuff-up count)
    (indent-region (region-beginning) (region-end))
    (setq deactivate-mark nil)))
;; Bind J and K in Evil Visual Mode
(with-eval-after-load 'evil
  (evil-define-key 'visual 'global
    "J" #'my/evil-move-visual-down
    "K" #'my/evil-move-visual-up))

;;this is what i had before. but evaluating my config. broke it actually
;; (with-eval-after-load 'org
;;   (setq org-fontify-whole-heading-line t)
;;   (set-face-attribute 'org-level-1 nil :background "#1a233a" :extend t :height 220)
;;   (set-face-attribute 'org-level-2 nil :background "#213043" :extend t :height 180)
;;   (set-face-attribute 'org-level-3 nil :background "#2c3b50" :extend t :height 160)
;;   (set-face-attribute 'org-level-4 nil :background "#34495e" :extend t :height 140))

;; Keep the original green heading backgrounds and typography in the user theme.
;; Markdown headings inherit these faces even before an Org buffer is opened.
(require 'org-faces)
(setq org-fontify-whole-heading-line t)
(my/synthwave84-heading-backgrounds)




(defun my/org-mode-remove-stars ()
  "Hide all outline stars in Org headings dynamically."
  (font-lock-add-keywords nil
                          '(("^\\(\\*+\\) " (1 (prog1 nil (put-text-property (match-beginning 1) (match-end 1) 'invisible t)))))))

(add-hook 'org-mode-hook #'my/org-mode-remove-stars)
(add-hook 'org-mode-hook #'org-indent-mode)
(add-to-list 'default-frame-alist '(undecorated-round . t));Completely Hide macOS Title Bar & Traffic Lights ;requires restart
(use-package markdown-mode
  :ensure t
  :init
  (setq markdown-display-remote-images t)
  :hook (markdown-mode . markdown-image-paste-mode)
  :config
  ;; Share heading styles with Org so changes have one source.
  (custom-theme-set-faces
   'user
   '(markdown-header-face-1 ((t (:inherit org-level-1))))
   '(markdown-header-face-2 ((t (:inherit org-level-2))))
   '(markdown-header-face-3 ((t (:inherit org-level-3))))
   '(markdown-header-face-4 ((t (:inherit org-level-4))))))

(use-package markdown-image-paste
  :ensure nil
  :custom
  (markdown-image-paste-dir "attachments")
  (markdown-image-paste-format "![|%wx%h](%p)")
  (markdown-image-paste-filename-format "%Y-%m-%d_%H-%M-%S"))

;; -----------------------------------------------------------------------------
;; Org-Download & Image Pasting Configuration
;; -----------------------------------------------------------------------------
;; (use-package org-download
;;   :ensure t
;;   :after org
;;   :custom
;;   (org-download-image-dir "/Users/jesh/Library/Mobile Documents/iCloud~md~obsidian/Documents/SharedVault/attachments")
;;   (org-download-heading-lvl nil)
;;   (org-image-actual-width nil)
;;   (org-download-image-attr-list '("#+ATTR_ORG: :width 300"))
;;   :config
;;   ;; Disable annotations (prompts)
;;   (defun my-org-download-annotate-default (link) "")
;;   (setq org-download-annotate-function #'my-org-download-annotate-default)

;;   ;; Force exactly the yyyy-MM-dd_HH-mm-ss.png timestamp format
;;   (defun my-org-download-fullname (dir)
;;     "Generate the exact timestamp filename."
;;     (expand-file-name (format-time-string "%Y-%m-%d_%H-%M-%S.png") dir))
;;   (advice-add 'org-download--fullname :override #'my-org-download-fullname))

;; -----------------------------------------------------------------------------
;; Interactive Resizing for Org Images
;; -----------------------------------------------------------------------------
(defun my-org-resize-image (direction &optional dimension)
  "Resize the image at point by modifying its #+ATTR_ORG: :width property.
DIRECTION is either 1 (increase) or -1 (decrease).
DIMENSION is 'both (default), 'width, or 'height."
  (interactive)
  (setq dimension (or dimension 'both))
  (save-excursion
    (let ((step 20)
          (found nil))
      ;; Look for the #+ATTR_ORG: :width line above the current image
      (if (re-search-backward "^[ \t]*#\\+ATTR_ORG:.*:width[ \t]+\\(\\([0-9]+\\)\\(\\(?:x\\)\\([0-9]+\\)\\)?\\)" (max (point-min) (- (point) 200)) t)
          (let* ((w (string-to-number (match-string 2)))
                 (h-str (match-string 4))
                 (new-w w)
                 (new-h nil))
            (setq found t)
            (if h-str
                (let* ((h (string-to-number h-str))
                       (ratio (/ (float h) w)))
                  (pcase dimension
                    ('width
                     (setq new-w (max 10 (+ w (* step direction))))
                     (setq new-h h))
                    ('height
                     (setq new-w w)
                     (setq new-h (max 10 (+ h (* step direction)))))
                    (_ ;; both
                     (setq new-w (max 10 (+ w (* step direction))))
                     (setq new-h (max 1 (round (* new-w ratio))))))
                  (replace-match (format "%dx%d" new-w new-h) nil nil nil 1))
              ;; If no height is specified originally
              (pcase dimension
                ('height
                 ;; Convert to WIDTHxHEIGHT if they explicitly want to scale height
                 (setq new-h (max 10 (+ w (* step direction))))
                 (replace-match (format "%dx%d" w new-h) nil nil nil 1))
                (_ ;; width or both
                 (setq new-w (max 10 (+ w (* step direction))))
                 (replace-match (number-to-string new-w) nil nil nil 1)))))
        ;; Not found, maybe we are directly on the image link, let's insert it
        (when (org-in-regexp org-link-any-re)
          (beginning-of-line)
          (pcase dimension
            ('height (insert (format "#+ATTR_ORG: :width 300x%d\n" (+ 300 (* step direction)))))
            (_ (insert (format "#+ATTR_ORG: :width %d\n" (+ 300 (* step direction))))))
          (setq found t)))
      (when found
        (org-redisplay-inline-images)))))

(defun my-org-resize-both-up () (interactive) (my-org-resize-image 1 'both))
(defun my-org-resize-both-down () (interactive) (my-org-resize-image -1 'both))
(defun my-org-resize-width-up () (interactive) (my-org-resize-image 1 'width))
(defun my-org-resize-width-down () (interactive) (my-org-resize-image -1 'width))
(defun my-org-resize-height-up () (interactive) (my-org-resize-image 1 'height))
(defun my-org-resize-height-down () (interactive) (my-org-resize-image -1 'height))

(with-eval-after-load 'org
  ;; Proportional
  (define-key org-mode-map (kbd "C-<wheel-up>") 'my-org-resize-both-up)
  (define-key org-mode-map (kbd "C-<wheel-down>") 'my-org-resize-both-down)
  ;; Width only
  (define-key org-mode-map (kbd "C-S-<wheel-up>") 'my-org-resize-width-up)
  (define-key org-mode-map (kbd "C-S-<wheel-down>") 'my-org-resize-width-down)
  ;; Height only
  (define-key org-mode-map (kbd "C-M-<wheel-up>") 'my-org-resize-height-up)
  (define-key org-mode-map (kbd "C-M-<wheel-down>") 'my-org-resize-height-down))

;; -----------------------------------------------------------------------------
;; Make Org Images Scale with Text Size
;; -----------------------------------------------------------------------------
(defvar my-org-scaling-images nil
  "Non-nil when scaling org images during redisplay.")

(defun my-org-scale-image-with-text (orig-fun file-or-data &optional type data-p &rest props)
  "Scale image width by `text-scale-mode-amount` if in `org-mode`."
  (if (and my-org-scaling-images
           (derived-mode-p 'org-mode))
      (let* ((scale-factor (if (and (boundp 'text-scale-mode-amount)
                                    (numberp text-scale-mode-amount))
                               (expt text-scale-mode-step text-scale-mode-amount)
                             1.0))
             (width (plist-get props :width))
             (height (plist-get props :height)))
        ;; Manually parse ATTR_ORG for custom 100x500 syntax
        (save-excursion
          (let ((limit (save-excursion (backward-paragraph) (point))))
            (when (re-search-backward "^[ \t]*#\\+ATTR_ORG:.*:width[ \t]+\\([0-9]+\\)x\\([0-9]+\\)" limit t)
              (setq width (string-to-number (match-string 1)))
              (setq height (string-to-number (match-string 2))))))
        
        (when width
          (setq props (plist-put props :width (round (* width scale-factor)))))
        (when height
          (setq props (plist-put props :height (round (* height scale-factor)))))
        (unless (or width height)
          (setq props (plist-put props :scale scale-factor)))

        ;; IMPORTANT: Force aspect ratio to be ignored if both width and height are provided!
        (when (and width height)
          (setq props (plist-put props :preserve-aspect-ratio nil)))

        (apply orig-fun file-or-data type data-p props))
    (apply orig-fun file-or-data type data-p props)))

(advice-add 'create-image :around #'my-org-scale-image-with-text)

(defun my-org-redisplay-images-with-scale (orig-fun &rest args)
  (let ((my-org-scaling-images t))
    (apply orig-fun args)))

(advice-add 'org-display-inline-images :around #'my-org-redisplay-images-with-scale)

(defun my-org-refresh-images-after-scale (&rest _)
  (when (derived-mode-p 'org-mode)
    (org-redisplay-inline-images)))

(advice-add 'text-scale-increase :after #'my-org-refresh-images-after-scale)
(advice-add 'text-scale-decrease :after #'my-org-refresh-images-after-scale)
(advice-add 'text-scale-adjust :after #'my-org-refresh-images-after-scale)

;; -----------------------------------------------------------------------------
;; Persist Org Mode Inline Image Toggle State
;; -----------------------------------------------------------------------------
(defvar my-org-inline-image-state-file
  (expand-file-name "org-inline-image-state.el" user-emacs-directory)
  "File where Org mode inline image toggle states are saved.")

(defvar my-org-inline-image-states nil
  "Alist mapping Org file paths to their inline image toggle states.")

(defun my-org-load-inline-image-states ()
  "Load inline image states from disk."
  (when (file-exists-p my-org-inline-image-state-file)
    (condition-case err
        (with-temp-buffer
          (insert-file-contents my-org-inline-image-state-file)
          (goto-char (point-min))
          (setq my-org-inline-image-states (read (current-buffer))))
      (error
       (message "Error loading org inline image states: %s" err)
       (setq my-org-inline-image-states nil)))))

(defun my-org-save-inline-image-states ()
  "Save inline image states to disk."
  (condition-case err
      (with-temp-buffer
        (let ((print-length nil)
              (print-level nil))
          (insert ";; -*- lisp-data -*-\n")
          (print my-org-inline-image-states (current-buffer))
          (write-region (point-min) (point-max) my-org-inline-image-state-file nil 'silent)))
    (error
     (message "Error saving org inline image states: %s" err))))

(defun my-org-persist-inline-image-state-update (&rest _)
  "Update the inline image state for the current buffer and save to disk if changed."
  (when (and (derived-mode-p 'org-mode)
             buffer-file-name)
    (let* ((state (and (boundp 'org-inline-image-overlays)
                       org-inline-image-overlays
                       t))
           (old-state (alist-get buffer-file-name my-org-inline-image-states nil nil #'string=)))
      (unless (eq state old-state)
        (if state
            (setf (alist-get buffer-file-name my-org-inline-image-states nil nil #'string=) state)
          (setq my-org-inline-image-states
                (assoc-delete-all buffer-file-name my-org-inline-image-states #'string=)))
        (my-org-save-inline-image-states)))))

(defun my-org-persist-inline-image-state-save-all ()
  "Save inline image states for all open Org buffers and write to disk."
  (let ((changed nil))
    (dolist (buf (buffer-list))
      (with-current-buffer buf
        (when (and (derived-mode-p 'org-mode)
                   buffer-file-name)
          (let* ((state (and (boundp 'org-inline-image-overlays)
                             org-inline-image-overlays
                             t))
                 (old-state (alist-get buffer-file-name my-org-inline-image-states nil nil #'string=)))
            (unless (eq state old-state)
              (setq changed t)
              (if state
                  (setf (alist-get buffer-file-name my-org-inline-image-states nil nil #'string=) state)
                (setq my-org-inline-image-states
                      (assoc-delete-all buffer-file-name my-org-inline-image-states #'string=))))))))
    (when changed
      (my-org-save-inline-image-states))))

(defun my-org-persist-inline-image-state-restore ()
  "Restore inline image state for the current buffer."
  (when (and (derived-mode-p 'org-mode)
             buffer-file-name)
    (unless my-org-inline-image-states
      (my-org-load-inline-image-states))
    (when (alist-get buffer-file-name my-org-inline-image-states nil nil #'string=)
      (run-with-idle-timer 0.0 nil
                           (lambda (buf)
                             (when (buffer-live-p buf)
                               (with-current-buffer buf
                                 (org-display-inline-images))))
                           (current-buffer)))))

(with-eval-after-load 'org
  (advice-add 'org-display-inline-images :after #'my-org-persist-inline-image-state-update)
  (advice-add 'org-remove-inline-images :after #'my-org-persist-inline-image-state-update)
  (add-hook 'org-mode-hook #'my-org-persist-inline-image-state-restore)
  (add-hook 'kill-buffer-hook #'my-org-persist-inline-image-state-update)
  (add-hook 'after-save-hook #'my-org-persist-inline-image-state-update)
  (add-hook 'kill-emacs-hook #'my-org-persist-inline-image-state-save-all))

(blink-cursor-mode -1)

;; -----------------------------------------------------------------------------
;; Org Mode & Org-Appear (Obsidian/Typora-style WYSIWYG editing)
;; -----------------------------------------------------------------------------
(use-package org
  :ensure nil
  :defer t
  :custom
  (org-hide-emphasis-markers t)     ; Hide *, /, =, etc.
  (org-link-descriptive t)          ; Hide full link URLs, show description
  (org-pretty-entities t)           ; Show \alpha as α, etc.
  (org-use-sub-superscript '{})    ; Require {} for sub/superscripts to prevent accidental formatting
  :config
  (with-eval-after-load 'ox-md
    (advice-add 'org-md-export-as-markdown :after
                (lambda (&rest _)
                  (when-let ((buf (get-buffer "*Org MD Export*")))
                    (with-current-buffer buf
                      (markdown-mode)))))))

(use-package org-appear
  :hook (org-mode . org-appear-mode)
  :custom
  (org-appear-autoemphasis t)       ; Reveal bold, italic, code, verbatim markers
  (org-appear-autolinks t)          ; Reveal full link syntax on cursor hover
  (org-appear-autosubmarkers t)     ; Reveal subscript/superscript markers
  (org-appear-autoentities t)       ; Reveal Org entity syntax (e.g. \alpha)
  (org-appear-autokeywords t)       ; Reveal hidden keywords
  (org-appear-inside-latex t)       ; Reveal markers inside LaTeX fragments
  (org-appear-delay 0.0))           ; Reveal instantly (set to >0.0 for delay)

;; -----------------------------------------------------------------------------
;; Mark-graf (Markdown WYSIWYG live preview)
;; -----------------------------------------------------------------------------
(use-package mark-graf
  ;; Preserved for rollback; markdown-modern is the active Markdown mode.
  :disabled t
  ;; Finish activation before desktop and Bufferlo restore their buffers.
  :ensure (:wait t)
  :demand t
  :mode ("\\.\\(?:md\\|markdown\\|mdown\\|mkd\\)\\'" . mark-graf-mode)
  :custom
  (mark-graf-left-margin 0)
  (mark-graf-text-width nil)
  (mark-graf-edit-style 'line)
  (mark-graf-update-delay 0.2)
  :hook (mark-graf-mode . markdown-image-paste-mode)
  :config
  ;; Share heading styles with Org so changes have one source.
  (custom-theme-set-faces
   'user
   '(mark-graf-heading-1 ((t (:inherit org-level-1))))
   '(mark-graf-heading-2 ((t (:inherit org-level-2))))
   '(mark-graf-heading-3 ((t (:inherit org-level-3))))
   '(mark-graf-heading-4 ((t (:inherit org-level-4)))))
  ;; Remove the old major-mode-in-a-major-mode-hook setup on init reload.
  (remove-hook 'markdown-mode-hook #'mark-graf-mode)
  (defun my/mark-graf-desktop-buffer-args (args)
    "Migrate Markdown desktop entries to Mark-graf before restoring them."
    (let ((file (nth 1 args))
          (mode (nth 3 args)))
      (when (and (stringp file)
                 (string-match-p "\\.\\(?:md\\|markdown\\|mdown\\|mkd\\)\\'" file)
                 (memq mode '(fundamental-mode markdown-mode gfm-mode mark-graf-mode)))
        (setq args (copy-sequence args))
        (setf (nth 3 args) 'mark-graf-mode)
        ;; Mark-graf owns text properties and disables font-lock at setup.
        (setf (nth 4 args) (remq 'font-lock-mode (copy-sequence (nth 4 args))))))
    args)
  (with-eval-after-load 'desktop
    (advice-add 'desktop-create-buffer :filter-args #'my/mark-graf-desktop-buffer-args))

  ;; -----------------------------------------------------------------------------
  ;; Image Display Safety & Obsidian-style Resizing for Mark-graf
  ;; -----------------------------------------------------------------------------
  ;; 1. Prevent the infinite redisplay / flashing loop on large images
  (setq auto-window-vscroll nil)

  ;; 2. Enable Obsidian |WIDTHxHEIGHT support in mark-graf, safely bounded to window width
  (with-eval-after-load 'mark-graf-render
    (require 'mark-graf-image-resize)
    (defun my/mark-graf-render--display-image-obsidian (start end file-path alt-text orig-path)
      "Display image respecting |WIDTHxHEIGHT from alt-text, bounded safely by window width."
      (let* ((win (get-buffer-window (current-buffer)))
             (body-w (if win (- (window-body-width win t) 40) 800))
             (max-w (min (or mark-graf-image-max-width 1200) (max 100 body-w)))
             (w nil)
             (h nil))
        ;; Parse Obsidian |WIDTHxHEIGHT or |WIDTH
        (when (and alt-text (string-match "|\\([0-9]+\\)\\(?:x\\([0-9]+\\)\\)?\\'" alt-text))
          (setq w (string-to-number (match-string 1 alt-text)))
          (when (match-string 2 alt-text)
            (setq h (string-to-number (match-string 2 alt-text)))))
        ;; Cap to max-w while preserving aspect ratio if height was specified
        (when (and w (> w max-w) (> max-w 100))
          (when h (setq h (round (* h (/ (float max-w) w)))))
          (setq w max-w))
        (let* ((image (apply #'create-image file-path nil nil
                             (append (when w `(:width ,w))
                                     (when h `(:height ,h))
                                     `(:max-width ,max-w
						  :max-height ,mark-graf-image-max-height))))
               (ov (mark-graf-render--get-overlay start end)))
          (overlay-put ov 'display image)
          (overlay-put ov 'help-echo (format "%s\n%s" alt-text orig-path))
          (overlay-put ov 'mark-graf-type 'image)
          (my/mark-graf-image-resize-install ov max-w mark-graf-image-max-height))))
    (advice-add 'mark-graf-render--display-image :override #'my/mark-graf-render--display-image-obsidian)))

;; -----------------------------------------------------------------------------
;; Markdown-modern (active; the Mark-graf setup above is preserved but disabled)
;; -----------------------------------------------------------------------------
(use-package markdown-modern
  :ensure (:host github :repo "rjprins/markdown-modern"
           :files (:defaults "lisp/*.el") :wait t)
  :demand t
  :mode ("\\.\\(?:md\\|markdown\\|mdown\\|mkd\\)\\'" . markdown-modern-mode)
  :custom
  (markdown-modern-left-margin 0)
  (markdown-modern-manage-text-width nil)
  :hook (markdown-modern-mode . markdown-image-paste-mode)
  :config
  (require 'markdown-modern-emphasis)
  ;; Also remove old routing when reloading an already-running configuration.
  (setq auto-mode-alist
        (cl-remove-if (lambda (entry) (eq (cdr entry) 'mark-graf-mode))
                      auto-mode-alist))
  (remove-hook 'markdown-mode-hook #'mark-graf-mode)
  (custom-theme-set-faces
   'user
   '(markdown-modern-heading-1 ((t (:inherit org-level-1))))
   '(markdown-modern-heading-2 ((t (:inherit org-level-2))))
   '(markdown-modern-heading-3 ((t (:inherit org-level-3))))
   '(markdown-modern-heading-4 ((t (:inherit org-level-4)))))
  ;; Use a font with matching text and box-drawing character widths.
  (set-face-attribute 'markdown-modern-table nil :family "Menlo" :weight 'normal)
  (defun my/markdown-modern-table-display-width ()
    "Fit tables to the actual text area, excluding displayed line numbers."
    (if-let* ((win (get-buffer-window (current-buffer))))
        (with-selected-window win
          (let* ((sample (propertize (make-string 20 ?M)
                                     'face 'markdown-modern-table))
                 (char-width (max 1 (markdown-modern-render--table-char-pixel-width)
                                  (ceiling (/ (float (string-pixel-width sample)) 20))))
                 (available (- (window-body-width win t)
                               (line-number-display-width t))))
            (max 20 (- (/ available char-width) markdown-modern-left-margin 1))))
      (or markdown-modern-table-max-width 80)))
  (advice-add 'markdown-modern-render--table-display-width :override
              #'my/markdown-modern-table-display-width)
  (require 'markdown-modern-table-source)
  (require 'markdown-modern-table)
  (add-hook 'markdown-modern-mode-hook #'markdown-modern-table-mode)
  ;; Keep the editor's line structure visible instead of joining newlines.
  (defun my/markdown-modern-preserve-source-newlines (&rest _args)
    "Leave source newlines and continuation indentation visible."
    nil)
  (advice-add 'markdown-modern-render--soft-breaks :override
              #'my/markdown-modern-preserve-source-newlines)
  ;; Preserve the large-image redisplay workaround during the trial.
  (setq auto-window-vscroll nil)
  (defun my/markdown-modern-desktop-buffer-args (args)
    "Restore Markdown desktop entries using Markdown Modern."
    (let ((file (nth 1 args))
          (mode (nth 3 args)))
      (when (and (stringp file)
                 (string-match-p "\\.\\(?:md\\|markdown\\|mdown\\|mkd\\)\\'" file)
                 (memq mode '(fundamental-mode markdown-mode gfm-mode
                              mark-graf-mode markdown-modern-mode)))
        (setq args (copy-sequence args))
        (setf (nth 3 args) 'markdown-modern-mode)
        (setf (nth 4 args) (remq 'font-lock-mode (copy-sequence (nth 4 args))))))
    args)
  (with-eval-after-load 'desktop
    (when (fboundp 'my/mark-graf-desktop-buffer-args)
      (advice-remove 'desktop-create-buffer #'my/mark-graf-desktop-buffer-args))
    (advice-add 'desktop-create-buffer :filter-args
                #'my/markdown-modern-desktop-buffer-args)))

;; Reset GC threshold after startup is complete to prevent huge memory spikes
(add-hook 'emacs-startup-hook
          (lambda ()
            (setq gc-cons-threshold (* 16 1024 1024)))) ;; 16MB threshold


(use-package treesit-auto
  :custom
  (treesit-auto-install t)
  :init
  (defvar global-treesit-auto-mode-buffers nil)
  :config
  (setq treesit-auto-langs '(javascript typescript tsx css html))
  (treesit-auto-add-to-auto-mode-alist '(javascript typescript tsx css html))
  (global-treesit-auto-mode 1))

(use-package lsp-mode
  :commands (lsp lsp-deferred)
  :hook ((prog-mode . (lambda ()
                        (unless (derived-mode-p 'emacs-lisp-mode 'lisp-interaction-mode)
                          (lsp-deferred))))
         (lsp-mode . lsp-enable-which-key-integration))
  :custom
  (read-process-output-max (* 1024 1024))
  :init
  (setq lsp-completion-provider :none)
  (setq lsp-keymap-prefix "C-c")
  (setq lsp-diagnostics-provider :flycheck))

(use-package lsp-ui
  :hook (lsp-mode . lsp-ui-mode))

(use-package flycheck
  :hook (lsp-mode . flycheck-mode)
  :bind (:map flycheck-mode-map
              ("M-n" . flycheck-previous-error)
              ("M-p" . flycheck-next-error))
  :custom (flycheck-display-errors-delay .3))

(use-package corfu
  :custom
  (corfu-cycle t)
  (corfu-auto t)
  (corfu-auto-prefix 2)
  (corfu-auto-delay 0)
  (corfu-popupinfo-delay '(0.5 . 0.2))
  (corfu-preview-current 'insert)
  (corfu-preselect 'prompt)
  (corfu-on-exact-match nil)
  :bind (:map corfu-map
              ("TAB"        . corfu-next)
              ([tab]        . corfu-next)
              ("S-TAB"      . corfu-previous)
              ([backtab]    . corfu-previous)
              ("S-<return>" . corfu-insert)
              ("RET"        . corfu-insert))
  :init
  (global-corfu-mode)
  (corfu-history-mode))

;; Adds icons to the pop-up window
(use-package nerd-icons-corfu
  :after corfu
  :init (add-to-list 'corfu-margin-formatters #'nerd-icons-corfu-formatter))

(use-package apheleia
  :hook (prog-mode . apheleia-mode)
  :config
  (setf (alist-get 'prettier apheleia-formatters)
        '("prettier" "--stdin-filepath" filepath)))

;; Keep Command-L on the OpenCode panel toggle after macOS and Evil keymaps load.
(global-set-key (kbd "s-l") #'opencode-ide-toggle)
(with-eval-after-load 'evil
  (dolist (map (list evil-normal-state-map evil-insert-state-map
                     evil-visual-state-map evil-motion-state-map))
    (define-key map (kbd "s-l") #'opencode-ide-toggle)))
