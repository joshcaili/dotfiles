;;; opencode-ide-shared-tests.el -*- lexical-binding: t; -*-
(add-to-list 'load-path (file-name-directory (or load-file-name buffer-file-name)))
(require 'opencode-ide-core-tests)
(require 'opencode-ide-protocol-tests)
(require 'opencode-ide-client-tests)
(require 'opencode-ide-event-tests)
(require 'opencode-ide-state-tests)
(require 'opencode-ide-session-tests)
(require 'opencode-ide-context-tests)
