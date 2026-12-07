;;; opencode-ide-mcp-http-server.el --- HTTP server for MCP tools  -*- lexical-binding: t; -*-

;; Copyright (C) 2025

;; Author: Yoav Orot
;; Keywords: ai, opencode, mcp, http

;; This file is not part of GNU Emacs.

;; This program is free software; you can redistribute it and/or modify
;; it under the terms of the GNU General Public License as published by
;; the Free Software Foundation, either version 3 of the License, or
;; (at your option) any later version.

;; This program is distributed in the hope that it will be useful,
;; but WITHOUT ANY WARRANTY; without even the implied warranty of
;; MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
;; GNU General Public License for more details.

;; You should have received a copy of the GNU General Public License
;; along with this program.  If not, see <https://www.gnu.org/licenses/>.

;;; Commentary:
;; MCP codecs and tool dispatch, using the built-in HTTP transport.
;;; Code:
(require 'json)
(require 'cl-lib)
(require 'opencode-ide-mcp-server)
(define-error 'json-rpc-error "JSON RPC error")
(defun opencode-ide-mcp-http-server--dispatch (method params)
  "Dispatch MCP method calls.
METHOD is the JSON-RPC method name.
PARAMS is the parameters alist."
  (pcase method
    ("initialize"
     (opencode-ide-mcp-http-server--handle-initialize params))
    ("tools/list"
     (opencode-ide-mcp-http-server--handle-tools-list params))
    ("ping" (make-hash-table :test 'equal))
    ("tools/call"
     (opencode-ide-mcp-http-server--handle-tools-call params))
    (_
     (signal 'json-rpc-error (list -32601 "Method not found")))))

(defun opencode-ide-mcp-http-server--handle-initialize (_params)
  "Handle the initialize method."
  `((protocolVersion . "2024-11-05")
    (capabilities . ((tools . ((listChanged . :json-false)))
                     (logging . ,(make-hash-table :test 'equal))))
    (serverInfo . ((name . "opencode-ide-mcp-tools")
                   (version . "0.1.0")))))

(defun opencode-ide-mcp-http-server--handle-tools-list (_params)
  "Handle the tools/list method."
  (let ((tools (mapcar (lambda (spec)
                         (opencode-ide-mcp-http-server--tool-to-mcp
                          (opencode-ide--normalize-tool-spec spec)))
                       opencode-ide-mcp-server-tools)))
    (opencode-ide-debug "MCP server returning %d tools" (length tools))
    (dolist (tool tools)
      (opencode-ide-debug "  Tool: %s" (alist-get 'name tool)))
    `((tools . ,tools))))

(defun opencode-ide-mcp-http-server--handle-tools-call (params)
  "Handle the tools/call method with PARAMS."
  (let* ((tool-name (alist-get 'name params))
         (tool-args (alist-get 'arguments params))
         ;; Find the tool spec by name, handling both formats
         (tool-spec (cl-find-if
                     (lambda (spec)
                       (let ((normalized (opencode-ide--normalize-tool-spec spec)))
                         (string= (or (plist-get normalized :name)
                                      (symbol-name (plist-get normalized :function)))
                                  tool-name)))
                     opencode-ide-mcp-server-tools)))

    (unless tool-spec
      (signal 'json-rpc-error (list -32602 (format "Unknown tool: %s" tool-name))))

    ;; Normalize the tool spec and extract function and args
    (let* ((normalized (opencode-ide--normalize-tool-spec tool-spec))
           (tool-function (plist-get normalized :function))
           (arg-specs (plist-get normalized :args))
           (args (opencode-ide-mcp-http-server--validate-args tool-args arg-specs)))

      ;; Call the function
      (condition-case err
          (let ((result (apply tool-function args)))
            `((content . (((type . "text")
                           (text . ,(opencode-ide-mcp-http-server--format-result result)))))))
        (quit
         `((content . (((type . "text")
                        (text . "Operation cancelled by user"))))))
        (error
         `((content . (((type . "text")
                        (text . ,(format "Error: %s" (error-message-string err))))))))))))

;;; Helper Functions

(defun opencode-ide-mcp-http-server--tool-to-mcp (tool-spec)
  "Convert TOOL-SPEC to MCP tool format.
TOOL-SPEC should already be normalized."
  (let* ((name (or (plist-get tool-spec :name)
                   (symbol-name (plist-get tool-spec :function))))
         (description (plist-get tool-spec :description))
         (args (plist-get tool-spec :args)))
    `((name . ,name)
      (description . ,description)
      (inputSchema . ((type . "object")
                      (properties . ,(opencode-ide-mcp-http-server--args-to-schema args))
                      (required . ,(opencode-ide-mcp-http-server--required-args args)))))))

(defun opencode-ide-mcp-http-server--args-to-schema (args)
  "Convert ARGS list to JSON Schema properties."
  (if args
      (let ((schema '()))
        (dolist (arg args (nreverse schema))
          (let* ((name (plist-get arg :name))
                 (type (plist-get arg :type))
                 (desc (plist-get arg :description))
                 (prop-schema `((type . ,(if (symbolp type)
                                             (symbol-name type)
                                           type)))))
            ;; Only add description if it's non-nil
            (when desc
              (setq prop-schema (append prop-schema `((description . ,desc)))))
            (push (cons (intern name) prop-schema) schema))))
    ;; Return empty hash table for no args (encodes as {} not [])
    (make-hash-table :test 'equal)))

(defun opencode-ide-mcp-http-server--required-args (args)
  "Extract required argument names from ARGS."
  (let ((required '()))
    (dolist (arg args)
      ;; In new format, args are required unless marked :optional t
      (unless (plist-get arg :optional)
        (push (plist-get arg :name) required)))
    ;; Return as a vector (JSON array) to ensure proper encoding
    (vconcat (nreverse required))))

(defun opencode-ide-mcp-http-server--validate-args (args arg-specs)
  "Validate and extract ARGS according to ARG-SPECS.
Returns a list of arguments in the correct order."
  (let ((result '()))
    (dolist (spec arg-specs (nreverse result))
      (let* ((name (plist-get spec :name))
             ;; In new format, args are required unless marked :optional t
             (optional (plist-get spec :optional))
             (value (alist-get (intern name) args)))
        (when (and (not optional) (not value))
          (signal 'json-rpc-error
                  (list -32602 (format "Missing required argument: %s" name))))
        (push value result)))))

(defun opencode-ide-mcp-http-server--format-result (result)
  "Format RESULT for display to OpenCode."
  (cond
   ((stringp result) result)
   ((listp result)
    (mapconcat (lambda (item)
                 (format "%s" item))
               result "\n"))
   (t (format "%s" result))))


(provide 'opencode-ide-mcp-http-server)
