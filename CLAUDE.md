# CLAUDE.md — fork workflow for CoWork-OS

This is a **personal fork** of `CoWork-OS/CoWork-OS`. The fork is kept in constant sync with upstream, so every
change here must be **as small and as easy to re-apply as possible**.

## Remotes and branches

| Name | What it is |
| --- | --- |
| `upstream` | `https://github.com/CoWork-OS/CoWork-OS.git`, the original project (read-only for us) |
| `origin` | `https://github.com/SaiRev0/CoWork-OS.git`, our fork |
| `main` | **Pure mirror of `upstream/main`.** Never commit to it. Never put our patches on it. |
| `custom/main-patches` | **Our working branch.** `upstream/main` plus a small stack of our own commits. |

If `upstream` is missing: `git remote add upstream https://github.com/CoWork-OS/CoWork-OS.git`.

**Before editing anything, run `git branch --show-current`. If it is `main`, switch to `custom/main-patches` first**
(or a short-lived `custom/<topic>` branch off it). Do not make code changes on `main`.

## Rules for making changes (minimal-diff policy)

The goal is that rebasing onto a new upstream never conflicts. So:

1. **Smallest possible diff.** Change the fewest files and lines that solve the problem. No drive-by fixes,
   refactors, renames, comment edits, or import reordering in upstream files.
2. **Prefer additive over editing.** Put new logic in a **new file** and wire it in with a one-line change to the
   upstream file, rather than rewriting upstream code. Prefer config, env vars, skills (`resources/skills/<name>/`)
   and other extension points over patching core code.
3. **Do not reformat.** Never run a formatter or linter `--fix` on an existing file. Only format files you create
   (`npx oxfmt <new-file>`). Whole-file formatting churn is the #1 cause of rebase conflicts.
4. **Never touch generated or lock files** (`package-lock.json`, `dist/`, `CHANGELOG.md`, version numbers in
   `package.json`) unless the task requires it. Version bumps and stats commits come from upstream.
5. **Do not move or rename upstream files.**
6. **Log every patch to upstream files** in `CUSTOM_PATCHES.md` (file, what, why, how to re-apply). New files we
   own don't need a row, but list them.
7. **One logical change per commit**, so a conflicting patch can be dropped or redone individually.
   Use conventional commits: `type(scope): description` (e.g. `fix(gateway): ...`).
8. Local-only files that must not be committed: `start.sh` (machine-specific launcher), any `package-lock.json`
   diff from a local `npm install`. Leave them unstaged; `git add` specific paths, never `git add -A`.

## Syncing with upstream

`main` is fast-forwarded automatically every hour by `.github/workflows/sync-upstream-main.yml` (needs the
`SYNC_TOKEN` secret). Always `git fetch origin` and `git checkout main && git pull --ff-only` before rebasing. The
rebase of `custom/main-patches` stays manual (`/sync-upstream`) because it can need conflict resolution.

Use the `/sync-upstream` command (`.claude/commands/sync-upstream.md`), or manually:

```bash
git fetch upstream
git checkout main && git merge --ff-only upstream/main && git push origin main     # mirror; must be a fast-forward
git checkout custom/main-patches && git rebase main                                  # replay our patches on top
git push --force-with-lease origin custom/main-patches
```

- If `--ff-only` fails, `main` has a stray commit. Stop and tell the user; do not force it without asking.
- `rerere` is enabled, so conflict resolutions are remembered. When resolving a conflict, **take upstream's version
  and re-apply our minimal change on top**; do not keep our older rewrite of the surrounding code.
- If a patch is now fixed or superseded upstream, drop it (`git rebase -i` is not available in this environment; use
  `git rebase --onto` or `git revert`/cherry-pick) and remove its `CUSTOM_PATCHES.md` row.
- After a sync, run the checks below before pushing.
- Force-pushing is only for `custom/*` branches on `origin`. Never force-push `main`. Always `--force-with-lease`.

## Project facts (from upstream; see `CONTRIBUTING.md` and `docs/development.md`)

- Electron + React + TypeScript app. Node **24+**, npm 10+. Local launcher: `./start.sh` (uses nvm Node 24.22.2 and
  the Zscaler CA; this machine is behind Zscaler).
- Setup: `npm run setup`. Dev: `npm run dev`.
- Checks, run only for what you touched; `type-check` alone is **not** enough because the Electron build is stricter:
  ```bash
  npm run build:electron   # main process (src/electron)
  npm run build:react      # renderer (src/renderer)
  npm run type-check
  npm run lint
  npm run test             # skill checks, Node suites, then Vitest
  ```
  Single test file: `npx vitest run path/to/file.test.ts`.
- Layout: main process `src/electron/`, renderer `src/renderer/`, shared types `src/shared/types.ts`, skills
  `resources/skills/`, tools `src/electron/agent/tools/` (registered in `tools/registry.ts`), docs `docs/`.
- Upstream code conventions apply to our code too: TS strict, no `console.log` (use the logger), validate IPC input in
  the main process, secrets only via Electron `safeStorage`, user-path file access through `checkProjectAccess`, tests
  in a sibling `__tests__/` folder.
- A gitleaks pre-commit hook may run (`npm run hooks:install`). Never bypass it with `--no-verify`.

## Working style for Claude sessions

- Start each session by reading this file and `CUSTOM_PATCHES.md` so you know what we already diverge on.
  When rebasing or resolving a conflict, also read `docs/fork-patch-details.md`: it records the exact lines we
  changed in upstream files, why, and what to keep or drop. Update it in the same commit as any new patch.
- Before changing upstream code, check whether upstream already has a setting, skill or hook that does the job.
- Do not commit, push, or open PRs unless asked. Never open PRs against `CoWork-OS/CoWork-OS` unless explicitly told;
  by default PRs target our fork (`SaiRev0/CoWork-OS`).
- When unsure whether a change is "minimal enough", propose the smaller alternative first.
