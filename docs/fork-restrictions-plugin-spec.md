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

## Testing

- Unit tests for merge/helpers in `src/shared/__tests__/restrictions.test.ts`.
- Per-gate tests next to the code they gate. Run `build:electron`, `build:react`, `type-check`, `lint`, and the
  touched Vitest files.
