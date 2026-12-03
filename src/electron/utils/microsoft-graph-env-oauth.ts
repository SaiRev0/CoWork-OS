/**
 * Delegated Microsoft Graph sign-in with an environment-baked app registration (fork-only).
 *
 * Mirrors how Prism signs in: MSGRAPH_CLIENT_ID / MSGRAPH_CLIENT_SECRET / MSGRAPH_TENANT_ID come from the
 * environment, and the redirect URI is FIXED (MSGRAPH_REDIRECT_URI, default
 * http://localhost:7860/auth/callback) because the Azure app registration only allows that URI.
 *
 * The stock helper (microsoft-email-oauth.ts) listens on port 18767 and sends a path-less redirect, which a
 * registration limited to one URI rejects. This module listens on the exact host, port and path of the
 * configured redirect URI instead. Token refresh is reused from the stock helper.
 */

import http from "http";
import * as fs from "fs";
import * as path from "path";
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { URL } from "url";
import { getUserDataDir } from "./user-data-dir";
import {
  buildMicrosoftEmailAuthorizeUrl,
  refreshMicrosoftEmailAccessToken,
  type MicrosoftEmailOAuthResult,
} from "./microsoft-email-oauth";

export const DEFAULT_GRAPH_REDIRECT_URI = "http://localhost:7860/auth/callback";
export const DEFAULT_GRAPH_TENANT = "common";
const DEFAULT_TIMEOUT_MS = 2 * 60 * 1000;

export interface MicrosoftGraphEnvConfig {
  clientId: string;
  clientSecret: string;
  tenant: string;
  redirectUri: string;
}

export type MicrosoftGraphEnvConfigResult =
  | { ok: true; config: MicrosoftGraphEnvConfig }
  | { ok: false; error: string };

const DOTENV_KEYS = [
  "MSGRAPH_CLIENT_ID",
  "MSGRAPH_CLIENT_SECRET",
  "MSGRAPH_TENANT_ID",
  "MSGRAPH_REDIRECT_URI",
] as const;

/** Parse KEY=VALUE lines, keeping only the MSGRAPH_* keys this module owns. */
export function parseMicrosoftGraphDotEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed
      .slice(0, eq)
      .trim()
      .replace(/^export\s+/, "");
    if (!(DOTENV_KEYS as readonly string[]).includes(key)) continue;
    let value = trimmed.slice(eq + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    if (value) result[key] = value;
  }
  return result;
}

function defaultDotEnvPaths(): string[] {
  const paths = [path.join(process.cwd(), ".env")]; // dev checkout
  try {
    paths.push(path.join(getUserDataDir(), ".env")); // packaged app
  } catch {
    // User data dir unavailable (tests, CLI).
  }
  return paths;
}

/**
 * The real environment, topped up from `.env` files for any MSGRAPH_* key that is not already set.
 * Real environment variables always win. Values are never logged.
 */
export function resolveMicrosoftGraphEnv(
  env: NodeJS.ProcessEnv = process.env,
  dotEnvPaths: string[] = defaultDotEnvPaths(),
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...env };
  for (const file of dotEnvPaths) {
    let parsed: Record<string, string>;
    try {
      if (!fs.existsSync(file)) continue;
      parsed = parseMicrosoftGraphDotEnv(fs.readFileSync(file, "utf-8"));
    } catch {
      continue;
    }
    for (const [key, value] of Object.entries(parsed)) {
      if (!merged[key]?.trim()) merged[key] = value;
    }
  }
  return merged;
}

/** Read and validate the baked-in app registration. Never throws; never echoes the secret. */
export function readMicrosoftGraphEnvConfig(
  env: NodeJS.ProcessEnv = resolveMicrosoftGraphEnv(),
): MicrosoftGraphEnvConfigResult {
  const clientId = env.MSGRAPH_CLIENT_ID?.trim();
  const clientSecret = env.MSGRAPH_CLIENT_SECRET?.trim();
  const missing = [
    !clientId && "MSGRAPH_CLIENT_ID",
    !clientSecret && "MSGRAPH_CLIENT_SECRET",
  ].filter(Boolean);
  if (missing.length > 0) {
    return { ok: false, error: `Microsoft sign-in is not configured: set ${missing.join(", ")}.` };
  }

  const redirectUri = env.MSGRAPH_REDIRECT_URI?.trim() || DEFAULT_GRAPH_REDIRECT_URI;
  const parsed = parseRedirectUri(redirectUri);
  if (!parsed.ok) return parsed;

  return {
    ok: true,
    config: {
      clientId: clientId!,
      clientSecret: clientSecret!,
      tenant: env.MSGRAPH_TENANT_ID?.trim() || DEFAULT_GRAPH_TENANT,
      redirectUri,
    },
  };
}

export function parseRedirectUri(
  redirectUri: string,
): { ok: true; port: number; path: string } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    return { ok: false, error: "MSGRAPH_REDIRECT_URI is not a valid URL." };
  }
  // The callback server only ever binds the loopback interface, so anything else could never work.
  if (url.protocol !== "http:" || (url.hostname !== "localhost" && url.hostname !== "127.0.0.1")) {
    return {
      ok: false,
      error: "MSGRAPH_REDIRECT_URI must be an http://localhost or http://127.0.0.1 URL.",
    };
  }
  const port = Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: "MSGRAPH_REDIRECT_URI must include an explicit port." };
  }
  return { ok: true, port, path: url.pathname || "/" };
}

function base64Url(buffer: Buffer): string {
  return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function defaultOpenUrl(url: string): Promise<void> {
  // oxlint-disable-next-line typescript/no-require-imports
  const shell = (require("electron") as { shell?: { openExternal?: (u: string) => Promise<void> } })
    .shell;
  if (!shell?.openExternal) throw new Error("Electron shell is unavailable outside the app");
  await shell.openExternal(url);
}

const CALLBACK_PAGE = `<!DOCTYPE html><html><body style="font-family: -apple-system, system-ui, sans-serif; padding: 24px;">
<h2>Signed in</h2><p>You can close this window and return to CoWork OS.</p></body></html>`;

function waitForAuthorizationCode(
  port: number,
  callbackPath: string,
  expectedState: string,
  timeoutMs: number,
): { listening: Promise<void>; code: Promise<string>; close: () => void } {
  const server = http.createServer();
  let settle!: { resolve: (code: string) => void; reject: (error: Error) => void };
  const code = new Promise<string>((resolve, reject) => {
    settle = { resolve, reject };
  });
  // The caller may await `listening` first; an early rejection must not be reported as unhandled.
  code.catch(() => undefined);

  const timeout = setTimeout(() => {
    server.close();
    settle.reject(new Error("Microsoft sign-in timed out. Please try again."));
  }, timeoutMs);

  server.on("request", (req, res) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname !== callbackPath) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    const returnedState = url.searchParams.get("state");
    const authCode = url.searchParams.get("code");
    const error = url.searchParams.get("error");
    const description = url.searchParams.get("error_description");

    // Anything that is not our own flow (stray request, wrong state) must not end the sign-in.
    if (!returnedState || !safeEqual(returnedState, expectedState)) {
      res.writeHead(400);
      res.end("Invalid state");
      return;
    }

    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(CALLBACK_PAGE);
    clearTimeout(timeout);
    server.close();

    if (error) settle.reject(new Error(description || error));
    else if (!authCode) settle.reject(new Error("Missing authorization code"));
    else settle.resolve(authCode);
  });

  const listening = new Promise<void>((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timeout);
      reject(
        new Error(
          error.code === "EADDRINUSE"
            ? `Port ${port} is already in use. Close the app using it (for example Prism) and try again.`
            : `Sign-in callback server failed: ${error.message}`,
        ),
      );
    });
    server.listen(port, "127.0.0.1", () => resolve());
  });

  return {
    listening,
    code,
    close: () => {
      clearTimeout(timeout);
      server.close();
    },
  };
}

export interface MicrosoftGraphSignInOptions {
  config: MicrosoftGraphEnvConfig;
  scopes: string[];
  loginHint?: string;
  /** Override for tests; defaults to the system browser. */
  openUrl?: (url: string) => Promise<void>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Sign the user in through the system browser and exchange the code. Resolves with their tokens. */
export async function signInWithMicrosoftGraph(
  options: MicrosoftGraphSignInOptions,
): Promise<MicrosoftEmailOAuthResult> {
  const { config } = options;
  const redirect = parseRedirectUri(config.redirectUri);
  if (!redirect.ok) throw new Error(redirect.error);

  const state = base64Url(randomBytes(16));
  const codeVerifier = base64Url(randomBytes(32));
  const codeChallenge = base64Url(createHash("sha256").update(codeVerifier).digest());

  const callback = waitForAuthorizationCode(
    redirect.port,
    redirect.path,
    state,
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
  try {
    await callback.listening;
    const authUrl = buildMicrosoftEmailAuthorizeUrl({
      tenant: config.tenant,
      clientId: config.clientId,
      redirectUri: config.redirectUri,
      scopes: options.scopes,
      state,
      codeChallenge,
      loginHint: options.loginHint,
      prompt: "select_account",
    });
    await (options.openUrl ?? defaultOpenUrl)(authUrl.toString());
    const authCode = await callback.code;

    const response = await (options.fetchImpl ?? fetch)(
      `https://login.microsoftonline.com/${encodeURIComponent(config.tenant)}/oauth2/v2.0/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: config.clientId,
          client_secret: config.clientSecret,
          grant_type: "authorization_code",
          code: authCode,
          redirect_uri: config.redirectUri,
          code_verifier: codeVerifier,
        }).toString(),
      },
    );
    const text = await response.text();
    let data: Record<string, unknown> = {};
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      // Non-JSON body: fall through to the generic error below.
    }
    if (!response.ok || typeof data.access_token !== "string") {
      const reason = (data.error_description || data.error || response.statusText) as string;
      throw new Error(`Microsoft sign-in failed: ${String(reason).split("\r\n")[0]}`);
    }
    return {
      accessToken: data.access_token,
      refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : undefined,
      expiresIn: typeof data.expires_in === "number" ? data.expires_in : undefined,
      tokenType: typeof data.token_type === "string" ? data.token_type : undefined,
      scopes: typeof data.scope === "string" ? data.scope.split(/\s+/).filter(Boolean) : undefined,
    };
  } finally {
    callback.close();
  }
}

/** Refresh with the baked-in registration (the stock helper already handles a client secret). */
export function refreshMicrosoftGraphToken(
  config: MicrosoftGraphEnvConfig,
  refreshToken: string,
  scopes?: string[],
): Promise<MicrosoftEmailOAuthResult> {
  return refreshMicrosoftEmailAccessToken({
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    tenant: config.tenant,
    refreshToken,
    scopes,
  });
}
