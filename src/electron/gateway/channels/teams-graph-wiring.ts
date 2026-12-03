/**
 * Glue between a stored "teams" channel row and the Graph adapter (fork-only). Kept out of gateway/index.ts so
 * the upstream file needs a single line.
 */

import type { TeamsTokenState } from "../../meetings/teams/teams-graph-client";
import { getTeamsReaders } from "../../extensions/teams-reader-plugins";
import { DEFAULT_TEAMS_TRIGGERS, mergeReaders, parseTriggers, readersFromTriggers } from "./teams-graph-triggers";
import { readMicrosoftGraphEnvConfig } from "../../utils/microsoft-graph-env-oauth";
import { createTeamsGraphAdapter, type TeamsGraphAdapter } from "./teams-graph";

/** The slice of the channel store this module needs. */
export interface TeamsChannelStore {
  findById(id: string): Promise<{ config: Record<string, unknown> } | undefined>;
  findByType(type: string): Promise<{ id: string; config: Record<string, unknown> } | undefined>;
  update(id: string, updates: { config: Record<string, unknown> }): Promise<void>;
}

interface ChannelLike {
  id: string;
  enabled: boolean;
  config: Record<string, unknown>;
}

/** A Teams channel created by the Microsoft sign-in (as opposed to a Bot Framework one). */
export function isTeamsGraphChannel(channel: { config: Record<string, unknown> }): boolean {
  return channel.config.graph === true;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

export function createTeamsGraphAdapterForChannel(
  channel: ChannelLike,
  store: TeamsChannelStore,
  readers = getTeamsReaders,
): TeamsGraphAdapter {
  let tokens: TeamsTokenState = tokenStateFromConfig(channel.config);

  const userReaders = readersFromTriggers(
    parseTriggers(channel.config.triggers) || DEFAULT_TEAMS_TRIGGERS,
  );
  const allReaders = mergeReaders(readers(), userReaders);

  return createTeamsGraphAdapter({
    enabled: channel.enabled,
    readers: allReaders,
    loadTokens: () => tokens,
    saveTokens: async (update) => {
      tokens = { ...tokens, ...update };
      const current = (await store.findById(channel.id))?.config ?? channel.config;
      await store.update(channel.id, {
        config: {
          ...current,
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          tokenExpiresAt: tokens.tokenExpiresAt,
          scopes: tokens.scopes,
        },
      });
      await mirrorToMailbox(store, tokens);
    },
  });
}

function tokenStateFromConfig(config: Record<string, unknown>): TeamsTokenState {
  const env = readMicrosoftGraphEnvConfig();
  return {
    clientId: env.ok ? env.config.clientId : undefined,
    tenant: env.ok ? env.config.tenant : undefined,
    accessToken: asString(config.accessToken),
    refreshToken: asString(config.refreshToken),
    tokenExpiresAt: typeof config.tokenExpiresAt === "number" ? config.tokenExpiresAt : undefined,
    scopes: Array.isArray(config.scopes) ? (config.scopes as string[]) : undefined,
  };
}

/** Keep the mailbox's copy of the sign-in current, but only a copy WE created (never a user's own email). */
async function mirrorToMailbox(store: TeamsChannelStore, tokens: TeamsTokenState): Promise<void> {
  const mail = await store.findByType("email");
  if (!mail || mail.config.teamsGraphShared !== true || !tokens.refreshToken) return;
  await store.update(mail.id, {
    config: { ...mail.config, refreshToken: tokens.refreshToken },
  });
}
