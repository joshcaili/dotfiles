"use strict";
// Copyright 2026 The MathWorks, Inc.
Object.defineProperty(exports, "__esModule", { value: true });
exports.createResolvablePromise = createResolvablePromise;
/**
 * Creates a resolvable promise
 * @returns A resolvable promise
 */
function createResolvablePromise() {
    let res, rej;
    const p = new Promise((resolve, reject) => {
        res = resolve;
        rej = reject;
    });
    p.resolve = res;
    p.reject = rej;
    return p;
}
//# sourceMappingURL=ResolvablePromise.js.map