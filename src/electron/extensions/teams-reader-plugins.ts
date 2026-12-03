/**
 * Teams reader plugins (fork-only). Each is a declarative `cowork.teams-reader.json`; no plugin code runs.
 * Loaded from TRUSTED directories only (same rule as restrictions), so users cannot add a reader that lets
 * other people trigger the agent. With no reader installed the Teams channel signs in but reads nothing.
 */

import * as fs from "fs";
import * as path from "path";
import { createLogger } from "../utils/logger";
import { getTrustedDirs } from "./restriction-service";
import {
  normalizeKeyword,
  type TeamsReaderMode,
  type TeamsReaderSettings,
} from "../gateway/channels/teams-graph-reader";

const logger = createLogger("TeamsReaderPlugins");

export const TEAMS_READER_MANIFEST_FILENAME = "cowork.teams-reader.json";
const MODES: readonly TeamsReaderMode[] = ["self-chat", "my-messages", "selected-channels"];

/** Validate untrusted JSON. Anything malformed, or a selected-channels reader with no chats, is dropped. */
export function parseTeamsReaderManifest(raw: unknown): TeamsReaderSettings | null {
  if (!raw || typeof raw !== "object") return null;
  const reader = (raw as Record<string, unknown>).teamsReader;
  if (!reader || typeof reader !== "object") return null;
  const { mode, keyword, chatIds, agentRoleId, label } = reader as Record<string, unknown>;
  if (typeof mode !== "string" || !MODES.includes(mode as TeamsReaderMode)) return null;

  const allowedChatIds = Array.isArray(chatIds)
    ? chatIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    : [];
  if (mode === "selected-channels" && allowedChatIds.length === 0) return null;

  return {
    mode: mode as TeamsReaderMode,
    keyword: normalizeKeyword(keyword),
    allowedChatIds: mode === "selected-channels" ? allowedChatIds : [],
    ...(typeof agentRoleId === "string" && agentRoleId.trim()
      ? { agentRoleId: agentRoleId.trim() }
      : {}),
    ...(typeof label === "string" && label.trim() ? { label: label.trim().slice(0, 80) } : {}),
  };
}

/**
 * Two readers that would both claim the same keyword in the same mode make routing ambiguous (which bot
 * answers?). Keep the first and report the rest so the settings page can warn.
 */
export function dedupeReaders(readers: TeamsReaderSettings[]): {
  readers: TeamsReaderSettings[];
  conflicts: TeamsReaderSettings[];
} {
  const taken = new Set<string>();
  const kept: TeamsReaderSettings[] = [];
  const conflicts: TeamsReaderSettings[] = [];
  for (const reader of readers) {
    const key = `${reader.mode}:${reader.keyword}`;
    if (taken.has(key)) conflicts.push(reader);
    else {
      taken.add(key);
      kept.push(reader);
    }
  }
  return { readers: kept, conflicts };
}

export function loadTeamsReadersFromDirs(dirs: string[]): TeamsReaderSettings[] {
  const readers = new Map<string, TeamsReaderSettings>();
  for (const dir of dirs) {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const file = path.join(dir, entry.name, TEAMS_READER_MANIFEST_FILENAME);
      try {
        if (!fs.existsSync(file)) continue;
        const reader = parseTeamsReaderManifest(JSON.parse(fs.readFileSync(file, "utf-8")));
        if (reader) readers.set(`${entry.name}:${JSON.stringify(reader)}`, reader);
        else logger.warn(`Ignoring invalid Teams reader manifest ${file}`);
      } catch (error) {
        logger.warn(`Ignoring unreadable Teams reader manifest ${file}:`, error);
      }
    }
  }
  return dedupeReaders([...readers.values()]).readers;
}

/** Installed readers, re-read each call so installing or removing a plugin needs no code change. */
export function getTeamsReaders(): TeamsReaderSettings[] {
  return loadTeamsReadersFromDirs(getTrustedDirs());
}
