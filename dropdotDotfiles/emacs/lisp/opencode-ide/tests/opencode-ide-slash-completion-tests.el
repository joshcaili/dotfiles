;;; opencode-ide-slash-completion-tests.el --- Slash completion ownership -*- lexical-binding: t; -*-
;; SPDX-License-Identifier: GPL-3.0-or-later
(require 'opencode-ide-native-tests)

(ert-deftest opencode-ide-slash-completion-no-dictionary-fallback ()
  (opencode-ide-native-test
    (let ((evil-local-mode nil) fallback-called)
      (dolist (text '("/v" "/ver" "/verbose" "/verboseness" "Explain /ver"))
        (opencode-ide-prompt-replace text)
        (setq fallback-called nil)
        (let* ((completion-at-point-functions
                (list #'opencode-ide-completion-at-point
                      (lambda ()
                        (setq fallback-called t)
                        (list (save-excursion (skip-chars-backward "a-z") (point))
                              (point) '("verbose" "verboseness")))))
               (capf (run-hook-wrapped 'completion-at-point-functions #'completion--capf-wrapper 'all)))
          (should capf)
          (should-not fallback-called)
          (should (eq (plist-get (nthcdr 4 capf) :exclusive) t))
          (let ((candidates (all-completions "v" (nth 3 capf))))
            (should-not (member "verbose" candidates))
            (should-not (member "verboseness" candidates))))))))

(ert-deftest opencode-ide-slash-completion-keeps-local-and-backend-commands ()
  (opencode-ide-native-test
    (let ((evil-local-mode nil))
      (cl-letf (((symbol-function 'opencode-ide-catalog-items)
                 (lambda (_instance kind)
                   (when (equal kind "command") '((:name "review" :description "Review changes"))))))
        (opencode-ide-prompt-replace "/")
        (let* ((capf (opencode-ide-completion-at-point))
               (candidates (all-completions "" (nth 2 capf))))
          (should (member "review" candidates))
          (dolist (entry opencode-ide-completion-local)
            (should (commandp (cdr entry)))
            (should (member (car entry) candidates)))
          (should-not (member "verbose" candidates))
          (should-not (member "verboseness" candidates)))))))

(ert-deftest opencode-ide-slash-completion-leaves-ordinary-text-to-other-sources ()
  (opencode-ide-native-test
    (let ((evil-local-mode nil) fallback-called)
      (opencode-ide-prompt-replace "ordinary")
      (let* ((completion-at-point-functions
              (list #'opencode-ide-completion-at-point
                    (lambda ()
                      (setq fallback-called t)
                      (list opencode-ide-prompt-start (point) '("ordinary")))))
             (capf (run-hook-wrapped 'completion-at-point-functions #'completion--capf-wrapper 'all)))
        (should capf)
        (should fallback-called)))))

(provide 'opencode-ide-slash-completion-tests)
