"use strict";
// Copyright 2024-2025 The MathWorks, Inc.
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
const Logger_1 = __importDefault(require("../../logging/Logger"));
const MdaParser_1 = __importDefault(require("../../mvm/MdaParser"));
class FoldingSupportProvider {
    constructor(matlabLifecycleManager, mvm) {
        this.matlabLifecycleManager = matlabLifecycleManager;
        this.mvm = mvm;
    }
    handleFoldingRangeRequest(params, documentManager) {
        return __awaiter(this, void 0, void 0, function* () {
            const docToFold = documentManager.get(params.textDocument.uri);
            if (docToFold == null) {
                return null;
            }
            const isConnected = this.mvm.isReady();
            const matlabRelease = this.matlabLifecycleManager.getMatlabRelease();
            // check for connection and release
            if (!isConnected || (matlabRelease == null) || (matlabRelease < 'R2024b')) {
                return null;
            }
            const code = docToFold.getText();
            const frArray = yield this.getFoldingRangesFromMatlab(code);
            const foldingRanges = this.processFoldingRanges(frArray);
            return foldingRanges;
        });
    }
    /**
     * Gets folding ranges from MATLAB.
     *
     * @param code The code in the file
     * @param fileName The file's name
     * @param matlabConnection The connection to MATLAB
     * @returns An array of line numbers
     */
    getFoldingRangesFromMatlab(code) {
        return __awaiter(this, void 0, void 0, function* () {
            try {
                const response = yield this.mvm.feval('matlabls.handlers.folding.getFoldingRanges', 1, [code]);
                if ('error' in response) {
                    // Handle MVMError
                    Logger_1.default.error('Error received while retrieving folding ranges:');
                    Logger_1.default.error(response.error.msg);
                    return [];
                }
                return (0, MdaParser_1.default)(response.result[0]);
            }
            catch (err) {
                Logger_1.default.error('Error caught while retrieving folding ranges:');
                Logger_1.default.error(err);
                return [];
            }
        });
    }
    /**
     * Processes folding range data from MATLAB.
     *
     * @param frArray An array of line numbers from MATLAB
     * @returns An array of FoldingRanges
     */
    processFoldingRanges(frArray) {
        const fRangeArray = [];
        for (let i = 0; i < frArray.length; i = i + 2) {
            const fRange = vscode_languageserver_1.FoldingRange.create(frArray[i] - 1, frArray[i + 1] - 1);
            fRangeArray.push(fRange);
        }
        return fRangeArray;
    }
}
exports.default = FoldingSupportProvider;
//# sourceMappingURL=FoldingSupportProvider.js.map