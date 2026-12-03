# Custom patches

Ledger of every way `custom/main-patches` differs from `upstream/main`. Keep it current: after a sync, each row
must still apply; drop rows that upstream has absorbed. Update this file in the same commit as the patch.

## Patches to upstream files

> Exact snippets, the reason for each, and keep/drop rules per conflict are in
> [`docs/fork-patch-details.md`](docs/fork-patch-details.md). Read it before resolving any rebase conflict.

| Date | File(s) | What changed | Why | How to re-apply if it conflicts |
| --- | --- | --- | --- | --- |
| 2026-12-03 | `src/electron/gateway/channel-registry.ts` | `register()` returns early if `!isChannelAllowed(type)` (+1 import) | Restriction plugins: disallowed channel adapters never register | Re-add the early return at the top of `register()` after the `const { metadata } = entry;` line |
| 2026-12-03 | `src/electron/gateway/index.ts` | `loadChannels()` skips disallowed types; `enableChannel()` calls `assertChannelAllowed`; Graph email connect filters by `isChannelAllowed` (+1 import) | Stop saved channels of disallowed types from loading or enabling | Re-add the three one-liners; names are searchable via `// fork: restriction plugins` |
| 2026-12-03 | `src/electron/ipc/handlers.ts` | `assertChannelAllowed` in `GATEWAY_ADD_CHANNEL` and `GATEWAY_UPDATE_CHANNEL` (+1 import) | Backend enforcement; UI hiding alone is bypassable | Re-add after the channel is validated/fetched |
| 2026-12-03 | `src/electron/main.ts` | Import and call `setupRestrictionsHandlers()` next to `setupAdminPolicyHandlers()` | Expose merged restrictions to the renderer | Re-add the import and the call |
| 2026-12-03 | `src/electron/preload.ts` | `getRestrictions` bridge next to `getGatewayChannels` | Renderer reads restrictions | Re-add one line |
| 2026-12-03 | `src/renderer/components/Settings.tsx` | Filter sidebar items, search entries and "More Channels" sub-tabs with `useRestrictions()`; add a dedicated Teams sidebar item (shown only when Teams is the sole channel) (+2 imports) | Hide disabled channel UI | Re-apply `grep -n "fork: restriction plugins"` sites; take upstream's version of surrounding code first |
| 2026-12-03 | `src/electron/gateway/__tests__/channel-registry.test.ts` | Mock `restriction-service.isChannelAllowed` to true | The bundled pack would hide channels this suite tests | Re-add the `vi.mock` line |
| 2026-12-03 | `src/electron/gateway/index.ts` | Teams-over-Graph: guard in `createAdapterForChannel` routing `config.graph === true` rows to the new adapter; `findTeamsGraphChannel`, `saveTeamsGraphSignIn`, `removeTeamsGraphChannel` methods (+3 imports) | Signed-in-user Teams without a bot, plus one sign-in shared with Outlook | Re-add the `isTeamsGraphChannel` guard at the top of `case "teams":` and the three methods before `updateChannel`; see `docs/fork-patch-details.md` |
| 2026-12-03 | `src/electron/main.ts` | `setupRestrictionsHandlers(() => channelGateway)` | Give the Teams sign-in handler the live gateway | Re-add the arrow argument |
| 2026-12-03 | `src/electron/preload.ts` | 3 bridges: `teamsGraphSigninStatus`, `teamsGraphSigninStart`, `teamsGraphSignout` | Expose the sign-in flow to the renderer | Re-add after `getRestrictions` |
| 2026-12-03 | `src/renderer/components/TeamsSettings.tsx` | Whole file replaced by a single "Sign in with Microsoft" page | The bot credential form cannot be used (company disallows Teams bots) | On conflict take OUR version in full; upstream's bot form is intentionally unused |

## Files we added (no upstream conflict expected)

| File | Purpose |
| --- | --- |
| `CLAUDE.md` | Instructions for Claude sessions on this fork |
| `CUSTOM_PATCHES.md` | This ledger |
| `src/shared/restrictions.ts` | Restriction types, merge rules and predicates (used by main and renderer) |
| `src/electron/extensions/restriction-service.ts` | Loads `cowork.restrictions.json` from trusted dirs only |
| `src/electron/ipc/restrictions-handlers.ts` | `restrictions:get` IPC handler |
| `src/renderer/hooks/useRestrictions.ts` | Renderer hook |
| `src/electron/utils/microsoft-graph-env-oauth.ts` (+ test) | Delegated Microsoft sign-in using env-baked `MSGRAPH_*` credentials and a FIXED redirect URI (default `http://localhost:7860/auth/callback`, as registered on the Prism Azure app). Reads `.env` (gitignored) for gaps in the real environment |
| `src/electron/gateway/channels/teams-graph-reader.ts`, `teams-graph.ts`, `teams-graph-wiring.ts` (+ tests) | Teams-over-Graph adapter: trigger rules, polling adapter, row-to-adapter wiring |
| `src/electron/extensions/teams-reader-plugins.ts` | Loads declarative `cowork.teams-reader.json` reader plugins from trusted dirs |
| `resources/plugin-packs/teams-self-chat/cowork.teams-reader.json` | The bundled self-chat reader plugin |
| `resources/plugin-packs/enterprise-restrictions/cowork.restrictions.json` | The org policy itself (currently: channels allow `teams` only) |
| `src/shared/__tests__/restrictions.test.ts`, `src/electron/extensions/__tests__/restriction-service.test.ts` | Tests |
| `docs/fork-restrictions-plugin-spec.md` | Design spec for restriction plugins (feature disable / UI hide) |
| `docs/fork-patch-details.md` | Per-patch detail and rebase rules for agents resolving conflicts |
| `.claude/commands/sync-upstream.md` | `/sync-upstream` slash command |
| `.github/workflows/sync-upstream-main.yml` | Hourly Action that fast-forwards `main` from upstream (needs `SYNC_TOKEN` secret) |

## Local-only (never commit)

- `start.sh`: machine-specific launcher (nvm, Zscaler CA, Electron download fallback)
