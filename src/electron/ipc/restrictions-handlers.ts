import { ipcMain } from "electron";
import { getRestrictions } from "../extensions/restriction-service";

/** Read-only: lets the renderer hide UI for restricted features. Backend gates enforce independently. */
export const RESTRICTIONS_GET_CHANNEL = "restrictions:get";

// ---- Teams Graph sign-in -------------------------------------------------------------------

/** IPC channel names for the Teams-over-Graph sign-in flow (fork-only). */
export const TEAMS_GRAPH_SIGNIN_START = "teams-graph:signin:start";
export const TEAMS_GRAPH_SIGNIN_STATUS = "teams-graph:signin:status";
export const TEAMS_GRAPH_SIGNOUT = "teams-graph:signout";

import type { ChannelGateway } from "../gateway";
import {
  readMicrosoftGraphEnvConfig,
  signInWithMicrosoftGraph,
} from "../utils/microsoft-graph-env-oauth";
import { TEAMS_GRAPH_SCOPES } from "../gateway/channels/teams-graph";
import { createLogger } from "../utils/logger";

const signInLogger = createLogger("TeamsGraphSignIn");

/** Config error, or {account} when already signed in, or null when signed out. */
export type TeamsGraphSigninStatus =
  | { state: "config_error"; message: string }
  | { state: "signed_in"; account: string }
  | { state: "signed_out" };

export function setupRestrictionsHandlers(gateway?: () => ChannelGateway | undefined): void {
  ipcMain.handle(RESTRICTIONS_GET_CHANNEL, () => getRestrictions());

  // ── Teams sign-in ──────────────────────────────────────────────────────────────────────────

  ipcMain.handle(TEAMS_GRAPH_SIGNIN_STATUS, async (): Promise<TeamsGraphSigninStatus> => {
    const env = readMicrosoftGraphEnvConfig();
    if (!env.ok) return { state: "config_error", message: env.error };
    const gw = gateway?.();
    if (!gw) return { state: "signed_out" };
    const existing = await gw.findTeamsGraphChannel();
    if (!existing) return { state: "signed_out" };
    return { state: "signed_in", account: existing.account ?? "" };
  });

  ipcMain.handle(TEAMS_GRAPH_SIGNIN_START, async (): Promise<TeamsGraphSigninStatus> => {
    const env = readMicrosoftGraphEnvConfig();
    if (!env.ok) return { state: "config_error", message: env.error };
    const gw = gateway?.();
    if (!gw) return { state: "config_error", message: "Gateway is not ready." };
    try {
      const tokens = await signInWithMicrosoftGraph({
        config: env.config,
        scopes: TEAMS_GRAPH_SCOPES,
      });
      const account = await gw.saveTeamsGraphSignIn({ tokens, envConfig: env.config });
      return { state: "signed_in", account };
    } catch (error) {
      signInLogger.error("Teams Graph sign-in failed:", error);
      const message = error instanceof Error ? error.message : String(error);
      return { state: "config_error", message };
    }
  });

  ipcMain.handle(TEAMS_GRAPH_SIGNOUT, async (): Promise<void> => {
    const gw = gateway?.();
    await gw?.removeTeamsGraphChannel();
  });
}
