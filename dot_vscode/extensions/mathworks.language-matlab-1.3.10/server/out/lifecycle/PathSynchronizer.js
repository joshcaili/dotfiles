"use strict";
// Copyright 2024-2025 The MathWorks, Inc.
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
const ClientConnection_1 = __importDefault(require("../ClientConnection"));
const Logger_1 = __importDefault(require("../logging/Logger"));
const os = __importStar(require("os"));
const path_1 = __importDefault(require("path"));
const MVM_1 = require("../mvm/impl/MVM");
const MdaParser_1 = __importDefault(require("../mvm/MdaParser"));
const FileNameUtils = __importStar(require("../utils/FileNameUtils"));
class PathSynchronizer {
    constructor(matlabLifecycleManager, mvm) {
        this.matlabLifecycleManager = matlabLifecycleManager;
        this.mvm = mvm;
    }
    /**
     * Initializes the PathSynchronizer by setting up event listeners.
     *
     * Upon MATLAB connection, all workspace folders are added to the MATLAB search path.
     * Additionally, MATLAB's CWD is set to the first workspace folder to avoid potential
     * function shadowing issues.
     *
     * As workspace folders are added or removed, the MATLAB path is updated accordingly.
     */
    initialize() {
        const clientConnection = ClientConnection_1.default.getConnection();
        this.mvm.on(MVM_1.IMVM.Events.stateChange, (state) => {
            if (state === MVM_1.MatlabState.READY) {
                void this.handleMatlabConnected(clientConnection);
            }
        });
        clientConnection.workspace.onDidChangeWorkspaceFolders(event => this.handleWorkspaceFoldersChanged(event));
    }
    /**
     * Handles synchronizing the MATLAB path with the current workspace folders when MATLAB
     * has been connected.
     *
     * @param clientConnection The current client connection
     */
    handleMatlabConnected(clientConnection) {
        return __awaiter(this, void 0, void 0, function* () {
            if (!this.mvm.isReady()) {
                // As the connection was just established, this should not happen
                Logger_1.default.warn('MVM is not ready after connection established');
                return;
            }
            const workspaceFolders = yield clientConnection.workspace.getWorkspaceFolders();
            if (workspaceFolders == null || workspaceFolders.length === 0) {
                // No workspace folders - no action needs to be taken
                return;
            }
            const folderPaths = this.convertWorkspaceFoldersToFilePaths(workspaceFolders);
            // cd to first workspace folder
            void this.setWorkingDirectory(folderPaths[0]);
            // add all workspace folders to path
            void this.addToPath(folderPaths);
        });
    }
    /**
     * Handles synchronizing the MATLAB path with newly added/removed workspace folders.
     *
     * @param event The workspace folders change event
     */
    handleWorkspaceFoldersChanged(event) {
        return __awaiter(this, void 0, void 0, function* () {
            if (!this.mvm.isReady()) {
                // MVM not yet ready
                return;
            }
            const cwd = yield this.getCurrentWorkingDirectory();
            // addpath for all added folders
            const addedFolderPaths = this.convertWorkspaceFoldersToFilePaths(event.added);
            void this.addToPath(addedFolderPaths);
            // rmpath for all removed folders
            const removedFolderPaths = this.convertWorkspaceFoldersToFilePaths(event.removed);
            void this.removeFromPath(removedFolderPaths);
            // log warning if primary workspace folder was removed
            if (this.isCwdInPaths(removedFolderPaths, cwd)) {
                Logger_1.default.warn('The current working directory was removed from the workspace.');
            }
        });
    }
    setWorkingDirectory(path) {
        return __awaiter(this, void 0, void 0, function* () {
            try {
                const response = yield this.mvm.feval('cd', 0, [path]);
                if ('error' in response) {
                    Logger_1.default.error('Error received while setting MATLAB\'s working directory:');
                    Logger_1.default.error(response.error.msg);
                }
                else {
                    Logger_1.default.log(`CWD set to: ${path}`);
                }
            }
            catch (err) {
                Logger_1.default.error('Error caught while setting MATLAB\'s working directory:');
                Logger_1.default.error(err);
            }
        });
    }
    getCurrentWorkingDirectory() {
        return __awaiter(this, void 0, void 0, function* () {
            try {
                const response = yield this.mvm.feval('pwd', 0, []);
                if ('error' in response) {
                    Logger_1.default.error('Error received while getting MATLAB\'s working directory:');
                    Logger_1.default.error(response.error.msg);
                    return '';
                }
                return (0, MdaParser_1.default)(response.result[0]);
            }
            catch (err) {
                Logger_1.default.error('Error caught while getting MATLAB\'s working directory:');
                Logger_1.default.error(err);
                return '';
            }
        });
    }
    addToPath(paths) {
        return __awaiter(this, void 0, void 0, function* () {
            if (paths.length === 0)
                return;
            Logger_1.default.log(`Adding workspace folder(s) to the MATLAB Path: \n\t${paths.join('\n\t')}`);
            try {
                const response = yield this.mvm.feval('addpath', 0, [paths.join(path_1.default.delimiter)]);
                if ('error' in response) {
                    Logger_1.default.error('Error received while adding paths to the MATLAB path:');
                    Logger_1.default.error(response.error.msg);
                }
            }
            catch (err) {
                Logger_1.default.error('Error caught while adding paths to the MATLAB path:');
                Logger_1.default.error(err);
            }
        });
    }
    removeFromPath(paths) {
        return __awaiter(this, void 0, void 0, function* () {
            if (paths.length === 0)
                return;
            Logger_1.default.log(`Removing workspace folder(s) from the MATLAB Path: \n\t${paths.join('\n\t')}`);
            try {
                const response = yield this.mvm.feval('rmpath', 0, [paths.join(path_1.default.delimiter)]);
                if ('error' in response) {
                    Logger_1.default.error('Error received while removing paths from the MATLAB path:');
                    Logger_1.default.error(response.error.msg);
                }
            }
            catch (err) {
                Logger_1.default.error('Error caught while removing paths from the MATLAB path:');
                Logger_1.default.error(err);
            }
        });
    }
    convertWorkspaceFoldersToFilePaths(workspaceFolders) {
        return workspaceFolders.map(folder => {
            return path_1.default.normalize(FileNameUtils.getFilePathFromUri(folder.uri));
        });
    }
    isCwdInPaths(folderPaths, cwd) {
        if (os.platform() === 'win32') {
            // On Windows, paths are case-insensitive
            return folderPaths.some(folderPath => folderPath.toLowerCase() === cwd.toLowerCase());
        }
        else {
            // On Unix-like systems, paths are case-sensitive
            return folderPaths.includes(cwd);
        }
    }
}
exports.default = PathSynchronizer;
//# sourceMappingURL=PathSynchronizer.js.map