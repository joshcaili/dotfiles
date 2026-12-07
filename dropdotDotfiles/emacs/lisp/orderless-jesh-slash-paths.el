;;; orderless-jesh-slash-paths.el --- Slash-aware Orderless path matching -*- lexical-binding: t; -*-

;;; Commentary:

;; Completion style `orderless-jesh-slash-paths' (also known as
;; orderlessJeshSlashPaths): slash-delimited query components must match
;; path levels in order.  A query component may skip candidate path
;; components, but it cannot move backwards.  Match spans reuse Orderless's
;; built-in `orderless-match-face-*' faces.
;;
;; Selected dynamically by DF Orderless pickers via
;; `dforderless-picker-ui-call'.

;;; Code:

(require 'cl-lib)
(require 'orderless)

(defun orderless-jesh-slash-paths--face (idx)
  "Safely fetch the Orderless match face for IDX."
  (let ((faces (if (boundp 'orderless-match-faces)
                   orderless-match-faces
                 '(font-lock-keyword-face font-lock-variable-name-face
                   font-lock-type-face font-lock-constant-face))))
    (if (vectorp faces)
        (aref faces (mod idx (length faces)))
      (nth (mod idx (length faces)) faces))))

(defun orderless-jesh-slash-paths--level-match-p (query-regexes candidate-level)
  "Return non-nil when QUERY-REGEXES all match CANDIDATE-LEVEL."
  (cl-every
   (lambda (regex)
     (let ((case-fold-search t))
       (string-match-p regex candidate-level)))
   query-regexes))

(defun orderless-jesh-slash-paths--match-indices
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
            (when (orderless-jesh-slash-paths--level-match-p
                   query-regexes (car candidate-levels))
              (push candidate-index indices)
              (setq found t))
            (setq candidate-levels (cdr candidate-levels)
                  candidate-index (1+ candidate-index)))
          (unless found
            (throw 'no-match nil))))
      (nreverse indices))))

(defun orderless-jesh-slash-paths-match-p (query-levels candidate-levels)
  "Return non-nil when QUERY-LEVELS occur in order in CANDIDATE-LEVELS."
  (and (orderless-jesh-slash-paths--match-indices
        query-levels candidate-levels)
       t))

(defun orderless-jesh-slash-paths-highlight (query-levels candidate)
  "Apply Orderless match faces for QUERY-LEVELS to CANDIDATE."
  (let* ((result (copy-sequence candidate))
         (candidate-levels (split-string candidate "/" nil))
         (indices (orderless-jesh-slash-paths--match-indices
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
                (orderless-jesh-slash-paths--face face-index)
                nil result)))
           (cl-incf face-index))))
     query-levels indices)
    result))

(defun orderless-jesh-slash-paths-all-completions (string table predicate point)
  "Return path-aware Orderless completions for STRING from TABLE."
  (let* ((query-levels
          (mapcar (lambda (level) (cdr (orderless-compile level)))
                  (split-string string "/" nil)))
         (matches nil))
    (dolist (candidate (all-completions "" table predicate))
      (let ((candidate-levels (split-string candidate "/" nil)))
        (when (orderless-jesh-slash-paths-match-p query-levels candidate-levels)
          (push (orderless-jesh-slash-paths-highlight query-levels candidate)
                matches))))
    (when matches
      (nconc (nreverse matches) 0))))

(defun orderless-jesh-slash-paths-try-completion (string table predicate point)
  "Required `try-completion' function for the slash-path completion style."
  (let ((all (orderless-jesh-slash-paths-all-completions
              string table predicate point)))
    (if all
        (if (eq 0 (cdr all)) t (cons string point))
      nil)))

(add-to-list 'completion-styles-alist
             '(orderless-jesh-slash-paths
               orderless-jesh-slash-paths-try-completion
               orderless-jesh-slash-paths-all-completions
               "Slash-delimited path Orderless matching (orderlessJeshSlashPaths)."))

(provide 'orderless-jesh-slash-paths)
;;; orderless-jesh-slash-paths.el ends here
