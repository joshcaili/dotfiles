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
const Logger_1 = __importDefault(require("../../logging/Logger"));
const MdaParser_1 = __importDefault(require("../../mvm/MdaParser"));
const FileNameUtils = __importStar(require("../../utils/FileNameUtils"));
class PathResolver {
    constructor(mvm) {
        this.mvm = mvm;
    }
    /**
     * Attempts to resolve the given identifier to the file in which the identifier is defined.
     * For example, 'MyClass' may be resolved to 'file:///path/to/MyClass.m'.
     *
     * @param identifier The identifier which should be resolved to a path
     * @param contextFileUri The file from which the context of the path resolution should be made
     * @param matlabConnection The connection to MATLAB®
     *
     * @returns The resolved URI. If a URI could not be determiend, it is denoted by an empty string.
     */
    resolvePath(identifier, contextFileUri) {
        return __awaiter(this, void 0, void 0, function* () {
            if (!this.mvm.isReady()) {
                // MVM not yet ready
                return null;
            }
            const contextFile = FileNameUtils.getFilePathFromUri(contextFileUri);
            try {
                const response = yield this.mvm.feval('matlabls.handlers.navigation.resolveNameToPath', 1, [identifier, contextFile]);
                if ('error' in response) {
                    Logger_1.default.error('Error received while resolving paths:');
                    Logger_1.default.error(response.error.msg);
                    return null;
                }
                const path = (0, MdaParser_1.default)(response.result[0]);
                const uri = (path === '') ? '' : vscode_uri_1.URI.file(path).toString();
                return uri;
            }
            catch (err) {
                Logger_1.default.error('Error caught while resolving paths:');
                Logger_1.default.error(err);
                return null;
            }
        });
    }
}
exports.default = PathResolver;
//# sourceMappingURL=PathResolver.js.map