# Development notes

Current architecture, feature correspondence, and verification commands are in
README.md. Keep upstream attribution and licensing intact; UPSTREAM records the baseline.

Upstream tool implementations and window workflows remain in place. The native
frontend uses opencode-ide-session/protocol/transcript/prompt/context/native and
diff-view modules. opencode-ide-v2.el implements the authenticated editor bridge
and Ediff review queue. Session lifecycle no longer depends on a terminal.
plugin/server.js wraps native mutation tools and contributes model context and
MCP configuration. plugin/tui.tsx contributes the editor-context footer.

Test new behavior with ERT or Node. Run the isolated native-smoke.el suite for
lifecycle, transport, mutation, and terminal changes. The archival upstream
suite describes the original protocol and is not an adapter correctness check.
There are no automatic formatting or commit hooks. Do not commit unless asked.
