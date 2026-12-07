;;; consult-move-orderless-path.el --- Path-aware matching for Consult move -*- lexical-binding: t; -*-

;;; Commentary:

;; This completion style matches slash-delimited path components in order.  A
;; query component may skip candidate path components, but it cannot move
;; backwards.  The style is selected only by Consult move's dynamic scope.

;;; Code:

(require 'cl-lib)
(require 'orderless)

(defun consult-move-orderless-path--face (idx)
  "Safely fetch the Orderless match face for IDX."
  (let ((faces (if (boundp 'orderless-match-faces)
                   orderless-match-faces
                 '(font-lock-keyword-face font-lock-variable-name-face
                   font-lock-type-face font-lock-constant-face))))
    (if (vectorp faces)
        (aref faces (mod idx (length faces)))
      (nth (mod idx (length faces)) faces))))

(defun consult-move-orderless-path--level-match-p (query-regexes candidate-level)
  "Return non-nil when QUERY-REGEXES all match CANDIDATE-LEVEL."
  (cl-every
   (lambda (regex)
     (let ((case-fold-search t))
       (string-match-p regex candidate-level)))
   query-regexes))

(defun consult-move-orderless-path--match-indices
    (query-levels candidate-levels)
  "Return ordered CANDIDATE-LEVELS indices matched by QUERY-LEVELS.
Candidate levels may be skipped between query levels.  Return nil when the
complete query cannot be matched in order."
  (let ((candidate-index 0)
        indices)
    (catch 'no-match
      (dolist (query-regexes query-levels)
        (let (found)
          (while (and candidate-levels (not found))
            (when (consult-move-orderless-path--level-match-p
                   query-regexes (car candidate-levels))
              (push candidate-index indices)
              (setq found t))
            (setq candidate-levels (cdr candidate-levels)
                  candidate-index (1+ candidate-index)))
          (unless found
            (throw 'no-match nil))))
      (nreverse indices))))

(defun consult-move-orderless-path-match-p (query-levels candidate-levels)
  "Return non-nil when QUERY-LEVELS occur in order in CANDIDATE-LEVELS."
  (and (consult-move-orderless-path--match-indices
        query-levels candidate-levels)
       t))

(defun consult-move-orderless-path-highlight (query-levels candidate)
  "Apply Orderless match faces for QUERY-LEVELS to CANDIDATE."
  (let* ((result (copy-sequence candidate))
         (candidate-levels (split-string candidate "/" nil))
         (indices (consult-move-orderless-path--match-indices
                   query-levels candidate-levels)))
    (cl-mapc
     (lambda (query-regexes candidate-index)
       (let ((candidate-level (nth candidate-index candidate-levels))
             (char-offset
              (cl-loop for level in candidate-levels
                       repeat candidate-index
                       sum (1+ (length level))))
             (face-index 0))
         (dolist (regex query-regexes)
           (let ((case-fold-search t))
             (when (string-match regex candidate-level)
               (add-face-text-property
                (+ char-offset (match-beginning 0))
                (+ char-offset (match-end 0))
                (consult-move-orderless-path--face face-index)
                nil result)))
           (cl-incf face-index))))
     query-levels indices)
    result))

(defun consult-move-orderless-path-all-completions (string table predicate point)
  "Return path-aware Orderless completions for STRING from TABLE."
  (let* ((query-levels
          (mapcar (lambda (level) (cdr (orderless-compile level)))
                  (split-string string "/" nil)))
         (matches nil))
    (dolist (candidate (all-completions "" table predicate))
      (let ((candidate-levels (split-string candidate "/" nil)))
        (when (consult-move-orderless-path-match-p query-levels candidate-levels)
          (push (consult-move-orderless-path-highlight query-levels candidate)
                matches))))
    (when matches
      (nconc (nreverse matches) 0))))

(defun consult-move-orderless-path-try-completion (string table predicate point)
  "Required `try-completion' function for the Consult move completion style."
  (let ((all (consult-move-orderless-path-all-completions
              string table predicate point)))
    (if all
        (if (eq 0 (cdr all)) t (cons string point))
      nil)))

(add-to-list 'completion-styles-alist
             '(consult-move-orderless-path
               consult-move-orderless-path-try-completion
               consult-move-orderless-path-all-completions
               "Path-component aware Orderless matching for Consult move."))

(provide 'consult-move-orderless-path)
;;; consult-move-orderless-path.el ends here
