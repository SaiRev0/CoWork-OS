---
description: Sync main with upstream and rebase custom/main-patches onto it
---

Sync this fork with upstream following the rules in CLAUDE.md. Stop and report at any failure; don't improvise.

1. Check `git status`. If the tree has uncommitted tracked changes (other than a local `package-lock.json` artifact),
   ask me before continuing. Ensure the `upstream` remote exists (add it if missing).
2. `git fetch upstream`, then show how many commits upstream is ahead of `main`.
3. `git checkout main && git merge --ff-only upstream/main`. If it is not a fast-forward, stop and tell me.
   Then `git push origin main`.
4. `git checkout custom/main-patches && git rebase main`. On conflicts: take upstream's version of the surrounding
   code and re-apply only our minimal change (see the row in `CUSTOM_PATCHES.md`). Continue with
   `git rebase --continue`. If a patch is obsolete because upstream fixed it, drop it and remove its ledger row.
5. Update `CUSTOM_PATCHES.md` if any patch changed or was dropped.
6. Run `npm run build:electron`, `npm run build:react` and `npm run type-check`, plus tests for files our patches
   touch. Report failures; don't push on red.
7. Only after green: `git push --force-with-lease origin custom/main-patches`.
8. Summarize: upstream commits pulled, patches that conflicted or were dropped, and check results.
