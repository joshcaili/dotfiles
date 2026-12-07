(with-temp-buffer
  (emacs-lisp-mode)
  (insert "(defun foo ()\n  (message \"hello\")\n  (+ 1 2))\n")
  (evil-mode 1)
  
  (defun my/evil-move-visual-down ()
    (interactive)
    (let ((count (prefix-numeric-value current-prefix-arg)))
      (drag-stuff-down count)
      (indent-region (region-beginning) (region-end))))

  (evil-define-key 'visual 'global
    "J" #'my/evil-move-visual-down)
  
  (goto-char (point-min))
  (evil-visual-line)
  (next-line 1)
  (execute-kbd-macro (kbd "J"))
  (print (buffer-string)))
