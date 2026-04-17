"use strict";
// Copyright 2022 - 2025 The MathWorks, Inc.
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || function (mod) {
    if (mod && mod.__esModule) return mod;
    var result = {};
    if (mod != null) for (var k in mod) if (k !== "default" && Object.prototype.hasOwnProperty.call(mod, k)) __createBinding(result, mod, k);
    __setModuleDefault(result, mod);
    return result;
};
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const vscode_languageserver_1 = require("vscode-languageserver");
const ConfigurationManager_1 = __importStar(require("../../lifecycle/ConfigurationManager"));
const Logger_1 = __importDefault(require("../../logging/Logger"));
const MdaParser_1 = __importDefault(require("../../mvm/MdaParser"));
const FileNameUtils = __importStar(require("../../utils/FileNameUtils"));
// Maps the completion type, as returned by MATLAB®, to the corresponding CompletionItemKind
const MatlabCompletionToKind = {
    literal: vscode_languageserver_1.CompletionItemKind.Text,
    unknown: vscode_languageserver_1.CompletionItemKind.Function,
    pathItem: vscode_languageserver_1.CompletionItemKind.File,
    mFile: vscode_languageserver_1.CompletionItemKind.Function,
    pFile: vscode_languageserver_1.CompletionItemKind.Function,
    mlxFile: vscode_languageserver_1.CompletionItemKind.Function,
    mlappFile: vscode_languageserver_1.CompletionItemKind.Function,
    mex: vscode_languageserver_1.CompletionItemKind.Function,
    mdlFile: vscode_languageserver_1.CompletionItemKind.Function,
    slxFile: vscode_languageserver_1.CompletionItemKind.Function,
    slxpFile: vscode_languageserver_1.CompletionItemKind.Function,
    sscFile: vscode_languageserver_1.CompletionItemKind.Function,
    sscpFile: vscode_languageserver_1.CompletionItemKind.Function,
    sfxFile: vscode_languageserver_1.CompletionItemKind.Class,
    folder: vscode_languageserver_1.CompletionItemKind.Folder,
    logical: vscode_languageserver_1.CompletionItemKind.Value,
    function: vscode_languageserver_1.CompletionItemKind.Function,
    filename: vscode_languageserver_1.CompletionItemKind.File,
    localFunction: vscode_languageserver_1.CompletionItemKind.Function,
    fieldname: vscode_languageserver_1.CompletionItemKind.Field,
    username: vscode_languageserver_1.CompletionItemKind.Text,
    variable: vscode_languageserver_1.CompletionItemKind.Variable,
    feature: vscode_languageserver_1.CompletionItemKind.Text,
    cellString: vscode_languageserver_1.CompletionItemKind.Value,
    class: vscode_languageserver_1.CompletionItemKind.Class,
    package: vscode_languageserver_1.CompletionItemKind.Module,
    property: vscode_languageserver_1.CompletionItemKind.Property,
    method: vscode_languageserver_1.CompletionItemKind.Method,
    enumeration: vscode_languageserver_1.CompletionItemKind.EnumMember,
    messageId: vscode_languageserver_1.CompletionItemKind.Text,
    keyword: vscode_languageserver_1.CompletionItemKind.Keyword,
    attribute: vscode_languageserver_1.CompletionItemKind.Keyword,
    codeSnippet: vscode_languageserver_1.CompletionItemKind.Snippet
};
/**
 * Handles requests for completion-related features.
 * Currently, this handles auto-completion as well as function signature help.
 */
class CompletionSupportProvider {
    constructor(matlabLifecycleManager, mvm) {
        this.matlabLifecycleManager = matlabLifecycleManager;
        this.mvm = mvm;
    }
    /**
     * Handles a request for auto-completion choices.
     *
     * @param params Parameters from the onCompletion request
     * @param documentManager The text document manager
     * @returns An array of possible completions
     */
    handleCompletionRequest(params, documentManager) {
        return __awaiter(this, void 0, void 0, function* () {
            const doc = documentManager.get(params.textDocument.uri);
            if (doc == null) {
                return vscode_languageserver_1.CompletionList.create();
            }
            const completionData = yield this.retrieveCompletionDataForDocument(doc, params.position);
            return this.parseCompletionItems(completionData);
        });
    }
    /**
     * Returns completions for a give string
     * @returns An array of possible completions
     */
    getCompletions(code, cursorOffset) {
        return __awaiter(this, void 0, void 0, function* () {
            const completionData = yield this.retrieveCompletionData(code, '', cursorOffset);
            return this.parseCompletionItems(completionData);
        });
    }
    /**
     * Handles a request for function signature help.
     *
     * @param params Parameters from the onSignatureHelp request
     * @param documentManager The text document manager
     * @returns The signature help, or null if no signature help is available
     */
    handleSignatureHelpRequest(params, documentManager) {
        return __awaiter(this, void 0, void 0, function* () {
            const doc = documentManager.get(params.textDocument.uri);
            if (doc == null) {
                return null;
            }
            const completionData = yield this.retrieveCompletionDataForDocument(doc, params.position);
            return this.parseSignatureHelp(completionData);
        });
    }
    /**
     * Retrieves raw completion data from MATLAB.
     *
     * @param doc The text document
     * @param position The cursor position in the document
     * @returns The raw completion data
     */
    retrieveCompletionDataForDocument(doc, position) {
        return __awaiter(this, void 0, void 0, function* () {
            const docUri = doc.uri;
            const code = doc.getText();
            const fileName = FileNameUtils.getFilePathFromUri(docUri, true);
            const cursorPosition = doc.offsetAt(position);
            return yield this.retrieveCompletionData(code, fileName, cursorPosition);
        });
    }
    /**
     * Retrieves raw completion data from MATLAB.
     *
     * @param code The code to be completed
     * @param fileName The name of the file with the completion, or empty string if there is no file
     * @param cursorPosition The cursor position in the code
     * @returns The raw completion data
     */
    retrieveCompletionData(code, fileName, cursorPosition) {
        return __awaiter(this, void 0, void 0, function* () {
            if (!this.mvm.isReady()) {
                // MVM not yet ready
                return {};
            }
            try {
                const response = yield this.mvm.feval('matlabls.handlers.completions.getCompletions', 1, [code, fileName, cursorPosition]);
                if ('error' in response) {
                    // Handle MVMError
                    Logger_1.default.error('Error received while retrieving completion data:');
                    Logger_1.default.error(response.error.msg);
                    return {};
                }
                return (0, MdaParser_1.default)(response.result[0]);
            }
            catch (err) {
                Logger_1.default.error('Error caught while retrieving completion data:');
                Logger_1.default.error(err);
                return {};
            }
        });
    }
    /**
     * Parses the raw completion data to extract possible auto-completions.
     *
     * @param completionData The raw completion data
     * @returns A list of completion items
     */
    parseCompletionItems(completionData) {
        var _a, _b;
        const completionItems = [];
        const completionsMap = new Map();
        // Gather completions from top-level object. This should find function completions.
        this.gatherCompletions(completionData, completionsMap);
        // Gather completions from each signature. This should find function argument completions.
        let signatures = completionData.signatures;
        if (signatures != null) {
            signatures = Array.isArray(signatures) ? signatures : [signatures];
            signatures.forEach(signature => {
                let inputArguments = signature.inputArguments;
                if (inputArguments == null) {
                    return;
                }
                inputArguments = Array.isArray(inputArguments) ? inputArguments : [inputArguments];
                inputArguments.forEach(inputArgument => {
                    this.gatherCompletions(inputArgument, completionsMap);
                });
            });
        }
        let index = 0;
        completionsMap.forEach((completionData, completionName) => {
            // Preserve the sorting from MATLAB
            const sortText = String(index).padStart(10, '0');
            const completionItem = vscode_languageserver_1.CompletionItem.create(completionName);
            completionItem.kind = completionData.kind;
            completionItem.detail = completionData.doc;
            completionItem.data = index++;
            completionItem.sortText = sortText;
            if (completionData.kind === vscode_languageserver_1.CompletionItemKind.Snippet) {
                completionItem.insertText = completionData.insertText;
                completionItem.insertTextFormat = vscode_languageserver_1.InsertTextFormat.Snippet;
            }
            completionItems.push(completionItem);
        });
        return vscode_languageserver_1.CompletionList.create(completionItems, (_b = (_a = completionData.widgetData) === null || _a === void 0 ? void 0 : _a.truncated) !== null && _b !== void 0 ? _b : false);
    }
    /**
     * Parses raw completion and argument data and stores info about possible completions in the provided map.
     *
     * @param completionDataObj Raw completion or argument data
     * @param completionMap A map in which to store info about possible completions
     */
    gatherCompletions(completionDataObj, completionMap) {
        var _a;
        let choices = (_a = completionDataObj.widgetData) === null || _a === void 0 ? void 0 : _a.choices;
        if (choices == null) {
            return;
        }
        choices = Array.isArray(choices) ? choices : [choices];
        choices = this.filterSnippetChoices(choices);
        choices.forEach(choice => {
            var _a, _b, _c, _d, _e;
            let completion = choice.completion;
            let isPath = false;
            switch (choice.matchType) {
                case 'folder':
                case 'filename':
                    // For files and folders, the completion is the full path whereas the displayString is the path to be added
                    completion = (_a = choice.displayString) !== null && _a !== void 0 ? _a : '';
                    isPath = true;
                    break;
                case 'messageId':
                    // Remove quotes from completion
                    completion = ((_b = choice.displayString) !== null && _b !== void 0 ? _b : '').replace(/['"]/g, '');
                    break;
                case 'codeSnippet':
                    completion = (_c = choice.displayString) !== null && _c !== void 0 ? _c : '';
                    break;
            }
            if (choice.matchType !== 'codeSnippet') {
                const dotIdx = choice.completion.lastIndexOf('.');
                if (dotIdx > 0 && !isPath) {
                    completion = completion.slice(dotIdx + 1);
                }
            }
            completionMap.set(completion, {
                kind: (_d = MatlabCompletionToKind[choice.matchType]) !== null && _d !== void 0 ? _d : vscode_languageserver_1.CompletionItemKind.Function,
                doc: choice.purpose,
                insertText: (_e = choice.completion) !== null && _e !== void 0 ? _e : ''
            });
        });
    }
    /**
     * Parses the raw completion data to extract function signature help.
     *
     * @param completionData The raw completion data
     * @returns The signature help, or null if no signature help is available
     */
    parseSignatureHelp(completionData) {
        let signatureData = completionData.signatures;
        if (signatureData == null) {
            return null;
        }
        signatureData = Array.isArray(signatureData) ? signatureData : [signatureData];
        const signatureHelp = {
            activeParameter: 0,
            activeSignature: 0,
            signatures: []
        };
        // Parse each signature
        signatureData.forEach(sigData => {
            const params = [];
            // Handle function inputs
            const argNames = [];
            let inputArguments = sigData.inputArguments;
            if (inputArguments == null) {
                return;
            }
            inputArguments = Array.isArray(inputArguments) ? inputArguments : [inputArguments];
            inputArguments.forEach((inputArg, index) => {
                let paramDoc = '';
                if (inputArg.purpose != null) {
                    paramDoc += inputArg.purpose;
                }
                if (inputArg.valueSummary != null) {
                    paramDoc += (paramDoc.length > 0 ? '\n' : '') + inputArg.valueSummary;
                }
                const paramDocArgs = paramDoc.length > 0 ? [paramDoc] : [];
                params.push(vscode_languageserver_1.ParameterInformation.create(inputArg.name, ...paramDocArgs));
                argNames.push(inputArg.name);
                if (inputArg.status === 'presenting') {
                    signatureHelp.activeParameter = index;
                }
            });
            let argStr = '';
            if (argNames.length === 1) {
                argStr = argNames[0];
            }
            else if (argNames.length > 1) {
                argStr = argNames.join(', ');
            }
            // Handle function outputs
            let outStr = '';
            let outputArguments = sigData.outputArguments;
            if (outputArguments != null) {
                outputArguments = Array.isArray(outputArguments) ? outputArguments : [outputArguments];
                outStr = outputArguments.length === 1
                    ? outputArguments[0].name
                    : `[${outputArguments.map(output => output.name).join(', ')}]`;
                outStr += ' = ';
            }
            const id = `${outStr}${sigData.functionName}(${argStr})`;
            signatureHelp.signatures.push(vscode_languageserver_1.SignatureInformation.create(id, undefined, ...params));
        });
        return signatureHelp;
    }
    /**
     * Filters out the snippet choices from the list of choices based on the configured snippet ignore list.
     *
     * @param choices The list of completion choices to filter
     * @returns The list of completion choices with snippet choices filtered out based on the configured snippet ignore list
     */
    filterSnippetChoices(choices) {
        // Get the snippet ignore list from the configuration manager
        const snippetIgnoreList = ConfigurationManager_1.default.getArgument(ConfigurationManager_1.Argument.SnippetIgnoreList).split(';');
        return choices.filter(choice => {
            return choice.matchType !== 'codeSnippet' || (choice.displayString !== undefined && !snippetIgnoreList.includes(choice.displayString));
        });
    }
}
exports.default = CompletionSupportProvider;
//# sourceMappingURL=CompletionSupportProvider.js.map