;;; house-consult-dir-test.el --- Tests for House Consult Dir -*- lexical-binding: t; -*-

(require 'ert)
(require 'house-consult-dir)

(defmacro my/consult-dir-test--with-tree (&rest body)
  "Create a temporary House/icons hierarchy, then evaluate BODY."
  (declare (indent 0))
  `(let* ((temporary-root (make-temp-file "house-consult-test-" t))
          (my/house-dired-root (expand-file-name "House/" temporary-root))
          (my/house-dired-icons-root (expand-file-name "icons/" temporary-root))
          (my/house-dired-placeholder
           (expand-file-name "icons/_templates/placeholder.png"
                             temporary-root))
          (my/consult-dir--house-items-cache nil))
     (unwind-protect
         (progn
           (make-directory my/house-dired-root t)
           (make-directory (file-name-directory my/house-dired-placeholder) t)
           (write-region "placeholder" nil my/house-dired-placeholder nil 'silent)
           ,@body)
       (delete-directory temporary-root t))))

(ert-deftest my/consult-dir-house-source-preserves-display-and-path ()
  (my/consult-dir-test--with-tree
    (let ((kitchen (expand-file-name "Floor 1/Kitchen/" my/house-dired-root)))
      (make-directory kitchen t)
      (make-directory (expand-file-name ".hidden/Secret/" my/house-dired-root) t)
      (make-directory (expand-file-name "_templates/Skip/" my/house-dired-root) t)
      (let ((items (my/consult-dir--house-items)))
        (should (equal (assoc "House/" items)
                       (cons "House/" my/house-dired-root)))
        (should (equal (assoc "House/Floor 1/Kitchen/" items)
                       (cons "House/Floor 1/Kitchen/" kitchen)))
        (should-not (cl-find-if (lambda (item)
                                  (string-match-p "hidden\\|_templates" (car item)))
                                items))))))

(ert-deftest my/consult-dir-pair-retains-actual-path-in-consult-metadata ()
  (let* ((path "/tmp/House/Floor/Kitchen/")
         (source '(:name "House" :category file))
         (candidate (car (consult--multi-items
                          0 source (list (cons "House/Floor/Kitchen/" path))))))
    (should (string-prefix-p "House/Floor/Kitchen/" candidate))
    (should (equal (get-text-property 0 'multi-category candidate)
                   (cons 'file path)))
    (should (equal (my/consult-dir--candidate-path candidate) path))))

(ert-deftest my/consult-dir-prefix-switches-avatar-and-regular-icon ()
  (let ((candidate (propertize "House/Kitchen/" 'multi-category
                              '(file . "/tmp/House/Kitchen/")))
        (my/house-dired-root "/tmp/House/")
        avatar-lookups)
    (cl-letf (((symbol-function #'my/house-dired-icon-for-folder)
               (lambda (path) (setq avatar-lookups path) "/tmp/icon.png"))
              ((symbol-function #'my/house-dired--inside-root-p)
               (lambda (&optional _) t))
              ((symbol-function #'my/house-dired--image-string)
               (lambda (_) "AVATAR"))
              ((symbol-function #'my/house-dired--nerd-icon)
               (lambda (&rest _) "ICON")))
      (let ((my/house-show-avatars t))
        (should (string-prefix-p "AVATAR"
                                 (my/consult-dir--candidate-prefix candidate)))
        (should (equal avatar-lookups "/tmp/House/Kitchen/")))
      (setq avatar-lookups nil)
      (let ((my/house-show-avatars nil))
        (should (equal (my/consult-dir--candidate-prefix candidate) "ICON"))
        (should-not avatar-lookups)))))

(ert-deftest my/consult-dir-visible-count-follows-thumbnail-size ()
  (let ((my/house-dired-thumbnail-size 100))
    (cl-letf (((symbol-function #'window-pixel-height) (lambda (&rest _) 800))
              ((symbol-function #'default-line-height) (lambda () 20)))
      ;; Seven full rows, an eighth clipped row, and one group-title slot.
      (should (= (my/consult-dir--visible-count) 9))))
  (let ((my/house-dired-thumbnail-size 256))
    (cl-letf (((symbol-function #'window-pixel-height) (lambda (&rest _) 544))
              ((symbol-function #'default-line-height) (lambda () 20)))
      ;; Two rows fit, a third is clipped, and Consult gets a title slot.
      (should (= (my/consult-dir--visible-count) 4)))))

(ert-deftest my/consult-dir-centered-picker-preserves-window-layout ()
  (save-window-excursion
    (delete-other-windows)
    (split-window-right)
    (let ((before (length (window-list)))
          action-during)
      (should (equal
               (my/consult-dir--pick-centered-a
                (lambda ()
                  (setq action-during vertico-buffer-display-action)
                  'selected))
               'selected))
      (should (equal action-during '(my/consult-dir--display-centered)))
      (should (= (length (window-list)) before))
      (condition-case nil
          (my/consult-dir--pick-centered-a
           (lambda () (error "picker failure")))
        (error nil))
      (should (= (length (window-list)) before)))))

(ert-deftest my/consult-dir-centered-picker-action-is-sized-and-tagged ()
  (let ((my/consult-dir-picker-width 0.72)
        (my/consult-dir-picker-height 0.68)
        captured)
    (cl-letf (((symbol-function #'display-graphic-p) (lambda (&rest _) t))
              ((symbol-function #'frame-inner-width) (lambda (&rest _) 1000))
              ((symbol-function #'frame-inner-height) (lambda (&rest _) 800))
              ((symbol-function #'display-buffer-in-child-frame)
               (lambda (buffer alist) (setq captured (list buffer alist)) 'window)))
      (should (eq (my/consult-dir--display-centered 'candidate-buffer nil)
                  'window))
      (let ((parameters (alist-get 'child-frame-parameters (cadr captured))))
        (should (eq (alist-get 'my/consult-dir-picker parameters) t))
        (should (equal (alist-get 'left parameters) 140))
        (should (equal (alist-get 'top parameters) 128))
        (should (equal (alist-get 'width parameters)
                       '(text-pixels . 720)))
        (should (equal (alist-get 'height parameters)
                       '(text-pixels . 544)))))))

(ert-deftest my/consult-dir-configuration-is-installed ()
  (should (memq 'my/consult-dir-house-source consult-dir-sources))
  (let* ((settings (alist-get 'consult-dir vertico-multiform-commands))
         (keymap-setting (assq :keymap settings)))
    (should (eq (car settings) 'buffer))
    (should-not (memq 'grid settings))
    (should (keymapp (cdr keymap-setting)))
    (should (eq (cdr keymap-setting) my/consult-dir-map)))
  (should (eq (lookup-key my/consult-dir-map (kbd "C-c t i"))
              #'my/house-toggle-avatars))
  (should (advice-member-p #'my/consult-dir--pick-centered-a
                           #'consult-dir--pick)))

(provide 'house-consult-dir-test)
;;; house-consult-dir-test.el ends here
