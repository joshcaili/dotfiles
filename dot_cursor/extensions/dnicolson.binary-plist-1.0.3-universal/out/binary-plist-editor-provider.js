"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.BinaryPlistEditorProvider = void 0;
const vscode = require("vscode");
const fs = require("fs");
const crypto = require("crypto");
const os = require("os");
const path = require("path");
const file_1 = require("./file");
const plist_file_format_1 = require("./plist-file-format");
class BinaryPlistEditorProvider {
    constructor(context) {
        this.plistFileFormat = new plist_file_format_1.PlistFileFormat();
        this.context = context;
    }
    static register(context) {
        const provider = new BinaryPlistEditorProvider(context);
        const registration = vscode.window.registerCustomEditorProvider('binaryPlistEditor.edit', provider);
        context.subscriptions.push(registration);
        return registration;
    }
    openCustomDocument(uri) {
        return __awaiter(this, void 0, void 0, function* () {
            if ((0, file_1.isBinaryPlist)(uri.fsPath, 'plist')) {
                const xmlContent = this.plistFileFormat.binaryToXml(uri.fsPath);
                const base = path.basename(uri.fsPath, path.extname(uri.fsPath));
                const ext = path.extname(uri.fsPath);
                const hash = crypto.createHash('md5').update(uri.fsPath).digest('hex').slice(0, 6);
                const tempName = `${base}.${hash}${ext}`;
                const tempDir = os.tmpdir();
                const tempPath = path.join(tempDir, tempName);
                fs.writeFileSync(tempPath, xmlContent, 'utf8');
                return { uri, tempFileUri: vscode.Uri.file(tempPath), dispose() { } };
            }
            return { uri, dispose() { } };
        });
    }
    resolveCustomEditor(document) {
        return __awaiter(this, void 0, void 0, function* () {
            if (document.tempFileUri) {
                const openListener = vscode.workspace.onDidOpenTextDocument((openedDoc) => {
                    var _a;
                    if (openedDoc.uri.fsPath === ((_a = document.tempFileUri) === null || _a === void 0 ? void 0 : _a.fsPath)) {
                        vscode.window.showInformationMessage('Opened binary plist as XML. Edit and save to update the original binary file.');
                        this.context.workspaceState.update('openPlistUris', {});
                        let openPlistUris = this.context.workspaceState.get('openPlistUris', {});
                        if (!openPlistUris[document.uri.fsPath]) {
                            openPlistUris[document.uri.fsPath] = document.tempFileUri.fsPath;
                            this.context.workspaceState.update('openPlistUris', openPlistUris);
                        }
                        openListener.dispose();
                    }
                });
                const saveListener = vscode.workspace.onDidSaveTextDocument((savedDoc) => __awaiter(this, void 0, void 0, function* () {
                    var _a;
                    if (savedDoc.uri.fsPath === ((_a = document.tempFileUri) === null || _a === void 0 ? void 0 : _a.fsPath)) {
                        try {
                            yield this.plistFileFormat.xmlToBinary(document.uri.fsPath, savedDoc.getText());
                            vscode.window.showInformationMessage('Binary plist file updated successfully.');
                        }
                        catch (error) {
                            vscode.window.showErrorMessage(`Failed to save binary plist: ${error}`);
                        }
                    }
                }));
                const closeListener = vscode.workspace.onDidCloseTextDocument((closedDoc) => {
                    var _a;
                    if (closedDoc.uri.fsPath === ((_a = document.tempFileUri) === null || _a === void 0 ? void 0 : _a.fsPath)) {
                        let openPlistUris = this.context.workspaceState.get('openPlistUris', {});
                        if (openPlistUris[document.uri.fsPath]) {
                            delete openPlistUris[document.uri.fsPath];
                            this.context.workspaceState.update('openPlistUris', openPlistUris);
                        }
                        saveListener.dispose();
                        closeListener.dispose();
                    }
                });
                yield vscode.commands.executeCommand('workbench.action.closeActiveEditor');
                yield vscode.commands.executeCommand('vscode.openWith', document.tempFileUri, 'default');
            }
            else {
                yield vscode.commands.executeCommand('workbench.action.closeActiveEditor');
                yield vscode.commands.executeCommand('vscode.openWith', document.uri, 'default');
            }
        });
    }
}
exports.BinaryPlistEditorProvider = BinaryPlistEditorProvider;
//# sourceMappingURL=binary-plist-editor-provider.js.map