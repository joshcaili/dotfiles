;;; bufferlo-snipe-test.el --- Tests for bufferlo-snipe -*- lexical-binding: t; -*-

(require 'ert)
(require 'cl-lib)
(require 'evil)
(require 'bufferlo-snipe)

(defmacro bufferlo-snipe-test--isolated (&rest body)
  "Run BODY with isolated registries and a temporary state file."
  (declare (indent 0))
  `(let* ((temporary-directory (make-temp-file "bufferlo-snipe-test-" t))
          (bufferlo-snipe-state-file
           (expand-file-name "state.el" temporary-directory))
          (bufferlo-snipe--registries nil)
          (bufferlo-snipe--state-loaded t))
     (unwind-protect (progn ,@body)
       (delete-directory temporary-directory t))))

(ert-deftest bufferlo-snipe-generates-prefixed-positional-hints ()
  (let ((bufferlo-snipe-hint-dictionary "sad")
        (bufferlo-snipe-hint-prefix "."))
    (should (equal (mapcar #'bufferlo-snipe--hint '(0 1 2 3 4 5 6))
                   '("s" "a" "d" ".s" ".a" ".d" "..s")))))

(ert-deftest bufferlo-snipe-reconcile-keeps-order-appends-and-prunes ()
  (bufferlo-snipe-test--isolated
    (let* ((existing-file (make-temp-file "bufferlo-snipe-existing-"))
           (new-file (make-temp-file "bufferlo-snipe-new-"))
           (missing-file (concat existing-file "-missing"))
           (existing-buffer (find-file-noselect existing-file))
           (new-buffer (find-file-noselect new-file))
           (old-order (list (list :kind 'file
                                  :id (bufferlo-snipe--canonical-file
                                       existing-file))
                            (list :kind 'file :id missing-file))))
      (unwind-protect
          (cl-letf (((symbol-function #'bufferlo-snipe--registry)
                     (lambda (_frame) old-order))
                    ((symbol-function #'bufferlo-snipe--set-registry)
                     (lambda (_frame entries) entries)))
            (let ((result (bufferlo-snipe--reconcile
                           (selected-frame) (list new-buffer existing-buffer))))
              (should (= (length result) 2))
              (should (equal (plist-get (nth 0 result) :id)
                             (bufferlo-snipe--canonical-file existing-file)))
              (should (equal (plist-get (nth 1 result) :id)
                             (bufferlo-snipe--canonical-file new-file)))))
        (mapc (lambda (buffer) (when (buffer-live-p buffer) (kill-buffer buffer)))
              (list existing-buffer new-buffer))
        (delete-file existing-file)
        (delete-file new-file)))))

(ert-deftest bufferlo-snipe-reconcile-retains-dormant-existing-file ()
  (bufferlo-snipe-test--isolated
    (let ((file (make-temp-file "bufferlo-snipe-dormant-")))
      (unwind-protect
          (cl-letf (((symbol-function #'bufferlo-snipe--registry)
                     (lambda (_frame) (list (list :kind 'file :id file))))
                    ((symbol-function #'bufferlo-snipe--set-registry)
                     (lambda (_frame entries) entries)))
            (let ((result (bufferlo-snipe--reconcile (selected-frame) nil)))
              (should (= (length result) 1))
              (should (equal (plist-get (car result) :id) file))))
        (delete-file file)))))

(ert-deftest bufferlo-snipe-non-file-entries-are-session-local-and-live ()
  (bufferlo-snipe-test--isolated
    (let ((buffer (generate-new-buffer "bufferlo-snipe-live")))
      (unwind-protect
          (let ((entry (bufferlo-snipe--entry-for-buffer buffer)))
            (setq bufferlo-snipe--registries `(("Frame" . (,entry))))
            (should (eq (bufferlo-snipe--entry-buffer entry (list buffer)) buffer))
            (should-not (cdr (assoc "Frame"
                                    (bufferlo-snipe--serializable-registries)))))
        (when (buffer-live-p buffer) (kill-buffer buffer))))))

(ert-deftest bufferlo-snipe-skips-space-prefixed-internal-buffers ()
  (bufferlo-snipe-test--isolated
    (let ((which-key (generate-new-buffer " *which-key*"))
          (normal (generate-new-buffer "bufferlo-snipe-normal")))
      (unwind-protect
          (cl-letf (((symbol-function #'bufferlo-snipe--registry) (lambda (_) nil))
                    ((symbol-function #'bufferlo-snipe--set-registry)
                     (lambda (_frame entries) entries)))
            (let ((result (bufferlo-snipe--reconcile
                           (selected-frame) (list which-key normal))))
              (should (= (length result) 1))
              (should (eq (plist-get (car result) :buffer) normal))))
        (when (buffer-live-p which-key) (kill-buffer which-key))
        (when (buffer-live-p normal) (kill-buffer normal))))))

(ert-deftest bufferlo-snipe-persists-independent-named-frame-orders ()
  (bufferlo-snipe-test--isolated
    (setq bufferlo-snipe--registries
          '(("One" . ((:kind file :id "/one-a") (:kind file :id "/one-b")))
            ("Two" . ((:kind file :id "/two-a")))))
    (bufferlo-snipe--save-state)
    (setq bufferlo-snipe--registries nil
          bufferlo-snipe--state-loaded nil)
    (bufferlo-snipe--load-state)
    (should (equal (mapcar (lambda (entry) (plist-get entry :id))
                           (cdr (assoc "One" bufferlo-snipe--registries)))
                   '("/one-a" "/one-b")))
    (should (equal (mapcar (lambda (entry) (plist-get entry :id))
                           (cdr (assoc "Two" bufferlo-snipe--registries)))
                   '("/two-a")))))

(ert-deftest bufferlo-snipe-ignores-malformed-or-version-mismatched-state ()
  (bufferlo-snipe-test--isolated
    (dolist (contents '("not valid (" "(:version 99 :frames ((\"X\" . nil)))"))
      (with-temp-file bufferlo-snipe-state-file (insert contents))
      (setq bufferlo-snipe--state-loaded nil
            bufferlo-snipe--registries '(("old")))
      (bufferlo-snipe--load-state)
      (should-not bufferlo-snipe--registries))))

(ert-deftest bufferlo-snipe-unnamed-frame-order-is-not-serialized ()
  (bufferlo-snipe-test--isolated
    (let* ((frame (selected-frame))
           (old-name (frame-parameter frame 'bufferlo-bookmark-frame-name))
           (old-order (frame-parameter frame 'bufferlo-snipe-order))
           (entry '(:kind file :id "/session-only")))
      (unwind-protect
          (progn
            (set-frame-parameter frame 'bufferlo-bookmark-frame-name nil)
            (bufferlo-snipe--set-registry frame (list entry))
            (should (equal (frame-parameter frame 'bufferlo-snipe-order)
                           (list entry)))
            (should-not (bufferlo-snipe--serializable-registries)))
        (set-frame-parameter frame 'bufferlo-bookmark-frame-name old-name)
        (set-frame-parameter frame 'bufferlo-snipe-order old-order)))))

(ert-deftest bufferlo-snipe-promotes-unnamed-order-when-frame-is-bookmarked ()
  (bufferlo-snipe-test--isolated
    (let* ((frame (selected-frame))
           (old-name (frame-parameter frame 'bufferlo-bookmark-frame-name))
           (old-order (frame-parameter frame 'bufferlo-snipe-order))
           (old-registry-name
            (frame-parameter frame 'bufferlo-snipe-registry-name))
           (entry '(:kind file :id "/promoted")))
      (unwind-protect
          (progn
            (set-frame-parameter frame 'bufferlo-bookmark-frame-name "Named")
            (set-frame-parameter frame 'bufferlo-snipe-registry-name nil)
            (set-frame-parameter frame 'bufferlo-snipe-order (list entry))
            (should (equal (bufferlo-snipe--registry frame) (list entry)))
            (should (equal (cdr (assoc "Named" bufferlo-snipe--registries))
                           (list entry))))
        (set-frame-parameter frame 'bufferlo-bookmark-frame-name old-name)
        (set-frame-parameter frame 'bufferlo-snipe-order old-order)
        (set-frame-parameter frame 'bufferlo-snipe-registry-name
                             old-registry-name)))))

(ert-deftest bufferlo-snipe-reordering-swaps-rows-and-tags ()
  (with-temp-buffer
    (bufferlo-snipe-mode)
    (let ((first '(:kind file :id "/first"))
          (second '(:kind file :id "/second"))
          saved rendered)
      (setq bufferlo-snipe--entries (list first second)
            bufferlo-snipe--origin-frame (selected-frame))
      (let ((inhibit-read-only t))
        (insert (propertize "s first\n" 'bufferlo-snipe-index 0)
                (propertize "a second\n" 'bufferlo-snipe-index 1)))
      (goto-char (point-min))
      (cl-letf (((symbol-function #'bufferlo-snipe--set-registry)
                 (lambda (_frame entries) (setq saved (copy-sequence entries))))
                ((symbol-function #'bufferlo-snipe--render)
                 (lambda () (setq rendered t))))
        (bufferlo-snipe-move-down)
        (should rendered)
        (should (equal saved (list second first)))
        (should (equal (mapcar #'bufferlo-snipe--hint '(0 1)) '("s" "a")))))))

(ert-deftest bufferlo-snipe-reordering-stops-at-boundaries ()
  (with-temp-buffer
    (bufferlo-snipe-mode)
    (setq bufferlo-snipe--entries '((:kind file :id "/only")))
    (let ((inhibit-read-only t))
      (insert (propertize "s only\n" 'bufferlo-snipe-index 0)))
    (goto-char (point-min))
    (cl-letf (((symbol-function #'bufferlo-snipe--set-registry)
               (lambda (&rest _) (ert-fail "must not save")))
              ((symbol-function #'bufferlo-snipe--render)
               (lambda () (ert-fail "must not render"))))
      (bufferlo-snipe-move-up)
      (bufferlo-snipe-move-down)
      (should (= (length bufferlo-snipe--entries) 1)))))

(ert-deftest bufferlo-snipe-navigation-stays-on-real-rows ()
  (with-temp-buffer
    (bufferlo-snipe-mode)
    (setq bufferlo-snipe--entries
          '((:kind file :id "/first") (:kind file :id "/second")))
    (let ((inhibit-read-only t))
      (insert (propertize "s first\n" 'bufferlo-snipe-index 0)
              (propertize "a second\n" 'bufferlo-snipe-index 1)))
    (goto-char (point-min))
    (bufferlo-snipe-previous-line 20)
    (should (= (line-number-at-pos) 1))
    (bufferlo-snipe-next-line 20)
    (should (= (line-number-at-pos) 2))
    (bufferlo-snipe-next-line 1)
    (should (= (line-number-at-pos) 2))))

(ert-deftest bufferlo-snipe-mode-reserves-no-header-or-mode-line ()
  (with-temp-buffer
    (bufferlo-snipe-mode)
    (should-not header-line-format)
    (should-not mode-line-format)
    (should-not tab-line-format)))

(ert-deftest bufferlo-snipe-keymaps-separate-hints-and-reordering ()
  (let ((normal-map (evil-get-auxiliary-keymap bufferlo-snipe-mode-map 'normal))
        (insert-map (evil-get-auxiliary-keymap bufferlo-snipe-mode-map 'insert)))
    (should (eq (evil-lookup-key normal-map (kbd "j"))
                #'bufferlo-snipe-next-line))
    (should (eq (evil-lookup-key normal-map (kbd "J"))
                #'bufferlo-snipe-move-down))
    (should (eq (evil-lookup-key normal-map (kbd "K"))
                #'bufferlo-snipe-move-up))
    (should (eq (evil-lookup-key normal-map (kbd "d"))
                #'bufferlo-snipe-delete-operator))
    (should (eq (evil-lookup-key normal-map (kbd "V")) #'evil-visual-line))
    (should (eq (evil-lookup-key normal-map (kbd "D"))
                #'bufferlo-snipe-delete-and-keep-file))
    (should (eq (evil-lookup-key normal-map (kbd "i"))
                #'bufferlo-snipe-insert-state))
    (should (eq (evil-lookup-key insert-map (kbd "H"))
                #'bufferlo-snipe-open-horizontal))
    (should (eq (evil-lookup-key insert-map (kbd "V"))
                #'bufferlo-snipe-open-vertical))
    (should (eq (evil-lookup-key insert-map (kbd "C-g"))
                #'bufferlo-snipe-cancel))))

(ert-deftest bufferlo-snipe-delete-operator-key-sequences ()
  (dolist (case '(("d d" 1 (0 2 3 4)) ("2 d d" 1 (0 3 4))
                  ("d j" 1 (0 3 4)) ("d k" 2 (0 3 4))
                  ("d G" 2 (0 1)) ("d g g" 2 (3 4))
                  ("V j d" 1 (0 3 4))))
    (with-temp-buffer
      (switch-to-buffer (current-buffer))
      (bufferlo-snipe-mode)
      (setq bufferlo-snipe--origin-frame (selected-frame)
            bufferlo-snipe--entries
            (cl-loop for i below 5 collect (list :kind 'file :id (format "/tmp/snipe-%d" i))))
      (cl-letf (((symbol-function 'bufferlo-buffer-list) (lambda (&rest _) nil))
                ((symbol-function 'bufferlo-snipe--set-registry) (lambda (&rest _) nil)))
        (bufferlo-snipe--render)
        (evil-normal-state)
        (forward-line (nth 1 case))
        (execute-kbd-macro (kbd (car case)))
        (should (equal (mapcar (lambda (entry)
                                 (string-to-number (substring (plist-get entry :id) -1)))
                               bufferlo-snipe--entries)
                       (nth 2 case)))))))

(ert-deftest bufferlo-snipe-delete-rows-retains-refused-buffer-and-closes-when-empty ()
  (let ((target (generate-new-buffer " *snipe-refused*")) saved closed)
    (unwind-protect
        (with-temp-buffer
          (bufferlo-snipe-mode)
          (setq bufferlo-snipe--origin-frame (selected-frame)
                bufferlo-snipe--entries
                (list '(:kind file :id "/tmp/dormant")
                      (list :kind 'buffer :id (buffer-name target) :buffer target)))
          (cl-letf (((symbol-function 'bufferlo-buffer-list) (lambda (&rest _) (list target)))
                    ((symbol-function 'bufferlo-snipe--set-registry)
                     (lambda (_ entries) (setq saved (copy-sequence entries))))
                    ((symbol-function 'bufferlo-snipe-cancel) (lambda (&rest _) (setq closed t)))
                    ((symbol-function 'kill-buffer) (lambda (&rest _) nil)))
            (bufferlo-snipe--delete-rows 0 1)
            (should (= (length saved) 1))
            (should (equal saved bufferlo-snipe--entries))
            (should-not closed)
            (setq bufferlo-snipe--entries '((:kind file :id "/tmp/dormant")))
            (bufferlo-snipe--delete-rows 0 0)
            (should-not saved)
            (should closed)))
      (when (buffer-live-p target) (kill-buffer target)))))

(ert-deftest bufferlo-snipe-generic-quit-commands-use-menu-cleanup ()
  (with-temp-buffer
    (bufferlo-snipe-mode)
    (dolist (command '(keyboard-quit quit-window))
      (let ((this-command command)
            (real-this-command command))
        (bufferlo-snipe--redirect-generic-quit)
        (should (eq this-command #'bufferlo-snipe-cancel))
        (should (eq real-this-command #'bufferlo-snipe-cancel))))))

(ert-deftest bufferlo-snipe-child-frame-close-suppresses-bufferlo-save-prompt ()
  (let ((bufferlo-bookmark-frame-save-on-delete t)
        (menu-buffer (generate-new-buffer " *bufferlo-snipe-close-test*"))
        observed-value
        deleted-frame)
    (unwind-protect
        (with-current-buffer menu-buffer
          (bufferlo-snipe-mode)
          (setq bufferlo-snipe--menu-frame 'fake-child-frame
                bufferlo-snipe--menu-window nil)
          (cl-letf (((symbol-function #'frame-live-p)
                     (lambda (frame) (eq frame 'fake-child-frame)))
                    ((symbol-function #'frame-parameter)
                     (lambda (_frame parameter)
                       (and (eq parameter 'parent-frame) 'fake-parent)))
                    ((symbol-function #'delete-frame)
                     (lambda (frame &optional _force)
                       (setq deleted-frame frame
                             observed-value
                             bufferlo-bookmark-frame-save-on-delete)))
                    ((symbol-function #'kill-buffer) #'ignore))
            (bufferlo-snipe-close nil)))
      (when (buffer-live-p menu-buffer) (kill-buffer menu-buffer)))
    (should (eq deleted-frame 'fake-child-frame))
    (should-not observed-value)
    (should bufferlo-bookmark-frame-save-on-delete)))

(ert-deftest bufferlo-snipe-dd-kills-live-local-buffer-and-removes-row ()
  (let ((target (generate-new-buffer "bufferlo-snipe-delete-target"))
        (menu (generate-new-buffer " *bufferlo-snipe-delete-menu*"))
        saved rendered)
    (unwind-protect
        (with-current-buffer menu
          (bufferlo-snipe-mode)
          (let ((entry (list :kind 'buffer
                             :id (buffer-name target)
                             :buffer target)))
            (setq bufferlo-snipe--entries
                  (list entry '(:kind file :id "/remaining"))
                  bufferlo-snipe--origin-frame (selected-frame))
            (let ((inhibit-read-only t))
              (insert (propertize "s target\n"
                                  'bufferlo-snipe-entry entry
                                  'bufferlo-snipe-index 0)))
            (goto-char (point-min))
            (cl-letf (((symbol-function #'bufferlo-buffer-list)
                       (lambda (&rest _) (list target)))
                      ((symbol-function #'bufferlo-snipe--set-registry)
                       (lambda (_frame entries)
                         (setq saved (copy-sequence entries))))
                      ((symbol-function #'bufferlo-snipe--render)
                       (lambda () (setq rendered t))))
              (bufferlo-snipe-delete)
              (should-not (buffer-live-p target))
              (should rendered)
              (should (equal saved '((:kind file :id "/remaining")))))))
      (when (buffer-live-p target) (kill-buffer target))
      (when (buffer-live-p menu) (kill-buffer menu)))))

(ert-deftest bufferlo-snipe-dd-forgets-dormant-row-without-deleting-file ()
  (let ((file (make-temp-file "bufferlo-snipe-delete-dormant-")))
    (unwind-protect
        (with-temp-buffer
          (bufferlo-snipe-mode)
          (let ((entry (list :kind 'file :id file)) saved)
            (setq bufferlo-snipe--entries (list entry)
                  bufferlo-snipe--origin-frame (selected-frame))
            (let ((inhibit-read-only t))
              (insert (propertize "s dormant\n"
                                  'bufferlo-snipe-entry entry
                                  'bufferlo-snipe-index 0)))
            (goto-char (point-min))
            (cl-letf (((symbol-function #'bufferlo-buffer-list)
                       (lambda (&rest _) nil))
                      ((symbol-function #'bufferlo-snipe--set-registry)
                       (lambda (_frame entries) (setq saved entries)))
                      ((symbol-function #'bufferlo-snipe-cancel) #'ignore))
              (bufferlo-snipe-delete)
              (should-not saved)
              (should (file-exists-p file)))))
      (delete-file file))))

(ert-deftest bufferlo-snipe-D-kills-live-file-and-keeps-dormant-row ()
  (let* ((file (make-temp-file "bufferlo-snipe-D-dormant-"))
         (target (find-file-noselect file))
         (menu (generate-new-buffer " *bufferlo-snipe-D-menu*"))
         saved rendered killed)
    (unwind-protect
        (with-current-buffer menu
          (bufferlo-snipe-mode)
          (let ((entry (list :kind 'file :id file)))
            (setq bufferlo-snipe--entries (list entry)
                  bufferlo-snipe--origin-frame (selected-frame))
            (let ((inhibit-read-only t))
              (insert (propertize "s dormant-file\n"
                                  'bufferlo-snipe-entry entry
                                  'bufferlo-snipe-index 0)))
            (goto-char (point-min))
            (cl-letf (((symbol-function #'bufferlo-buffer-list)
                       (lambda (&rest _) (list target)))
                      ((symbol-function #'bufferlo-snipe--entry-buffer)
                       (lambda (&rest _) target))
                      ((symbol-function #'kill-buffer)
                       (lambda (_buffer) (setq killed t) t))
                      ((symbol-function #'bufferlo-snipe--set-registry)
                       (lambda (_frame entries) (setq saved entries)))
                      ((symbol-function #'bufferlo-snipe--render)
                       (lambda () (setq rendered t))))
              (bufferlo-snipe-delete-and-keep-file)
              (should killed)
              (should rendered)
              (should (equal saved (list entry)))
              (should (equal bufferlo-snipe--entries (list entry))))))
      (when (buffer-live-p target) (kill-buffer target))
      (when (buffer-live-p menu) (kill-buffer menu))
      (when (file-exists-p file) (delete-file file)))))

(ert-deftest bufferlo-snipe-actions-use-origin-and-evil-split-directions ()
  (let* ((target (generate-new-buffer "bufferlo-snipe-target"))
         (entry (list :kind 'buffer :id (buffer-name target) :buffer target))
         (origin-frame (selected-frame))
         (origin-window (selected-window))
         calls)
    (unwind-protect
        (with-temp-buffer
          (setq bufferlo-snipe--origin-frame origin-frame
                bufferlo-snipe--origin-window origin-window)
          (cl-letf (((symbol-function #'bufferlo-snipe-close)
                     (lambda (&rest _) (push 'closed calls)))
                    ((symbol-function #'select-frame-set-input-focus)
                     (lambda (frame) (push (list 'frame frame) calls)))
                    ((symbol-function #'select-window)
                     (lambda (window &rest _) (push (list 'select window) calls)))
                    ((symbol-function #'split-window)
                     (lambda (window _size side)
                       (push (list 'split window side) calls)
                       window))
                    ((symbol-function #'set-window-buffer)
                     (lambda (window buffer)
                       (push (list 'buffer window buffer) calls))))
            (let ((evil-split-window-below t))
              (bufferlo-snipe--open-entry entry 'horizontal)
              (should (member (list 'split origin-window 'below) calls)))
            (setq calls nil)
            (let ((evil-vsplit-window-right nil))
              (bufferlo-snipe--open-entry entry 'vertical)
              (should (member (list 'split origin-window 'left) calls)))))
      (when (buffer-live-p target) (kill-buffer target)))))

(ert-deftest bufferlo-snipe-dormant-selection-reopens-file ()
  (let ((file (make-temp-file "bufferlo-snipe-reopen-")) opened buffer)
    (unwind-protect
        (cl-letf (((symbol-function #'find-file-noselect)
                   (lambda (path &rest _)
                     (setq opened path
                           buffer (generate-new-buffer "bufferlo-snipe-reopened")))))
          (should (buffer-live-p
                   (bufferlo-snipe--resolve-entry
                    (list :kind 'file :id file))))
          (should (equal opened file)))
      (when (buffer-live-p buffer) (kill-buffer buffer))
      (delete-file file))))

(ert-deftest bufferlo-snipe-renames-persisted-frame-registry ()
  (bufferlo-snipe-test--isolated
    (setq bufferlo-snipe--registries
          '(("Old" . ((:kind file :id "/kept")))
            ("New" . ((:kind file :id "/replaced")))))
    (bufferlo-snipe--rename-registry "Old" "New")
    (should-not (assoc "Old" bufferlo-snipe--registries))
    (should (equal (plist-get (car (cdr (assoc "New" bufferlo-snipe--registries)))
                              :id)
                   "/kept"))))

(provide 'bufferlo-snipe-test)
;;; bufferlo-snipe-test.el ends here
