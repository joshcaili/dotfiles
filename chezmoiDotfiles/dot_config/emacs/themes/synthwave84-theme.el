;;; synthwave84-theme.el --- A port of VSCode's Synthwave 84 theme

(deftheme synthwave84 "A port of VSCode's Synthwave 84 theme")

(let ((bg         "#262335")
      (bg-alt     "#2a2139")
      (bg-hl      "#34294f")
      (fg         "#ffffff")
      (fg-alt     "#b6b1b1")
      (cursor     "#f97e72")
      (comment    "#848bbd")
      (keyword    "#ff7edb")
      (string     "#ff8b39")
      (func       "#36f9f6")
      (type       "#fede5d")
      (constant   "#f97e72")
      (error      "#fe4450")
      (warning    "#ff8b39")
      (success    "#72f1b8"))

  (custom-theme-set-faces
   'synthwave84

   ;; Basic
   `(default ((t (:foreground ,fg :background ,bg))))
   `(cursor ((t (:background ,cursor))))
   `(fringe ((t (:background ,bg-alt :foreground ,fg-alt))))
   `(region ((t (:background ,bg-hl))))
   `(highlight ((t (:background ,bg-hl))))
   `(hl-line ((t (:background ,bg-alt))))
   `(vertical-border ((t (:foreground ,bg-alt))))
   `(minibuffer-prompt ((t (:foreground ,keyword :weight bold))))

   ;; Font lock
   `(font-lock-builtin-face ((t (:foreground ,func))))
   `(font-lock-comment-face ((t (:foreground ,comment :slant italic))))
   `(font-lock-constant-face ((t (:foreground ,constant))))
   `(font-lock-function-name-face ((t (:foreground ,func))))
   `(font-lock-keyword-face ((t (:foreground ,keyword))))
   `(font-lock-string-face ((t (:foreground ,string))))
   `(font-lock-type-face ((t (:foreground ,type))))
   `(font-lock-variable-name-face ((t (:foreground ,fg))))
   `(font-lock-warning-face ((t (:foreground ,warning :weight bold))))
   `(font-lock-doc-face ((t (:foreground ,comment :slant italic))))

   ;; Mode line
   `(mode-line ((t (:background ,bg-alt :foreground ,fg :box (:line-width 1 :color ,bg-alt)))))
   `(mode-line-inactive ((t (:background ,bg :foreground ,fg-alt :box (:line-width 1 :color ,bg)))))

   ;; Dired
   `(dired-directory ((t (:foreground ,func :weight bold))))
   `(dired-symlink ((t (:foreground ,keyword))))

   ;; Org
   `(org-level-1 ((t (:foreground ,keyword :weight bold :height 1.2))))
   `(org-level-2 ((t (:foreground ,func :weight bold :height 1.1))))
   `(org-level-3 ((t (:foreground ,type :weight bold))))
   `(org-level-4 ((t (:foreground ,constant :weight bold))))
   `(org-todo ((t (:foreground ,error :weight bold))))
   `(org-done ((t (:foreground ,success :weight bold))))
   `(org-code ((t (:foreground ,string))))
   `(org-block ((t (:background ,bg-alt))))
   `(org-block-begin-line ((t (:foreground ,comment))))
   `(org-block-end-line ((t (:foreground ,comment))))

   ;; Evil
   `(evil-ex-substitute-matches ((t (:background ,error :foreground ,fg))))
   `(evil-ex-substitute-replacement ((t (:background ,success :foreground ,bg))))

   ;; Which-key
   `(which-key-key-face ((t (:foreground ,keyword))))
   `(which-key-command-description-face ((t (:foreground ,fg))))
   `(which-key-separator-face ((t (:foreground ,fg-alt))))
   `(which-key-local-map-description-face ((t (:foreground ,func))))

   ;; Vertico / Consult
   `(vertico-current ((t (:background ,bg-hl :weight bold))))
   `(consult-file ((t (:foreground ,func))))
   `(consult-bookmark ((t (:foreground ,keyword))))

   ;; Search
   `(isearch ((t (:foreground ,bg :background ,success))))
   `(lazy-highlight ((t (:foreground ,bg :background ,string))))
   `(match ((t (:foreground ,bg :background ,success))))
   ))

;;;###autoload
(and load-file-name
     (boundp 'custom-theme-load-path)
     (add-to-list 'custom-theme-load-path
                  (file-name-as-directory
                   (file-name-directory load-file-name))))

(provide-theme 'synthwave84)
;;; synthwave84-theme.el ends here
