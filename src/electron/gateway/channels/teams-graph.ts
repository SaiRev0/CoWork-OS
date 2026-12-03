/**
 * Teams over Microsoft Graph (fork-only). See docs/fork-restrictions-plugin-spec.md.
 *
 * The company does not allow registering a Teams bot, so this adapter acts AS the signed-in user: it polls the
 * user's chats through delegated Graph permissions and posts replies as them. Which messages may trigger the
 * agent is decided by the pure rules in teams-graph-reader.ts.
 *
 * Registered under the existing "teams" channel type; the Bot Framework adapter (teams.ts) is left untouched.
 */

import type {
  ChannelAdapter,
  ChannelInfo,
  ChannelStatus,
  ErrorHandler,
  IncomingMessage,
  MessageHandler,
  OutgoingMessage,
  StatusHandler,
} from "./types";
import {
  BoundedIdSet,
  evaluateMessage,
  splitForTeams,
  withReplyPrefix,
  type GraphChatMessage,
  type TeamsReaderSettings,
} from "./teams-graph-reader";
import { TeamsGraphClient, type TeamsTokenState } from "../../meetings/teams/teams-graph-client";
import {
  readMicrosoftGraphEnvConfig,
  refreshMicrosoftGraphToken,
  type MicrosoftGraphEnvConfig,
} from "../../utils/microsoft-graph-env-oauth";
import { createLogger } from "../../utils/logger";

const logger = createLogger("TeamsGraphAdapter");

/** One consent covers Teams chat and Outlook mail, so a single sign-in serves both. */
export const TEAMS_GRAPH_SCOPES = [
  "User.Read",
  "Chat.Read",
  "ChatMessage.Send",
  "https://graph.microsoft.com/Mail.ReadWrite",
  "offline_access",
];

const DEFAULT_POLL_MS = 5_000;
const MAX_CHATS_PER_POLL = 50;
const MESSAGES_PER_CHAT = 20;
/** Ignore history from before we started, so connecting never replays old messages. */
const STARTUP_GRACE_MS = 60_000;

export interface TeamsGraphAdapterConfig {
  enabled: boolean;
  /** Installed reader plugins. None installed means the channel signs in but reads nothing. */
  readers: TeamsReaderSettings[];
  /** Sign-in state, read each time so a refresh elsewhere is seen. */
  loadTokens: () => TeamsTokenState;
  saveTokens: (tokens: Partial<TeamsTokenState>) => void | Promise<void>;
  pollIntervalMs?: number;
  /** Test seams. */
  graph?: TeamsGraphClient;
  now?: () => number;
}

interface GraphChat {
  id: string;
  chatType?: string;
}

export class TeamsGraphAdapter implements ChannelAdapter {
  readonly type = "teams" as const;

  private _status: ChannelStatus = "disconnected";
  private _botUsername?: string;
  private messageHandlers: MessageHandler[] = [];
  private errorHandlers: ErrorHandler[] = [];
  private statusHandlers: StatusHandler[] = [];
  private timer: NodeJS.Timeout | null = null;
  private polling = false;
  private startedAt = 0;
  private selfUserId = "";
  private selfChatId: string | undefined;
  private readonly seen = new BoundedIdSet();
  private readonly graph: TeamsGraphClient;

  constructor(private config: TeamsGraphAdapterConfig) {
    this.graph =
      config.graph ??
      new TeamsGraphClient({
        loadTokens: () => this.config.loadTokens(),
        saveTokens: (tokens) => void this.config.saveTokens(tokens),
        refresh: (request) => {
          const env = readMicrosoftGraphEnvConfig();
          if (!env.ok) return Promise.reject(new Error(env.error));
          return refreshMicrosoftGraphToken(
            env.config as MicrosoftGraphEnvConfig,
            request.refreshToken,
            request.scopes,
          );
        },
      });
  }

  get status(): ChannelStatus {
    return this._status;
  }

  get botUsername(): string | undefined {
    return this._botUsername;
  }

  async connect(): Promise<void> {
    if (this._status === "connected" || this._status === "connecting") return;
    this.setStatus("connecting");
    try {
      const me = await this.graph.json<{
        id?: string;
        displayName?: string;
        userPrincipalName?: string;
      }>("GET", "/me?$select=id,displayName,userPrincipalName");
      if (!me.id) throw new Error("Microsoft Graph did not return the signed-in user");
      this.selfUserId = me.id;
      this._botUsername = me.userPrincipalName || me.displayName || me.id;
      this.selfChatId = await this.findSelfChat();
      this.startedAt = (this.config.now ?? Date.now)();
      this.setStatus("connected");
      this.schedule();
      logger.info(
        `Connected as ${this._botUsername}; readers=[${this.config.readers.map((r) => r.mode).join(", ")}]; self-chat ${this.selfChatId ? "found" : "not found yet"}`,
      );
    } catch (error) {
      this.setStatus("error", error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this._status !== "disconnected") this.setStatus("disconnected");
  }

  updateConfig(config: unknown): void {
    // Reader settings and tokens come from the channel row; the gateway rebuilds the adapter on change.
    void config;
  }

  async sendMessage(message: OutgoingMessage): Promise<string> {
    if (this._status !== "connected") throw new Error("Teams is not connected");
    let lastId = "";
    for (const part of splitForTeams(withReplyPrefix(message.text))) {
      const result = await this.graph.json<{ id?: string }>(
        "POST",
        `/me/chats/${encodeURIComponent(message.chatId)}/messages`,
        { body: { contentType: "text", content: part } },
      );
      if (result?.id) {
        // Sent as the user, so it comes back through the same chat; never treat it as input.
        this.seen.add(result.id);
        lastId = result.id;
      }
    }
    return lastId;
  }

  onMessage(handler: MessageHandler): void {
    this.messageHandlers.push(handler);
  }

  onError(handler: ErrorHandler): void {
    this.errorHandlers.push(handler);
  }

  onStatusChange(handler: StatusHandler): void {
    this.statusHandlers.push(handler);
  }

  async probe(): Promise<ChannelInfo> {
    const me = await this.graph.json<{ displayName?: string; userPrincipalName?: string }>(
      "GET",
      "/me?$select=displayName,userPrincipalName",
    );
    return {
      type: "teams",
      status: "connected",
      botUsername: me.userPrincipalName || me.displayName,
      botDisplayName: me.displayName,
    };
  }

  async getInfo(): Promise<ChannelInfo> {
    return {
      type: "teams",
      status: this._status,
      botUsername: this._botUsername,
      botDisplayName: this._botUsername,
      extra: { readers: this.config.readers.map((reader) => reader.mode) },
    };
  }

  // ---- polling -------------------------------------------------------------------------------

  private schedule(): void {
    if (this._status !== "connected") return;
    this.timer = setTimeout(
      () => void this.pollOnce(),
      this.config.pollIntervalMs ?? DEFAULT_POLL_MS,
    );
  }

  /** One polling pass. Public so tests can drive it without timers. */
  async pollOnce(): Promise<void> {
    if (this.polling || this._status !== "connected") return;
    this.polling = true;
    try {
      if (!this.selfChatId && this.config.readers.some((r) => r.mode === "self-chat")) {
        this.selfChatId = await this.findSelfChat();
      }
      for (const chatId of await this.chatIdsToRead()) {
        await this.readChat(chatId);
      }
    } catch (error) {
      this.handleError(error instanceof Error ? error : new Error(String(error)), "poll");
    } finally {
      this.polling = false;
      this.schedule();
    }
  }

  private async chatIdsToRead(): Promise<string[]> {
    const { readers } = this.config;
    const ids = new Set<string>();
    if (readers.some((r) => r.mode === "my-messages")) {
      const chats = await this.graph.json<{ value?: GraphChat[] }>(
        "GET",
        `/me/chats?$top=${MAX_CHATS_PER_POLL}&$orderby=lastMessagePreview/createdDateTime desc`,
      );
      for (const chat of chats.value ?? []) ids.add(chat.id);
    }
    if (readers.some((r) => r.mode === "self-chat") && this.selfChatId) ids.add(this.selfChatId);
    for (const reader of readers) {
      if (reader.mode === "selected-channels") reader.allowedChatIds.forEach((id) => ids.add(id));
    }
    return [...ids];
  }

  private async readChat(chatId: string): Promise<void> {
    const page = await this.graph.json<{ value?: GraphChatMessage[] }>(
      "GET",
      `/me/chats/${encodeURIComponent(chatId)}/messages?$top=${MESSAGES_PER_CHAT}&$orderby=createdDateTime desc`,
    );
    const cutoff = this.startedAt - STARTUP_GRACE_MS;
    // Oldest first, so replies arrive in the order they were asked.
    const messages = [...(page.value ?? [])].reverse();
    for (const message of messages) {
      const created = message.createdDateTime ? Date.parse(message.createdDateTime) : NaN;
      if (Number.isFinite(created) && created < cutoff) {
        if (message.id) this.seen.add(message.id);
        continue;
      }
      let trigger = null;
      for (const settings of this.config.readers) {
        trigger = evaluateMessage(message, {
          settings,
          selfUserId: this.selfUserId,
          chatId,
          selfChatId: this.selfChatId,
          seen: this.seen.asReadonlySet(),
        });
        if (trigger) break;
      }
      if (!trigger) continue;
      this.seen.add(trigger.messageId);

      const incoming: IncomingMessage = {
        messageId: trigger.messageId,
        channel: "teams",
        userId: trigger.senderId,
        userName: trigger.senderName,
        chatId,
        isGroup: chatId !== this.selfChatId && trigger.senderId !== this.selfUserId,
        text: trigger.prompt,
        timestamp: trigger.timestamp,
        ...(trigger.reader.agentRoleId
          ? { metadata: { agentRoleId: trigger.reader.agentRoleId } }
          : {}),
        raw: undefined,
      };
      for (const handler of this.messageHandlers) {
        try {
          await handler(incoming);
        } catch (error) {
          this.handleError(error instanceof Error ? error : new Error(String(error)), "handler");
        }
      }
    }
  }

  /**
   * The Teams self-chat does not reliably appear in /me/chats, so probe the two well-known ids directly
   * (same approach as Prism): the Notes id, then the deterministic one-on-one id.
   */
  private async findSelfChat(): Promise<string | undefined> {
    for (const candidate of [
      "48:notes",
      `19:${this.selfUserId}_${this.selfUserId}@unq.gbl.spaces`,
    ]) {
      if (!this.selfUserId && candidate.includes("undefined")) continue;
      try {
        await this.graph.json("GET", `/me/chats/${encodeURIComponent(candidate)}/messages?$top=1`);
        return candidate;
      } catch {
        // Not this one; try the next.
      }
    }
    return undefined;
  }

  private handleError(error: Error, context?: string): void {
    logger.warn(`Teams ${context ?? "error"}: ${error.message}`);
    for (const handler of this.errorHandlers) {
      try {
        handler(error, context);
      } catch (handlerError) {
        logger.error("Teams error handler threw:", handlerError);
      }
    }
  }

  private setStatus(status: ChannelStatus, error?: Error): void {
    this._status = status;
    for (const handler of this.statusHandlers) {
      try {
        handler(status, error);
      } catch (handlerError) {
        logger.error("Teams status handler threw:", handlerError);
      }
    }
  }
}

export function createTeamsGraphAdapter(config: TeamsGraphAdapterConfig): TeamsGraphAdapter {
  return new TeamsGraphAdapter(config);
}
