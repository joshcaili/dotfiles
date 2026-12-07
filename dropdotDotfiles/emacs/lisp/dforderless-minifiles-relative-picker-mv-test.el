;;; dforderless-minifiles-relative-picker-mv-test.el --- Picker tests -*- lexical-binding: t; -*-
(require 'ert)
(require 'dforderless-minifiles-relative-picker-mv)
(defvar my/house-show-avatars)

(ert-deftest dfm-sync-refreshes-house-artwork ()
  "The recursive picker gives `=' the same artwork refresh behavior."
  (let* ((root (file-name-as-directory (make-temp-file "dfm-artwork-" t)))
         (session (minifiles--new-session root))
         (state (dfm--state-create :session session))
         (events nil))
    (unwind-protect
        (cl-letf (((symbol-function 'dfm--cancel-scan) (lambda (&rest _) nil))
                  ((symbol-function 'minifiles--validate) (lambda (&rest _) nil))
                  ((symbol-function 'dfm--refresh) (lambda (&rest _) (push 'refresh events)))
                  ((symbol-function 'minifiles--invalidate-house-artwork)
                   (lambda () (push 'invalidate events)))
                  ((symbol-function 'minifiles--refresh-house-artwork)
                   (lambda () (push 'artwork events))))
          (dfm--apply state nil)
          (should (equal (nreverse events) '(invalidate refresh artwork))))
      (minifiles--dispose session)
      (delete-directory root t))))

(defmacro dfm-test--tree (&rest body)
  (declare (indent 0))
  `(let* ((root (file-name-as-directory (make-temp-file "dfm-test-" t)))
          (state (dfm--make root (selected-window)))
          (session (dfm--state-session state))
          (buffer (dfm--state-buffer state)))
     (unwind-protect
         (save-window-excursion
           (cl-letf (((symbol-function 'minifiles--avatar-p) (lambda (&rest _) nil))
                     ((symbol-function 'minifiles--icon) (lambda (&rest _) "")))
             ,@body))
       (dfm--cleanup state)
       (delete-directory root t))))

(defun dfm-test--file (root name)
  (let ((path (concat root name)))
    (make-directory (file-name-directory path) t)
    (write-region "test" nil path nil 'silent)
    path))
(defun dfm-test--wait (state)
  (dfm--await-results state 5)
  (should-not (dfm--state-process state))
  (should-not (dfm--state-job state))
  (should-not (dfm--state-error state)))

(ert-deftest dfm-dd-deletes-final-extensionless-row-without-terminal-newline ()
  "Evil's preceding-newline deletion is valid in picker and native columns."
  (require 'evil)
  (dfm-test--tree
    (let ((first (dfm-test--file root "a"))
          (last (dfm-test--file root "br")))
      (dfm--render state (list first last) nil)
      (dfm--show session)
      (with-current-buffer buffer
        (evil-normal-state)
        (minifiles--select-entry buffer last)
        (set-window-point (selected-window) (point))
        (execute-kbd-macro (kbd "d d")))
      (let ((ops (dfm--operations session)))
        (should (= (length ops) 1))
        (should (eq (minifiles--operation-kind (car ops)) 'delete))
        (should (equal (minifiles--operation-source (car ops)) last)))
      (let* ((directory (concat root "native/"))
             (_ (make-directory directory))
             (_a (dfm-test--file directory "a"))
             (br (dfm-test--file directory "br"))
             (native (minifiles--buffer session directory)))
        (with-current-buffer native
          (evil-normal-state)
          (minifiles--select-entry native br)
          (evil-delete (line-beginning-position) (point-max) 'line nil nil)
          (goto-char (point-min))
          (should (equal (nth 1 (minifiles--line)) "a"))
          (should (= (line-number-at-pos (point-max)) 1)))))))

(ert-deftest dfm-listings-have-no-terminal-empty-row ()
  "Native directories and recursive results end on their last entry."
  (dfm-test--tree
    (let ((file (dfm-test--file root "file")))
      (dfm--render state (list file) nil)
      (with-current-buffer buffer
        (should-not (eq (char-before (point-max)) ?\n))
        (should (= 1 (line-number-at-pos (point-max)))))
      (let* ((directory (concat root "native/"))
             (_ (make-directory directory))
             (_file (dfm-test--file directory "last"))
             (native (minifiles--buffer session directory)))
        (with-current-buffer native
          (should-not (eq (char-before (point-max)) ?\n))
          (should (= 1 (line-number-at-pos (point-max)))))))))

(ert-deftest dfm-column-bindings-handle-live-and-killed-hash-table-buffers ()
  "Rendering installs picker navigation in every live directory column."
  (require 'evil)
  (dfm-test--tree
    (let* ((directory (concat root "child/"))
           (dead (generate-new-buffer " *dfm-dead*")))
      (make-directory directory)
      (let ((child (minifiles--buffer session directory)))
        (kill-buffer dead)
        (puthash "dead" dead (minifiles--session-buffers session))
        (dfm--show session)
        (dolist (column (list buffer child))
          (with-current-buffer column
            (evil-normal-state)
            (should (eq dfm--state state))
            (should (eq (key-binding "l") #'dfm-go-in))
            (should (eq (key-binding "L") #'dfm-go-in-plus))))))))

(ert-deftest dfm-repeated-edits-cannot-reach-concealed-identity ()
  (dfm-test--tree
    (dfm--render state (list (dfm-test--file root "parent/Logitech.txt")) nil)
    (with-current-buffer buffer
      (goto-char (point-min))
      (let ((original (buffer-string))
            (evil-insert-state-minor-mode t))
        (dotimes (_ 3)
          (run-hooks 'pre-command-hook)
          (should (= (point) (nth 2 (minifiles--line))))
          (should-error (delete-char -1) :type 'user-error)
          (should (equal original (buffer-string))))
        ;; Destination restrictions must also survive a rejected edit.
        (setf (dfm--state-stage state) 'destination)
        (dotimes (_ 2)
          (run-hooks 'pre-command-hook)
          (should-error (insert "x") :type 'user-error)
          (should (equal original (buffer-string))))))))

(defun dfm-test--wait-artwork (buffer)
  "Wait for bounded artwork batches in BUFFER without forcing redisplay."
  (let ((deadline (+ (float-time) 5)))
    (while (and (< (float-time) deadline)
                (buffer-live-p buffer)
                (buffer-local-value 'minifiles--artwork-timer buffer))
      (accept-process-output nil 0.005)))
  (should-not (buffer-local-value 'minifiles--artwork-timer buffer)))

(ert-deftest dfm-small-filter-loads-all-avatars-without-redisplay ()
  "Filters of 75 or fewer rows load eagerly even with the viewport at EOF."
  (dfm-test--tree
    (let (paths requests)
      (dotimes (index 76)
        (let ((path (format "%sroom-%03d" root index)))
          (make-directory path)
          (push path paths)))
      (setq paths (nreverse paths))
      (dfm--show session)
      (cl-letf (((symbol-function 'minifiles--avatar-p) (lambda (&rest _) t))
                ((symbol-function 'minifiles--icon)
                 (lambda (path &rest _)
                   (if (bound-and-true-p my/house-show-avatars)
                       (progn (push path requests) "ART ") "ICON ")))
                ;; Reserve one row to exercise eager loading independently
                ;; of display size or the machine's thumbnail setting.
                ((symbol-function 'window-body-height) (lambda (&rest _) 1)))
        (let ((my/house-show-avatars t))
          (dfm--render state paths nil)
          (dfm-test--wait-artwork buffer)
          (should (= 1 (length requests)))
          (with-current-buffer buffer
            (goto-char (point-max))
            (set-window-start (dfm--state-window state) (point-max)))
          (setq requests nil)
          (dfm--render state (seq-take paths 75) nil)
          (dfm-test--wait-artwork buffer)
          ;; The first row's artwork is reused from the previous publication.
          (should (= 74 (length requests)))
          (with-current-buffer buffer
            (set-window-start (dfm--state-window state) (point-max))
            (minifiles--visible-avatars)
            (dfm-test--wait-artwork buffer)
            (should (= 74 (length requests)))
            (should (= 75 (cl-count-if
                          (lambda (ov) (overlay-get ov 'minifiles-avatar-loaded))
                          (overlays-in (point-min) (point-max)))))
            (should-not (buffer-modified-p))
            (should-not (dfm--operations session))))))))

(ert-deftest dfm-small-filter-eager-loads-avatars-before-results-are-visible ()
  "A minibuffer redraw must not defer artwork merely because its pane is hidden."
  (dfm-test--tree
    (let (paths requests)
      (dotimes (index 75)
        (let ((path (format "%sroom-%03d" root index)))
          (make-directory path)
          (push path paths)))
      (cl-letf (((symbol-function 'minifiles--avatar-p) (lambda (&rest _) t))
                ((symbol-function 'minifiles--icon)
                 (lambda (path &rest _)
                   (when (bound-and-true-p my/house-show-avatars)
                     (push path requests))
                   "ART "))
                ((symbol-function 'get-buffer-window-list) (lambda (&rest _) nil)))
        (let ((my/house-show-avatars t))
          (dfm--render state (nreverse paths) nil)
          (dfm-test--wait-artwork buffer)
          (should (= 75 (length requests)))
          (with-current-buffer buffer
            (should (= 75 (cl-count-if
                          (lambda (overlay) (overlay-get overlay 'minifiles-avatar-loaded))
                          (overlays-in (point-min) (point-max)))))))))))

(ert-deftest dfm-command-and-routing ()
  (should (commandp 'dforderless-minifiles-relative-picker-mv))
  (should (memq 'dforderless-minifiles-relative-picker-mv minifiles--buffer-commands)))

(ert-deftest dfm-evil-g-r-uses-the-jumper-aware-minifiles-rename ()
  "The fd workspace shares the immediate rename command used by Minifiles."
  (skip-unless (featurep 'evil))
  (should (eq (evil-lookup-key
               (evil-get-auxiliary-keymap dfm-results-mode-map 'normal)
               (kbd "g r"))
              #'minifiles-rename-current)))

(ert-deftest dfm-open-visits-file-or-minifiles-directory-then-quits ()
  "S-TAB opens the selected path like the jumper picker, after the workspace ends."
  (require 'dforderless)
  (require 'orderless-jumper-picker)
  (dfm-test--tree
    (let* ((file (dfm-test--file root "note.txt"))
           (dir (file-name-as-directory (concat root "folder")))
           opened)
      (make-directory dir t)
      (dolist (case `((file ,file find-file)
                      (dir ,(directory-file-name dir) minifiles-buffer-visit)))
        (setq opened nil)
        (pcase-let ((`(,_label ,path ,expected) case))
          (let ((step 0))
            (cl-letf (((symbol-function 'dforderlessmv--relative-root) (lambda () root))
                      ((symbol-function 'orderless-jumper-open)
                       (lambda (target)
                         (push (list (expand-file-name target)
                                     (if (file-directory-p target)
                                         'minifiles-buffer-visit
                                       'find-file))
                               opened)))
                      ((symbol-function 'dfm--read-event)
                       (lambda (picker)
                         (dfm-test--wait picker)
                         (pcase (cl-incf step)
                           (1 (minifiles--select-entry (dfm--state-buffer picker) path)
                              (cons 'open path))
                           (_ 'quit)))))
              (dforderless-minifiles-relative-picker-mv)))
          (should (equal opened
                         (list (list (expand-file-name path) expected)))))))))

(ert-deftest dfm-filter-does-not-imply-deletion ()
  (dfm-test--tree
    (let ((a (dfm-test--file root "a.txt")) (b (dfm-test--file root "deep/b.txt")))
      (dfm--render state (list a b) nil)
      (dfm--render state (list a b) (dfm--query-levels "deep"))
      (should (= 1 (hash-table-count (minifiles--session-baseline session))))
      (should-not (dfm--operations session))
      (with-current-buffer buffer
        (delete-region (point-min) (point-max)))
      (let ((ops (dfm--operations session)))
        (should (= 1 (length ops)))
        (should (eq 'delete (minifiles--operation-kind (car ops))))
        (should (equal b (minifiles--operation-source (car ops))))))))

(ert-deftest dfm-basename-edit-and-prefix-protection ()
  (dfm-test--tree
    (let ((a (dfm-test--file root "deep/a.txt")))
      (dfm--render state (list a) nil)
      (with-current-buffer buffer
        (goto-char (point-min))
        (should-error (delete-char 1) :type 'user-error)
        (goto-char (nth 2 (minifiles--line)))
        (delete-region (point) (line-end-position))
        (insert "new.txt"))
      (let ((ops (dfm--operations session)))
        (should (= 1 (length ops)))
        (should (equal (concat root "deep/new.txt") (minifiles--operation-destination (car ops)))))
      (with-current-buffer buffer (insert "/invalid"))
      (should-error (dfm--operations session) :type 'user-error))))

(ert-deftest dfm-rejects-new-duplicate-and-changed-prefix-rows ()
  (dfm-test--tree
    (let ((a (dfm-test--file root "deep/a.txt")))
      (dolist (kind '(new duplicate prefix))
        (with-current-buffer buffer (set-buffer-modified-p nil))
        (dfm--render state (list a) nil)
        (with-current-buffer buffer
          (let ((inhibit-modification-hooks t))
            (pcase kind
              ('new (goto-char (point-max)) (insert "\nnew.txt"))
              ('duplicate (let ((row (buffer-string))) (goto-char (point-max)) (insert "\n" row)))
              ('prefix (goto-char (nth 2 (minifiles--line))) (insert "else/")))))
        (should-error (dfm--operations session) :type 'user-error)))))

(ert-deftest dfm-dirty-results-freeze-rendering ()
  (dfm-test--tree
    (let ((a (dfm-test--file root "a")) (b (dfm-test--file root "b")))
      (dfm--render state (list a b) nil)
      (with-current-buffer buffer
        (goto-char (point-min)) (end-of-line) (insert "new")
        (let ((text (buffer-string)))
          (dfm--render state (list b) nil)
          (dfm--scan state)
          (should-not (dfm--state-process state))
          (should (equal text (buffer-string))))))))

(ert-deftest dfm-marks-survive-filter-and-select-hidden-sources ()
  (dfm-test--tree
    (let ((a (dfm-test--file root "a")) (b (dfm-test--file root "b")))
      (dfm--render state (list a b) nil)
      (with-current-buffer buffer (goto-char (point-min)) (dfm-mark))
      (dfm--render state (list a b) (dfm--query-levels "b"))
      (with-current-buffer buffer (goto-char (point-min)) (dfm-mark))
      (should (= 2 (length (dfm--sources state))))
      (should-not (with-current-buffer buffer (buffer-modified-p))))))

(ert-deftest dfm-visual-range-marking-does-not-mark-following-line ()
  (skip-unless (featurep 'evil))
  (dfm-test--tree
    (let ((paths (mapcar (lambda (name) (dfm-test--file root name)) '("a" "b" "c"))))
      (dfm--render state paths nil)
      (with-current-buffer buffer
        (goto-char (point-min))
        (evil-visual-line)
        (evil-next-line)
        (dfm-mark)
        (should (= 2 (hash-table-count (dfm--state-marks state))))))))

(ert-deftest dfm-move-collapse-descendants-and-skip-noops ()
  (dfm-test--tree
    (let* ((a (dfm-test--file root "dir/a")) (b (dfm-test--file root "dest/b"))
           (dir (concat root "dir")) (dest (concat root "dest")))
      (dfm--render state (list dir a b) nil)
      (dolist (path (list dir a b)) (puthash path t (dfm--state-marks state)))
      (setf (dfm--state-sources state) (dfm--sources state))
      (should (= 2 (length (dfm--state-sources state))))
      (should-not (dfm--destination-p state dir))
      (let ((ops (dfm--move-operations state dest)))
        (should (= 1 (length ops)))
        (should (equal dir (minifiles--operation-source (car ops))))))))

(ert-deftest dfm-batch-move-rejects-collisions-and-stale-sources ()
  (dfm-test--tree
    (let ((a (dfm-test--file root "a/x")) (b (dfm-test--file root "b/x"))
          (dest (concat root "dest")))
      (make-directory dest)
      (dfm--render state (list a b) nil)
      (setf (dfm--state-sources state) (hash-table-values (dfm--state-entries state)))
      (should-error (dfm--move-operations state dest) :type 'user-error)
      (setf (dfm--state-sources state) (list (gethash a (dfm--state-entries state))))
      (write-region "changed-size" nil a nil 'silent)
      (should-error (dfm--move-operations state dest) :type 'user-error))))

(ert-deftest dfm-real-fd-orderless-and-hidden-defaults ()
  (skip-unless (executable-find "fd"))
  (dfm-test--tree
    (dfm-test--file root "dir/alpha beta.txt")
    (dfm-test--file root "other.txt")
    (dfm-test--file root ".hidden")
    (setf (dfm--state-query state) "beta alpha")
    (dfm--scan state) (dfm-test--wait state)
    (should (dfm--state-ready state))
    (with-current-buffer buffer
      (should (string-match-p " alpha beta.txt" (buffer-string)))
      (should-not (string-match-p "other.txt" (buffer-string))))
    (should-not (member (concat root ".hidden") (dfm--state-candidates state)))
    (setf (dfm--state-stage state) 'destination (dfm--state-query state) "")
    (dfm--scan state) (dfm-test--wait state)
    (with-current-buffer buffer
      (should (string-match-p " \\./" (buffer-string)))
      (should-not (string-match-p "txt" (buffer-string))))))

(ert-deftest dfm-invalid-query-retains-results ()
  (dfm-test--tree
    (dfm--render state (list (dfm-test--file root "a")) nil)
    (let ((old (with-current-buffer buffer (buffer-string))))
      (cl-letf (((symbol-function 'orderless-compile)
                 (lambda (_) (signal 'invalid-regexp '("test")))))
        (setf (dfm--state-loaded state) t
              (dfm--state-query state) "broken")
        (dfm--filter-current state)
        (condition-case nil (dfm--await-results state) (error nil)))
      (should (dfm--state-error state))
      (should-not (dfm--state-process state))
      (should (equal old (with-current-buffer buffer (buffer-string)))))))

(ert-deftest dfm-filter-uses-path-aware-orderless-like-jumper ()
  "Slash-delimited queries match path components in order, like the jumper."
  (dfm-test--tree
    (let ((kitchen (dfm-test--file root "src/floor one/kitchen-notes.org"))
          (other (dfm-test--file root "kitchen/src/notes.org")))
      (setf (dfm--state-loaded state) t
            (dfm--state-candidates state) (list kitchen other)
            (dfm--state-query state) "src/kitchen")
      (dfm--filter-current state)
      (dfm--await-results state)
      (with-current-buffer buffer
        (should (string-match-p " kitchen-notes\\.org" (buffer-string)))
        (should-not (string-match-p " notes\\.org" (buffer-string))))
      ;; Flat Orderless would still match kitchen/src; path Orderless must not.
      (should (dfm--matches-p "src/floor one/kitchen-notes.org"
                              (dfm--compile-query "src/kitchen")))
      (should-not (dfm--matches-p "kitchen/src/notes.org"
                                  (dfm--compile-query "src/kitchen"))))))

(ert-deftest dfm-filter-input-uses-classic-orderless-without-slash ()
  "Source/dest filter fields use classic Orderless when the query has no `/'."
  (dfm-test--tree
    (let ((kitchen (dfm-test--file root "src/floor one/kitchen-notes.org"))
          (other (dfm-test--file root "other/notes.org")))
      (setf (dfm--state-loaded state) t
            (dfm--state-candidates state) (list kitchen other)
            (dfm--state-query state) "src kit")
      (dfm--filter-current state)
      (dfm--await-results state)
      (with-current-buffer buffer
        (should (string-match-p " kitchen-notes\\.org" (buffer-string)))
        (should-not (string-match-p " notes\\.org" (buffer-string))))
      (should (eq 'flat (car (dfm--compile-query "src kit"))))
      (should (eq 'path (car (dfm--compile-query "src/kit"))))
      (should (dfm--matches-p "src/floor one/kitchen-notes.org"
                              (dfm--compile-query "src kit")))
      (should-not (dfm--matches-p "other/notes.org"
                                  (dfm--compile-query "src kit"))))))(ert-deftest dfm-highlight-uses-orderless-match-faces ()
  "Match spans use the same multi-color Orderless faces as the jumper picker."
  (dfm-test--tree
    (let ((path (dfm-test--file root "src/floor one/kitchen-notes.org"))
          (orderless-match-faces
           [orderless-match-face-0 orderless-match-face-1]))
      (dfm--render state (list path) (dfm--query-levels "src/note kitchen"))
      (with-current-buffer buffer
        (goto-char (point-min))
        (pcase-let* ((`(,_id ,name ,start) (minifiles--line))
                     (overlays
                      (cl-remove-if-not
                       (lambda (ov)
                         (and (overlay-get ov 'dfm-decoration)
                              (memq (overlay-get ov 'face)
                                    '(orderless-match-face-0
                                      orderless-match-face-1))))
                       (overlays-in start (+ start (length name))))))
          (should name)
          (should (>= (length overlays) 2))
          (should (cl-some (lambda (ov)
                             (eq (overlay-get ov 'face) 'orderless-match-face-0))
                           overlays))
          (should (cl-some (lambda (ov)
                             (eq (overlay-get ov 'face) 'orderless-match-face-1))
                           overlays)))))))

(ert-deftest dfm-single-window-adapter-and-cleanup ()
  (dfm-test--tree
    (let ((windows (window-list)) (frames (frame-list)))
      (dfm--show session)
      (minifiles--show session)
      (should (equal windows (window-list)))
      (should (equal frames (frame-list)))
      (should (eq buffer (window-buffer (selected-window))))
      (should-not (memq session minifiles--sessions)))))

(ert-deftest dfm-temporary-session-participates-in-avatar-redraws ()
  "The global file-flow picker is not a persistent explorer session."
  (dfm-test--tree
    (should-not (memq session minifiles--sessions))
    (should (memq session (minifiles--live-sessions)))
    (let (decorated shown)
      (cl-letf (((symbol-function 'minifiles--decorate)
                 (lambda (&rest _) (setq decorated (current-buffer))))
                ((symbol-function 'minifiles--show)
                 (lambda (candidate) (setq shown candidate))))
        (minifiles--refresh-icons))
      (should (eq decorated buffer))
      (should (eq shown session)))))

;; Column tests assert native `minifiles--internal-show' behavior: the
;; picker's results buffer is branch position 0, drawn in its own window.

(defun dfm-test--column-buffers (session)
  (mapcar #'car (minifiles--session-column-windows session)))

(defun dfm-test--directory-of (buffer)
  (directory-file-name (buffer-local-value 'default-directory buffer)))

(defun dfm-test--enter (state path)
  "Put the results cursor on PATH and press `l' there."
  (with-current-buffer (dfm--state-buffer state)
    (minifiles--select-entry (current-buffer) path)
    (set-window-point (dfm--state-window state) (point))
    (minifiles-go-in)))

(ert-deftest dfm-results-pane-is-native-column-zero ()
  "Without entries or preview the native renderer shows only this pane."
  (dfm-test--tree
    (dfm--show session)
    (should (equal (list buffer) (dfm-test--column-buffers session)))
    (should (eq (dfm--state-window state)
                (cdr (car (minifiles--session-column-windows session)))))
    (should-not (minifiles--session-owner session))))

(ert-deftest dfm-preview-follows-cursor-through-native-post-command ()
  "With the session preview on, native post-command tracks the pane cursor."
  (dfm-test--tree
    (let ((first (dfm-test--file root "a-first"))
          (second (dfm-test--file root "z-second")))
      (setf (minifiles--session-preview session) t)
      (dfm--render state (list first second) nil)
      (dfm--show session)
      (should (= 2 (length (dfm-test--column-buffers session))))
      (with-current-buffer (cadr (dfm-test--column-buffers session))
        (should (equal header-line-format "a-first")))
      (with-current-buffer buffer
        (minifiles--select-entry buffer second)
        (minifiles--post-command))
      (with-current-buffer (cadr (dfm-test--column-buffers session))
        (should (equal header-line-format "z-second"))))))

(ert-deftest dfm-preview-absent-when-disabled-or-too-narrow ()
  (dfm-test--tree
    (dfm--render state (list (dfm-test--file root "a")) nil)
    (dfm--show session)
    (should (= 1 (length (dfm-test--column-buffers session))))
    (setf (minifiles--session-preview session) t)
    (cl-letf (((symbol-function 'window-total-width) (lambda (&rest _) 60)))
      (dfm--show session))
    (should (= 1 (length (dfm-test--column-buffers session))))))

(ert-deftest dfm-go-in-grows-a-real-column-and-focuses-it ()
  (dfm-test--tree
    (let ((subdir (concat root "a-subdir")))
      (make-directory subdir)
      (dfm--render state (list subdir) nil)
      (dfm--show session)
      (dfm-test--enter state subdir)
      (should (= 1 (minifiles--session-focus session)))
      (should (equal (list buffer (minifiles--buffer session subdir))
                     (dfm-test--column-buffers session)))
      (should (eq (selected-window)
                  (cdr (nth 1 (minifiles--session-column-windows session)))))
      (with-current-buffer (minifiles--buffer session subdir)
        (should (= 0 minifiles--distance))
        (should (equal minifiles--title "a-subdir"))))))

(ert-deftest dfm-go-in-from-an-entered-column-grows-another ()
  (dfm-test--tree
    (let* ((level1 (concat root "level1"))
           (level2 (concat level1 "/level2")))
      (make-directory level2 t)
      (dfm--render state (list level1) nil)
      (dfm--show session)
      (dfm-test--enter state level1)
      (with-current-buffer (window-buffer (selected-window))
        (minifiles--select-entry (current-buffer) level2)
        (minifiles-go-in))
      (should (= 2 (minifiles--session-focus session)))
      (should (equal (directory-file-name level2)
                     (dfm-test--directory-of (car (last (dfm-test--column-buffers session)))))))))

(ert-deftest dfm-go-out-returns-focus-and-keeps-branch-like-native ()
  "`h' in an entered column focuses the pane again; native keeps the
entered column displayed until the cursor leaves its row."
  (dfm-test--tree
    (let ((subdir (concat root "a-subdir")))
      (make-directory subdir)
      (dfm--render state (list subdir) nil)
      (dfm--show session)
      (dfm-test--enter state subdir)
      (with-current-buffer (window-buffer (selected-window))
        (minifiles-go-out))
      (should (= 0 (minifiles--session-focus session)))
      (should (eq (selected-window) (dfm--state-window state)))
      (should (= 2 (length (dfm-test--column-buffers session)))))))

(ert-deftest dfm-go-out-plus-trims-the-branch ()
  (dfm-test--tree
    (let ((subdir (concat root "a-subdir")))
      (make-directory subdir)
      (dfm--render state (list subdir) nil)
      (dfm--show session)
      (dfm-test--enter state subdir)
      (with-current-buffer (window-buffer (selected-window))
        (minifiles-go-out-plus))
      (should (equal (list (dfm--state-root state)) (minifiles--session-branch session)))
      (should (equal (list buffer) (dfm-test--column-buffers session))))))

(ert-deftest dfm-go-out-from-results-pane-does-not-walk-past-root ()
  (dfm-test--tree
    (dfm--render state nil nil)
    (dfm--show session)
    (with-current-buffer buffer (dfm-go-out))
    (should (equal (list (dfm--state-root state)) (minifiles--session-branch session)))
    (should (= 0 (minifiles--session-focus session)))))

(ert-deftest dfm-go-in-on-file-focuses-editable-file-window ()
  (dfm-test--tree
    (let* ((file (dfm-test--file root "focus-file"))
           visited)
      (unwind-protect
          (progn
            (dfm--render state (list file) nil)
            (dfm--show session)
            (with-current-buffer buffer (dfm-go-in))
            (setq visited (window-buffer (selected-window)))
            (should (equal (buffer-file-name visited) file))
            (should-not (buffer-local-value 'buffer-read-only visited))
            (should-not (memq (selected-window)
                              (mapcar #'cdr (minifiles--session-column-windows session))))
            (should (eq (window-buffer (dfm--state-window state)) buffer))
            (with-current-buffer visited
              (evil-normal-state)
              (should (eq (key-binding "h") #'evil-backward-char))
              (should (eq (key-binding "l") #'evil-forward-char))
              (should (eq (key-binding (kbd "C-c h")) #'dfm-file-view-back))
              (should (eq (key-binding (kbd "C-c >")) #'dfm-file-view-trim))
              (should (eq (key-binding ">") #'evil-shift-right))
              (should (eq (key-binding "<") #'evil-shift-left)))
            (dfm-file-view-back)
            (should (eq (window-buffer (selected-window)) buffer))
            ;; Opening the same file again reuses its pane; trimming removes
            ;; that pane while keeping the editable file buffer alive.
            (with-current-buffer buffer (dfm-go-in))
            (let ((file-window (selected-window)))
              (dfm-file-view-trim)
              (should-not (window-live-p file-window))
              (should (buffer-live-p visited))
              (should (eq (window-buffer (selected-window)) buffer))))
        (when (buffer-live-p visited) (kill-buffer visited))))))

(ert-deftest dfm-go-in-on-file-does-not-grow-a-column ()
  (dfm-test--tree
    (let ((file (dfm-test--file root "a-file")))
      (dfm--render state (list file) nil)
      (dfm--show session)
      (cl-letf (((symbol-function 'find-file) #'ignore))
        (dfm-test--enter state file))
      (should (= 0 (minifiles--session-focus session)))
      (should (equal (list buffer) (dfm-test--column-buffers session))))))

(ert-deftest dfm-rerender-drops-entered-column-whose-row-is-gone ()
  "A filter that removes the entered row drops its column, like moving off it."
  (dfm-test--tree
    (let ((subdir (concat root "a-subdir"))
          (other (dfm-test--file root "z-other")))
      (make-directory subdir)
      (dfm--render state (list subdir other) nil)
      (dfm--show session)
      (dfm-test--enter state subdir)
      (select-window (dfm--state-window state))
      (setf (minifiles--session-focus session) 0)
      (dfm--render state (list other) nil)
      (should (equal (list (dfm--state-root state)) (minifiles--session-branch session)))
      (should (equal (list buffer) (dfm-test--column-buffers session))))))

(ert-deftest dfm-column-keys-are-normal-state-only ()
  "h/l navigate in Evil normal state only, as in `minifiles--evil-setup'."
  (skip-unless (featurep 'evil))
  (dfm-test--tree
    (with-current-buffer buffer
      (evil-normal-state)
      (should (eq (key-binding "h") 'dfm-go-out))
      (should (eq (key-binding "l") 'dfm-go-in))
      (should (eq (key-binding "gp") 'minifiles-toggle-preview))
      (evil-insert-state)
      (should (eq (key-binding "h") 'self-insert-command))
      (should (eq (key-binding "l") 'self-insert-command))
      (should (eq (key-binding "H") 'self-insert-command))
      (evil-normal-state))))

(ert-deftest dfm-confirmed-move-and-declined-move ()
  (dfm-test--tree
    (let ((a (dfm-test--file root "a")) (dest (concat root "dest")))
      (make-directory dest)
      (dfm--render state (list a) nil)
      (setf (dfm--state-sources state) (dfm--sources state))
      (let ((ops (dfm--move-operations state dest)))
        (cl-letf (((symbol-function 'minifiles--confirm) (lambda (&rest _) nil)))
          (dfm--apply state ops))
        (dfm-test--wait state)
        (should (file-exists-p a))
        (cl-letf (((symbol-function 'minifiles--confirm) (lambda (&rest _) t)))
          (dfm--apply state ops))
        (dfm-test--wait state)
        (should-not (file-exists-p a))
        (should (file-exists-p (concat dest "/a")))))))

(ert-deftest dfm-partial-failure-journal-and-recovery ()
  (dfm-test--tree
    (let ((a (dfm-test--file root "a")) (b (dfm-test--file root "b"))
          (dest (concat root "dest")))
      (make-directory dest)
      (dfm--render state (list a b) nil)
      (setf (dfm--state-sources state) (hash-table-values (dfm--state-entries state)))
      (let ((execute (symbol-function 'minifiles--execute-one)) (count 0))
        (cl-letf (((symbol-function 'minifiles--confirm) (lambda (&rest _) t))
                  ((symbol-function 'minifiles--execute-one)
                   (lambda (op) (if (= (cl-incf count) 2) (error "test failure")
                                 (funcall execute op)))))
          (should-error (dfm--apply state (dfm--move-operations state dest)))))
      (should (minifiles--session-failure session))
      (with-current-buffer (get-buffer "*minifiles recovery*")
        (should (string-match-p "test failure" (buffer-string)))
        (should (string-match-p "Completed operations.*\n.*Move" (buffer-string))))
      (with-current-buffer buffer
        (cl-letf (((symbol-function 'yes-or-no-p) (lambda (&rest _) t)))
          (minifiles--directory-recover)))
      (should-not (minifiles--session-failure session)))))

(provide 'dforderless-minifiles-relative-picker-mv-test)

(ert-deftest dfm-stale-callback-cannot-replace-newer-results ()
  (dfm-test--tree
    (let* ((a (dfm-test--file root "a"))
           (output (generate-new-buffer " *dfm stale*"))
           (stderr (generate-new-buffer " *dfm stderr*"))
           (process (make-pipe-process :name "dfm-stale" :buffer output :noquery t)))
      (process-put process 'stderr stderr)
      (dfm--render state (list a) nil)
      (let ((text (with-current-buffer buffer (buffer-string))))
        (dfm--scan-done state -1 nil t process)
        (should (equal text (with-current-buffer buffer (buffer-string)))))
      (should-not (buffer-live-p output))
      (should-not (buffer-live-p stderr))
      (when (process-live-p process) (delete-process process)))))

(ert-deftest dfm-source-return-restores-query-point-and-marks ()
  (dfm-test--tree
    (let ((a (dfm-test--file root "a.txt")) (b (dfm-test--file root "b.txt")))
      (dfm--render state (list a b) nil)
      (puthash b t (dfm--state-marks state))
      (setf (dfm--state-stage state) 'destination
            (dfm--state-source-query state) "txt"
            (dfm--state-source-point state) b)
      (dfm--return-source state) (dfm-test--wait state)
      (should (equal "txt" (dfm--state-query state)))
      (should (gethash b (dfm--state-marks state)))
      (with-current-buffer buffer (should (equal b (minifiles--current-path)))))))

(ert-deftest dfm-refresh-retains-hidden-mark-identities ()
  (dfm-test--tree
    (let ((a (dfm-test--file root "a")) (b (dfm-test--file root "b")))
      (dfm--render state (list a b) nil)
      (puthash a t (dfm--state-marks state))
      (setf (dfm--state-query state) "b")
      (dfm--refresh session) (dfm-test--wait state)
      (should (equal a (minifiles--entry-path (car (dfm--sources state))))))))

(ert-deftest dfm-evil-edit-save-and-navigation-bindings ()
  (skip-unless (featurep 'evil))
  (dfm-test--tree
    (dfm--render state (list (dfm-test--file root "dir/a")) nil)
    (with-current-buffer buffer
      (evil-normal-state)
      ;; h/l are rebound to real Miller-column navigation (see
      ;; `dfm-go-out'/`minifiles-go-in' and the `evil-define-key*' block
      ;; in `dforderless-minifiles-relative-picker-mv.el'), the same
      ;; trade-off native `minifiles-mode-map' itself already makes.
      (should (eq (key-binding "h") 'dfm-go-out))
      (should (eq (key-binding "l") 'dfm-go-in))
      (should (eq (key-binding "H") 'dfm-go-out-plus))
      (should (eq (key-binding "L") 'dfm-go-in-plus))
      (should (eq (key-binding "m") 'evil-set-marker))
      (should (eq (key-binding "u") 'evil-undo))
      ;; Evil leaves U unbound by default; do not steal it for unmark-all.
      (should-not (eq (key-binding "U") 'dfm-unmark-all))
      (should (eq (key-binding (kbd "<right>")) 'dfm-mark))
      (should (eq (key-binding (kbd "<left>")) 'dfm-unmark))
      (should (eq (key-binding (kbd "TAB")) 'dfm-toggle-focus))
      (should (eq (key-binding (kbd "<backtab>")) 'dfm-backtab))
      (should (eq (key-binding (kbd "RET")) 'dfm-accept))
      (should (eq (key-binding (kbd "C-c C-c")) 'minifiles-synchronize))
      (goto-char (point-min))
      (dfm-insert-basename 1)
      (should (looking-at "a"))
      (evil-normal-state)
      (setf (dfm--state-reading state) t)
      (should (eq (catch 'dfm-event (save-buffer)) 'save))
      (should (eq (catch 'dfm-event (evil-write nil nil nil nil nil)) 'save)))))

(ert-deftest dfm-arrow-mark-unmark-keeps-point ()
  "→ marks and ← unmarks the current row without moving to the next line."
  (dfm-test--tree
    (let ((a (dfm-test--file root "a")) (b (dfm-test--file root "b")))
      (dfm--render state (list a b) nil)
      (with-current-buffer buffer
        (goto-char (point-min))
        (minifiles--constrain-point)
        (let ((point-before (point)))
          (dfm-mark)
          (should (eq (point) point-before))
          (should (equal a (minifiles--current-path)))
          (should (gethash a (dfm--state-marks state)))
          (should-not (gethash b (dfm--state-marks state)))
          (dfm-unmark)
          (should (eq (point) point-before))
          (should (equal a (minifiles--current-path)))
          (should-not (gethash a (dfm--state-marks state))))))))

(ert-deftest dfm-graphical-minibuffer-focus-and-save-suspension ()
  (skip-unless (display-graphic-p))
  (dfm-test--tree
    (dfm--render state (list (dfm-test--file root "a")) nil)
    (dfm--show session)
    (let ((dfm--current state) observed failure)
      (run-with-timer
       0.05 nil
       (lambda ()
         (condition-case err
             (progn
               (should (= 1 (minibuffer-depth)))
               (with-current-buffer (dfm--state-minibuffer state)
                 (should (eq (key-binding (kbd "RET")) 'dfm-accept))
                 (should (eq (key-binding (kbd "TAB")) 'dfm-toggle-focus))
                 (should (eq (key-binding (kbd "<backtab>")) 'dfm-backtab))
                 (insert "a")
                 (dfm-toggle-focus))
               (should (eq (window-buffer (selected-window)) buffer))
               (should (= 1 (length (window-list nil 'no-minibuf))))
               (with-current-buffer buffer
                 (dfm-mark)
                 (dfm-toggle-focus))
               (should (minibufferp (window-buffer (selected-window))))
               (setq observed t)
               (dfm-save))
           (error (setq failure err) (throw 'dfm-event 'failed)))))
      (let ((event (dfm--read-event state)))
        (should-not failure)
        (should (eq event 'save)))
      (should observed)
      (should (= 0 (minibuffer-depth)))
      (should (equal "a" (dfm--state-query state)))
      (should (= 1 (hash-table-count (dfm--state-marks state)))))))

(ert-deftest dfm-command-two-stage-batch-move-restores-window ()
  (require 'dforderless)
  (dfm-test--tree
    (let* ((a (dfm-test--file root "source/a")) (b (dfm-test--file root "source/b"))
           (dest (concat root "dest")) (step 0)
           (original (window-buffer (selected-window)))
           (windows (window-list)) (frames (frame-list)))
      (make-directory dest)
      (cl-letf (((symbol-function 'dforderlessmv--relative-root) (lambda () root))
                ((symbol-function 'minifiles--confirm)
                 (lambda (_ ops)
                   (should (= 0 (minibuffer-depth)))
                   (should (= 2 (length ops))) t))
                ((symbol-function 'dfm--read-event)
                 (lambda (picker)
                   (dfm-test--wait picker)
                   (should (equal windows (window-list)))
                   (should (equal frames (frame-list)))
                   (pcase (cl-incf step)
                     (1 (dolist (path (list a b)) (puthash path t (dfm--state-marks picker)))
                        'accept)
                     (2 (should (eq 'destination (dfm--state-stage picker)))
                        (minifiles--select-entry (dfm--state-buffer picker) dest)
                        'accept)
                     (_ (should (eq 'source (dfm--state-stage picker))) 'quit)))))
        (dforderless-minifiles-relative-picker-mv))
      (should (eq original (window-buffer (selected-window))))
      (should (file-exists-p (concat dest "/a")))
      (should (file-exists-p (concat dest "/b")))
      (should-not (file-exists-p a))
      (should-not (file-exists-p b)))))

(ert-deftest dfm-return-after-destination-render-retains-source-position ()
  (dfm-test--tree
    (let ((a (dfm-test--file root "a")) (b (dfm-test--file root "b")))
      (dfm--render state (list a b) nil)
      (setf (dfm--state-source-point state) b (dfm--state-stage state) 'destination)
      (dfm--render state (list (directory-file-name root)) nil)
      (should (equal b (dfm--state-source-point state)))
      (dfm--return-source state) (dfm-test--wait state)
      (with-current-buffer buffer (should (equal b (minifiles--current-path)))))))

(ert-deftest dfm-undo-row-deletion-restores-identity ()
  (dfm-test--tree
    (dfm--render state (list (dfm-test--file root "a")) nil)
    (with-current-buffer buffer
      (undo-boundary)
      (delete-region (point-min) (point-max))
      (undo-boundary)
      (undo)
      (should-not (dfm--operations session)))))

(ert-deftest dfm-inline-rename-and-trash-use-batch-executor ()
  (dfm-test--tree
    (let ((a (dfm-test--file root "sub/a")) (b (dfm-test--file root "sub/b"))
          (trash (concat root "test-trash")))
      (make-directory trash)
      (dfm--render state (list a b) nil)
      (with-current-buffer buffer
        (goto-char (point-min)) (end-of-line) (insert "-renamed")
        (forward-line 1)
        (delete-region (line-beginning-position) (point-max)))
      (cl-letf (((symbol-function 'minifiles--confirm) (lambda (&rest _) t))
                ((symbol-function 'move-file-to-trash)
                 (lambda (path) (rename-file path (concat trash "/" (file-name-nondirectory path))))))
        (dfm--apply state (dfm--operations session)))
      (dfm-test--wait state)
      (should (file-exists-p (concat a "-renamed")))
      (should (file-exists-p (concat trash "/b")))
      (should-not (file-exists-p a))
      (should-not (file-exists-p b)))))

(ert-deftest dfm-delete-marked-rows-stages-all-marks-including-hidden-ones ()
  (dfm-test--tree
    (let ((visible (dfm-test--file root "visible"))
          (hidden (dfm-test--file root "hidden")))
      (dfm--render state (list visible hidden) nil)
      (puthash visible t (dfm--state-marks state))
      (puthash hidden t (dfm--state-marks state))
      ;; Keep only VISIBLE in the rendered view; HIDDEN remains marked.
      (dfm--render state (list visible hidden) (dfm--query-levels "visible"))
      (with-current-buffer buffer (dfm-delete-line-or-marked))
      (should (= 0 (hash-table-count (dfm--state-marks state))))
      (should (= 2 (hash-table-count (dfm--state-deleted state))))
      (let ((ops (dfm--operations session)))
        (should (= 2 (length ops)))
        (should (cl-every (lambda (op) (eq (minifiles--operation-kind op) 'delete)) ops))))))

(ert-deftest dfm-evil-dd-deletes-all-marked-sources ()
  "The normal-state `dd' remap keeps all marked sources in one deletion batch."
  (skip-unless (featurep 'evil))
  (dfm-test--tree
    (let ((a (dfm-test--file root "a")) (b (dfm-test--file root "b")))
      (dfm--show session)
      (dfm--render state (list a b) nil)
      (puthash a t (dfm--state-marks state))
      (puthash b t (dfm--state-marks state))
      (with-current-buffer buffer
        (evil-normal-state)
        (should (equal a (minifiles--current-path)))
        (should (gethash (minifiles--current-path) (dfm--state-marks state)))
        (execute-kbd-macro (kbd "d d")))
      (should (= 2 (hash-table-count (dfm--state-deleted state)))))))

(ert-deftest dfm-evil-dd-marked-sources-populates-register ()
  "Picker batch deletion exports complete rows to Evil's unnamed register."
  (skip-unless (featurep 'evil))
  (dfm-test--tree
    (let ((a (dfm-test--file root "a")) (b (dfm-test--file root "sub/b")))
      (dfm--show session)
      (dfm--render state (list a b) nil)
      (puthash a t (dfm--state-marks state))
      (puthash b t (dfm--state-marks state))
      (with-current-buffer buffer
        (evil-normal-state)
        (execute-kbd-macro (kbd "d d")))
      (let ((text (evil-get-register ?\")))
        (should (string-match-p "a" text))
        (should (string-match-p "b" text))))))

(ert-deftest dfm-marked-dd-register-pastes-below-ordinary-minifiles-row ()
  "Cut in the picker, then paste below shed in ordinary mini.files."
  (skip-unless (featurep 'evil))
  (dolist (direct '(nil t))
    (dfm-test--tree
      (let* ((a (dfm-test--file root "markednew"))
             (b (dfm-test--file root "markednew2"))
             (c (dfm-test--file root "keep"))
             (target (concat root "target"))
             other)
        (make-directory (concat target "/shed") t)
        (unwind-protect
            (progn
              (dfm--show session)
              (dfm--render state (list a b c) nil)
              (puthash a t (dfm--state-marks state))
              (puthash b t (dfm--state-marks state))
              (with-current-buffer buffer
                (evil-normal-state)
                (if direct (dfm-delete-line-or-marked)
                  (execute-kbd-macro (kbd "d d")))
                (should (= 1 (length (split-string (buffer-string) "\n" t))))
                (goto-char (point-min))
                (should (equal "keep" (cadr (minifiles--line))))
                (let ((rows (split-string (evil-get-register ?\") "\n" t)))
                  (should (= 2 (length rows)))
                  (should (string-match-p " markednew$" (car rows)))
                  (should (string-match-p " markednew2$" (cadr rows)))))
              (setq other (minifiles--new-session target))
              (switch-to-buffer (minifiles--buffer other target))
              (evil-normal-state)
              (goto-char (point-min))
              (minifiles--constrain-point)
              (execute-kbd-macro (kbd "p"))
              (goto-char (point-min))
              (dolist (name '("shed" "markednew" "markednew2"))
                (should (equal name (cadr (minifiles--line))))
                (forward-line 1))
              (should (eobp)))
          (when other (minifiles--dispose other)))))))

(ert-deftest dfm-marked-directory-paste-goes-below-current-row ()
  "Pasting two cut directories on shed keeps three distinct candidate rows."
  (skip-unless (featurep 'evil))
  (dolist (position '(start middle end))
    (dolist (final-newline '(t nil))
      (dfm-test--tree
        (let ((paths (mapcar (lambda (name)
                              (let ((path (concat root name)))
                                (make-directory path) path))
                            '("markednew" "markednew2" "shed"))))
          (dfm--show session)
          (dfm--render state paths nil)
          (puthash (nth 0 paths) t (dfm--state-marks state))
          (puthash (nth 1 paths) t (dfm--state-marks state))
          (with-current-buffer buffer
            (evil-normal-state)
            (execute-kbd-macro (kbd "d d"))
            (when final-newline
              (let ((inhibit-modification-hooks t))
                (goto-char (point-max)) (insert "\n")))
            (goto-char (point-min))
            (dfm-beginning-of-basename)
            (pcase position
              ('middle (forward-char 2))
              ('end (goto-char (line-end-position))))
            ;; Logical candidate rows must be independent of Evil's display
            ;; line motions (including user advice/remapping).
            (cl-letf (((symbol-function 'evil-move-end-of-line) #'ignore))
              (execute-kbd-macro (kbd "p")))
            (goto-char (point-min))
            (dolist (name '("shed" "markednew" "markednew2"))
              (should (equal name (cadr (minifiles--line))))
              (should (car (minifiles--line)))
              (forward-line 1))
            (should (eobp))
            (should-not (dfm--operations session))))))))

(ert-deftest dfm-paste-restores-linewise-rows-without-register-properties ()
  "Clipboard round trips must not turn candidate rows into inline text."
  (skip-unless (featurep 'evil))
  (dolist (paste '("p" "P" "\" a p" "\" a P"))
    (dfm-test--tree
      (let ((a (dfm-test--file root "alpha")) (b (dfm-test--file root "beta"))
            (c (dfm-test--file root "gamma")))
        (dfm--show session)
        (dfm--render state (list a b c) nil)
        (puthash a t (dfm--state-marks state))
        (puthash b t (dfm--state-marks state))
        (with-current-buffer buffer
          (evil-normal-state)
          (execute-kbd-macro (kbd "d d"))
          (dfm-beginning-of-basename)
          (forward-char 1)
          (let ((text (substring-no-properties (evil-get-register ?\"))))
            (kill-new text)
            (evil-set-register ?a text))
          (execute-kbd-macro (kbd paste))
          (should (= 3 (length (split-string (buffer-string) "\n" t))))
          (should-not (dfm--operations session))
          (goto-char (point-min))
          (let (names)
            (while (< (point) (point-max))
              (should (car (minifiles--line)))
              (push (cadr (minifiles--line)) names)
              (forward-line 1))
            (should (equal (nreverse names)
                           (if (string-suffix-p "P" paste)
                               '("alpha" "beta" "gamma")
                             '("gamma" "alpha" "beta"))))))))))

(ert-deftest dfm-marked-cut-paste-restores-hidden-and-edited-rows ()
  (skip-unless (featurep 'evil))
  (dolist (keys '("d d p" "d w P" "\" a d d \" a p"))
    (dfm-test--tree
      (let ((a (dfm-test--file root "a")) (b (dfm-test--file root "sub/b")))
        (dfm--show session)
        (dfm--render state (list a b) nil)
        (puthash a t (dfm--state-marks state))
        (puthash b t (dfm--state-marks state))
        (dfm--render state (list a) nil)
        (with-current-buffer buffer
          (evil-normal-state)
          (goto-char (line-end-position))
          (insert "-renamed")
          (dfm-beginning-of-basename)
          (execute-kbd-macro (kbd keys))
          (let ((ops (dfm--operations session)))
            (should (= 1 (length ops)))
            (should (eq 'move (minifiles--operation-kind (car ops))))
            (should (equal a (minifiles--operation-source (car ops))))
            (should (equal (concat a "-renamed")
                           (minifiles--operation-destination (car ops)))))
          (should (string-match-p "b" (buffer-string)))
          (should-error (evil-paste-after 1) :type 'user-error))))))

(ert-deftest dfm-restored-rows-can-be-cut-again-and-paste-undone ()
  (skip-unless (featurep 'evil))
  (dfm-test--tree
    (let ((a (dfm-test--file root "a")) (b (dfm-test--file root "sub/b")))
      (dfm--show session)
      (dfm--render state (list a b) nil)
      (puthash a t (dfm--state-marks state))
      (puthash b t (dfm--state-marks state))
      (dfm--render state (list a) nil)
      (with-current-buffer buffer
        (evil-normal-state)
        (execute-kbd-macro (kbd "d d p"))
        (should-not (dfm--operations session))
        (execute-kbd-macro (kbd "d d p"))
        (should-not (dfm--operations session))
        (undo-boundary)
        (let ((inhibit-message t)) (undo-only 1))
        (let ((ops (dfm--operations session)))
          (should (= 1 (length ops)))
          (should (eq 'delete (minifiles--operation-kind (car ops)))))))))

(ert-deftest dfm-marked-yank-is-linewise-and-does-not-delete ()
  (skip-unless (featurep 'evil))
  (dfm-test--tree
    (let ((a (dfm-test--file root "a")) (b (dfm-test--file root "b")))
      (dfm--show session)
      (dfm--render state (list a b) nil)
      (puthash a t (dfm--state-marks state))
      (puthash b t (dfm--state-marks state))
      (with-current-buffer buffer
        (evil-normal-state)
        (execute-kbd-macro (kbd "y w"))
        (should (eq #'dfm--yank-line-handler
                    (car (get-text-property 0 'yank-handler (evil-get-register ?\")))))
        (should-not (dfm--operations session))
        (should-error (evil-paste-after 1) :type 'user-error)))))

(ert-deftest dfm-graphical-typing-updates-results-without-accepting ()
  (skip-unless (display-graphic-p))
  (dfm-test--tree
    (dfm-test--file root "alpha.txt")
    (dfm-test--file root "beta.txt")
    (dfm--show session)
    (dfm--scan state)
    (dfm-test--wait state)
    (let ((dfm--current state) failure poll timeout
          (dforderless-minifiles-relative-picker-mv-debounce 0.03))
      (unwind-protect
          (progn
            (run-with-timer
             0.05 nil
             (lambda ()
               (with-current-buffer (dfm--state-minibuffer state) (insert "alpha"))))
            (setq poll
                  (run-with-timer
                   0.1 0.05
                   (lambda ()
                     (when (and (dfm--state-ready state)
                                (equal (dfm--state-query state) "alpha"))
                       (condition-case err
                           (with-current-buffer buffer
                             (should (string-match-p "alpha.txt" (buffer-string)))
                             (should-not (string-match-p "beta.txt" (buffer-string))))
                         (error (setq failure err)))
                       (throw 'dfm-event 'updated)))))
            (setq timeout
                  (run-with-timer
                   3 nil
                   (lambda ()
                     (setq failure
                           (list :timeout :query (dfm--state-query state)
                                 :dirty (dfm--dirty-p state) :error (dfm--state-error state)
                                 :timer (timerp (dfm--state-timer state))
                                 :process (processp (dfm--state-process state))))
                     (throw 'dfm-event 'timeout))))
            (let ((event (dfm--read-event state)))
              (should-not failure)
              (should (eq event 'updated))))
        (when (timerp poll) (cancel-timer poll))
        (when (timerp timeout) (cancel-timer timeout))))))

(ert-deftest dfm-query-filters-snapshot-without-restarting-fd ()
  (dfm-test--tree
    (dfm-test--file root "alpha.txt")
    (dfm-test--file root "beta.txt")
    (dfm--scan state) (dfm-test--wait state)
    (let ((generation (dfm--state-generation state)))
      (setf (dfm--state-query state) "alpha")
      (cl-letf (((symbol-function 'make-process)
                 (lambda (&rest _) (ert-fail "Typing must not start another fd process"))))
        (dfm--filter-current state)
        (dfm--await-results state))
      (should (= generation (dfm--state-generation state)))
      (with-current-buffer buffer
        (should (string-match-p "alpha.txt" (buffer-string)))
        (should-not (string-match-p "beta.txt" (buffer-string)))))))

(ert-deftest dfm-scan-completion-uses-latest-query ()
  (dfm-test--tree
    (dfm-test--file root "alpha.txt")
    (dfm-test--file root "beta.txt")
    (setf (dfm--state-query state) "alpha")
    (dfm--scan state)
    (setf (dfm--state-query state) "beta")
    (dfm-test--wait state)
    (with-current-buffer buffer
      (should (string-match-p "beta.txt" (buffer-string)))
      (should-not (string-match-p "alpha.txt" (buffer-string))))))

(ert-deftest dfm-selection-follows-results-window-not-buffer-point ()
  (dfm-test--tree
    (let ((first (dfm-test--file root "a-unselected"))
          (chosen (dfm-test--file root "z-chosen")))
      (dfm--render state (list first chosen) nil)
      (dfm--show session)
      (let ((other (split-window-below))
            (other-buffer (generate-new-buffer " *dfm-other*")))
        (unwind-protect
            (progn
              (set-window-buffer other other-buffer)
              (select-window other)
              (with-current-buffer buffer
                (minifiles--select-entry buffer chosen)
                (set-window-point (dfm--state-window state) (point))
                (goto-char (point-min)))
              (should (equal chosen (minifiles--entry-path (car (dfm--sources state))))))
          (when (window-live-p other) (delete-window other))
          (kill-buffer other-buffer))))))

(ert-deftest dfm-accept-freezes-source-and-destination-before-teardown ()
  (require 'dforderless)
  (dfm-test--tree
    (let* ((first (dfm-test--file root "a-unselected"))
           (chosen (dfm-test--file root "z-chosen"))
           (dest (concat root "Car")) (step 0))
      (make-directory dest)
      (cl-letf (((symbol-function 'dforderlessmv--relative-root) (lambda () root))
                ((symbol-function 'minifiles--confirm)
                 (lambda (_ ops)
                   (should (= 1 (length ops)))
                   (should (equal chosen (minifiles--operation-source (car ops))))
                   (should (equal (concat dest "/z-chosen")
                                  (minifiles--operation-destination (car ops)))) t))
                ((symbol-function 'dfm--read-event)
                 (lambda (picker)
                   (dfm-test--wait picker)
                   (pcase (cl-incf step)
                     ((or 1 2)
                      (with-current-buffer (dfm--state-buffer picker)
                        (minifiles--select-entry (current-buffer) (if (= step 1) chosen dest))
                        (set-window-point (dfm--state-window picker) (point))
                        (setf (dfm--state-reading picker) t)
                        (prog1 (catch 'dfm-event (dfm-accept))
                          ;; Model minibuffer teardown restoring an unrelated row.
                          (goto-char (point-min))
                          (set-window-point (dfm--state-window picker) (point))
                          (setf (dfm--state-reading picker) nil))))
                     (_ 'quit)))))
        (dforderless-minifiles-relative-picker-mv))
      (should (file-exists-p first))
      (should-not (file-exists-p chosen))
      (should (file-exists-p (concat dest "/z-chosen"))))))

(ert-deftest dfm-graphical-accept-captures-visible-row ()
  (skip-unless (display-graphic-p))
  (dfm-test--tree
    (let ((first (dfm-test--file root "a-unselected"))
          (chosen (dfm-test--file root "z-chosen")))
      (dfm--render state (list first chosen) nil)
      (dfm--show session)
      (let ((dfm--current state) failure)
        (run-with-timer
         0.05 nil
         (lambda ()
           (condition-case err
               (progn
                 (with-current-buffer buffer
                   (minifiles--select-entry buffer chosen)
                   (set-window-point (dfm--state-window state) (point))
                   (goto-char (point-min)))
                 (dfm-accept))
             (error (setq failure err) (throw 'dfm-event 'failed)))))
        (let ((event (dfm--read-event state)))
          (should-not failure)
          (should (equal event (cons 'accept chosen))))))))

(ert-deftest dfm-destination-starts-at-first-row-after-source-selection ()
  (dfm-test--tree
    (let ((source (dfm-test--file root "z-source"))
          (dest (concat root "Car")))
      (make-directory dest)
      (dfm--show session)
      (dfm--render state (list source) nil)
      (setf (dfm--state-stage state) 'destination)
      (dfm--render state (list (directory-file-name root) dest) nil)
      (should (equal (directory-file-name root) (dfm--selected-path state)))
      (should (= (window-start (dfm--state-window state)) 1)))))

(ert-deftest dfm-destination-does-not-inherit-eligible-source-row ()
  (dfm-test--tree
    (let ((dest (concat root "Car")))
      (make-directory dest)
      (dfm--show session)
      (dfm--render state (list dest) nil)
      (setf (dfm--state-stage state) 'destination)
      (dfm--render state (list (directory-file-name root) dest) nil)
      (should (equal (directory-file-name root) (dfm--selected-path state))))))

(ert-deftest dfm-filter-selects-first-match-if-old-row-disappears ()
  (dfm-test--tree
    (let ((a (dfm-test--file root "alpha")) (b (dfm-test--file root "beta")))
      (dfm--show session)
      (dfm--render state (list a b) nil)
      (dfm--render state (list a b) (dfm--query-levels "beta"))
      (should (equal b (dfm--selected-path state))))))

(ert-deftest dfm-graphical-minibuffer-accept-starts-destinations-at-top ()
  (skip-unless (display-graphic-p))
  (dfm-test--tree
    (let ((source (dfm-test--file root "chosen.txt"))
          (dfm--current state) failure)
      (dotimes (i 40) (make-directory (format "%sdir-%02d" root i)))
      (dfm--show session)
      (dfm--scan state) (dfm-test--wait state)
      (run-with-timer
       0.05 nil
       (lambda ()
         (condition-case err
             (with-current-buffer (dfm--state-minibuffer state)
               (insert "chosen")
               (dfm--filter-current state)
               (dfm--await-results state)
               (dfm-accept))
           (error (setq failure err) (throw 'dfm-event 'failed)))))
      (let ((event (dfm--read-event state)))
        (should-not failure)
        (should (equal event (cons 'accept source))))
      (setf (dfm--state-sources state) (dfm--sources state source)
            (dfm--state-source-point state) source
            (dfm--state-stage state) 'destination
            (dfm--state-query state) "")
      (dfm--scan state)
      (run-with-timer
       0.1 nil
       (lambda ()
         (condition-case err
             (progn
               (dfm-test--wait state)
               (should (minibufferp (window-buffer (selected-window))))
               (should (equal (directory-file-name root) (dfm--selected-path state)))
               (should (= 1 (window-start (dfm--state-window state))))
               (dfm-quit))
           (error (setq failure err) (throw 'dfm-event 'failed)))))
      (let ((event (dfm--read-event state)))
        (should-not failure)
        (should (eq event 'quit))))))

(ert-deftest dfm-basename-rows-keep-parent-display-only-and-rename-correct-parent ()
  (dfm-test--tree
    (let ((a (dfm-test--file root "hiddenparent/a.txt"))
          (b (dfm-test--file root "otherparent/a.txt")))
      (dfm--render state (list a b) (dfm--query-levels "parent"))
      (with-current-buffer buffer
        (should-not (string-match-p "parent" (buffer-string)))
        (should (cl-some (lambda (ov)
                           (string-match-p "hiddenparent/"
                                           (or (overlay-get ov 'before-string) "")))
                         (overlays-in (point-min) (point-max))))
        (minifiles--select-entry buffer b)
        (goto-char (nth 2 (minifiles--line)))
        (delete-region (point) (line-end-position))
        (insert "renamed.txt"))
      (let ((ops (dfm--operations session)))
        (should (= 1 (length ops)))
        (should (equal b (minifiles--operation-source (car ops))))
        (should (equal (concat root "otherparent/renamed.txt")
                       (minifiles--operation-destination (car ops))))))))

(ert-deftest dfm-evil-motions-search-and-operators-only-see-basename ()
  (skip-unless (featurep 'evil))
  (dfm-test--tree
    (let ((path (dfm-test--file root "parentprefix/alpha beta.txt")))
      (dfm--show session)
      (dfm--render state (list path) nil)
      (with-current-buffer buffer
        (evil-normal-state)
        (goto-char (nth 2 (minifiles--line)))
        (should-not (save-excursion (search-forward "parentprefix" nil t)))
        (evil-forward-word-begin 1)
        (should (looking-at "beta"))
        (evil-backward-word-begin 1)
        (should (looking-at "alpha"))
        (evil-find-char 1 ?b)
        (should (looking-at "beta"))
        (dfm-insert-basename 1)
        (should (looking-at "alpha"))
        (evil-normal-state)
        (evil-delete (point) (+ (point) 5) 'exclusive)
        (should (equal (concat root "parentprefix/ beta.txt")
                       (minifiles--operation-destination (car (dfm--operations session)))))))))

(ert-deftest dfm-evil-line-start-operator-and-counted-motion ()
  (skip-unless (featurep 'evil))
  (dfm-test--tree
    (let ((paths (cl-loop for i below 12 collect
                         (dfm-test--file root (format "parent/file%02d.txt" i)))))
      (dfm--show session)
      (dfm--render state paths nil)
      (with-current-buffer buffer
        (evil-normal-state)
        (goto-char (point-min)) (minifiles--constrain-point)
        (execute-kbd-macro (kbd "1 0 j"))
        (should (= 11 (line-number-at-pos)))
        (execute-kbd-macro (kbd "$ d 0"))
        (should (equal "t" (nth 1 (minifiles--line))))
        (let ((ops (dfm--operations session)))
          (should (= 1 (length ops)))
          (should (equal (concat root "parent/t")
                         (minifiles--operation-destination (car ops)))))))))

(ert-deftest dfm-empty-basename-keeps-parent-decoration-during-edit ()
  (dfm-test--tree
    (dfm--render state (list (dfm-test--file root "visible-parent/a")) nil)
    (with-current-buffer buffer
      (goto-char (nth 2 (minifiles--line)))
      (delete-region (point) (line-end-position))
      (should (cl-some (lambda (ov)
                         (string-match-p "visible-parent/" (or (overlay-get ov 'before-string) "")))
                       (overlays-in (point-min) (point-max)))))))

(ert-deftest dfm-trim-right-after-window-switch-preserves-file-edits ()
  (dolist (preview '(nil t))
    (dfm-test--tree
      (let* ((file (dfm-test--file root "edited.txt"))
             (unrelated (split-window (selected-window) nil 'below))
             visited)
        (unwind-protect
            (progn
              (set-window-buffer unrelated (get-buffer-create "*scratch*"))
              (setf (minifiles--session-preview session) preview)
              (dfm--render state (list file) nil)
              (dfm--show session)
              (dfm-go-in)
              (setq visited (current-buffer))
              (insert "unsaved edit")
              (let ((file-window (selected-window)))
                ;; An unrelated window showing the same file must survive.
                (let ((other (split-window file-window nil 'below)))
                  (set-window-buffer other visited)
                  ;; Switch windows directly, without the dedicated return key.
                  (select-window (dfm--state-window state))
                  (minifiles-trim-right)
                  (should-not (window-live-p file-window))
                  (should (window-live-p other))
                  (should (eq (window-buffer other) visited))
                  (should (eq (current-buffer) buffer))
                  (should (buffer-modified-p visited))
                  (should (with-current-buffer visited
                            (string-match-p "unsaved edit" (buffer-string)))))))
          (when (buffer-live-p visited)
            (with-current-buffer visited (set-buffer-modified-p nil))
            (kill-buffer visited)))))))
