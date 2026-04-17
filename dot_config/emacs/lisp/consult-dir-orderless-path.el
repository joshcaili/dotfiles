;;; consult-dir-orderless-path.el --- Path-component aware orderless matching -*- lexical-binding: t -*-

;; Problem Being Solved:
;; By default, Orderless splits a query by spaces first. It has no inherent understanding
;; of path hierarchies (like `/`). When you type `House/base fl/` into `consult-dir`,
;; Orderless treats this as two completely independent search regexes: `House/base` and `fl/`.
;; It then checks if those components exist *anywhere* in the candidate string.
;; Because `consult-dir` provides long, flat paths as candidates (e.g. `House/floor0basement/CornerRoom/ShelfLevel1/`),
;; Orderless happily finds `House/base` matching `House/...basement` and `fl/` matching `ShelfLevel1/`.
;; 
;; This is fundamentally flawed if you want space-separated words to only match within the SAME path folder.
;; A custom Orderless dispatcher cannot fix this because dispatchers only see the individual chunks
;; *after* the space-split has already occurred—they have no awareness of the surrounding `/` boundaries.
;; 
;; The Solution:
;; To enforce path boundaries, the matching logic must:
;; 1. Split the query by `/` FIRST.
;; 2. Split the candidate by `/`.
;; 3. Apply standard Orderless matching individually per corresponding path level.
;;
;; This requires a custom Emacs completion style. Because `consult-dir` uses `completing-read`,
;; we can dynamically bind `completion-styles` around `consult-dir--pick` so that this custom style
;; is ONLY active for `consult-dir`. Your normal `M-x` and `find-file` remain completely unaffected.

(require 'cl-lib)
(require 'orderless)
(require 'consult-dir)

(defun consult-dir-orderless-path--face (idx)
  "Safely fetch the orderless match face for a given index."
  (let ((faces (if (boundp 'orderless-match-faces)
                   orderless-match-faces
                 '(font-lock-keyword-face font-lock-variable-name-face
                   font-lock-type-face font-lock-constant-face))))
    (if (vectorp faces)
        (aref faces (mod idx (length faces)))
      (nth (mod idx (length faces)) faces))))

(defun consult-dir-orderless-path-match-p (query-levels c-levels)
  "Return t if QUERY-LEVELS Orderless-match a contiguous sequence of C-LEVELS."
  (let ((q-len (length query-levels))
        (c-len (length c-levels))
        (matched nil))
    (cl-loop for start from 0 to (max 0 (- c-len q-len))
             until matched
             do (setq matched
                      (cl-every (lambda (q-regexes c-level)
                                  (cl-every (lambda (regex)
                                              (let ((case-fold-search t))
                                                (string-match-p regex c-level)))
                                            q-regexes))
                                query-levels
                                (nthcdr start c-levels))))
    matched))

(defun consult-dir-orderless-path-highlight (query-levels cand-str)
  "Propertize CAND-STR with Orderless faces per matched path level."
  (let ((cand (copy-sequence cand-str))
        (c-levels (split-string cand-str "/" nil))
        (q-len (length query-levels))
        (c-len (length (split-string cand-str "/" nil)))
        (match-start nil))
    
    ;; Locate the exact sequence match again to apply highlights
    (cl-loop for start from 0 to (max 0 (- c-len q-len))
             until match-start
             do (when (cl-every (lambda (q-regexes c-level)
                                  (cl-every (lambda (regex)
                                              (let ((case-fold-search t))
                                                (string-match-p regex c-level)))
                                            q-regexes))
                                query-levels
                                (nthcdr start c-levels))
                  (setq match-start start)))
                  
    (when match-start
      (let ((char-offset 0))
        (cl-loop for i from 0 to (1- c-len)
                 for c-level in c-levels
                 do
                 (when (and (>= i match-start) (< i (+ match-start q-len)))
                   (let ((q-regexes (nth (- i match-start) query-levels))
                         (face-idx 0))
                     (dolist (regex q-regexes)
                       (let ((case-fold-search t))
                         (when (string-match regex c-level)
                           (add-face-text-property
                            (+ char-offset (match-beginning 0))
                            (+ char-offset (match-end 0))
                            (consult-dir-orderless-path--face face-idx)
                            t cand)))
                       (cl-incf face-idx))))
                 ;; Advance offset past the component and the trailing "/"
                 (cl-incf char-offset (1+ (length c-level))))))
    cand))

(defun consult-dir-orderless-path-all-completions (string table pred point)
  "Custom completion logic that splits by '/' then applies Orderless."
  (let* (;; Compile each slash-delimited level using Orderless
         (query-levels (mapcar (lambda (s) (cdr (orderless-compile s)))
                               (split-string string "/" nil)))
         ;; Get all raw candidates
         (cands (all-completions "" table pred))
         (matches nil))
    (dolist (cand cands)
      (let ((c-levels (split-string cand "/" nil)))
        (when (consult-dir-orderless-path-match-p query-levels c-levels)
          (push (consult-dir-orderless-path-highlight query-levels cand) matches))))
    (when matches
      ;; Emacs completion styles require appending a 0 base size
      (nconc (nreverse matches) 0))))

(defun consult-dir-orderless-path-try-completion (string table pred point)
  "Required try-completion function for the style."
  (let ((all (consult-dir-orderless-path-all-completions string table pred point)))
    (if all
        (if (eq 0 (cdr all)) t (cons string point))
      nil)))

;; Register the custom completion style
(add-to-list 'completion-styles-alist
             '(consult-dir-orderless-path
               consult-dir-orderless-path-try-completion
               consult-dir-orderless-path-all-completions
               "Path-component aware Orderless matching."))

;; Force `consult-dir` to use this style exclusively
(advice-add 'consult-dir--pick :around
            (lambda (orig &rest args)
              (let ((completion-styles '(consult-dir-orderless-path)))
                (apply orig args))))

(provide 'consult-dir-orderless-path)
;;; consult-dir-orderless-path.el ends here
