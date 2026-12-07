;; Startup Benchmarking so I could optimize lazyloading (comment out to disable)
;;(add-to-list 'load-path (expand-file-name "lisp" user-emacs-directory))
;;(require 'startup-benchmark)

(setq package-enable-at-startup nil)

;; Silence native compilation warnings from popping up
(setq native-comp-async-report-warnings-errors 'silent)

;; Temporarily maximize garbage collection during startup to prevent GC pauses
(setq gc-cons-threshold most-positive-fixnum)

;; Prevent unneeded UI elements from drawing initially to avoid screen flickering, i turn them off at the end anyway, this prevents it from loading to begin with
(push '(menu-bar-lines . 0) default-frame-alist)
(push '(tool-bar-lines . 0) default-frame-alist)
(push '(vertical-scroll-bars . nil) default-frame-alist)

;; Start maximized natively to avoid a resize flicker
(push '(fullscreen . maximized) default-frame-alist)