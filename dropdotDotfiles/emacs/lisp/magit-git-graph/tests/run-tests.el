;;; run-tests.el --- Isolated local dependency bootstrap -*- lexical-binding: t; -*-
;; Usage: emacs -Q --batch -l /path/to/tests/run-tests.el
;; No user initialization or package downloads are performed.
(require 'cl-lib)
(let* ((tests (file-name-directory (or load-file-name buffer-file-name)))
       (extension (file-name-directory (directory-file-name tests)))
       (config (expand-file-name "../.." extension))
       (dependencies (or (getenv "MGG_DEPENDENCIES")
                         (expand-file-name "elpaca/builds" config)))
       (source (getenv "MGG_MAGIT_SOURCE")))
  (setq load-prefer-newer t)
  (unless (file-directory-p dependencies)
    (error "Set MGG_DEPENDENCIES to an installed-package directory (e.g. elpaca/builds)"))
  (setq load-path (append (and source (list (expand-file-name "lisp" source)))
                          (list extension)
                          (cl-remove-if-not #'file-directory-p
                                            (directory-files dependencies t "^[^.]"))
                          load-path))
  (require 'magit-git-graph)
  (message "Testing Magit from %s" (locate-library "magit-log"))
  (load (expand-file-name "magit-git-graph-tests.el" tests) nil t))
(ert-run-tests-batch-and-exit)
