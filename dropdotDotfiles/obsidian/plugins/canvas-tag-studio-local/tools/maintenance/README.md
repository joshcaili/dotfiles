# Historical maintenance utilities

These are retained repair/migration tools, not plugin entry points. They are not invoked by build, check, or test commands.

- `recover_deleted_house_entry.cjs`: targeted live Entry recovery; its comments describe the original case and required database location.
- `merge_neo4j_preserving_paths.js` and `update_paths*.cypher`: historical Neo4j migration/path work.
- `fix_ladybug*.py` and `fix_main_js*.py`: historical patching utilities. They can target old layouts or explicit machine-local paths; they are not the current source-editing workflow.

Read a utility before invoking it, confirm its inputs/paths, and run only for the specific maintenance task. Keep current database/settings locations and recovery snapshots intact. New repeatable developer tools belong directly in `tools/`, not among these historical repairs.
