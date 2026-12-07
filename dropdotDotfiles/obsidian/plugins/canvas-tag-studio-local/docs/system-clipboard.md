# System graph clipboard

New graph, gallery and single-card Canvas copies use `text/plain`:

```
Dad · Mom · Grandpa

CANVAS_TAG_STUDIO_CLIPBOARD_V1
{"version":1,"payloadId":"…","vaultId":"…","sessionId":"…","mode":"copy","kind":"branch","sourceRoot":{"id":"…","type":"tag"},"includeRoot":false,"snapshot":{…}}
```

The first line lists node names for clipboard-history previews. Entry/card
captures start with their source name or native card title, followed by attached
node names. Branch-only captures omit the selected root. Names are flattened to
one line; the complete snapshot below retains their original properties. The
preview is informational and does not change cut identity or replay protection.
The parser finds the marker on its own line and also accepts older entries that
start directly with the marker, with either LF or CRLF line endings.

The snapshot contains the captured nodes, stored relationship rows and labels,
properties, fields, aliases, attribute records, applicable family metadata and
fixed-relation restriction. `kind` is `tag`, `entry` or `branch`. Only `tag`
includes its selected root. Native card copies also include `native.node`, its
original `nodeId` and `sourcePath`. Database handles, history actions, node
cleanup callbacks and other runtime state are never serialized.

The stable `clipboardVaultId` setting identifies the vault. A new random session
ID is created on startup. Every paste reads the current system clipboard or the
paste event's plain text; decoded memory is only a cache. Unsupported versions,
foreign origins, inconsistent roots and invalid record buckets are rejected.
Unrecognized text and text editing retain their ordinary native behavior.

A cut publishes its complete text before detaching. After persistence succeeds,
a session-local ticket grants move authority to that payload ID, its canonical
SHA-256 digest and the runtime database scope. Only an unused matching ticket
preserves instance IDs. Unknown, edited, cancelled, completed and previous-session
cuts paste as copies. Reading/importing text never detaches source data.

Copy uses fresh instance IDs and existing preset references. A copy can be pasted
repeatedly. Cuts complete immediately: publish the text and detach the selected
data in the same gesture. Another cut or copy is always allowed once that save
finishes; there is no pending-cut lock, root halo, or finish/cancel prompt. Escape
leaves clipboard contents and move identities alone, as with ordinary OS text
copy/cut. Unused moves stay protected from orphan cleanup independently of which
clipboard-history item is selected, and each item can move its identities once.

Graph history records ticket transitions with database/native actions. Undoing a
move reactivates its ticket; redo consumes it. Undoing the original cut removes
move authority; redo restores it after the detachment is restored. History never
writes to the system clipboard. Shutdown invalidates tickets without restoring
source attachments or deleting cut nodes. No consumed-cut ledger is stored.

For Canvas, window capture listeners own supported single-card clipboard events,
publishing one envelope and suppressing the document listener from Canvas Cut ID
Preserve. A live cut keeps its original native ID and attachment IDs, including
cross-canvas Entry rebinding. Empty-space copies and expired cuts create fresh
native card IDs without plugin attachments. Plain text alone supplies the card;
no custom MIME token is required. Native/attachment edits share a rollback and
undo boundary; instance hooks are removed only if they remain our wrappers.

Cmd+C/X/V and graph-only Cmd+Shift+C/X retain their existing destination and
root-inclusion rules. Previously captured memory-only copies cannot be recovered.

Cmd+Shift+V pastes references onto selected graph nodes or gallery/Canvas cards.
Copied instance nodes keep their existing IDs, just like preset references; their
current properties and internal relations remain shared. The source attachments
remain in place. Root inclusion follows the copied payload (Shift+C still omits
the root). Entry fields and scoped attachment records use the normal merge rules.
A live cut keeps its normal identity-preserving move and ticket lifecycle.
Ordinary Cmd+V continues creating fresh instances. Reference paste requires a
selected destination; it does not create an empty-space native card.

Multi-card native Canvas selections use `CANVAS_TAG_STUDIO_CLIPBOARD_V2`
with `version: 2` and `kind: "canvas-batch"`. Version 1 single-card and graph
payloads remain readable and retain their existing behavior. A batch snapshot
contains `sourcePath`, `items` (each with its native `node` and an optional
Entry attachment snapshot), internal native `edges`, and deduplicated tag
`ids`/`tags`. Untagged cards carry `attachments: null` and need no database Entry.
Only explicitly selected cards and edges between them are captured.

A batch cut publishes before changing the Canvas, detaches all attachments in
one database patch, and protects their original tag IDs under one move ticket.
Its native removals bypass permanent-deletion cleanup. Batch paste creates
cards even when destination cards are selected, retains relative layout, and
centers the selection in the destination viewport. Live cuts keep Entry, tag,
and internal edge IDs. If an Entry already claims an incoming card ID and its
card is absent from the destination, the incoming card gets a fresh ID. The
move rebinds its original Entry and updates internal edge endpoints. Each
cut/paste has one paired native/database undo boundary. Failed saves and
collisions with existing native cards or edges roll back the entire gesture.

Batch copies and completed or previous-session cuts paste fresh native card
and edge IDs without plugin attachments, matching single-card empty-space
copies. Batches require ordinary paste into a Canvas; graph/gallery attachment
pastes and reference paste show a notice instead of merging their attachments.
