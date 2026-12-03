/**
 * Restriction service (fork-only). See docs/fork-restrictions-plugin-spec.md.
 *
 * Loads `cowork.restrictions.json` files from TRUSTED locations only:
 *   1. the bundled plugin-packs directory (ships with the fork build), and
 *   2. the organization plugin directory from Admin Policies.
 * User-scope extensions (~/.cowork/extensions) are deliberately ignored, so a user cannot drop in a
 * permissive file. Restrictions only narrow, so extra files from trusted dirs can never widen access.
 *
 * Loading is synchronous and lazy so it works before the (deferred) plugin registry initializes.
 */

import * as fs from "fs";
import * as path from "path";
import { createRequire } from "module";
import { createLogger } from "../utils/logger";
import {
  EMPTY_RESTRICTIONS,
  isChannelAllowed as isChannelAllowedBy,
  mergeRestrictions,
  parseRestrictionManifest,
  type RestrictionManifest,
  type Restrictions,
} from "../../shared/restrictions";

const logger = createLogger("RestrictionService");

export const RESTRICTIONS_MANIFEST_FILENAME = "cowork.restrictions.json";

let cached: Restrictions | null = null;

function readManifest(file: string): RestrictionManifest | null {
  try {
    if (!fs.existsSync(file)) return null;
    return parseRestrictionManifest(JSON.parse(fs.readFileSync(file, "utf-8")));
  } catch (error) {
    // Fail closed is not possible without knowing intent; log loudly so a bad file is noticed.
    logger.error(`Ignoring unreadable restriction manifest ${file}:`, error);
    return null;
  }
}

/** Read every restriction manifest directly inside `dir` or in its immediate subdirectories. */
export function loadRestrictionManifestsFromDir(dir: string): RestrictionManifest[] {
  const manifests: RestrictionManifest[] = [];
  const own = readManifest(path.join(dir, RESTRICTIONS_MANIFEST_FILENAME));
  if (own) manifests.push(own);

  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return manifests;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifest = readManifest(path.join(dir, entry.name, RESTRICTIONS_MANIFEST_FILENAME));
    if (manifest) manifests.push(manifest);
  }
  return manifests;
}

export function loadRestrictionsFromDirs(dirs: string[]): Restrictions {
  return mergeRestrictions(dirs.flatMap((dir) => loadRestrictionManifestsFromDir(dir)));
}

/** Bundled plugin-packs dir plus the organization plugin dir. Never user-scope extensions. */
export function getTrustedDirs(): string[] {
  const dirs: string[] = [];

  let isPackaged = false;
  try {
    const electron = createRequire(__filename)("electron") as { app?: { isPackaged?: boolean } };
    isPackaged = electron.app?.isPackaged === true;
  } catch {
    // Not running under Electron (tests, CLI).
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  dirs.push(
    isPackaged
      ? path.join(resourcesPath || "", "plugin-packs")
      : path.join(process.cwd(), "resources", "plugin-packs"),
  );

  try {
    // oxlint-disable-next-line typescript/no-require-imports
    const { getOrgPluginDir } = require("../admin/policies");
    const orgDir = getOrgPluginDir();
    if (orgDir) dirs.push(orgDir);
  } catch {
    // Admin policies unavailable.
  }
  return dirs;
}

/** Merged restrictions from all trusted locations. Loaded once, then cached. */
export function getRestrictions(): Restrictions {
  if (!cached) {
    try {
      cached = loadRestrictionsFromDirs(getTrustedDirs());
    } catch (error) {
      logger.error("Failed to load restrictions; applying none:", error);
      cached = EMPTY_RESTRICTIONS;
    }
  }
  return cached;
}

/** Drop the cache so the next read re-scans disk (for example after an org directory change). */
export function reloadRestrictions(): Restrictions {
  cached = null;
  return getRestrictions();
}

export function isChannelAllowed(type: string): boolean {
  return isChannelAllowedBy(getRestrictions(), type);
}

export function assertChannelAllowed(type: string): void {
  if (!isChannelAllowed(type)) {
    throw new Error(`The "${type}" channel is disabled by organization policy.`);
  }
}
