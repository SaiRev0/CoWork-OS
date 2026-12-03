import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import http from "http";
import { AddressInfo } from "net";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_GRAPH_REDIRECT_URI,
  parseMicrosoftGraphDotEnv,
  parseRedirectUri,
  readMicrosoftGraphEnvConfig,
  resolveMicrosoftGraphEnv,
  signInWithMicrosoftGraph,
  type MicrosoftGraphEnvConfig,
} from "../microsoft-graph-env-oauth";

const env = {
  MSGRAPH_CLIENT_ID: "client-id",
  MSGRAPH_CLIENT_SECRET: "super-secret",
  MSGRAPH_TENANT_ID: "tenant-id",
} as NodeJS.ProcessEnv;

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = http.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function get(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      })
      .on("error", reject);
  });
}

describe("readMicrosoftGraphEnvConfig", () => {
  it("uses Prism's fixed redirect URI by default", () => {
    const result = readMicrosoftGraphEnvConfig(env);
    expect(result).toMatchObject({
      ok: true,
      config: { redirectUri: "http://localhost:7860/auth/callback", tenant: "tenant-id" },
    });
    expect(DEFAULT_GRAPH_REDIRECT_URI).toBe("http://localhost:7860/auth/callback");
  });

  it("honors MSGRAPH_REDIRECT_URI and defaults the tenant to common", () => {
    const result = readMicrosoftGraphEnvConfig({
      MSGRAPH_CLIENT_ID: "a",
      MSGRAPH_CLIENT_SECRET: "b",
      MSGRAPH_REDIRECT_URI: "http://127.0.0.1:9000/cb",
    } as NodeJS.ProcessEnv);
    expect(result).toMatchObject({
      ok: true,
      config: { redirectUri: "http://127.0.0.1:9000/cb", tenant: "common" },
    });
  });

  it("names the missing variables without revealing values", () => {
    const result = readMicrosoftGraphEnvConfig({ MSGRAPH_CLIENT_ID: "a" } as NodeJS.ProcessEnv);
    expect(result).toEqual({
      ok: false,
      error: "Microsoft sign-in is not configured: set MSGRAPH_CLIENT_SECRET.",
    });
  });

  it.each([
    "not a url",
    "https://localhost:7860/auth/callback",
    "http://evil.example.com:7860/auth/callback",
    "http://localhost/auth/callback",
  ])("rejects redirect URI %s", (uri) => {
    expect(parseRedirectUri(uri).ok).toBe(false);
  });
});

describe("signInWithMicrosoftGraph", () => {
  async function setup() {
    const port = await freePort();
    const config: MicrosoftGraphEnvConfig = {
      clientId: "client-id",
      clientSecret: "super-secret",
      tenant: "tenant-id",
      redirectUri: `http://localhost:${port}/auth/callback`,
    };
    return { port, config };
  }

  it("listens on the fixed redirect path and exchanges the code with the secret", async () => {
    const { port, config } = await setup();
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            access_token: "at",
            refresh_token: "rt",
            expires_in: 3600,
            scope: "User.Read Chat.Read",
          }),
          { status: 200 },
        ),
    ) as unknown as typeof fetch;

    const result = await signInWithMicrosoftGraph({
      config,
      scopes: ["User.Read", "Chat.Read"],
      fetchImpl,
      openUrl: async (authUrl) => {
        const url = new URL(authUrl);
        expect(url.searchParams.get("redirect_uri")).toBe(config.redirectUri);
        expect(url.searchParams.get("client_id")).toBe("client-id");
        expect(url.pathname).toContain("/tenant-id/");
        const state = url.searchParams.get("state")!;
        // A wrong path and a wrong state must not complete the flow.
        expect(await get(`http://127.0.0.1:${port}/other?code=x&state=${state}`)).toBe(404);
        expect(await get(`http://127.0.0.1:${port}/auth/callback?code=x&state=wrong`)).toBe(400);
        expect(
          await get(`http://127.0.0.1:${port}/auth/callback?code=the-code&state=${state}`),
        ).toBe(200);
      },
    });

    expect(result).toMatchObject({
      accessToken: "at",
      refreshToken: "rt",
      expiresIn: 3600,
      scopes: ["User.Read", "Chat.Read"],
    });
    const [tokenUrl, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      { body: string },
    ];
    expect(tokenUrl).toBe("https://login.microsoftonline.com/tenant-id/oauth2/v2.0/token");
    const body = new URLSearchParams(init.body);
    expect(body.get("client_secret")).toBe("super-secret");
    expect(body.get("code")).toBe("the-code");
    expect(body.get("redirect_uri")).toBe(config.redirectUri);
    expect(body.get("code_verifier")).toBeTruthy();
  });

  it("surfaces a Microsoft error from the redirect", async () => {
    const { port, config } = await setup();
    await expect(
      signInWithMicrosoftGraph({
        config,
        scopes: ["User.Read"],
        fetchImpl: vi.fn() as unknown as typeof fetch,
        openUrl: async (authUrl) => {
          const state = new URL(authUrl).searchParams.get("state")!;
          await get(
            `http://127.0.0.1:${port}/auth/callback?error=access_denied&error_description=Denied&state=${state}`,
          );
        },
      }),
    ).rejects.toThrow("Denied");
  });

  it("reports a token exchange failure without leaking the secret", async () => {
    const { port, config } = await setup();
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: "invalid_client",
            error_description: "AADSTS7000215: bad secret\r\nTrace",
          }),
          {
            status: 401,
          },
        ),
    ) as unknown as typeof fetch;
    const failure = signInWithMicrosoftGraph({
      config,
      scopes: ["User.Read"],
      fetchImpl,
      openUrl: async (authUrl) => {
        const state = new URL(authUrl).searchParams.get("state")!;
        await get(`http://127.0.0.1:${port}/auth/callback?code=c&state=${state}`);
      },
    });
    await expect(failure).rejects.toThrow("Microsoft sign-in failed: AADSTS7000215: bad secret");
    await expect(failure).rejects.not.toThrow(/super-secret|Trace/);
  });

  it("explains a busy port", async () => {
    const { port, config } = await setup();
    const blocker = http.createServer().listen(port, "127.0.0.1");
    await new Promise((resolve) => blocker.once("listening", resolve));
    try {
      await expect(
        signInWithMicrosoftGraph({ config, scopes: ["User.Read"], openUrl: async () => undefined }),
      ).rejects.toThrow(`Port ${port} is already in use`);
    } finally {
      blocker.close();
    }
  });

  it("times out when the user never completes sign-in", async () => {
    const { config } = await setup();
    await expect(
      signInWithMicrosoftGraph({
        config,
        scopes: ["User.Read"],
        timeoutMs: 50,
        openUrl: async () => undefined,
      }),
    ).rejects.toThrow("timed out");
  });
});

describe("MSGRAPH .env loading", () => {
  function tmpEnv(content: string): string {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "msgraph-env-")), ".env");
    fs.writeFileSync(file, content);
    return file;
  }

  it("parses only MSGRAPH keys and handles quotes, export and comments", () => {
    expect(
      parseMicrosoftGraphDotEnv(
        [
          "# comment",
          "MSGRAPH_CLIENT_ID=abc",
          'export MSGRAPH_CLIENT_SECRET="s e c"',
          "MSGRAPH_TENANT_ID='t'",
          "OTHER_SECRET=nope",
          "MSGRAPH_REDIRECT_URI=",
        ].join("\r\n"),
      ),
    ).toEqual({ MSGRAPH_CLIENT_ID: "abc", MSGRAPH_CLIENT_SECRET: "s e c", MSGRAPH_TENANT_ID: "t" });
  });

  it("fills gaps from the file but lets real environment variables win", () => {
    const file = tmpEnv("MSGRAPH_CLIENT_ID=from-file\nMSGRAPH_CLIENT_SECRET=file-secret\n");
    const merged = resolveMicrosoftGraphEnv(
      { MSGRAPH_CLIENT_ID: "from-env" } as NodeJS.ProcessEnv,
      [file],
    );
    expect(merged.MSGRAPH_CLIENT_ID).toBe("from-env");
    expect(merged.MSGRAPH_CLIENT_SECRET).toBe("file-secret");
  });

  it("copies nothing outside MSGRAPH keys into the result", () => {
    const merged = resolveMicrosoftGraphEnv({} as NodeJS.ProcessEnv, [tmpEnv("PATH=/evil\n")]);
    expect(merged.PATH).toBeUndefined();
  });

  it("ignores missing files and yields a usable config end to end", () => {
    const file = tmpEnv("MSGRAPH_CLIENT_ID=id\nMSGRAPH_CLIENT_SECRET=sec\nMSGRAPH_TENANT_ID=ten\n");
    const merged = resolveMicrosoftGraphEnv({} as NodeJS.ProcessEnv, ["/nonexistent/.env", file]);
    expect(readMicrosoftGraphEnvConfig(merged)).toMatchObject({
      ok: true,
      config: { clientId: "id", tenant: "ten", redirectUri: DEFAULT_GRAPH_REDIRECT_URI },
    });
  });
});
