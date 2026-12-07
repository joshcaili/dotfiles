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
const vscode_uri_1 = require("vscode-uri");
const FileInfoIndex_1 = __importDefault(require("./FileInfoIndex"));
const fs = __importStar(require("fs/promises"));
const ConfigurationManager_1 = __importDefault(require("../lifecycle/ConfigurationManager"));
const Logger_1 = __importDefault(require("../logging/Logger"));
const MdaParser_1 = __importDefault(require("../mvm/MdaParser"));
const FileNameUtils = __importStar(require("../utils/FileNameUtils"));
class Indexer {
    constructor(matlabLifecycleManager, mvm, pathResolver) {
        this.matlabLifecycleManager = matlabLifecycleManager;
        this.mvm = mvm;
        this.pathResolver = pathResolver;
        this.INDEX_FOLDERS_RESPONSE_CHANNEL = '/matlabls/indexFolders/response';
    }
    /**
     * Indexes the given TextDocument and caches the data.
     *
     * @param textDocument The document being indexed
     */
    indexDocument(textDocument) {
        return __awaiter(this, void 0, void 0, function* () {
            if (!this.mvm.isReady()) {
                // MVM not yet ready
                return;
            }
            const rawCodeData = yield this.getCodeData(textDocument.getText(), textDocument.uri);
            if (rawCodeData === null) {
                return;
            }
            const parsedCodeData = FileInfoIndex_1.default.parseAndStoreCodeData(textDocument.uri, rawCodeData);
            void this.indexAdditionalClassData(parsedCodeData, textDocument.uri);
        });
    }
    /**
     * Indexes all M files within the given list of folders.
     *
     * @param folders A list of folder URIs to be indexed
     */
    indexFolders(folders) {
        return __awaiter(this, void 0, void 0, function* () {
            const matlabConnection = yield this.matlabLifecycleManager.getMatlabConnection();
            if (matlabConnection == null || !this.mvm.isReady()) {
                return;
            }
            const channelId = matlabConnection.getChannelId();
            const responseChannel = `${this.INDEX_FOLDERS_RESPONSE_CHANNEL}/${channelId}`;
            const analysisLimit = (yield ConfigurationManager_1.default.getConfiguration()).maxFileSizeForAnalysis;
            const responseSub = matlabConnection.subscribe(responseChannel, message => {
                const fileResults = message;
                if (fileResults.isDone) {
                    // No more files being indexed - safe to unsubscribe
                    matlabConnection.unsubscribe(responseSub);
                }
                // Convert file path to URI, which is used as an index when storing the code data
                const fileUri = vscode_uri_1.URI.file(fileResults.filePath).toString();
                FileInfoIndex_1.default.parseAndStoreCodeData(fileUri, fileResults.codeData);
            });
            try {
                const mdaFolders = {
                    mwtype: 'string',
                    mwsize: [1, folders.length],
                    mwdata: folders
                };
                const response = yield this.mvm.feval('matlabls.handlers.indexing.parseInfoFromFolder', 0, [mdaFolders, analysisLimit, responseChannel]);
                if ('error' in response) {
                    Logger_1.default.error('Error received while indexing folders:');
                    Logger_1.default.error(response.error.msg);
                    Logger_1.default.warn('Not all files may have been indexed successfully.');
                    matlabConnection.unsubscribe(responseSub);
                }
            }
            catch (err) {
                Logger_1.default.error('Error caught while indexing folders:');
                Logger_1.default.error(err);
                Logger_1.default.warn('Not all files may have been indexed successfully.');
            }
        });
    }
    /**
     * Indexes the file for the given URI and caches the data.
     *
     * @param uri The URI for the file being indexed
     */
    indexFile(uri) {
        return __awaiter(this, void 0, void 0, function* () {
            if (!this.mvm.isReady()) {
                // MVM not yet ready
                return;
            }
            const filePath = FileNameUtils.getFilePathFromUri(uri);
            const fileContentBuffer = yield fs.readFile(filePath);
            const code = fileContentBuffer.toString();
            const rawCodeData = yield this.getCodeData(code, uri);
            if (rawCodeData === null) {
                return;
            }
            FileInfoIndex_1.default.parseAndStoreCodeData(uri, rawCodeData);
        });
    }
    /**
     * Retrieves data about classes, functions, and variables from the given document.
     *
     * @param code The code being parsed
     * @param uri The URI associated with the code
     * @param matlabConnection The connection to MATLAB®
     *
     * @returns The raw data extracted from the document
     */
    getCodeData(code, uri) {
        return __awaiter(this, void 0, void 0, function* () {
            const filePath = FileNameUtils.getFilePathFromUri(uri);
            const analysisLimit = (yield ConfigurationManager_1.default.getConfiguration()).maxFileSizeForAnalysis;
            try {
                const response = yield this.mvm.feval('matlabls.handlers.indexing.parseInfoFromDocument', 1, [code, filePath, analysisLimit]);
                if ('error' in response) {
                    Logger_1.default.error('Error received while parsing file:');
                    Logger_1.default.error(response.error.msg);
                    return null;
                }
                return (0, MdaParser_1.default)(response.result[0]);
            }
            catch (err) {
                Logger_1.default.error('Error caught while parsing file:');
                Logger_1.default.error(err);
                return null;
            }
        });
    }
    /**
     * Indexes any supplemental files if the parsed code data represents a class.
     * This will index any other files in a @ directory, as well as any direct base classes.
     *
     * @param parsedCodeData The parsed code data
     * @param matlabConnection The connection to MATLAB
     * @param uri The document's URI
     */
    indexAdditionalClassData(parsedCodeData, uri) {
        return __awaiter(this, void 0, void 0, function* () {
            if (parsedCodeData.classInfo == null) {
                return;
            }
            // Queue indexing for other files in @ class directory
            const classDefFolder = parsedCodeData.classInfo.classDefFolder;
            if (classDefFolder !== '') {
                void this.indexFolders([classDefFolder]);
            }
            // Find and queue indexing for parent classes
            const baseClasses = parsedCodeData.classInfo.baseClasses;
            baseClasses.forEach((baseClass) => __awaiter(this, void 0, void 0, function* () {
                const resolvedUri = yield this.pathResolver.resolvePath(baseClass, uri);
                if (resolvedUri !== '' && resolvedUri !== null) {
                    void this.indexFile(resolvedUri);
                }
            }));
        });
    }
}
exports.default = Indexer;
//# sourceMappingURL=Indexer.js.map