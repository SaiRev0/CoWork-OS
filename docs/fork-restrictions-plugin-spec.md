# Restriction plugins (fork-only design spec)

Status: proposed. Owned by the fork; not part of upstream.

## Goal

Let an organization disable features and hide UI by shipping a plugin, instead of patching core files for every
feature. Core gets a small, generic set of gates once. After that, "Teams only" or "no browser/phone control" is a
manifest edit.

## Non-goals

- Not a sandbox. A restriction is only as strong as the gate in core. Backend gates are enforcement; UI hiding is
  cosmetic.
- Not a way to remove code from the bundle.

## Manifest additions (`cowork.plugin.json`)

All fields optional. A manifest with only these fields needs no `main` and is treated as declarative.

```json
{
  "restrictions": {
    "channels": { "allow": ["teams"] },
    "tools": { "deny": ["browser_*"] },
    "features": ["chronicle", "phone-control"],
    "ipc": { "deny": ["gateway:addChannel:whatsapp"] }
  },
  "ui": {
    "hide": ["settings.tab.whatsapp", "settings.tab.telegram", "settings.tab.slack"]
  }
}
```

Merge rules across enabled plugins: `allow` lists intersect, `deny` and `hide` lists union. Restrictions can only
narrow; no plugin can widen what another denies.

## Core pieces

New files (ours, no rebase conflicts):

- `src/shared/restrictions.ts`: types, merge logic, and pure helpers: `isChannelAllowed(type)`,
  `isToolAllowed(name)`, `isFeatureEnabled(id)`, `isUiHidden(id)`.
- `src/electron/extensions/restriction-service.ts`: reads restriction manifests from trusted locations and holds the
  merged result.

One-line gates in upstream files (each logged in `CUSTOM_PATCHES.md`):

| Upstream file | Gate |
| --- | --- |
| `src/electron/extensions/loader.ts` | `validateManifest` accepts `restrictions`/`ui` as declarative content |
| `src/electron/main.ts` | load restrictions synchronously before gateway init; skip startup of disabled features |
| `src/electron/gateway/channel-registry.ts` | `register()` returns early for disallowed channels |
| `src/electron/gateway/index.ts` | `loadChannels()` skips disallowed channels |
| `src/electron/ipc/handlers.ts` | add/enable/update channel handlers reject disallowed types; new `restrictions:get` handler |
| `src/electron/agent/tools/registry.ts` | filter tool list by `isToolAllowed` |
| `src/electron/preload.ts` | expose `restrictions:get` to the renderer |
| `src/renderer/components/Settings.tsx` | filter `sidebarItems` and `secondaryChannelItems` by `isUiHidden` |

## Trust model

Restriction manifests are honored only from trusted sources:

1. a bundled directory shipped with our fork build (for example `resources/restrictions/`), and
2. the organization plugin directory from Admin Policies.

User-scope plugins in `~/.cowork/extensions/` are ignored for restrictions. Pair with Admin Policies
`packs.required` so users cannot disable the restriction pack.

## Load order

Restrictions load before `ChannelGateway` is constructed and before the renderer's first settings render. They do
not wait for the deferred plugin registry (`main.ts` `deferStartupTask("plugin-registry", ...)`).

## Phasing

1. **Phase 1 (immediate need):** channels allowlist plus `ui.hide` for settings tabs. Teams-only setup.
2. Phase 2: `restrictions.tools` and `restrictions.ipc`.
3. Phase 3: `restrictions.features` (subsystem startup gates), added per feature as needed.

## Open points

- Whether `registerChannel`/`registerTool` in `PluginAPI` are wired at all upstream (they are stored in
  `registry.ts` but I found no consumer). Not needed for this design, but worth knowing before relying on them.
- Stable IDs for `ui.hide`. Start with settings tab keys already used in `Settings.tsx`.

## Teams over Microsoft Graph (delegated sign-in)

Replaces the Bot Framework Teams channel for this fork: the company does not allow registering a Teams bot, so the
agent acts as the signed-in user through Microsoft Graph. The bot adapter stays in the code, unused and hidden.

**Goal:** a user messages their own Teams self-chat and the agent acts for them (files, tasks, Outlook mail).

**Credentials:** baked in via `MSGRAPH_CLIENT_ID`, `MSGRAPH_CLIENT_SECRET`, `MSGRAPH_TENANT_ID`,
`MSGRAPH_REDIRECT_URI` (real environment, or a gitignored `.env`). The redirect URI is fixed by the Azure app
registration (`http://localhost:7860/auth/callback`). Implemented in `src/electron/utils/microsoft-graph-env-oauth.ts`.

**Single sign-in (required).** CoWork's Outlook mailbox does not use the Teams channel. It reads the `email` channel
row (`config.oauthProvider = "microsoft"`, `oauthClientId`, `oauthClientSecret`, `refreshToken`) and refreshes its own
tokens with `Mail.ReadWrite`. So one sign-in must do two things:

1. Request Teams and mail scopes in one consent (`User.Read`, `Chat.Read`, `ChatMessage.Send`, `Mail.ReadWrite`,
   `offline_access`). One Graph refresh token can later be redeemed for either subset.
2. Store that refresh token in the Teams channel row and also in an `email` channel row, so the mailbox tools work
   with no second sign-in.

The `email` row is only storage for mailbox access. Email stays disabled as a communication channel: the restriction
gates still stop it from loading in the gateway, so inbox messages never become agent tasks.

**Open risks, to verify at the first real sign-in:**
- The Azure app may not allow `Mail.ReadWrite` (Prism's own scope list only has `Mail.Read` and `Mail.Send`) or may
  need admin consent for chat scopes. If so, mailbox tools cannot share the sign-in until the app is changed.
- A refresh token must be redeemable for each scope subset. This is documented Microsoft behavior but untested here.

**Reader plugins (declarative, trusted directories only).** Each is a manifest with a `teamsReader` block; no code runs.

| Plugin | Trigger | Where | Safeguards |
| --- | --- | --- | --- |
| `teams-self-chat` (base) | the user only | their self-chat | keyword required |
| `teams-my-messages` | the user only | any chat they are in | keyword required |
| `teams-selected-channels` | anyone in the channel | only explicitly chosen channels | keyword, limited access profile, `[CoWork]` reply prefix, rate limit |

With no reader plugin installed the channel signs in but reads nothing.

**Safety defaults:** tasks from Teams run in a bounded access profile; risky actions ask in the same chat and the user
answers `/approve` or `/deny`.

## Testing

- Unit tests for merge/helpers in `src/shared/__tests__/restrictions.test.ts`.
- Per-gate tests next to the code they gate. Run `build:electron`, `build:react`, `type-check`, `lint`, and the
  touched Vitest files.
