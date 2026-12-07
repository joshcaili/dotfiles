;;; dirvish-live-search-test.el --- Tests for live Dired search -*- lexical-binding: t; -*-

(require 'ert)
(require 'dirvish-live-search)

(ert-deftest dirvish-live-search-builds-kind-switches ()
  (should (equal (dirvish-live-search--switches 'all)
                 '("--type=file" "--type=directory")))
  (should (equal (dirvish-live-search--switches 'file)
                 '("--type=file")))
  (should (equal (dirvish-live-search--switches 'directory)
                 '("--type=directory"))))

(ert-deftest dirvish-live-search-keeps-fd-default-ignore-policy ()
  (dolist (kind '(all file directory))
    (let ((switches (dirvish-live-search--switches kind)))
      (should-not (member "--hidden" switches))
      (should-not (member "--no-ignore" switches))
      (should-not (member "--no-ignore-vcs" switches)))))

(ert-deftest dirvish-live-search-compiles-query-with-orderless ()
  (let (compiled-query started)
    (with-temp-buffer
      (let ((query-buffer (current-buffer))
            (result-buffer (generate-new-buffer " *live-search-result*")))
        (unwind-protect
            (progn
              (setq-local dirvish-live-search--result-buffer result-buffer)
              (with-current-buffer result-buffer
                (setq-local dired-subdir-alist '(("/tmp/" . 1)))
                (setq-local dirvish--props '((content-begin . 1))))
              (cl-letf (((symbol-function #'orderless-compile)
                         (lambda (query)
                           (setq compiled-query query)
                           '(nil "one" "two")))
                        ((symbol-function #'dirvish-live-search--clear-result)
                         #'ignore)
                        ((symbol-function #'dirvish-fd--start-proc)
                         (lambda () (setq started t))))
                (dirvish-live-search--apply-query query-buffer "one two")
                (should (equal compiled-query "one two"))
                (should started)
                (with-current-buffer result-buffer
                  (should (equal (dirvish-prop :narrow-info)
                                 '("one two" ("one" "two") t))))))
          (kill-buffer result-buffer))))))

(ert-deftest dirvish-live-search-schedules-refresh-after-edit ()
  (let (scheduled)
    (with-temp-buffer
      (setq-local dirvish-live-search--result-buffer
                  (generate-new-buffer " *live-search-result*"))
      (unwind-protect
          (cl-letf (((symbol-function #'run-with-idle-timer)
                     (lambda (seconds repeat function &rest arguments)
                       (setq scheduled
                             (list seconds repeat function arguments))
                       'fake-timer)))
            (insert "needle")
            (dirvish-live-search--schedule-refresh)
            (should (= (nth 0 scheduled) dirvish-live-search-debounce))
            (should-not (nth 1 scheduled))
            (should (eq (nth 2 scheduled)
                        #'dirvish-live-search--apply-query))
            (should (equal (cadr (nth 3 scheduled)) "needle")))
        (kill-buffer dirvish-live-search--result-buffer)))))

(ert-deftest dirvish-live-search-empty-query-starts-at-home ()
  (let ((dirvish-live-search-root (expand-file-name "~/")))
    (should (equal (dirvish-live-search--choose-root nil)
                   (file-name-as-directory (expand-file-name "~/"))))))

(ert-deftest dirvish-live-search-backtab-focuses-paired-window ()
  (save-window-excursion
    (delete-other-windows)
    (let* ((query (generate-new-buffer " *live-search-query*"))
           (result (generate-new-buffer " *live-search-result*"))
           (result-window (selected-window))
           (query-window (split-window result-window 2 'above)))
      (unwind-protect
          (progn
            (set-window-buffer query-window query)
            (set-window-buffer result-window result)
            (with-current-buffer query
              (dirvish-live-search-query-mode)
              (setq-local dirvish-live-search--result-buffer result))
            (with-current-buffer result
              (setq-local dirvish-live-search--query-buffer query))
            (select-window query-window)
            (with-current-buffer query
              (dirvish-live-search-toggle-focus))
            (should (eq (selected-window) result-window))
            (with-current-buffer result
              (dirvish-live-search-toggle-focus))
            (should (eq (selected-window) query-window)))
        (kill-buffer query)
        (kill-buffer result)))))

(ert-deftest dirvish-live-search-renders-real-directory-only-results ()
  (let* ((temporary-root (make-temp-file "dirvish-live-search-" t))
         (dirvish-live-search-root (file-name-as-directory temporary-root))
         query result)
    (unwind-protect
        (save-window-excursion
          (make-directory (expand-file-name "alpha-dir/nested" temporary-root) t)
          (write-region "text" nil
                        (expand-file-name "alpha-dir/note.txt" temporary-root)
                        nil 'silent)
          (dirvish-live-search--start 'directory nil)
          (setq query dirvish-live-search--active-query-buffer
                result (buffer-local-value
                        'dirvish-live-search--result-buffer query))
          (while-let ((process (get-buffer-process "*dirvish-fd*")))
            (accept-process-output process 0.1))
          (with-current-buffer result
            (should (derived-mode-p 'dired-mode))
            (should (string-match-p "alpha-dir" (buffer-string)))
            (should (string-match-p "nested" (buffer-string)))
            (should-not (string-match-p "note\\.txt" (buffer-string))))
          (dirvish-live-search--apply-query query "nested")
          (while-let ((process (get-buffer-process "*dirvish-fd*")))
            (accept-process-output process 0.1))
          (with-current-buffer result
            (should (string-match-p "nested" (buffer-string)))
            (should-not (string-match-p "alpha-dir/$" (buffer-string)))
            (should (dired-goto-file
                     (expand-file-name "alpha-dir/nested" temporary-root)))
            (dired-mark 1))
          (dirvish-live-search--apply-query query "nested")
          (while-let ((process (get-buffer-process "*dirvish-fd*")))
            (accept-process-output process 0.1))
          (with-current-buffer result
            (should (= (length (dired-remember-marks (point-min) (point-max))) 1))
            (require 'wdired)
            (wdired-change-to-wdired-mode)
            (let ((before (buffer-string)))
              (dirvish-live-search--apply-query query "different")
              (should (equal before (buffer-string))))
            (wdired-abort-changes)))
      (when (buffer-live-p query) (kill-buffer query))
      (when (buffer-live-p result) (kill-buffer result))
      (delete-directory temporary-root t))))

(ert-deftest dirvish-live-search-respects-configured-orderless-styles ()
  (let ((orderless-matching-styles '(orderless-literal)))
    (should (string-match-p (car (cdr (orderless-compile "a.b"))) "a.b"))
    (should-not (string-match-p (car (cdr (orderless-compile "a.b"))) "axb")))
  (let ((orderless-matching-styles '(orderless-regexp)))
    (should (string-match-p (car (cdr (orderless-compile "a.b"))) "axb"))))

(provide 'dirvish-live-search-test)
(ert-deftest dirvish-live-search-starts-from-file-with-editable-visible-query ()
  (require 'evil)
  (evil-mode 1)
  (save-window-excursion
    (delete-other-windows)
    (let* ((root (make-temp-file "live-search-layout-" t))
           (dirvish-live-search-root root)
           (origin (generate-new-buffer "sample.md"))
           query result)
      (unwind-protect
          (progn
            (switch-to-buffer origin)
            (text-mode)
            (dolist (kind '(all file directory))
              (dirvish-live-search--start kind nil)
              (setq query dirvish-live-search--active-query-buffer
                    result (buffer-local-value
                            'dirvish-live-search--result-buffer query))
              (should (eq (window-buffer (selected-window)) query))
              (should (eq (key-binding (kbd "<backtab>"))
                          #'dirvish-live-search-toggle-focus))
              (should-not buffer-read-only)
              (should (> (window-body-height) 0))
              (should (> (window-total-height (get-buffer-window result))
                         (window-total-height (get-buffer-window query))))
              (insert "test")
              (call-interactively (key-binding (kbd "<backtab>")))
              (should (eq (window-buffer (selected-window)) result))
              (evil-normal-state)
              (should (eq (key-binding (kbd "<backtab>"))
                          #'dirvish-live-search-toggle-focus))
              (delete-window (get-buffer-window query))
              (call-interactively (key-binding (kbd "<backtab>")))
              (should (eq (window-buffer (selected-window)) query))
              (should-not buffer-read-only)
              (should (equal (buffer-string) "test"))))
        (when (buffer-live-p query) (kill-buffer query))
        (when (buffer-live-p result) (kill-buffer result))
        (kill-buffer origin)
        (delete-directory root t)))))
;;; dirvish-live-search-test.el ends here
