;;; house-dired-test.el --- Tests for House Dired -*- lexical-binding: t; -*-

(require 'ert)
(require 'wdired)
(require 'house-dired)

(defmacro my/house-dired-test--with-tree (&rest body)
  "Create a temporary House/icons hierarchy, then evaluate BODY."
  (declare (indent 0))
  `(let* ((temporary-root (make-temp-file "house-dired-test-" t))
          (my/house-dired-root (expand-file-name "House/" temporary-root))
          (my/house-dired-icons-root (expand-file-name "icons/" temporary-root))
          (my/house-dired-placeholder
           (expand-file-name "icons/_templates/placeholder.png"
                             temporary-root)))
     (unwind-protect
         (progn
           (make-directory my/house-dired-root t)
           (make-directory (file-name-directory my/house-dired-placeholder) t)
           (write-region "placeholder" nil my/house-dired-placeholder nil 'silent)
           ,@body)
       (delete-directory temporary-root t))))

(ert-deftest my/house-dired-resolves-nested-and-spaced-folder-icons ()
  (my/house-dired-test--with-tree
    (let ((folder (expand-file-name "floor 1/Kitchen" my/house-dired-root))
          (icon (expand-file-name "floor 1/Kitchen.webp"
                                  my/house-dired-icons-root)))
      (make-directory folder t)
      (make-directory (file-name-directory icon) t)
      (write-region "icon" nil icon nil 'silent)
      (should (equal (my/house-dired-icon-for-folder folder) icon)))))

(ert-deftest my/house-dired-honors-extension-priority ()
  (my/house-dired-test--with-tree
    (let* ((folder (expand-file-name "Kitchen" my/house-dired-root))
           (base (expand-file-name "Kitchen" my/house-dired-icons-root))
           (png (concat base ".png"))
           (jpg (concat base ".jpg")))
      (make-directory folder t)
      (write-region "jpg" nil jpg nil 'silent)
      (write-region "png" nil png nil 'silent)
      (should (equal (my/house-dired-icon-for-folder folder) png)))))

(ert-deftest my/house-dired-resolves-extension-case-insensitively ()
  (my/house-dired-test--with-tree
    (let ((folder (expand-file-name "Kitchen" my/house-dired-root))
          (icon (expand-file-name "Kitchen.JPEG" my/house-dired-icons-root)))
      (make-directory folder t)
      (write-region "icon" nil icon nil 'silent)
      (should (equal (my/house-dired-icon-for-folder folder) icon)))))

(ert-deftest my/house-dired-uses-placeholder-for-missing-icon ()
  (my/house-dired-test--with-tree
    (let ((folder (expand-file-name "No artwork" my/house-dired-root)))
      (make-directory folder t)
      (should (equal (my/house-dired-icon-for-folder folder)
                     my/house-dired-placeholder)))))

(ert-deftest my/house-dired-attributes-replace-ordinary-file-icons ()
  (let ((dirvish-attributes '(nerd-icons file-size)))
    (should (equal (my/house-dired--attributes)
                   '(house-icons file-size)))))

(ert-deftest my/house-dired-rejects-folders-outside-house ()
  (my/house-dired-test--with-tree
    (let ((folder (expand-file-name "Elsewhere" temporary-root)))
      (make-directory folder t)
      (should-not (my/house-dired-icon-for-folder folder)))))

(ert-deftest my/house-dired-mode-does-not-enable-in-normal-dired ()
  (my/house-dired-test--with-tree
    (let ((folder (expand-file-name "Elsewhere" temporary-root)))
      (make-directory folder t)
      (let ((buffer (dired-noselect folder)))
        (unwind-protect
            (with-current-buffer buffer
              (should-not my/house-dired-mode))
          (kill-buffer buffer))))))

(ert-deftest my/house-dired-navigation-moves-one-logical-line ()
  (with-temp-buffer
    (insert "one\ntwo\nthree\n")
    (goto-char (point-min))
    (let ((my/house-dired-navigation-repeat-timeout 0))
      (cl-letf (((symbol-function #'dired-move-to-filename) #'ignore))
        (my/house-dired-next-line 1)
        (should (= (line-number-at-pos) 2))
        (my/house-dired-previous-line 1)
        (should (= (line-number-at-pos) 1))))
    ;; j/k are defined only in Evil normal/motion states, so Wdired insert
    ;; state receives literal filename characters.
    (should-not (lookup-key my/house-dired-mode-map (kbd "j")))
    (should-not (lookup-key my/house-dired-mode-map (kbd "k")))))

(ert-deftest my/house-dired-navigation-consumes-a-whole-repeat-burst ()
  (with-temp-buffer
    (insert "one\ntwo\nthree\nfour\n")
    (goto-char (point-min))
    (let ((events (list ?j ?j))
          (last-command-event ?j))
      (cl-letf (((symbol-function #'dired-move-to-filename) #'ignore)
                ((symbol-function #'input-pending-p)
                 (lambda (&optional _) (and events t)))
                ((symbol-function #'read-event)
                 (lambda (&rest _) (pop events))))
        (my/house-dired-next-line 1)
        (should (= (line-number-at-pos) 4))
        (should-not events)))))

(ert-deftest my/house-dired-navigation-preserves-the-next-different-event ()
  (with-temp-buffer
    (insert "one\ntwo\nthree\n")
    (goto-char (point-min))
    (let ((events (list ?j ?x))
          (last-command-event ?j)
          unread-command-events)
      (cl-letf (((symbol-function #'dired-move-to-filename) #'ignore)
                ((symbol-function #'input-pending-p)
                 (lambda (&optional _) (and events t)))
                ((symbol-function #'read-event)
                 (lambda (&rest _) (pop events))))
        (my/house-dired-next-line 1)
        (should (= (line-number-at-pos) 3))
        (should (equal unread-command-events
                       (list (cons 'no-record ?x))))))))

(ert-deftest my/house-dired-navigation-does-not-drain-programmatic-calls ()
  (with-temp-buffer
    (insert "one\ntwo\n")
    (goto-char (point-min))
    (let ((last-command-event ?\r)
          read-event-called)
      (cl-letf (((symbol-function #'dired-move-to-filename) #'ignore)
                ((symbol-function #'input-pending-p) (lambda (&optional _) t))
                ((symbol-function #'read-event)
                 (lambda (&rest _) (setq read-event-called t))))
        (my/house-dired-next-line 1)
        (should (= (line-number-at-pos) 2))
        (should-not read-event-called)))))

(ert-deftest my/house-dired-directory-index-is-reused-and-invalidated ()
  (my/house-dired-test--with-tree
    (let* ((folder (expand-file-name "Kitchen" my/house-dired-root))
           (icon-directory my/house-dired-icons-root)
           (jpg (expand-file-name "Kitchen.jpg" icon-directory))
           (png (expand-file-name "Kitchen.png" icon-directory))
           (builds 0)
           (my/house-dired-cache-validation-interval 0)
           (original (symbol-function #'my/house-dired--build-directory-index)))
      (clrhash my/house-dired--directory-index-cache)
      (make-directory folder t)
      (write-region "jpg" nil jpg nil 'silent)
      (cl-letf (((symbol-function #'my/house-dired--build-directory-index)
                 (lambda (directory)
                   (cl-incf builds)
                   (funcall original directory))))
        (should (equal (my/house-dired-icon-for-folder folder) jpg))
        (should (equal (my/house-dired-icon-for-folder folder) jpg))
        (should (= builds 1))
        (write-region "png" nil png nil 'silent)
        (set-file-times icon-directory
                        (time-add (current-time) (seconds-to-time 2)))
        (should (equal (my/house-dired-icon-for-folder folder) png))
        (should (= builds 2))))))

(ert-deftest my/house-dired-rendered-images-are-cached-by-size ()
  (let ((my/house-dired-thumbnail-size 32)
        (created 0)
        heights)
    (clrhash my/house-dired--image-cache)
    (cl-letf (((symbol-function #'display-images-p) (lambda (&rest _) t))
              ((symbol-function #'my/house-dired--file-mtime)
               (lambda (_) '(1 2 3 4)))
              ((symbol-function #'create-image)
               (lambda (_file _type _data-p &rest properties)
                 (cl-incf created)
                 (push (plist-get properties :height) heights)
                 `(image :type png :height ,(plist-get properties :height)))))
      (should (equal (my/house-dired--image-string "/tmp/icon.png")
                     (my/house-dired--image-string "/tmp/icon.png")))
      (should (= created 1))
      (let ((my/house-dired-thumbnail-size 40))
        (my/house-dired--image-string "/tmp/icon.png"))
      (should (= created 2))
      (should (equal heights '(40 32))))))

(ert-deftest my/house-dired-regular-icon-toggle-skips-avatar-rendering ()
  (let ((my/house-show-avatars nil)
        (avatar-lookups 0))
    (cl-letf (((symbol-function #'my/house-dired-icon-for-folder)
               (lambda (_)
                 (cl-incf avatar-lookups)
                 "/tmp/avatar.png"))
              ((symbol-function #'my/house-dired--nerd-icon)
               (lambda (_name _directory-p) "NERD ")))
      (should (equal (my/house-dired--icon-string
                      "/tmp/House/Kitchen" "Kitchen" t)
                     "NERD "))
      (should (= avatar-lookups 0)))))

(ert-deftest my/house-avatar-toggle-refreshes-house-consumers ()
  (with-temp-buffer
    (let ((my/house-dired-mode t)
          (my/house-show-avatars t)
          refreshed)
      (cl-letf (((symbol-function #'my/house-dired--refresh)
                 (lambda () (setq refreshed t)))
                ((symbol-function #'force-window-update) #'ignore))
        (my/house-toggle-avatars)
        (should-not my/house-show-avatars)
        (should refreshed)
        (should-not my/house-dired--dirvish-configured)))))

(ert-deftest my/house-dired-thumbnail-zoom-honors-bounds-and-reset ()
  (let ((original-size my/house-dired-thumbnail-size)
        (my/house-dired-thumbnail-step 8)
        (my/house-dired-thumbnail-minimum 16)
        (my/house-dired-thumbnail-maximum 2000)
        (my/house-dired-thumbnail-default 32))
    (unwind-protect
        (cl-letf (((symbol-function #'my/house-dired--schedule-size-save)
                   #'ignore)
                  ((symbol-function #'my/house-dired--live-buffers)
                   (lambda (&optional _) nil)))
          (my/house-dired--set-thumbnail-size 2500)
          (should (= my/house-dired-thumbnail-size 2000))
          (my/house-dired-thumbnail-increase)
          (should (= my/house-dired-thumbnail-size 2000))
          (my/house-dired--set-thumbnail-size 10)
          (should (= my/house-dired-thumbnail-size 16))
          (my/house-dired-thumbnail-reset)
          (should (= my/house-dired-thumbnail-size 32))
          (should (eq (lookup-key my/house-dired-mode-map (kbd "M-+"))
                      #'my/house-dired-thumbnail-increase))
          (should (eq (lookup-key my/house-dired-mode-map (kbd "M-="))
                      #'my/house-dired-thumbnail-increase))
          (should (eq (lookup-key my/house-dired-mode-map (kbd "M--"))
                      #'my/house-dired-thumbnail-decrease))
          (should (eq (lookup-key my/house-dired-mode-map (kbd "M-0"))
                      #'my/house-dired-thumbnail-reset))
          (should (eq (lookup-key my/house-dired-mode-map (kbd "C-c t +"))
                      #'my/house-dired-thumbnail-increase))
          (should (eq (lookup-key my/house-dired-mode-map (kbd "C-c t -"))
                      #'my/house-dired-thumbnail-decrease))
          (should (eq (lookup-key my/house-dired-mode-map (kbd "C-c t 0"))
                      #'my/house-dired-thumbnail-reset))
          (should-not (lookup-key my/house-dired-mode-map (kbd "z")))
          (should (eq (lookup-key my/house-dired-mode-map (kbd "] t"))
                      #'my/house-dired-thumbnail-increase))
          (should (eq (lookup-key my/house-dired-mode-map (kbd "[ t"))
                      #'my/house-dired-thumbnail-decrease)))
      (set-default 'my/house-dired-thumbnail-size original-size))))

(ert-deftest my/house-dired-plain-renderer-is-windowed ()
  (my/house-dired-test--with-tree
    (dotimes (index 100)
      (make-directory
       (expand-file-name (format "Folder-%03d" index) my/house-dired-root)))
    (let ((buffer (dired-noselect my/house-dired-root))
          (previous (window-buffer (selected-window)))
          (my/house-dired-viewport-overscan 2))
      (unwind-protect
          (progn
            (set-window-buffer (selected-window) buffer)
            (with-current-buffer buffer
              ;; Batch Emacs reports point-max as `window-end'; provide the
              ;; same bounded region a graphical window supplies.
              (let ((bounds (save-excursion
                              (goto-char (point-min))
                              (forward-line 20)
                              (cons (point-min) (point)))))
                (cl-letf (((symbol-function #'my/house-dired--viewport-bounds)
                           (lambda () bounds)))
                  (my/house-dired--render-plain-dired)))
              (let ((count (length (cl-remove-if-not
                                    (lambda (overlay)
                                      (overlay-get overlay
                                                   'my/house-dired-overlay))
                                    (overlays-in (point-min) (point-max))))))
                (should (> count 0))
                (should (< count 100)))))
        (set-window-buffer (selected-window) previous)
        (kill-buffer buffer)))))

(ert-deftest my/house-dired-wdired-edited-row-keeps-its-original-avatar ()
  "Wdired refreshes must resolve artwork from the source directory."
  (my/house-dired-test--with-tree
    (let* ((folder (expand-file-name "Kitchen" my/house-dired-root))
           (buffer nil)
           (previous (window-buffer (selected-window)))
           rendered-file)
      (make-directory folder)
      (unwind-protect
          (progn
            (setq buffer (dired-noselect my/house-dired-root))
            (set-window-buffer (selected-window) buffer)
            (with-current-buffer buffer
              (goto-char (point-min))
              (re-search-forward "Kitchen")
              (beginning-of-line)
              (wdired-change-to-wdired-mode)
              (dired-move-to-filename)
              (insert "Renamed ")
              (let ((bounds (cons (point-min) (point-max))))
                (cl-letf (((symbol-function #'my/house-dired--viewport-bounds)
                           (lambda () bounds))
                          ((symbol-function #'my/house-dired--icon-string)
                           (lambda (file-name _display-name _directory-p)
                             (setq rendered-file file-name)
                             "ICON")))
                  (my/house-dired--render-plain-dired)))
              (should (equal rendered-file folder))
              (should (equal (wdired-get-filename nil t) folder))
              (should-not (file-exists-p (dired-get-filename nil t)))))
        (set-window-buffer (selected-window) previous)
        (when (buffer-live-p buffer)
          (with-current-buffer buffer (set-buffer-modified-p nil))
          (kill-buffer buffer))))))

(ert-deftest my/house-dired-wdired-save-keeps-point-on-renamed-row ()
  "Saving a House Wdired rename keeps point on the renamed directory."
  (my/house-dired-test--with-tree
    (let* ((folder (expand-file-name "Kitchen" my/house-dired-root))
           (buffer nil)
           (previous (window-buffer (selected-window))))
      (make-directory folder)
      (unwind-protect
          (progn
            (setq buffer (dired-noselect my/house-dired-root))
            (set-window-buffer (selected-window) buffer)
            (with-current-buffer buffer
              (my/house-dired-mode 1)
              (goto-char (point-min))
              (re-search-forward "Kitchen")
              (beginning-of-line)
              (wdired-change-to-wdired-mode)
              (dired-move-to-filename)
              (insert "Renamed ")
              (let ((renamed (wdired-get-filename)))
                (wdired-finish-edit)
                (should (derived-mode-p 'dired-mode))
                (should (equal (dired-get-filename nil t) renamed))
                (should (equal (with-selected-window (selected-window)
                                 (dired-get-filename nil t))
                               renamed)))))
        (set-window-buffer (selected-window) previous)
        (when (buffer-live-p buffer)
          (with-current-buffer buffer (set-buffer-modified-p nil))
          (kill-buffer buffer))))))

(ert-deftest my/house-dired-dirvish-return-removes-wdired-overlays ()
  "Saving Wdired must not retain its fallback avatar beside Dirvish's avatar."
  (with-temp-buffer
    (insert "  folder\n")
    (let ((wdired-overlay (make-overlay (point-min) (1+ (point-min))))
          (dirvish-overlay (make-overlay (1+ (point-min))
                                         (+ 2 (point-min)))))
      (overlay-put wdired-overlay 'my/house-dired-overlay t)
      (overlay-put wdired-overlay 'my/house-dired-plain-overlay t)
      (overlay-put dirvish-overlay 'my/house-dired-overlay t)
      (my/house-dired--remove-plain-overlays)
      (should-not (overlay-buffer wdired-overlay))
      (should (overlay-buffer dirvish-overlay)))))

(ert-deftest my/house-dired-space-space-bound-to-fullscreen ()
  (should-not (evil-lookup-key my/house-dired-mode-map (kbd "SPC SPC")))
  (when (fboundp 'evil-get-auxiliary-keymap)
    (let ((normal-map (evil-get-auxiliary-keymap
                       my/house-dired-mode-map 'normal)))
      (should (eq (evil-lookup-key normal-map (kbd "SPC SPC"))
                  #'my/house-dired-fullscreen-image)))))

(ert-deftest my/house-dired-item-image-at-point-resolution ()
  (my/house-dired-test--with-tree
    (let* ((folder (expand-file-name "Bedroom" my/house-dired-root))
           (icon (expand-file-name "Bedroom.png" my/house-dired-icons-root))
           (img-file (expand-file-name "photo.webp" my/house-dired-root))
           (txt-file (expand-file-name "notes.txt" my/house-dired-root)))
      (make-directory folder t)
      (make-directory (file-name-directory icon) t)
      (write-region "icon" nil icon nil 'silent)
      (write-region "image" nil img-file nil 'silent)
      (write-region "text" nil txt-file nil 'silent)
      ;; Test folder resolution
      (cl-letf (((symbol-function 'dired-get-filename) (lambda (&rest _) folder)))
        (should (equal (my/house-dired--item-image-at-point) icon)))
      ;; Test image file resolution
      (cl-letf (((symbol-function 'dired-get-filename) (lambda (&rest _) img-file)))
        (should (equal (my/house-dired--item-image-at-point) img-file)))
      ;; Test plain file resolution (nil)
      (cl-letf (((symbol-function 'dired-get-filename) (lambda (&rest _) txt-file)))
        (should (null (my/house-dired--item-image-at-point)))))))

(provide 'house-dired-test)
;;; house-dired-test.el ends here
