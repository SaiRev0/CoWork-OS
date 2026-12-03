# Custom patches

Ledger of every way `custom/main-patches` differs from `upstream/main`. Keep it current: after a sync, each row
must still apply; drop rows that upstream has absorbed. Update this file in the same commit as the patch.

## Patches to upstream files

| Date | File(s) | What changed | Why | How to re-apply if it conflicts |
| --- | --- | --- | --- | --- |
| _none yet_ | | | | |

## Files we added (no upstream conflict expected)

| File | Purpose |
| --- | --- |
| `CLAUDE.md` | Instructions for Claude sessions on this fork |
| `CUSTOM_PATCHES.md` | This ledger |
| `.claude/commands/sync-upstream.md` | `/sync-upstream` slash command |
| `.github/workflows/sync-upstream-main.yml` | Hourly Action that fast-forwards `main` from upstream (needs `SYNC_TOKEN` secret) |

## Local-only (never commit)

- `start.sh`: machine-specific launcher (nvm, Zscaler CA, Electron download fallback)
