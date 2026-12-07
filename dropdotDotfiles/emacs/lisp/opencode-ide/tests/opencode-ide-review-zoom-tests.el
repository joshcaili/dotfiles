;;; opencode-ide-review-zoom-tests.el --- Paired review zoom -*- lexical-binding: t; -*-
(require 'opencode-ide-review-display-tests)

(ert-deftest opencode-ide-review-zoom-both-directions-reset-and-alignment ()
  (opencode-ide-review-test "a\nb\n" "a\nnew\nb\n"
    (let ((generation (opencode-ide-review-display-state-generation state)))
      (with-current-buffer left (text-scale-increase 2))
      (should (= 2 (buffer-local-value 'text-scale-mode-amount right)))
      (should (> (opencode-ide-review-display-state-generation state) generation))
      (with-current-buffer right (text-scale-decrease 1))
      (should (= 1 (buffer-local-value 'text-scale-mode-amount left)))
      (with-current-buffer left (text-scale-set 1.5))
      (should (= 1.5 (buffer-local-value 'text-scale-mode-amount right)))
      (with-current-buffer right (text-scale-increase 0))
      (dolist (buffer (list left right))
        (should-not (buffer-local-value 'text-scale-mode buffer)))
      (should-not (with-current-buffer right buffer-read-only))
      (should (equal "a\nnew\nb\n" (with-current-buffer right (buffer-string)))))))

(ert-deftest opencode-ide-review-zoom-preserves-other-remappings-and-step ()
  (opencode-ide-review-test "a\n" "b\n"
    (with-current-buffer right
      (setq-local text-scale-mode-step 1.5)
      (face-remap-add-relative 'default :slant 'italic))
    (let ((remapping (with-current-buffer right (copy-tree face-remapping-alist))))
      (with-current-buffer left (text-scale-set 2))
      (should (= 1.5 (buffer-local-value 'text-scale-mode-step right)))
      (should (< (abs (- (expt (buffer-local-value 'text-scale-mode-step left) 2)
                          (with-current-buffer right (expt text-scale-mode-step text-scale-mode-amount)))) 0.00001))
      (with-current-buffer right (text-scale-mode -1))
      (should-not (buffer-local-value 'text-scale-mode left))
      (should (equal remapping (buffer-local-value 'face-remapping-alist right))))))

(ert-deftest opencode-ide-review-zoom-disabled-alignment-and-cleanup ()
  (opencode-ide-review-test "a\n" "b\n"
    (with-current-buffer control (opencode-ide-review-display-mode -1))
    (with-current-buffer right (text-scale-set 3))
    (should (= 3 (buffer-local-value 'text-scale-mode-amount left)))
    (with-current-buffer control (opencode-ide-review-display--cleanup))
    (with-current-buffer right (text-scale-set 1))
    (should (= 3 (buffer-local-value 'text-scale-mode-amount left))))
  (let ((opencode-ide-review-display-enabled nil))
    (save-window-excursion
      (let ((left (generate-new-buffer " *zoom default A*"))
            (right (generate-new-buffer " *zoom default B*"))
            (control (generate-new-buffer " *zoom default control*")))
        (unwind-protect
            (progn
              (with-current-buffer left (text-scale-set 2))
              (with-current-buffer control
                (setq-local ediff-buffer-A left ediff-buffer-B right ediff-3way-job nil)
                (opencode-ide-review-display-attach control))
              (should (= 2 (buffer-local-value 'text-scale-mode-amount right))))
          (dolist (buffer (list control left right)) (kill-buffer buffer)))))))

(ert-deftest opencode-ide-review-zoom-shared-source-without-control-or-foreign-buffers ()
  (opencode-ide-review-test "a\n" "b\n"
    (let ((control2 (generate-new-buffer " *zoom sibling control*"))
          (proposal2 (generate-new-buffer " *zoom sibling B*"))
          (unrelated (generate-new-buffer " *zoom unrelated*")))
      (unwind-protect
          (progn
            (with-current-buffer control2
              (setq-local ediff-buffer-A left ediff-buffer-B proposal2 ediff-3way-job nil)
              (opencode-ide-review-display-attach control2))
            (with-current-buffer right (text-scale-set 2))
            (should (= 2 (buffer-local-value 'text-scale-mode-amount proposal2)))
            (should-not (buffer-local-value 'text-scale-mode control))
            (should-not (buffer-local-value 'text-scale-mode unrelated))
            (with-current-buffer unrelated (text-scale-set -2))
            (should (= 2 (buffer-local-value 'text-scale-mode-amount right)))
            (with-current-buffer control (text-scale-set 1))
            (should (= 2 (buffer-local-value 'text-scale-mode-amount right)))
            (kill-buffer control2)
            (with-current-buffer right (text-scale-set 3))
            (should (= 2 (buffer-local-value 'text-scale-mode-amount proposal2)))
            (should (= 3 (buffer-local-value 'text-scale-mode-amount left))))
        (dolist (buffer (list control2 proposal2 unrelated))
          (when (buffer-live-p buffer) (kill-buffer buffer)))))))

(provide 'opencode-ide-review-zoom-tests)
