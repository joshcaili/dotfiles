;;; image-avif-support-test.el --- AVIF detection regressions -*- lexical-binding: t; -*-

(require 'ert)
(require 'cl-lib)
(require 'image-avif-support)

(defmacro my/image-avif-test--with-tables (&rest body)
  "Run BODY with isolated image detection tables."
  (declare (indent 0))
  `(let ((image-type-header-regexps nil)
         (image-type-file-name-regexps nil)
         (image-file-name-extensions nil)
         (auto-mode-alist nil)
         (auto-image-file-mode nil)
         (image-types '(heic avif png)))
     ,@body))

(ert-deftest my/image-avif-recognizes-headers-files-and-memory-data ()
  (my/image-avif-test--with-tables
    (cl-letf (((symbol-function 'image-type-available-p)
               (lambda (type) (eq type 'heic))))
      (should (eq (my/image-enable-avif) 'heic))
      (let ((header (unibyte-string 0 0 0 28 102 116 121 112 97 118 105 102
                                   0 0 0 0 109 105 102 49 97 118 105 102
                                   109 105 97 102))
            (file (make-temp-file "avif-header-")))
        (unwind-protect
            (progn
              (let ((coding-system-for-write 'no-conversion))
                (write-region header nil file nil 'silent))
              (should (eq (image-type-from-file-header file) 'heic))
              (should (eq (image-type header nil t) 'heic))
              (should (eq (image-type file) 'heic))
              (should (eq (plist-get (cdr (create-image file)) :type) 'heic))
              (should (eq (plist-get (cdr (create-image header nil t)) :type) 'heic))
              (should-not (image-type-from-data "not an AVIF image")))
          (delete-file file))))))

(ert-deftest my/image-avif-registers-extensions-and-image-mode ()
  (my/image-avif-test--with-tables
    (cl-letf (((symbol-function 'image-type-available-p)
               (lambda (type) (eq type 'heic))))
      (my/image-enable-avif)
      (dolist (name '("photo.avif" "photo.AVIF" "photo.AvIf"))
        (should (eq (image-supported-file-p name) 'heic))
        (should (eq (assoc-default name auto-mode-alist #'string-match-p)
                    'image-mode)))
      (should (member "avif" image-file-name-extensions))
      (should-not (image-supported-file-p "photo.avif.txt")))))

(ert-deftest my/image-avif-prefers-dedicated-decoder-and-preserves-existing-rules ()
  (my/image-avif-test--with-tables
    (let ((existing '("\\`....ftypavif" . avif)))
      (setq image-type-header-regexps (list existing))
      (cl-letf (((symbol-function 'image-type-available-p)
                 (lambda (type) (memq type '(avif heic)))))
        (should (eq (my/image-enable-avif) 'avif))
        (my/image-enable-avif)
        (should (equal image-type-header-regexps (list existing)))
        (should (= (length image-type-file-name-regexps) 1))
        (should (= (length auto-mode-alist) 1))
        (should (= (length image-file-name-extensions) 1))
        (should (eq (image-supported-file-p "photo.avif") 'avif))))))

(ert-deftest my/image-avif-does-not-register-an-unavailable-decoder ()
  (my/image-avif-test--with-tables
    (cl-letf (((symbol-function 'image-type-available-p) (lambda (_) nil)))
      (should-not (my/image-enable-avif))
      (should-not image-type-header-regexps)
      (should-not image-type-file-name-regexps)
      (should-not image-file-name-extensions)
      (should-not auto-mode-alist))))

(ert-deftest my/image-avif-refreshes-an-active-image-file-handler ()
  (my/image-avif-test--with-tables
    (let ((auto-image-file-mode t)
          (file-name-handler-alist nil))
      (cl-letf (((symbol-function 'image-type-available-p)
                 (lambda (type) (eq type 'heic))))
        (my/image-enable-avif)
        (let ((handler (rassq 'image-file-handler file-name-handler-alist)))
          (should handler)
          (should (string-match-p (car handler) "photo.avif")))
        (should auto-image-file-mode)))))

(provide 'image-avif-support-test)
;;; image-avif-support-test.el ends here
