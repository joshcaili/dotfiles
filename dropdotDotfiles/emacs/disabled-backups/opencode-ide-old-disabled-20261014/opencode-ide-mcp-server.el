;;; opencode-ide-mcp-server.el --- MCP tools server for OpenCode IDE  -*- lexical-binding: t; -*-

;; Copyright (C) 2025

;; Author: Yoav Orot
;; Keywords: ai, opencode, mcp, tools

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

;; This module provides an MCP tools server that exposes Emacs functions
;; to OpenCode.  Alongside the editor state bridge,
;; this uses HTTP/Streamable HTTP transport and provides access to
;; general Emacs functionality like xref, project navigation, etc.
;;
;; The server lifecycle is managed automatically:
;; - Starts when the first OpenCode session begins
;; - Stops when the last OpenCode session ends

;;; Code:

(require 'cl-lib)
(require 'json)
(require 'opencode-ide-debug)
(declare-function opencode-ide-mcp-server--start-server "opencode-ide-v2" ())
(declare-function opencode-ide-mcp-server--server-alive-p "opencode-ide-v2" ())

;; Forward declarations
(declare-function ws-process "web-server" (server))
(declare-function opencode-ide-mcp-http-server-start "opencode-ide-mcp-http-server" (&optional port))
(declare-function opencode-ide-mcp-http-server-stop "opencode-ide-mcp-http-server" (server))

;;; Customization

(defgroup opencode-ide-mcp-server nil
  "MCP tools server settings for OpenCode IDE."
  :group 'opencode-ide
  :prefix "opencode-ide-mcp-server-")

(defcustom opencode-ide-enable-mcp-server nil
  "Enable MCP tools server for exposing Emacs functions to OpenCode.
When enabled, a separate MCP server will be started to provide
OpenCode with access to configured Emacs functions."
  :type 'boolean
  :group 'opencode-ide-mcp-server)

(defcustom opencode-ide-mcp-server-port nil
  "Port for the MCP tools server.
If nil, a random available port will be selected automatically."
  :type '(choice (const :tag "Auto-select" nil)
                 (integer :tag "Fixed port"))
  :group 'opencode-ide-mcp-server)

(defcustom opencode-ide-mcp-server-tools nil
  "Alist of Emacs functions to expose via MCP tools server.
Each entry is (FUNCTION . PLIST) where PLIST contains:
  :description - Human-readable description of the function
  :parameters - List of parameter specifications, each with:
    :name - Parameter name
    :type - Parameter type (string, number, boolean)
    :required - Whether parameter is required
    :description - Parameter description"
  :type '(alist :key-type symbol
                :value-type (plist :key-type keyword
                                   :value-type sexp))
  :group 'opencode-ide-mcp-server)

;;; State Management

(defvar opencode-ide-mcp-server--server nil
  "The MCP tools server process.")

(defvar opencode-ide-mcp-server--port nil
  "The port the MCP tools server is running on.")

(defvar opencode-ide-mcp-server--sessions (make-hash-table :test 'equal)
  "Hash table mapping session IDs to session contexts.
Each entry contains a plist with session information:
  :project-dir - The project directory for the session
  :buffer - The OpenCode buffer
  :start-time - When the session was started")

(defvar opencode-ide-mcp-server--current-session-id nil
  "The session ID for the current MCP tool request.
This is dynamically bound during tool execution.")

;;; Tool Definition Functions

(defun opencode-ide-make-tool (&rest slots)
  "Make a OpenCode IDE tool for MCP use.

The following keyword arguments are available:

NAME: The name of the tool, recommended to be in snake_case.

FUNCTION: The function itself (lambda or symbol) that runs the tool.

DESCRIPTION: A verbose description of what the tool does, how to
call it and what it returns.

ARGS: A list of plists specifying the arguments, or nil for a function that
takes no arguments.  Each plist in ARGS should have the following keys:
- :name - Argument name (string)
- :type - Argument type (symbol: string, number, integer, boolean,
  array, object, null)
- :description - Argument description (string)
- :optional - Whether the argument is optional (boolean, default nil)
- :enum - For enumerated types, a vector of allowed values
- :items - For array types, a plist describing the array items
- :properties - For object types, a plist of property specifications

CATEGORY: A string indicating a category for the tool (optional).

The tool is automatically added to `opencode-ide-mcp-server-tools'.
Returns the tool specification for convenience."
  (let ((function (plist-get slots :function))
        (name (plist-get slots :name))
        (description (plist-get slots :description))
        (args (plist-get slots :args))
        (category (plist-get slots :category)))
    ;; Validate required parameters
    (unless function
      (error "Tool :function is required"))
    (unless name
      (error "Tool :name is required"))
    (unless description
      (error "Tool :description is required"))

    ;; Build the tool specification
    (let ((spec (list :function function
                      :name name
                      :description description)))
      (when args
        (setq spec (plist-put spec :args args)))
      (when category
        (setq spec (plist-put spec :category category)))
      ;; Add to the tools list
      (add-to-list 'opencode-ide-mcp-server-tools spec)
      ;; Return the spec for convenience
      spec)))

;;; Format Detection and Conversion

(defun opencode-ide--tool-format-p (tool-spec)
  "Determine format of TOOL-SPEC.
Returns `old' for (symbol . plist) format, `new' for plist format."
  (cond
   ;; Old format: (function-symbol :description "..." :parameters ...)
   ((and (consp tool-spec)
         (symbolp (car tool-spec))
         (not (keywordp (car tool-spec))))
    'old)
   ;; New format: (:function fn :name "..." :description "..." :args ...)
   ((and (listp tool-spec)
         (keywordp (car tool-spec)))
    'new)
   (t
    (error "Unknown tool format: %S" tool-spec))))

(defun opencode-ide--normalize-tool-spec (tool-spec)
  "Convert TOOL-SPEC to normalized format for processing.
Handles both old format: (func :description ... :parameters ...)
and new format: (:function func :name ... :args ...).
Returns a consistent plist format with :args."
  (let ((format (opencode-ide--tool-format-p tool-spec)))
    (cond
     ((eq format 'old)
      ;; Convert old format to new normalized format with :args
      (let* ((func (car tool-spec))
             (plist (cdr tool-spec))
             (description (plist-get plist :description))
             (parameters (plist-get plist :parameters)))
        ;; Emit deprecation warning
        (message "Warning: Tool '%s' is using deprecated format. Please use `opencode-ide-make-tool' instead."
                 (symbol-name func))
        (list :function func
              :name (symbol-name func)
              :description description
              :args (opencode-ide--parameters-to-args parameters))))
     ((eq format 'new)
      ;; New format - already in the right format, just return it
      tool-spec)
     (t
      (error "Cannot normalize tool spec: %S" tool-spec)))))

(defun opencode-ide--parameters-to-args (parameters)
  "Convert PARAMETERS (old format) to :args (new format).
PARAMETERS is a list of plists with :name, :type, :description, :required.
Returns a list of plists with :name, :type, :description, :optional."
  (mapcar (lambda (param)
            (let ((name (plist-get param :name))
                  (type (plist-get param :type))
                  (description (plist-get param :description))
                  (required (plist-get param :required)))
              ;; Build arg spec
              (let ((arg (list :name name
                               :type (if (stringp type)
                                         (intern type)
                                       type))))
                (when description
                  (setq arg (plist-put arg :description description)))
                (unless required
                  (setq arg (plist-put arg :optional t)))
                ;; Handle additional properties
                (when-let* ((enum (plist-get param :enum)))
                  (setq arg (plist-put arg :enum enum)))
                (when-let* ((items (plist-get param :items)))
                  (setq arg (plist-put arg :items items)))
                (when-let* ((properties (plist-get param :properties)))
                  (setq arg (plist-put arg :properties properties)))
                arg)))
          parameters))

;;; Public Functions

(defun opencode-ide-mcp-server-ensure-server ()
  "Ensure the MCP tools server is running.
Starts the server if not already running.
Returns the port number on success, nil on failure."
  (when opencode-ide-enable-mcp-server
    (unless (and opencode-ide-mcp-server--server
                 opencode-ide-mcp-server--port
                 (opencode-ide-mcp-server--server-alive-p))
      (opencode-ide-mcp-server--start-server))
    opencode-ide-mcp-server--port))

(defun opencode-ide-mcp-server-get-port ()
  "Get the port number of the running MCP tools server.
Returns nil if server is not running."
  (when (and opencode-ide-mcp-server--server
             opencode-ide-mcp-server--port
             (opencode-ide-mcp-server--server-alive-p))
    opencode-ide-mcp-server--port))

(defun opencode-ide-mcp-server-session-started (&optional session-id project-dir buffer)
  "Notify that a OpenCode session has started.
If SESSION-ID and PROJECT-DIR are provided, register the session.
BUFFER may be nil when the terminal has not been created yet; use
`opencode-ide-mcp-server-update-session-buffer' once it exists.
The server lifecycle follows the registered-session table, so an
unbalanced end call cannot stop the server under a live session."
  (when (and session-id project-dir)
    (opencode-ide-mcp-server-register-session session-id project-dir buffer))
  (opencode-ide-debug "MCP session started. Count: %d"
                         (hash-table-count opencode-ide-mcp-server--sessions)))

(defun opencode-ide-mcp-server-session-ended (&optional session-id)
  "Notify that the OpenCode session SESSION-ID has ended.
Unregisters the session and stops the server when none remain.
Idempotent: ending an unknown or already-ended session is a no-op."
  (when session-id
    (opencode-ide-mcp-server-unregister-session session-id))
  (opencode-ide-debug "MCP session ended. Count: %d"
                         (hash-table-count opencode-ide-mcp-server--sessions))
  (when (and opencode-ide-mcp-server--server
             (= 0 (hash-table-count opencode-ide-mcp-server--sessions)))
    (opencode-ide-mcp-server--stop-server)))

(defun opencode-ide-mcp-server-update-session-buffer (session-id buffer)
  "Set the terminal BUFFER of the registered session SESSION-ID."
  (when-let* ((session (gethash session-id opencode-ide-mcp-server--sessions)))
    ;; Store the result: plist-put only mutates in place when the key
    ;; already exists in the list
    (puthash session-id (plist-put session :buffer buffer)
             opencode-ide-mcp-server--sessions)))

(defun opencode-ide-mcp-server-get-tool-names (&optional prefix)
  "Get a list of all registered MCP tool names.
If PREFIX is provided, prepend it to each tool name.
Use these names when configuring native OpenCode tool permissions."
  (mapcar (lambda (tool-spec)
            (let* ((normalized (opencode-ide--normalize-tool-spec tool-spec))
                   (tool-name (or (plist-get normalized :name)
                                  (symbol-name (plist-get normalized :function)))))
              (if prefix
                  (concat prefix tool-name)
                tool-name)))
          opencode-ide-mcp-server-tools))

;;; Session Management Functions

(defun opencode-ide-mcp-server-register-session (session-id project-dir buffer)
  "Register a new session with SESSION-ID, PROJECT-DIR, and BUFFER."
  (puthash session-id
           (list :project-dir project-dir
                 :buffer buffer
                 :last-active-buffer nil
                 :start-time (current-time))
           opencode-ide-mcp-server--sessions)
  (opencode-ide-debug "Registered MCP session %s for project %s" session-id project-dir))

(defun opencode-ide-mcp-server-unregister-session (session-id)
  "Unregister the session with SESSION-ID."
  (when (gethash session-id opencode-ide-mcp-server--sessions)
    (remhash session-id opencode-ide-mcp-server--sessions)
    (opencode-ide-debug "Unregistered MCP session %s" session-id)))

(defun opencode-ide-mcp-server-get-session-context (&optional session-id)
  "Get the context for SESSION-ID or the current session.
Returns a plist with :project-dir and :buffer, or nil if not found."
  (let ((id (or session-id opencode-ide-mcp-server--current-session-id)))
    (when id
      (gethash id opencode-ide-mcp-server--sessions))))

(defun opencode-ide-mcp-server-update-last-active-buffer (session-id buffer)
  "Update the last active buffer for SESSION-ID to BUFFER.
This should be called when the user switches to a different buffer
in the project to ensure MCP tools execute in the correct context."
  (when-let* ((session (gethash session-id opencode-ide-mcp-server--sessions)))
    ;; Store the result: plist-put only mutates in place when the key
    ;; already exists in the list
    (puthash session-id (plist-put session :last-active-buffer buffer)
             opencode-ide-mcp-server--sessions)
    (opencode-ide-debug "Updated last active buffer for session %s to %s"
                           session-id (buffer-name buffer))))

(defmacro opencode-ide-mcp-server-with-session-context (session-id &rest body)
  "Execute BODY with the context of SESSION-ID.
Sets the default-directory to the session's project directory
and makes the session's buffer current if it exists.
Prefers the last active buffer over the registered buffer."
  (declare (indent 1))
  `(let* ((context (opencode-ide-mcp-server-get-session-context ,session-id))
          (project-dir (plist-get context :project-dir))
          (last-active-buffer (plist-get context :last-active-buffer))
          (registered-buffer (plist-get context :buffer))
          ;; Prefer last active buffer, fall back to registered buffer
          (buffer (or (and last-active-buffer
                           (buffer-live-p last-active-buffer)
                           last-active-buffer)
                      (and registered-buffer
                           (buffer-live-p registered-buffer)
                           registered-buffer))))
     (if (not context)
         (error "No session context found for session %s" ,session-id)
       (let ((default-directory (or project-dir default-directory)))
         (if buffer
             (with-current-buffer buffer
               ,@body)
           ,@body)))))

;;; Internal Functions

;; Transport lifecycle functions are supplied by opencode-ide-v2.el.

(defun opencode-ide-mcp-server--stop-server ()
  "Stop the MCP HTTP server."
  (when opencode-ide-mcp-server--server
    (condition-case err
        (progn
          (opencode-ide-mcp-http-server-stop opencode-ide-mcp-server--server)
          (setq opencode-ide-mcp-server--server nil
                opencode-ide-mcp-server--port nil)
          ;; Clear all registered sessions
          (clrhash opencode-ide-mcp-server--sessions)
          (opencode-ide-debug "MCP server stopped"))
      (error
       (opencode-ide-debug "Error stopping MCP server: %s"
                              (error-message-string err))))))

(provide 'opencode-ide-mcp-server)
;;; opencode-ide-mcp-server.el ends here
