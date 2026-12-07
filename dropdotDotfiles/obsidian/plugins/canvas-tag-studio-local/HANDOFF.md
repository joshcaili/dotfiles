# Repository handoff

Start with [README.md](README.md), [source ownership](docs/architecture.md), and [AGENTS.md](AGENTS.md).

The completed 2026-10-24 gallery optimization handoff is archived at [benchmarks/reports/GALLERY_OPENING_HANDOFF.md](benchmarks/reports/GALLERY_OPENING_HANDOFF.md). It records that task's measurements and runtime state, rather than current onboarding instructions.

Source organization completed 2026-11-08. The entry point now delegates House, settings, command, preset, and navigation workflows; graph interaction/editing has explicit controllers. Build/source checks passed, 662 Node tests retained exactly the 11 pre-existing failures (651 passed), and all four isolated browser checks passed. Live database/settings files and frozen benchmark fixture contents were preserved.
