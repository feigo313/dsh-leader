# Subagent model — managed by the official Subagent page

> Retired (2026-11-28): this document previously described a plugin-side default-model takeover (`dispatchModel` / `dispatchEffort` / `dispatchModelRequired`). All of that is removed. What follows is the current guidance only.

Subagent models and reasoning efforts are configured through the official "Allow the agent to choose models for subagents" setting on DSH's Subagent page (Plugins panel), which owns the allowed candidate list. The plugin no longer takes over a default model, appends a default-model line to the contract, or reconciles model arguments; it only points users to the official page from the settings guide card.

Note that `[ROUTE]` model/effort declaration reconciliation (`routeModelCheck`) is a separate, still-active check: it verifies that a declared `model=` / `effort=` matches the actual dispatch parameters. See `README.md` and `docs/STATS.md`.
