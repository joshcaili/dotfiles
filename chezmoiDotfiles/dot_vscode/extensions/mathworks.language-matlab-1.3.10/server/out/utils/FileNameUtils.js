"use strict";
// Copyright 2025 The MathWorks, Inc.
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getFilePathFromUri = exports.isMFile = void 0;
const path_1 = __importDefault(require("path"));
const vscode_uri_1 = require("vscode-uri");
/**
 * Checks if the given URI corresponds to a MATLAB M-file.
 *
 * @param uri The URI of the file to check
 * @returns True if the file is a MATLAB M-file (.m), false otherwise.
 */
function isMFile(uri) {
    const ext = path_1.default.extname(vscode_uri_1.URI.parse(uri).fsPath);
    return ext === '.m';
}
exports.isMFile = isMFile;
/**
 * Gets the file path from the given URI, optionally coercing the extension to '.m'.
 *
 * @param uri The URI of the file
 * @param shouldCoerceToMExt If true, the function will ensure the returned file path has a
 * '.m' extension. If the file is a Jupyter Notebook ('.ipynb'), it will return 'untitled.m'
 * to ensure a valid MATLAB file name (to avoid invalid characters).
 * @returns The file path, optionally with the file extension replaced with '.m'.
 */
function getFilePathFromUri(uri, shouldCoerceToMExt = false) {
    const filePath = vscode_uri_1.URI.parse(uri).fsPath;
    const parsedPath = path_1.default.parse(filePath);
    if (!shouldCoerceToMExt || parsedPath.ext === '.m') {
        return filePath;
    }
    if (parsedPath.ext === '') {
        // The file path has no extension
        return `${filePath}.m`;
    }
    if (parsedPath.ext === '.ipynb') {
        // Use a default name for Jupyter Notebook files, to avoid code analysis
        // errors due to potential invalid characters in the file name.
        return 'untitled.m';
    }
    // For all other file types, replace the existing extension with '.m'
    return path_1.default.join(parsedPath.dir, `${parsedPath.name}.m`);
}
exports.getFilePathFromUri = getFilePathFromUri;
//# sourceMappingURL=FileNameUtils.js.map