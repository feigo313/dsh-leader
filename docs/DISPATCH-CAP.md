# Dispatch concurrency — managed by the official Subagent page

> Retired (2026-11-28): this document previously described a plugin-side concurrency slider (`concurrencyLimit`), a soft cap and a `dispatch-cap` gate. All of that is removed. What follows is the current guidance only.

Subagent recursion depth, concurrency and allowed models are configured in DSH's official Subagent page (Plugins panel). When the host limit is reached, the host rejects the new start itself. The plugin no longer sets a parallel cap, gates new dispatches, or counts subagents against a soft limit; it only adds a parallel cost/quota reminder in the settings guide card and links to the official page.

For the leader's slicing rules that remain in force (disjoint write scopes, one owner per path, serial handling of shared files), see `protocol.default.md` section 4 and `README.md`.
