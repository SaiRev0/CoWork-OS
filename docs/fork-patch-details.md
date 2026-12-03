# Fork patch details (read this before resolving a rebase conflict)

Companion to `CUSTOM_PATCHES.md`. The ledger says *which* upstream files we changed. This file says *exactly what*,
*why*, and *what to keep or drop* when upstream moves. It is written for an agent doing `/sync-upstream`.

## The one idea

All patches below implement a single feature: **restriction plugins**. A `cowork.restrictions.json` file in a trusted
directory can narrow what the app allows (today: which channel types exist, which settings tabs show). See
`docs/fork-restrictions-plugin-spec.md` for the design.

Every upstream-file edit is a **tiny gate** that calls into code we own. The logic lives in our own files, so a
conflict never means "rewrite the logic"; it means "re-attach the gate".

## Rebase rules for these patches

1. **Take upstream's version of the surrounding code, then re-add only our gate.** Never keep our older copy of a
   block because it is ours.
2. Every upstream-file line we added is tagged with `// fork: restriction plugins`, except import lines and the two
   multi-line blocks noted below. Find them all with:
   ```bash
   grep -rn "fork: restriction plugins" src
   grep -rln "restriction-service\|shared/restrictions\|useRestrictions" src
   ```
3. If upstream builds the same capability (a feature-flag, channel allowlist or settings-visibility mechanism),
   **drop our gate for that area** and port the policy to upstream's mechanism. Remove the matching row here and in
   `CUSTOM_PATCHES.md`.
4. If a gated function was renamed or split, put the gate where the same decision is now made, not on the old name.
5. After any conflict resolution, run the verification block at the bottom.

## Files we own (never conflict; never drop unless the feature is removed)

| File | Role |
| --- | --- |
| `src/shared/restrictions.ts` | Types, parsing, merge rules, predicates. Pure; used by main and renderer. |
| `src/electron/extensions/restriction-service.ts` | Loads `cowork.restrictions.json` from trusted dirs; exports `isChannelAllowed` / `assertChannelAllowed`. |
| `src/electron/ipc/restrictions-handlers.ts` | The `restrictions:get` IPC handler. |
| `src/renderer/hooks/useRestrictions.ts` | Renderer hook that reads restrictions over IPC. |
| `src/electron/utils/microsoft-graph-env-oauth.ts` | Microsoft Graph sign-in with env-baked credentials and a fixed redirect URI. No upstream file is edited for it; it reuses the stock helper's authorize-URL builder and token refresh. Credentials: `MSGRAPH_CLIENT_ID`, `MSGRAPH_CLIENT_SECRET`, `MSGRAPH_TENANT_ID`, `MSGRAPH_REDIRECT_URI`, from the real environment or a gitignored `.env` (repo root, or the user-data dir when packaged). |
| `resources/plugin-packs/enterprise-restrictions/cowork.restrictions.json` | **The policy itself.** Currently: channels allow `teams` only. |
| `src/shared/__tests__/restrictions.test.ts`, `src/electron/extensions/__tests__/restriction-service.test.ts` | Tests. |
| `docs/fork-restrictions-plugin-spec.md`, `docs/fork-patch-details.md` | Design and this guide. |

## Patches to upstream files

Each entry: where, the exact change, why, and what to do on conflict.

### 1. `src/electron/gateway/channel-registry.ts`

- **Import:** `import { isChannelAllowed } from "../extensions/restriction-service";` (after the `createLogger` import).
- **Gate:** in `ChannelRegistry.register(entry)`, right after `const { metadata } = entry;`:
  ```ts
  if (!isChannelAllowed(metadata.type)) return; // fork: restriction plugins
  ```
- **Why:** every built-in channel registers through `register()` (called from `registerBuiltinChannels()`). Returning
  early means a disallowed channel never exists in the registry, so nothing downstream can create its adapter.
- **Keep:** always, while restrictions exist.
- **On conflict:** re-add the single early return at the top of `register()`. If upstream stops routing built-ins
  through `register()`, gate the new entry point instead.

### 2. `src/electron/gateway/index.ts` (`ChannelGateway`) — three gates

- **Import:** `import { assertChannelAllowed, isChannelAllowed } from "../extensions/restriction-service";` (after the
  `createLogger` import).
- **Gate A, `enableChannel()`:** after the `if (!channel) { throw new Error("Channel not found"); }` block:
  ```ts
  assertChannelAllowed(channel.type); // fork: restriction plugins
  ```
  *Why:* stops a channel row that already exists in the database from being switched on.
- **Gate B, `loadChannels()`:** first line inside the `try` of the `for (const channel of channels)` loop:
  ```ts
  if (!isChannelAllowed(channel.type)) continue; // fork: restriction plugins
  ```
  *Why:* channels saved before the policy existed (or restored from a backup) must not load at startup. Rows are
  not deleted; they simply never load.
- **Gate C, `connectMicrosoftEmailGraphChannels()`:** this is a multi-line change with no inline tag. The filter
  became
  ```ts
  .filter((channel) => this.isMicrosoftEmailOAuthChannel(channel) && isChannelAllowed(channel.type))
  ```
  *Why:* Microsoft Outlook email channels skip `loadChannels()` (they `continue` for OAuth email) and connect through
  this separate path, so Gate B alone would not stop them.
- **Keep:** all three. They cover three different startup/enable paths.
- **On conflict:** re-apply each at the equivalent spot. If upstream merges the Graph email path into the normal
  load path, Gate C becomes unnecessary; keep B and delete C.

### 3. `src/electron/ipc/handlers.ts` — two gates

- **Import:** `import { assertChannelAllowed } from "../extensions/restriction-service";` (after the `logger` import).
- **Gate A, `IPC_CHANNELS.GATEWAY_ADD_CHANNEL` handler:** right after the `validateInput(AddChannelSchema, ...)`
  statement:
  ```ts
  assertChannelAllowed(validated.type); // fork: restriction plugins
  ```
- **Gate B, `IPC_CHANNELS.GATEWAY_UPDATE_CHANNEL` handler:** right after `if (!channel) throw new Error("Channel not found");`:
  ```ts
  assertChannelAllowed(channel.type); // fork: restriction plugins
  ```
- **Why:** this is the real enforcement against a compromised or modified renderer. UI hiding alone is cosmetic.
- **Known gap (intentional):** `GATEWAY_TEST_CHANNEL` and the enable path through IPC are not gated here. Enable is
  covered by `ChannelGateway.enableChannel()` (patch 2A). Test only works on a loaded channel.
- **On conflict:** re-add after validation. If a new `GATEWAY_*` handler creates or reconfigures channels, gate it
  too.

### 4. `src/electron/main.ts`

- **Import:** `import { setupRestrictionsHandlers } from "./ipc/restrictions-handlers";` (after the
  `setupAdminPolicyHandlers` import).
- **Call:** `setupRestrictionsHandlers();` on the line after `setupAdminPolicyHandlers();`.
- **Why:** registers the `restrictions:get` IPC handler so the renderer can read the policy.
- **On conflict:** put the call beside wherever admin-policy handlers are registered.

### 5. `src/electron/preload.ts`

- **Line:** in the `contextBridge.exposeInMainWorld("electronAPI", {...})` object, after `getGatewayChannels`:
  ```ts
  getRestrictions: () => ipcRenderer.invoke("restrictions:get"),
  ```
- **Why:** exposes the policy to the renderer. The `ElectronAPI` type is derived from this object, so no separate
  type edit exists. The channel string is inlined (not added to `IPC_CHANNELS`) to avoid editing `src/shared/types.ts`.
- **On conflict:** re-add one line. The channel string must match `RESTRICTIONS_GET_CHANNEL` in
  `restrictions-handlers.ts`.

### 6. `src/renderer/components/Settings.tsx` — the largest patch

Imports (before `import "./settings.css";`):
```ts
import { useRestrictions } from "../hooks/useRestrictions";
import { isSecondaryChannelHidden, isSettingsTabHidden } from "../../shared/restrictions";
```

Four edits:

- **A, `SettingsSidebar`:** `const restrictions = useRestrictions();` after `hasSidebarSearch`; add
  `.filter((item) => !isSettingsTabHidden(restrictions, item.tab))` to the `settingsSidebarItems` chain; add
  `restrictions` to the `useMemo` dependency array. *Why:* hides the WhatsApp, Telegram, Slack and More Channels
  entries (More Channels is swapped for a dedicated Teams entry when Teams is the only channel; see E).
- **B, sidebar search entries:** `...(sidebarSearchEntries[item.tab] ?? [])` became a `.filter(...)` that drops
  entries whose `target.secondaryChannel` is hidden. *Why:* otherwise searching "discord" still jumps to a hidden
  panel. (Multi-line; tagged at its closing line.)
- **C, `Settings` component:** `const restrictions = useRestrictions();` after the `activeSecondaryChannel` state.
- **D, More Channels render:** in the `activeTab === "morechannels" || activeTab === "teams"` IIFE, compute
  `visibleSecondaryItems`, rename the old `effectiveSecondary` computation to `requestedSecondary`, and derive
  `effectiveSecondary` as `requestedSecondary` if still visible, otherwise the first visible item. Change
  `secondaryChannelItems.map(` to `visibleSecondaryItems.map(` in the tab strip. *Why:* only allowed channels get a
  sub-tab, and the panel never renders a hidden channel's settings component.
- **E, new sidebar entry:** a `{ tab: "teams", label: "Teams", group: "Communication", icon: <UsersRound {...I} /> }`
  item placed just before the `morechannels` item in `sidebarItems`. The `teams` tab already existed upstream as a
  `SettingsTab` and as a render branch; it just had no sidebar entry. `isSettingsTabHidden` shows it only when Teams
  is the sole channel left, and then hides "More Channels" in its favor. With several channels it stays hidden.
- **F, More Channels panel:** the header (`<h2>More Channels</h2>`) and the sub-tab strip are wrapped in
  `{visibleSecondaryItems.length > 1 && ( ... )}` so a lone Teams panel has no redundant chrome. These wrappers are
  not re-indented (we never reformat upstream files), so Prettier-style diffs will look odd; leave them.
- **Keep:** all of it. It is the visible half of the feature.
- **On conflict:** `Settings.tsx` is ~10k lines and edited upstream often. **Take upstream's file, then re-apply
  A-D by hand using the descriptions above.** Do not try to merge hunks. The JSX of the six lines above is stable
  enough to re-find by searching `secondaryChannelItems`, `settingsSidebarItems` and `sidebarSearchEntries`. If
  upstream moves the sidebar or More Channels into its own file, apply the same gates there.
- **Also check after upstream changes:** the `teams` `SettingsTab` value and its `activeTab === "teams"` render
  branch; our dedicated Teams button depends on them. And a new channel added upstream (new `ChannelType`, new `SecondaryChannel`, or
  a new top-level channel tab). Add it to `PRIMARY_CHANNEL_TABS` / `SECONDARY_CHANNEL_TABS` in
  `src/shared/restrictions.ts`, otherwise its tab will not be hidden. The backend gate already covers it by type.

### 7. `src/electron/gateway/__tests__/channel-registry.test.ts`

- **Change:** `vi` added to the vitest import, and
  ```ts
  vi.mock("../../extensions/restriction-service", () => ({ isChannelAllowed: () => true }));
  ```
- **Why:** the bundled policy allows only Teams, so without this mock the suite's Telegram, Slack, Discord and
  email assertions fail.
- **On conflict:** re-add. If upstream rewrites the test, keep the mock at the top of the file.

## Not changed on purpose

- `src/shared/types.ts`: no new IPC enum entry or type. We kept the diff out of this heavily edited file.
- `src/electron/extensions/loader.ts` and `registry.ts`: restrictions use their own manifest filename and loader, so
  upstream's plugin manifest validation is untouched.
- `package.json`: the bundled pack directory is already copied by the existing `resources/plugin-packs` entry in
  `extraResources`, so no packaging change was needed.

## Behavior to preserve (use this to judge a conflict)

1. With the bundled policy, only the `teams` channel type can register, load, be added, updated or enabled.
2. With no policy file, nothing is restricted. The code must fail open when files are missing or malformed.
3. `allow` lists intersect and `deny`/`hide` lists union across files, so restrictions only narrow.
4. User-scope extensions (`~/.cowork/extensions`) are never a source of restrictions.
5. The renderer hides UI, but the main process enforces. Do not rely on the UI gate alone.

## Teams over Microsoft Graph (patch summary)

New files, no upstream conflicts expected:

| File | Purpose |
| --- | --- |
| `src/electron/gateway/channels/teams-graph-reader.ts` | Pure trigger-evaluation rules (reader modes, keyword, HTML stripping). 20 unit tests. |
| `src/electron/gateway/channels/teams-graph.ts` | `ChannelAdapter` that polls Graph, dispatches messages, sends replies. 12 unit tests. |
| `src/electron/gateway/channels/teams-graph-wiring.ts` | Glues a stored channel row to the adapter; mirrors the refresh token to the mailbox row for single sign-in. |
| `src/electron/extensions/teams-reader-plugins.ts` | Loads `cowork.teams-reader.json` from trusted dirs; declarative only. |
| `resources/plugin-packs/teams-self-chat/cowork.teams-reader.json` | The bundled self-chat reader plugin. |
| `src/renderer/components/TeamsSettings.tsx` | Replacement settings page — a single Sign-in button. |

Upstream file patches:

| File | Change | How to re-apply on conflict |
| --- | --- | --- |
| `src/electron/gateway/index.ts` | 2 new imports + a gate in `createAdapterForChannel` to route `config.graph === true` rows to the new adapter instead of the Bot Framework adapter. 3 new methods: `findTeamsGraphChannel`, `saveTeamsGraphSignIn`, `removeTeamsGraphChannel`. | Re-add the guard at the top of the `case "teams":` block; re-add the methods near `removeChannel`. |
| `src/electron/ipc/restrictions-handlers.ts` | Extended with Teams sign-in IPC handlers and the `gateway` parameter. | File is ours; no rebase conflict. |
| `src/electron/main.ts` | Pass `() => channelGateway` to `setupRestrictionsHandlers()`. | Re-add the arrow after `setupRestrictionsHandlers(`. |
| `src/electron/preload.ts` | 3 new IPC bridges (`teamsGraphSigninStatus`, `teamsGraphSigninStart`, `teamsGraphSignout`). | Re-add after `getRestrictions`. |

**Single sign-in**: `saveTeamsGraphSignIn` writes the refresh token to both the `teams` channel row and an `email` channel
row (`config.teamsGraphShared = true`). The email row is storage only; it never loads as a comms channel (restriction
gate still active). `mirrorToMailbox` in `teams-graph-wiring.ts` keeps the email row current on every token refresh.

## Verification after any rebase or conflict resolution

Use Node 24 (`nvm use 24.22.2`); the default shell Node here is 20 and breaks the Vitest reporter.

```bash
grep -rn "fork: restriction plugins" src | wc -l        # expect 13 tagged lines at time of writing (1 registry, 2 gateway, 2 handlers, 8 Settings)
npm run build:electron && npm run build:react && npm run type-check
npx vitest run src/shared/__tests__/restrictions.test.ts \
  src/electron/extensions/__tests__/restriction-service.test.ts \
  src/electron/gateway src/electron/extensions
```

Then confirm the behavior list above, ideally by starting the app (`./start.sh`) and checking Settings shows Teams as
the only channel.
