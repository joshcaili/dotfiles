"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.deactivate = exports.activate = void 0;
const vscode = require("vscode");
const binary_plist_editor_provider_1 = require("./binary-plist-editor-provider");
function activate(context) {
    context.subscriptions.push(binary_plist_editor_provider_1.BinaryPlistEditorProvider.register(context));
    const openPlistUris = context.workspaceState.get('openPlistUris');
    if (openPlistUris && typeof openPlistUris === 'object') {
        for (const fsPath of Object.keys(openPlistUris)) {
            try {
                vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(fsPath), 'binaryPlistEditor.edit');
            }
            catch (error) {
                console.error('Failed to reopen plist URI with custom editor:', fsPath, error);
            }
        }
    }
}
exports.activate = activate;
function deactivate() { }
exports.deactivate = deactivate;
//# sourceMappingURL=extension.js.map