;;; evil-motion-trainer-local-test.el --- Trainer command-loop tests -*- lexical-binding: t; -*-
(require 'ert)
(require 'evil-motion-trainer-local)

(defmacro my/trainer-test-buffer (&rest body)
  (declare (indent 0))
  `(save-window-excursion
     (with-temp-buffer
       (switch-to-buffer (current-buffer))
       (insert (make-string 200 ?x) "\n")
       (dotimes (_ 60) (insert "another line\n"))
       (goto-char (point-min))
       (evil-local-mode 1)
       (evil-normal-state)
       (evil-motion-trainer-mode 1)
       (let ((evil-motion-trainer-threshold 14)
             (last-command nil))
         ,@body))))

(ert-deftest my/trainer-exact-limit-at-any-speed ()
  (my/trainer-test-buffer
    (execute-kbd-macro (make-string 14 ?j))
    (should (= (line-number-at-pos) 15))
    (execute-kbd-macro "jj")
    (should (= (line-number-at-pos) 15))
    (should (= my/evil-motion-trainer-count 16))))

(ert-deftest my/trainer-counted-motion-bypasses-and-resets ()
  (my/trainer-test-buffer
    (execute-kbd-macro (make-string 15 ?j))
    (execute-kbd-macro "10jj")
    (should (= (line-number-at-pos) 26))
    (should (= my/evil-motion-trainer-count 1))))

(ert-deftest my/trainer-direction-and-other-command-reset ()
  (my/trainer-test-buffer
    (execute-kbd-macro (make-string 15 ?j))
    (execute-kbd-macro "k")
    (should (= (line-number-at-pos) 14))
    (execute-kbd-macro "j")
    (should (= (line-number-at-pos) 15))
    (execute-kbd-macro "w")
    (should (= my/evil-motion-trainer-count 0))))

(ert-deftest my/trainer-disabled-and-programmatic-motions-work ()
  (my/trainer-test-buffer
    (execute-kbd-macro (make-string 15 ?j))
    (evil-next-line 1)
    (should (= (line-number-at-pos) 16))
    (evil-motion-trainer-mode -1)
    (execute-kbd-macro "jj")
    (should (= (line-number-at-pos) 18))))

(ert-deftest my/trainer-horizontal-recursion-counts-one-key ()
  (my/trainer-test-buffer
    (execute-kbd-macro (make-string 14 ?l))
    (should (= (current-column) 14))
    (execute-kbd-macro "ll")
    (should (= (current-column) 14))))

(ert-deftest my/trainer-visual-arrows-and-buffer-local-counts ()
  (my/trainer-test-buffer
    (let ((evil-motion-trainer-threshold 2))
      (evil-local-set-key 'normal (kbd "<down>") #'evil-next-visual-line)
      (execute-kbd-macro (kbd "<down> <down> <down>"))
      (should (= (line-number-at-pos) 3))
      (with-temp-buffer
        (should (= my/evil-motion-trainer-count 0))))))

(ert-deftest my/trainer-no-alternative-and-reload-safe ()
  (my/trainer-test-buffer
    (let ((evil-motion-trainer-threshold 0)
          (old (get 'evil-next-line 'emt--alts)))
      (unwind-protect
          (progn
            (put 'evil-next-line 'emt--alts '(missing-command))
            (my/evil-motion-trainer-install)
            (my/evil-motion-trainer-install)
            (execute-kbd-macro "j")
            (should (= (line-number-at-pos) 1))
            (should-not (advice-member-p #'emt--maybe-block-motion
                                        'evil-next-line)))
        (put 'evil-next-line 'emt--alts old)))))

(ert-deftest my/trainer-count-prefix-works-with-zero-limit ()
  (my/trainer-test-buffer
    (let ((evil-motion-trainer-threshold 0))
      (execute-kbd-macro "1j10j")
      (should (= (line-number-at-pos) 12))
      (should (= my/evil-motion-trainer-count 0)))))
