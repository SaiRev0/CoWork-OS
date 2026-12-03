/**
 * Pure helpers for the Teams-over-Graph channel (fork-only). No I/O, so the trust-critical rules
 * (who may trigger the agent, and on what text) are unit-tested in isolation.
 *
 * Reader modes (see docs/fork-restrictions-plugin-spec.md):
 *   - "self-chat": only the signed-in user's own messages, in their self-chat.
 *   - "my-messages": only the signed-in user's own messages, in any chat they are in.
 *   - "selected-channels": anyone's messages, but only in explicitly chosen chats.
 * Every mode requires the trigger keyword at the start of the message.
 */

export type TeamsReaderMode = "self-chat" | "my-messages" | "selected-channels";

export interface TeamsReaderSettings {
  mode: TeamsReaderMode;
  /** Lower-cased, no spaces. Messages must start with it. */
  keyword: string;
  /** Chat ids the "selected-channels" mode may read. Ignored by the other modes. */
  allowedChatIds: string[];
  /** Agent role (bot) that answers messages matching this reader. Unset = the channel default. */
  agentRoleId?: string;
  /** Human label shown in settings, e.g. "Email assistant". */
  label?: string;
}

export const DEFAULT_TEAMS_KEYWORD = "!prism";
/** Prefix on every reply so nobody mistakes the agent for the user. */
export const TEAMS_REPLY_PREFIX = "[CoWork]";

export interface GraphChatMessage {
  id?: string;
  messageType?: string;
  createdDateTime?: string;
  from?: { user?: { id?: string; displayName?: string } | null } | null;
  body?: { contentType?: string; content?: string } | null;
  deletedDateTime?: string | null;
}

export function normalizeKeyword(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!value || /\s/.test(value) || value.length > 50) return DEFAULT_TEAMS_KEYWORD;
  return value;
}

const HTML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};

/** Graph returns HTML for most messages; reduce it to plain text. */
export function messageText(message: GraphChatMessage): string {
  const raw = message.body?.content ?? "";
  if (message.body?.contentType !== "html") return raw.trim();
  return raw
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (entity) => HTML_ENTITIES[entity] ?? entity)
    .trim();
}

/** If `text` starts with the keyword (case-insensitive, as a whole word), the prompt after it. */
export function stripKeyword(text: string, keyword: string): string | null {
  const lower = text.toLowerCase();
  if (!lower.startsWith(keyword)) return null;
  const rest = text.slice(keyword.length);
  // "!prismatic" must not match "!prism".
  if (rest && !/^[\s:,-]/.test(rest)) return null;
  const prompt = rest.replace(/^[\s:,-]+/, "").trim();
  return prompt || null;
}

export interface TriggerContext {
  settings: TeamsReaderSettings;
  /** The signed-in user's Graph id. */
  selfUserId: string;
  chatId: string;
  /** Id of the user's self-chat, when known. */
  selfChatId?: string;
  /** Message ids the adapter has already handled or sent itself. */
  seen: ReadonlySet<string>;
}

export interface Trigger {
  /** The reader that matched, so the right bot answers. */
  reader: TeamsReaderSettings;
  messageId: string;
  prompt: string;
  senderId: string;
  senderName: string;
  timestamp: Date;
}

/**
 * Decide whether a Graph message should reach the agent. Returns null for anything that must be ignored:
 * system events, deleted or empty messages, replays, the agent's own replies, the wrong chat or sender for the
 * mode, and messages without the keyword.
 */
export function evaluateMessage(message: GraphChatMessage, ctx: TriggerContext): Trigger | null {
  const { settings } = ctx;
  const id = message.id;
  if (!id || ctx.seen.has(id)) return null;
  if (message.messageType && message.messageType !== "message") return null;
  if (message.deletedDateTime) return null;

  const senderId = message.from?.user?.id;
  if (!senderId) return null;

  const text = messageText(message);
  if (!text) return null;
  // Our own replies are sent as the user, so they come back through the same chat.
  if (text.startsWith(TEAMS_REPLY_PREFIX)) return null;

  if (settings.mode === "self-chat") {
    if (!ctx.selfChatId || ctx.chatId !== ctx.selfChatId) return null;
    if (senderId !== ctx.selfUserId) return null;
  } else if (settings.mode === "my-messages") {
    if (senderId !== ctx.selfUserId) return null;
  } else if (settings.mode === "selected-channels") {
    if (!settings.allowedChatIds.includes(ctx.chatId)) return null;
  } else {
    return null;
  }

  const prompt = stripKeyword(text, settings.keyword);
  if (!prompt) return null;

  const timestamp = message.createdDateTime ? new Date(message.createdDateTime) : new Date();
  return {
    reader: settings,
    messageId: id,
    prompt,
    senderId,
    senderName: message.from?.user?.displayName || senderId,
    timestamp: Number.isNaN(timestamp.getTime()) ? new Date() : timestamp,
  };
}

/** Prefix an outgoing reply. Idempotent. */
export function withReplyPrefix(text: string): string {
  return text.startsWith(TEAMS_REPLY_PREFIX) ? text : `${TEAMS_REPLY_PREFIX} ${text}`;
}

/** Graph chat messages reject very long bodies; split on paragraph/line boundaries where possible. */
export function splitForTeams(text: string, limit = 24_000): string[] {
  if (text.length <= limit) return [text];
  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n\n", limit);
    if (cut < limit / 2) cut = rest.lastIndexOf("\n", limit);
    if (cut < limit / 2) cut = limit;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** Remember handled ids without growing forever; oldest are dropped first. */
export class BoundedIdSet {
  private readonly ids = new Set<string>();
  constructor(private readonly max = 2000) {}
  has(id: string): boolean {
    return this.ids.has(id);
  }
  add(id: string): void {
    this.ids.delete(id);
    this.ids.add(id);
    if (this.ids.size > this.max) {
      const oldest = this.ids.values().next().value;
      if (oldest !== undefined) this.ids.delete(oldest);
    }
  }
  get size(): number {
    return this.ids.size;
  }
  asReadonlySet(): ReadonlySet<string> {
    return this.ids;
  }
}
