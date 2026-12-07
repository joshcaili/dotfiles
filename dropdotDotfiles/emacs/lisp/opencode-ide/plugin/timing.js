// SPDX-License-Identifier: GPL-3.0-or-later
import {randomUUID} from "node:crypto";

export function timingID() { return randomUUID(); }

// Diagnostics must never replace the original result/error. No prompt contents,
// credentials, request bodies, or arbitrary error messages belong in this log.
export function timing(event, fields = {}) {
  try {
    console.error("[opencode-ide-timing] " + JSON.stringify({
      time_ms: Date.now(), pid: process.pid, event, ...fields,
    }));
  } catch { /* Logging is observational. */ }
}
