/**
 * User-defined Teams triggers (fork-only). A trigger is a keyword plus the bot (agent role) that answers it, e.g.
 * "!mail" -> the email assistant, "!cal" -> the calendar assistant. They are self-chat only: the reader rules in
 * teams-graph-reader.ts accept only the signed-in user's own messages there, so a user can safely edit them.
 * Triggers that let OTHER people fire the agent are not stored here; those stay admin-installed reader plugins.
 */

import type { TeamsReaderSettings } from "./teams-graph-reader";

export interface TeamsTrigger {
  keyword: string;
  /** Agent role (bot) that answers. Unset = the channel's default assistant. */
  agentRoleId?: string;
  label?: string;
}

export const MAX_TEAMS_TRIGGERS = 10;
export const DEFAULT_TEAMS_TRIGGERS: TeamsTrigger[] = [{ keyword: "!prism" }];

export type TriggerValidation =
  | { ok: true; triggers: TeamsTrigger[] }
  | { ok: false; error: string };

/** Lenient read of stored config: drops anything malformed rather than failing the whole channel. */
export function parseTriggers(raw: unknown): TeamsTrigger[] {
  const result = validateTriggers(raw);
  if (result.ok) return result.triggers;
  if (!Array.isArray(raw)) return [];
  const kept: TeamsTrigger[] = [];
  for (const item of raw) {
    const single = validateTriggers([item]);
    if (single.ok && !kept.some((t) => t.keyword === single.triggers[0].keyword)) {
      kept.push(single.triggers[0]);
    }
  }
  return kept.slice(0, MAX_TEAMS_TRIGGERS);
}

/** Strict validation for saving from the settings page, with an error the user can act on. */
export function validateTriggers(raw: unknown): TriggerValidation {
  if (!Array.isArray(raw)) return { ok: false, error: "Triggers must be a list." };
  if (raw.length > MAX_TEAMS_TRIGGERS) {
    return { ok: false, error: `At most ${MAX_TEAMS_TRIGGERS} triggers are allowed.` };
  }
  const triggers: TeamsTrigger[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") return { ok: false, error: "Invalid trigger." };
    const { keyword, agentRoleId, label } = item as Record<string, unknown>;
    const word = typeof keyword === "string" ? keyword.trim().toLowerCase() : "";
    if (!word) return { ok: false, error: "Every trigger needs a keyword." };
    if (/\s/.test(word)) return { ok: false, error: `"${word}" must not contain spaces.` };
    if (word.length > 50) return { ok: false, error: `"${word.slice(0, 20)}…" is too long.` };
    if (seen.has(word)) return { ok: false, error: `"${word}" is used more than once.` };
    seen.add(word);
    triggers.push({
      keyword: word,
      ...(typeof agentRoleId === "string" && agentRoleId.trim()
        ? { agentRoleId: agentRoleId.trim() }
        : {}),
      ...(typeof label === "string" && label.trim() ? { label: label.trim().slice(0, 80) } : {}),
    });
  }
  return { ok: true, triggers };
}

export function readersFromTriggers(triggers: TeamsTrigger[]): TeamsReaderSettings[] {
  return triggers.map((trigger) => ({
    mode: "self-chat" as const,
    keyword: trigger.keyword,
    allowedChatIds: [],
    ...(trigger.agentRoleId ? { agentRoleId: trigger.agentRoleId } : {}),
    ...(trigger.label ? { label: trigger.label } : {}),
  }));
}

/**
 * Admin plugin readers win over user triggers that claim the same mode and keyword, so an organization can
 * pin a keyword to a bot and a user cannot hijack it.
 */
export function mergeReaders(
  pluginReaders: TeamsReaderSettings[],
  userReaders: TeamsReaderSettings[],
): TeamsReaderSettings[] {
  const taken = new Set(pluginReaders.map((r) => `${r.mode}:${r.keyword}`));
  return [...pluginReaders, ...userReaders.filter((r) => !taken.has(`${r.mode}:${r.keyword}`))];
}
