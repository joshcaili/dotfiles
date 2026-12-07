;;; evil-motion-trainer-local.el --- Exact command counting for the trainer -*- lexical-binding: t; -*-

;; Local integration: retain upstream modes and suggestion APIs, replacing
;; timing-based motion advice with command-loop accounting.

(require 'evil-motion-trainer)
(require 'evil)

(defcustom evil-motion-trainer-threshold 14
  "Number of consecutive uncounted motions permitted before blocking.
For example, 14 permits fourteen presses and blocks the fifteenth.
An explicit prefix count, a different command, or disabling the mode resets
training.  Only Evil normal, motion, and visual states are trained."
  :type 'natnum
  :group 'evil-motion-trainer)

(defvar-local my/evil-motion-trainer-count 0)
(defvar-local my/evil-motion-trainer-command nil)
(defvar my/evil-motion-trainer-last-buffer nil)
(defvar my/evil-motion-trainer-blocked-command nil)
(defvar my/evil-motion-trainer-blocked-buffer nil)

(defun my/evil-motion-trainer-reset ()
  "Reset training in the current buffer."
  (setq my/evil-motion-trainer-count 0
        my/evil-motion-trainer-command nil))

(defun my/evil-motion-trainer-after-command ()
  "Clear the block so programmatic motions are never affected."
  (setq my/evil-motion-trainer-blocked-command nil
        my/evil-motion-trainer-blocked-buffer nil))

(defun my/evil-motion-trainer-before-command ()
  "Count each user command once, independently of speed and recursion."
  (my/evil-motion-trainer-after-command)
  (if (and evil-motion-trainer-mode
           (memq evil-state '(normal motion visual))
           (memq this-command emt--commands))
      (progn
        (setq my/evil-motion-trainer-count
              (if (and (eq (current-buffer) my/evil-motion-trainer-last-buffer)
                       (eq this-command my/evil-motion-trainer-command))
                  (1+ my/evil-motion-trainer-count)
                1)
              my/evil-motion-trainer-command this-command)
        (when (> my/evil-motion-trainer-count evil-motion-trainer-threshold)
          (setq my/evil-motion-trainer-blocked-command this-command
                my/evil-motion-trainer-blocked-buffer (current-buffer))))
    (my/evil-motion-trainer-reset))
  (setq my/evil-motion-trainer-last-buffer (current-buffer)))

(defun my/evil-motion-trainer-message ()
  "Suggest an available bound alternative, or a counted motion."
  (let* ((alternative
          (cl-find-if (lambda (command)
                        (and (commandp command)
                             (where-is-internal command nil t)))
                      (get this-command 'emt--alts)))
         (key (and alternative (where-is-internal alternative nil t)))
         (text (if alternative
                   (format "Motion limit (%d). Try %s (%s) or a counted motion."
                           evil-motion-trainer-threshold alternative
                           (key-description key))
                 (format "Motion limit (%d). Try a counted motion, search, or a word jump."
                         evil-motion-trainer-threshold))))
    (if evil-motion-trainer-super-annoying-mode
        (let ((buffer (get-buffer-create "Evil motion trainer")))
          (with-current-buffer buffer
            (goto-char (point-max))
            (insert text "\n"))
          (display-buffer buffer))
      (message "%s" text))))

(defun my/evil-motion-trainer-motion (original &rest args)
  "Block ORIGINAL only when the command loop marked this motion.
ARGS, including Evil's numeric counts, otherwise pass through unchanged."
  ;; Evil resolves digit prefixes after pre-command hooks.  Its motions
  ;; receive nil for an uncounted press and a number for an explicit count.
  (when (numberp (car args))
    (my/evil-motion-trainer-reset)
    (my/evil-motion-trainer-after-command))
  (if (and evil-motion-trainer-mode
           (eq this-command my/evil-motion-trainer-blocked-command)
           (eq (current-buffer) my/evil-motion-trainer-blocked-buffer))
      (progn (my/evil-motion-trainer-message) nil)
    (apply original args)))

(defun my/evil-motion-trainer-install ()
  "Replace upstream advice idempotently, including on config reload."
  (dolist (command emt--commands)
    (advice-remove command #'emt--maybe-block-motion)
    (advice-add command :around #'my/evil-motion-trainer-motion))
  (add-hook 'pre-command-hook #'my/evil-motion-trainer-before-command)
  (add-hook 'post-command-hook #'my/evil-motion-trainer-after-command)
  (add-hook 'evil-motion-trainer-mode-hook #'my/evil-motion-trainer-reset)
  (dolist (buffer (buffer-list))
    (with-current-buffer buffer (my/evil-motion-trainer-reset)))
  (setq my/evil-motion-trainer-last-buffer nil)
  (my/evil-motion-trainer-after-command))

(my/evil-motion-trainer-install)

(provide 'evil-motion-trainer-local)
;;; evil-motion-trainer-local.el ends here
