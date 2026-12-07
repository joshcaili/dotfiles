;;; dfm-async-test.el --- Incremental picker regressions -*- lexical-binding: t; -*-

(require 'ert)
(require 'cl-lib)
(require 'dforderless-minifiles-relative-picker-mv)
(defvar my/house-show-avatars)

(defmacro dfm-async-test--tree (&rest body)
  "Run BODY with a disposable picker and no artwork dependencies."
  (declare (indent 0))
  `(let* ((root (file-name-as-directory (make-temp-file "dfm-async-test-" t)))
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

(defun dfm-async-test--wait (state &optional seconds)
  "Allow the current search to finish, checking for surfaced errors."
  (let ((deadline (+ (float-time) (or seconds 8))))
    (while (and (not (dfm--state-ready state))
                (not (dfm--state-error state))
                (< (float-time) deadline))
      (accept-process-output nil 0.005)))
  (should-not (dfm--state-error state))
  (should (dfm--state-ready state)))

(defun dfm-async-test--rows (buffer)
  "Return the paths actually represented by BUFFER's row identities."
  (with-current-buffer buffer
    (save-excursion
      (goto-char (point-min))
      (let (paths)
        (while (< (point) (point-max))
          (push (minifiles--current-path) paths)
          (forward-line 1))
        (nreverse paths)))))

(defun dfm-async-test--file (root name)
  (let ((path (expand-file-name name root)))
    (make-directory (file-name-directory path) t)
    (write-region "original" nil path nil 'silent)
    path))

(ert-deftest dfm-async-filter-defers-work-and-shows-partial-results ()
  "A slow matcher must yield to other events before the complete view is ready."
  (dfm-async-test--tree
    (let ((paths (cl-loop for index below 240
                          collect (format "%smatch-%04d" root index)))
          (matching (symbol-function 'dfm--matches-p))
          in-caller (heartbeat 0) partial timer)
      (setf (dfm--state-candidates state) paths
            (dfm--state-loaded state) t
            (dfm--state-query state) "match")
      (unwind-protect
          (cl-letf (((symbol-function 'dfm--matches-p)
                     (lambda (&rest arguments)
                       (should-not in-caller)
                       ;; Give a single search more work than one slice can finish.
                       (sleep-for 0.001)
                       (apply matching arguments))))
            (setq timer
                  (run-with-timer
                   0.01 0.01
                   (lambda ()
                     (cl-incf heartbeat)
                     (when (and (not (dfm--state-ready state))
                                (> (hash-table-count (minifiles--session-baseline session)) 0))
                       (setq partial t)))))
            (setq in-caller t)
            (dfm--filter-current state)
            (setq in-caller nil)
            (should-not (dfm--state-ready state))
            (dfm-async-test--wait state)
            (should (> heartbeat 1))
            (should partial)
            (should (= 240 (length (dfm-async-test--rows buffer))))
            (should-not (dfm--operations session)))
        (when (timerp timer) (cancel-timer timer))))))

(ert-deftest dfm-async-latest-query-wins-without-another-fd ()
  "Rapid edits and backspacing never publish an older query over a newer one."
  (dfm-async-test--tree
    (let ((alpha (dfm-async-test--file root "alpha"))
          (beta (dfm-async-test--file root "beta")))
      (dfm--set-static-candidates state (list alpha beta))
      (dfm-async-test--wait state)
      (let ((generation (dfm--state-generation state)))
        (cl-letf (((symbol-function 'make-process)
                   (lambda (&rest _) (ert-fail "Typing restarted fd"))))
          (dolist (query '("alpha" "alph" "" "beta"))
            (setf (dfm--state-query state) query)
            (dfm--filter-current state))
          (dfm-async-test--wait state)
          (accept-process-output nil 0.05))
        (should (= generation (dfm--state-generation state)))
        (should (equal (dfm-async-test--rows buffer) (list beta)))))))

(ert-deftest dfm-async-edit-freezes-the-visible-baseline ()
  "Queued search callbacks cannot replace edited rows or imply deletions."
  (dfm-async-test--tree
    (let ((a (dfm-async-test--file root "alpha"))
          (b (dfm-async-test--file root "beta")))
      (dfm--set-static-candidates state (list a b))
      (dfm-async-test--wait state)
      (puthash b t (dfm--state-marks state))
      (setf (dfm--state-query state) "beta")
      (dfm--filter-current state)
      (with-current-buffer buffer
        (minifiles--select-entry buffer a)
        (goto-char (nth 2 (minifiles--line)))
        (delete-region (point) (line-end-position))
        (insert "renamed")
        (let ((edited (buffer-string)))
          (accept-process-output nil 0.1)
          (should (equal edited (buffer-string)))))
      (let ((operations (dfm--operations session)))
        (should (= 1 (length operations)))
        (should (eq (minifiles--operation-kind (car operations)) 'move))
        (should (equal (minifiles--operation-source (car operations)) a)))
      (should (gethash b (dfm--state-marks state))))))

(ert-deftest dfm-async-hidden-marks-survive-partial-filtering ()
  "A complete new view keeps hidden source identities and marks available."
  (dfm-async-test--tree
    (let ((a (dfm-async-test--file root "alpha"))
          (b (dfm-async-test--file root "beta")))
      (dfm--set-static-candidates state (list a b))
      (dfm-async-test--wait state)
      (let ((entry (gethash a (dfm--state-entries state))))
        (puthash a t (dfm--state-marks state))
        (setf (dfm--state-query state) "beta")
        (dfm--filter-current state)
        (dfm-async-test--wait state)
        (should (equal (dfm-async-test--rows buffer) (list b)))
        (should (eq entry (gethash a (dfm--state-entries state))))
        (should (equal (dfm--sources state b) (list entry)))
        (should-not (dfm--operations session))))))

(ert-deftest dfm-async-final-results-preserve-existing-ranking ()
  "Partial publication converges to the same matching and sort semantics."
  (dfm-async-test--tree
    (let* ((parent (expand-file-name "match-parent" root))
           (nested (dfm-async-test--file root "match-parent/child"))
           (deep (expand-file-name "a/b/match" root))
           (shallow (dfm-async-test--file root "match"))
           (paths (list nested deep shallow parent)))
      (make-directory deep t)
      (setf (dfm--state-sort-enabled state) t
            (dfm--state-depth-sort state) t)
      (dfm--set-static-candidates state paths)
      (dfm-async-test--wait state)
      (dolist (query '("match" "a/match" ""))
        (setf (dfm--state-query state) query)
        (let* ((compiled (dfm--compile-query query))
               (matching (cl-remove-if-not
                          (lambda (path)
                            (dfm--matches-p (file-relative-name path root) compiled)) paths))
               (expected (dfm--sort-paths state matching compiled)))
          (dfm--filter-current state)
          (dfm-async-test--wait state)
          (should (equal expected (dfm-async-test--rows buffer))))))))

(ert-deftest dfm-async-close-invalidates-queued-work ()
  "Exiting a picker makes pending callbacks harmless."
  (dfm-async-test--tree
    (setf (dfm--state-candidates state) (list (expand-file-name "alpha" root))
          (dfm--state-loaded state) t)
    (dfm--filter-current state)
    (dfm--cleanup state)
    (accept-process-output nil 0.05)
    (should-not (buffer-live-p buffer))
    (should (dfm--state-closing state))))

(ert-deftest dfm-async-query-reuses-candidate-metadata ()
  "Filtering an unchanged enumeration must not restat warmed source entries."
  (dfm-async-test--tree
    (let ((a (dfm-async-test--file root "alpha"))
          (b (dfm-async-test--file root "beta"))
          (attributes (symbol-function 'file-attributes))
          (relative (symbol-function 'file-relative-name))
          (stats 0) (relatives 0))
      (setf (dfm--state-sort-enabled state) t)
      (dfm--set-static-candidates state (list a b))
      (dfm-async-test--wait state)
      (cl-letf (((symbol-function 'file-attributes)
                 (lambda (path &rest arguments)
                   (when (member path (list a b)) (cl-incf stats))
                   (apply attributes path arguments)))
                ((symbol-function 'file-relative-name)
                 (lambda (path &rest arguments)
                   (when (member path (list a b)) (cl-incf relatives))
                   (apply relative path arguments))))
        (setf (dfm--state-query state) "alpha")
        (dfm--filter-current state)
        (dfm-async-test--wait state))
      (should (= stats 0))
      (should (= relatives 0))
      (should (equal (dfm-async-test--rows buffer) (list a))))))

(ert-deftest dfm-async-stream-keeps-incomplete-records-until-next-chunk ()
  "Partial fd output never turns a filename fragment into a candidate."
  (dfm-async-test--tree
    (let* ((a (dfm-async-test--file root "alpha"))
           (b (dfm-async-test--file root "beta"))
           (output (generate-new-buffer " *dfm stream output*"))
           (stderr (generate-new-buffer " *dfm stream stderr*"))
           (process (make-pipe-process :name "dfm-stream-test" :buffer output :noquery t)))
      (unwind-protect
          (progn
            (setf (dfm--state-seen state) (make-hash-table :test 'equal)
                  (dfm--state-process state) process)
            (process-put process 'dfm-state state)
            (process-put process 'dfm-generation (dfm--state-generation state))
            (process-put process 'stderr stderr)
            (dfm--scan-output process "alpha\0be")
            (let ((deadline (+ (float-time) 2)))
              (while (and (dfm--state-scan-timer state) (< (float-time) deadline))
                (accept-process-output nil 0.005)))
            (should (equal (dfm--state-candidates state) (list a)))
            (should-not (dfm--state-loaded state))
            (should-not (dfm--state-ready state))
            (setf (dfm--state-query state) "beta")
            (dfm--filter-current state)
            (dfm--scan-output process "ta\0alpha\0")
            (process-put process 'dfm-finished t)
            (dfm-async-test--wait state)
            (should (equal (dfm--state-candidates state) (list a b)))
            (should (equal (dfm-async-test--rows buffer) (list b)))
            (should-not (buffer-live-p output)))
        (when (process-live-p process) (delete-process process))
        (dolist (buf (list output stderr)) (when (buffer-live-p buf) (kill-buffer buf)))))))

(ert-deftest dfm-async-partial-publications-only-insert-new-matches ()
  "Later batches must not redecorate all previously published rows."
  (dfm-async-test--tree
    (let* ((paths (cl-loop for i below 200 collect (format "%srow-%03d" root i)))
           (decorate (symbol-function 'minifiles--decorate-async-row))
           (regions 0)
           (dfm-work-budget 0.0005)
           (dfm-refresh-interval 0.001))
      (setf (dfm--state-candidates state) paths (dfm--state-loaded state) t)
      (cl-letf (((symbol-function 'minifiles--decorate-async-row)
                 (lambda (&rest args) (cl-incf regions) (apply decorate args))))
        (dfm--filter-current state)
        (dfm-async-test--wait state))
      (should (= regions (length paths)))
      (should (= (length (dfm-async-test--rows buffer)) (length paths)))
      (should-not (dfm--operations session)))))

(ert-deftest dfm-async-metadata-keeps-external-change-validation ()
  "Caching search metadata must not accept externally changed source contents."
  (dfm-async-test--tree
    (let ((path (dfm-async-test--file root "alpha")))
      (dfm--set-static-candidates state (list path))
      (dfm-async-test--wait state)
      (let ((entry (gethash path (dfm--state-entries state))))
        (write-region "changed externally" nil path nil 'silent)
        (should-error
         (minifiles--validate (list (minifiles--operation-create
                                    :kind 'move :source path :destination (concat root "renamed")
                                    :entry entry)))
         :type 'user-error)))))

(ert-deftest dfm-async-last-match-must-be-published-before-ready ()
  "Exhausting the input at a work-budget boundary must not lose its final rows."
  (dfm-async-test--tree
    (let ((path (dfm-async-test--file root "alpha"))
          (dfm-work-budget 0))
      (setf (dfm--state-candidates state) (list path) (dfm--state-loaded state) t)
      (dfm--filter-current state)
      (cancel-timer (dfm--state-work-timer state))
      (setf (dfm--state-work-timer state) nil
            (dfm--job-published-count (dfm--state-job state)) 0
            (dfm--job-last-publish (dfm--state-job state)) (float-time))
      (dfm--work-step state (dfm--state-query-generation state))
      (should-not (dfm--state-ready state))
      (should (dfm--state-job state))
      (dfm-async-test--wait state)
      (should (equal (dfm-async-test--rows buffer) (list path))))))

(ert-deftest dfm-async-artwork-yield-cannot-strand-later-rows ()
  "An image loader yielding to timers cannot suppress later viewport updates."
  (dfm-async-test--tree
    (let ((paths (cl-loop for i below 40 collect (format "%sroom-%03d" root i)))
          (my/house-show-avatars t))
      (cl-letf (((symbol-function 'minifiles--avatar-p) (lambda (&rest _) t))
                ((symbol-function 'get-buffer-window-list) (lambda (&rest _) nil))
                ((symbol-function 'minifiles--icon)
                 (lambda (&rest _)
                   (when my/house-show-avatars (sleep-for 0.001)) "ART ")))
        (setf (dfm--state-candidates state) paths (dfm--state-loaded state) t)
        (dfm--filter-current state)
        (dfm-async-test--wait state)
        (with-current-buffer buffer
          (let ((deadline (+ (float-time) 3)))
            (while (and minifiles--artwork-timer (< (float-time) deadline))
              (accept-process-output nil .005)))
          (should (= 40 (cl-count-if (lambda (ov) (overlay-get ov 'minifiles-avatar-loaded))
                                     (overlays-in (point-min) (point-max))))))))))

(provide 'dfm-async-test)
;;; dfm-async-test.el ends here
