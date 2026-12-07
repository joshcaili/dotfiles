;;; flash-isearch-test.el --- Tests for flash-isearch -*- lexical-binding: t -*-

;;; Commentary:
;; ERT tests for flash-isearch module.

;;; Code:

(require 'ert)
(require 'cl-lib)
(require 'flash)
(require 'flash-isearch)

;;; State Management Tests

(ert-deftest flash-isearch-start-test ()
  "Test that start creates state correctly."
  (with-temp-buffer
    (insert "hello world")
    (set-window-buffer (selected-window) (current-buffer))
    (let ((flash-isearch-enabled t))
      (flash-isearch--start)
      (should flash-isearch--active)
      (should flash-isearch--state)
      (should (eq flash-isearch--original-buffer (current-buffer)))
      ;; Cleanup
      (flash-isearch--stop))))

(ert-deftest flash-isearch-stop-test ()
  "Test that stop cleans up properly."
  (with-temp-buffer
    (insert "hello world")
    (set-window-buffer (selected-window) (current-buffer))
    (let ((flash-isearch-enabled t))
      (flash-isearch--start)
      (flash-isearch--stop)
      (should-not flash-isearch--active)
      (should-not flash-isearch--state)
      (should-not flash-isearch--original-buffer))))

(ert-deftest flash-isearch-disabled-test ()
  "Test that session is created but labels inactive when disabled."
  (with-temp-buffer
    (insert "hello world")
    (set-window-buffer (selected-window) (current-buffer))
    (let ((flash-isearch-enabled nil))
      (flash-isearch--start)
      (should-not flash-isearch--active)
      ;; State is created so toggle can activate labels later
      (should flash-isearch--state)
      (should flash-isearch--in-session)
      ;; Cleanup
      (flash-isearch--stop))))

;;; Update Tests

(ert-deftest flash-isearch-update-test ()
  "Test that update finds matches and creates labels."
  (with-temp-buffer
    (insert "foo bar foo baz foo")
    (goto-char (point-min))
    (set-window-buffer (selected-window) (current-buffer))
    (let ((flash-isearch-enabled t))
      (flash-isearch--start)
      (flash-isearch--update "foo")
      ;; Should have 3 matches
      (should (= 3 (length (flash-state-matches
                            flash-isearch--state))))
      ;; First match should have label
      (should (flash-match-label
               (car (flash-state-matches
                     flash-isearch--state))))
      ;; Cleanup
      (flash-isearch--stop))))

(ert-deftest flash-isearch-update-empty-pattern-test ()
  "Test that empty pattern clears matches and overlays."
  (with-temp-buffer
    (insert "hello world")
    (set-window-buffer (selected-window) (current-buffer))
    (let ((flash-isearch-enabled t))
      (flash-isearch--start)
      (flash-isearch--update "hello")
      (should (flash-state-matches flash-isearch--state))
      (should (flash-state-overlays flash-isearch--state))
      (flash-isearch--update "")
      (should-not (flash-state-matches flash-isearch--state))
      (should-not (flash-state-overlays flash-isearch--state))
      (flash-isearch--stop))))

;;; Toggle Tests

(ert-deftest flash-isearch-toggle-test ()
  "Test toggle functionality."
  (with-temp-buffer
    (insert "hello world")
    (set-window-buffer (selected-window) (current-buffer))
    (let ((flash-isearch-enabled t))
      (flash-isearch--start)
      (should flash-isearch--active)
      ;; Toggle off
      (flash-isearch--toggle)
      (should-not flash-isearch--active)
      ;; Toggle on
      (flash-isearch--toggle)
      (should flash-isearch--active)
      ;; Cleanup
      (flash-isearch--stop))))

(ert-deftest flash-isearch-toggle-from-disabled-test ()
  "Test that toggle activates labels when isearch-enabled is nil."
  (with-temp-buffer
    (insert "foo bar foo baz foo")
    (goto-char (point-min))
    (set-window-buffer (selected-window) (current-buffer))
    (let ((flash-isearch-enabled nil)
          (isearch-mode t)
          (isearch-string "foo"))
      (flash-isearch--start)
      (should-not flash-isearch--active)
      ;; Toggle on — should activate and show labels
      (flash-isearch--toggle)
      (should flash-isearch--active)
      (should (> (length (flash-state-matches flash-isearch--state)) 0))
      ;; Cleanup
      (flash-isearch--stop))))

;;; Jump Tests

(ert-deftest flash-isearch-try-jump-test ()
  "Test jumping to a label."
  (with-temp-buffer
    (insert "aaa bbb aaa ccc aaa")
    (goto-char (point-min))
    (set-window-buffer (selected-window) (current-buffer))
    (let ((flash-isearch-enabled t))
      (flash-isearch--start)
      (flash-isearch--update "aaa")
      ;; Get label of second match
      (let* ((matches (flash-state-matches flash-isearch--state))
             (second-match (nth 1 matches))
             (label (flash-match-label second-match))
             (expected-pos (flash-match-pos-value second-match)))
        (when label
          ;; Try jump (sets pending match) - pass char, not string
          (flash-isearch--try-jump (string-to-char label))
          ;; Simulate search exit - do pending jump
          (flash-isearch--do-pending-jump)
          ;; Should be at second match position
          (should (= expected-pos (point))))))))

(ert-deftest flash-isearch-try-jump-invalid-label-test ()
  "Test that invalid label doesn't jump."
  (with-temp-buffer
    (insert "foo bar foo")
    (goto-char (point-min))
    (set-window-buffer (selected-window) (current-buffer))
    (let ((flash-isearch-enabled t)
          (start-pos (point)))
      (flash-isearch--start)
      (flash-isearch--update "foo")
      ;; Try to jump with invalid label
      (should-not (flash-isearch--try-jump ?z))
      ;; Position shouldn't change
      (should (= start-pos (point)))
      ;; Cleanup
      (flash-isearch--stop))))

;;; Defcustom Tests

(ert-deftest flash-isearch-defcustom-enabled-test ()
  "Test that enabled defcustom exists."
  (should (boundp 'flash-isearch-enabled)))

(ert-deftest flash-isearch-defcustom-toggle-key-test ()
  "Test that toggle-key defcustom exists."
  (should (boundp 'flash-isearch-toggle-key)))

(ert-deftest flash-isearch-defcustom-trigger-test ()
  "Test that trigger defcustom exists and defaults to nil (smart skip)."
  (should (boundp 'flash-isearch-trigger))
  (should (null flash-isearch-trigger)))

(ert-deftest flash-isearch-defcustom-update-delay-test ()
  "Test that update-delay defcustom exists."
  (should (boundp 'flash-isearch-update-delay)))

(ert-deftest flash-isearch-defcustom-label-limit-test ()
  "Test that label-limit defcustom exists."
  (should (boundp 'flash-isearch-label-limit)))

(ert-deftest flash-isearch-trigger-char-validation-test ()
  "Test trigger conversion only accepts one-character strings."
  (let ((flash-isearch-trigger ""))
    (should-not (flash-isearch--trigger-char)))
  (let ((flash-isearch-trigger "ab"))
    (should-not (flash-isearch--trigger-char)))
  (let ((flash-isearch-trigger ";"))
    (should (= ?\; (flash-isearch--trigger-char)))))

;;; Mode Tests

(ert-deftest flash-isearch-mode-exists-test ()
  "Test that the minor mode exists."
  (should (fboundp 'flash-isearch-mode)))

(ert-deftest flash-isearch-isearch-update-debounce-test ()
  "Test that isearch updates can be debounced."
  (with-temp-buffer
    (insert "foo bar foo")
    (set-window-buffer (selected-window) (current-buffer))
    (let ((flash-isearch-enabled t)
          (flash-isearch-update-delay 0.05)
          (isearch-string "foo"))
      (flash-isearch--start)
      (flash-isearch--isearch-update)
      (should (timerp flash-isearch--update-timer))
      ;; Run pending update directly to avoid timing-based test flakiness.
      (flash-isearch--run-debounced-update isearch-string)
      (should (= 2 (length (flash-state-matches flash-isearch--state))))
      (flash-isearch--stop))))

(ert-deftest flash-isearch-isearch-update-no-debounce-test ()
  "Test that zero delay disables debounce and updates immediately."
  (with-temp-buffer
    (insert "foo bar foo")
    (set-window-buffer (selected-window) (current-buffer))
    (let ((flash-isearch-enabled t)
          (flash-isearch-update-delay 0)
          (isearch-string "foo"))
      (flash-isearch--start)
      (flash-isearch--isearch-update)
      (should (= 2 (length (flash-state-matches flash-isearch--state))))
      (should-not (timerp flash-isearch--update-timer))
      (flash-isearch--stop))))

(ert-deftest flash-isearch-single-char-label-limit-test ()
  "Test that `single-char' limit keeps only one-char label candidates."
  (with-temp-buffer
    (insert (mapconcat (lambda (_n) "x") (number-sequence 1 20) " "))
    (goto-char (point-min))
    (set-window-buffer (selected-window) (current-buffer))
    (let ((flash-isearch-enabled t)
          (flash-isearch-label-limit 'single-char)
          (flash-labels "ab")
          (flash-label-uppercase nil)
          (flash-multi-char-labels t))
      (flash-isearch--start)
      (flash-isearch--update "x")
      (should (= 2 (length (flash-state-matches flash-isearch--state))))
      (should (cl-every #'flash-match-label
                        (flash-state-matches flash-isearch--state)))
      (should (= 2 (hash-table-count
                    (flash-state-label-index flash-isearch--state))))
      (flash-isearch--stop))))

(ert-deftest flash-isearch-char-continues-pattern-test ()
  "Test detection of offscreen pattern continuation in current buffer."
  (with-temp-buffer
    (dotimes (_ 200)
      (insert "f\n"))
    (insert "flash\n")
    (let ((isearch-case-fold-search t))
      (should (flash-isearch--char-continues-pattern-p
               ?l "f" (current-buffer)))
      (should-not (flash-isearch--char-continues-pattern-p
                   ?z "f" (current-buffer))))))

(ert-deftest flash-isearch-no-trigger-allows-continuation-input-test ()
  "Test no-trigger mode does not steal chars that continue search pattern."
  (with-temp-buffer
    (insert "fff\n")
    (insert (make-string 300 ?x))
    (insert "\nflash\n")
    (goto-char (point-min))
    (set-window-buffer (selected-window) (current-buffer))
    (let ((flash-isearch-enabled t)
          (flash-isearch-trigger nil)
          (isearch-mode t)
          (isearch-string "f")
          (orig-called nil))
      (flash-isearch--start)
      ;; Inject a jumpable label to ensure advice would jump without
      ;; continuation guard.
      (let* ((match (make-flash-match
                     :pos (point-min)
                     :end-pos (1+ (point-min))
                     :buffer (current-buffer)
                     :label "l"
                     :window (selected-window)
                     :fold nil))
             (index (make-hash-table :test 'equal)))
        (puthash "l" match index)
        (setf (flash-state-matches flash-isearch--state) (list match))
        (setf (flash-state-label-index flash-isearch--state) index))
      (let ((last-command-event ?l))
        (flash-isearch--printing-char-advice
         (lambda (&rest _args)
           (setq orig-called t))))
      (should orig-called)
      (should flash-isearch--active)
      (flash-isearch--stop))))

(ert-deftest flash-isearch-displayed-labels-work-with-offscreen-continuation-test ()
  "An offscreen va must not leave a displayed a label that refuses to jump."
  (save-window-excursion
    (with-temp-buffer
      (insert "v1 v2 v3\n")
      (dotimes (_ 200) (insert "padding\n"))
      (insert "va\n")
      (goto-char (point-min))
      (set-window-buffer (selected-window) (current-buffer))
      (let ((flash-multi-window nil)
            (flash-isearch-enabled t)
            (flash-isearch-trigger nil)
            (flash-labels "asdf")
            (flash-label-uppercase nil)
            (flash-multi-char-labels nil)
            (isearch-case-fold-search t)
            labels)
        (unwind-protect
            (progn
              (flash-isearch--start)
              (cl-letf (((symbol-function 'window-end) (lambda (&rest _) 10)))
                (flash-isearch--update "v"))
              (should-not (flash-find-match-by-label flash-isearch--state "a"))
              (setq labels (mapcar #'flash-match-label
                                  (flash-state-matches flash-isearch--state)))
              (should (equal labels '("s" "d" "f")))
              ;; Exercise the Evil handler for every displayed label, rebuilding
              ;; the search after each jump cleans up its state.
              (dolist (label labels)
                (let ((last-command-event (string-to-char label)) exited)
                  (cl-letf (((symbol-function 'minibufferp) (lambda (&rest _) t))
                            ((symbol-function 'minibuffer-contents-no-properties)
                             (lambda () "v"))
                            ((symbol-function 'exit-minibuffer)
                             (lambda () (setq exited t))))
                    (flash-isearch--evil-pre-command))
                  (should exited)
                  (should flash-isearch--pending-match)
                  (setq flash-isearch--pending-match nil))
                (flash-isearch--start)
                (cl-letf (((symbol-function 'window-end) (lambda (&rest _) 10)))
                  (flash-isearch--update "v"))))
          (flash-isearch--stop)
          (setq flash-isearch--pending-match nil))))))

(ert-deftest flash-isearch-offscreen-continuation-uppercase-labels-test ()
  "Uppercase labels also obey the input handler's case folding."
  (save-window-excursion
    (with-temp-buffer
      (insert "v1 v2\n")
      (dotimes (_ 200) (insert "padding\n"))
      (insert "vA\n")
      (goto-char (point-min))
      (set-window-buffer (selected-window) (current-buffer))
      (let ((flash-multi-window nil)
            (flash-isearch-enabled t)
            (flash-isearch-trigger nil)
            (flash-labels "as")
            (flash-label-uppercase t)
            (isearch-case-fold-search t))
        (unwind-protect
            (progn
              (flash-isearch--start)
              (cl-letf (((symbol-function 'window-end) (lambda (&rest _) 7)))
                (flash-isearch--update "v"))
              (should-not (flash-find-match-by-label flash-isearch--state "a"))
              (should-not (flash-find-match-by-label flash-isearch--state "A"))
              (should (equal (mapcar #'flash-match-label
                                    (flash-state-matches flash-isearch--state))
                             '("s" "S"))))
          (flash-isearch--stop))))))

(ert-deftest flash-isearch-trigger-keeps-offscreen-conflicting-label-test ()
  "Explicit trigger mode can still use labels that extend offscreen text."
  (save-window-excursion
    (with-temp-buffer
      (insert "v1 v2\n")
      (dotimes (_ 200) (insert "padding\n"))
      (insert "va\n")
      (goto-char (point-min))
      (set-window-buffer (selected-window) (current-buffer))
      (let ((flash-multi-window nil)
            (flash-isearch-enabled t)
            (flash-isearch-trigger ";")
            (flash-labels "as")
            (flash-label-uppercase nil))
        (unwind-protect
            (progn
              (flash-isearch--start)
              (cl-letf (((symbol-function 'window-end) (lambda (&rest _) 7)))
                (flash-isearch--update "v"))
              (should (flash-find-match-by-label flash-isearch--state "a")))
          (flash-isearch--stop))))))

(provide 'flash-isearch-test)
;;; flash-isearch-test.el ends here
