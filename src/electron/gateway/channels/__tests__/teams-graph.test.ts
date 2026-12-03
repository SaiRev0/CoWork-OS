import { describe, expect, it, vi } from "vitest";
import { TeamsGraphAdapter } from "../teams-graph";
import type { TeamsGraphClient } from "../../../meetings/teams/teams-graph-client";
import type { TeamsReaderSettings } from "../teams-graph-reader";
import type { IncomingMessage } from "../types";

const ME = "me-id";
const START = Date.parse("2026-12-03T10:00:00Z");

type Handler = (method: string, path: string, body?: unknown) => unknown;

function fakeGraph(handler: Handler) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const graph = {
    json: vi.fn(async (method: string, path: string, body?: unknown) => {
      calls.push({ method, path, body });
      const result = handler(method, path, body);
      if (result instanceof Error) throw result;
      return result;
    }),
  } as unknown as TeamsGraphClient;
  return { graph, calls };
}

function message(id: string, text: string, from = ME, at = "2026-12-03T10:05:00Z") {
  return {
    id,
    messageType: "message",
    createdDateTime: at,
    from: { user: { id: from, displayName: from } },
    body: { contentType: "text", content: text },
  };
}

function build(
  settings: Partial<TeamsReaderSettings>,
  handler: Handler,
  extra: { pollIntervalMs?: number } = {},
  readers?: TeamsReaderSettings[],
) {
  const { graph, calls } = fakeGraph(handler);
  const adapter = new TeamsGraphAdapter({
    enabled: true,
    readers: readers ?? [{ mode: "self-chat", keyword: "!prism", allowedChatIds: [], ...settings }],
    loadTokens: () => ({}),
    saveTokens: () => undefined,
    graph,
    now: () => START,
    pollIntervalMs: extra.pollIntervalMs ?? 3_600_000,
  });
  const received: IncomingMessage[] = [];
  adapter.onMessage((m) => {
    received.push(m);
  });
  return { adapter, calls, received };
}

const SELF_CHAT = "48:notes";

function selfChatGraph(messages: unknown[]): Handler {
  return (_method, path) => {
    if (path.startsWith("/me?")) return { id: ME, userPrincipalName: "me@corp.com" };
    if (path.includes(encodeURIComponent(SELF_CHAT)) && path.includes("$top=1"))
      return { value: [] };
    if (path.includes(encodeURIComponent(SELF_CHAT))) return { value: messages };
    return new Error(`unexpected ${path}`);
  };
}

describe("TeamsGraphAdapter: self-chat", () => {
  it("connects, finds the self-chat and exposes the signed-in account", async () => {
    const { adapter } = build({}, selfChatGraph([]));
    await adapter.connect();
    expect(adapter.status).toBe("connected");
    expect(adapter.botUsername).toBe("me@corp.com");
    await adapter.disconnect();
    expect(adapter.status).toBe("disconnected");
  });

  it("turns a keyword message into an incoming message, once", async () => {
    const { adapter, received } = build(
      {},
      selfChatGraph([message("m1", "!prism what are my unread emails")]),
    );
    await adapter.connect();
    await adapter.pollOnce();
    await adapter.pollOnce();
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      messageId: "m1",
      channel: "teams",
      chatId: SELF_CHAT,
      userId: ME,
      text: "what are my unread emails",
      isGroup: false,
    });
    await adapter.disconnect();
  });

  it("ignores messages without the keyword and anything older than startup", async () => {
    const { adapter, received } = build(
      {},
      selfChatGraph([
        message("a", "just a note to self"),
        message("b", "!prism old request", ME, "2026-12-03T08:00:00Z"),
        message("c", "!prism someone else", "other"),
      ]),
    );
    await adapter.connect();
    await adapter.pollOnce();
    expect(received).toHaveLength(0);
    await adapter.disconnect();
  });

  it("never re-triggers on its own reply", async () => {
    const posted: string[] = [];
    const handler: Handler = (method, path, body) => {
      if (method === "POST") {
        posted.push((body as { body: { content: string } }).body.content);
        return { id: "reply-1" };
      }
      return selfChatGraph([
        message("m1", "!prism hi"),
        message("reply-1", "[CoWork] hello there"),
      ])(method, path);
    };
    const { adapter, received } = build({}, handler);
    await adapter.connect();
    await adapter.pollOnce();
    expect(received.map((m) => m.messageId)).toEqual(["m1"]);

    const sentId = await adapter.sendMessage({ chatId: SELF_CHAT, text: "hello there" });
    expect(sentId).toBe("reply-1");
    expect(posted).toEqual(["[CoWork] hello there"]);
    await adapter.pollOnce();
    expect(received).toHaveLength(1);
    await adapter.disconnect();
  });

  it("reads nothing while the self-chat cannot be found", async () => {
    const handler: Handler = (_method, path) =>
      path.startsWith("/me?") ? { id: ME } : new Error("404");
    const { adapter, received } = build({}, handler);
    await adapter.connect();
    await adapter.pollOnce();
    expect(received).toHaveLength(0);
    await adapter.disconnect();
  });

  it("reports a failed connection", async () => {
    const { adapter } = build({}, () => new Error("auth_expired"));
    const statuses: string[] = [];
    adapter.onStatusChange((s) => statuses.push(s));
    await expect(adapter.connect()).rejects.toThrow("auth_expired");
    expect(adapter.status).toBe("error");
    expect(statuses).toEqual(["connecting", "error"]);
  });

  it("refuses to send while disconnected", async () => {
    const { adapter } = build({}, selfChatGraph([]));
    await expect(adapter.sendMessage({ chatId: SELF_CHAT, text: "x" })).rejects.toThrow(
      "not connected",
    );
  });
});

describe("TeamsGraphAdapter: selected-channels", () => {
  it("reads only the selected chats and lets other people trigger it", async () => {
    const handler: Handler = (_method, path) => {
      if (path.startsWith("/me?")) return { id: ME };
      if (path.includes("team-chat")) {
        return { value: [message("t1", "!prism summarise this thread", "colleague")] };
      }
      return new Error(`unexpected ${path}`);
    };
    const { adapter, calls, received } = build(
      { mode: "selected-channels", allowedChatIds: ["team-chat"] },
      handler,
    );
    await adapter.connect();
    await adapter.pollOnce();
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ userId: "colleague", chatId: "team-chat", isGroup: true });
    // Never listed the user's other chats.
    expect(calls.some((c) => c.path.startsWith("/me/chats?"))).toBe(false);
    await adapter.disconnect();
  });
});

describe("TeamsGraphAdapter: several reader plugins", () => {
  it("reads the self-chat and a selected chat together, and nothing else", async () => {
    const handler: Handler = (method, path) => {
      if (path.includes("team-chat")) {
        return { value: [message("t1", "!prism from a colleague", "colleague")] };
      }
      return selfChatGraph([message("s1", "!prism from me")])(method, path);
    };
    const { adapter, calls, received } = build({}, handler, {}, [
      { mode: "self-chat", keyword: "!prism", allowedChatIds: [] },
      { mode: "selected-channels", keyword: "!prism", allowedChatIds: ["team-chat"] },
    ]);
    await adapter.connect();
    await adapter.pollOnce();
    expect(received.map((m) => m.messageId).sort()).toEqual(["s1", "t1"]);
    expect(calls.some((c) => c.path.startsWith("/me/chats?"))).toBe(false);
    await adapter.disconnect();
  });

  it("reads nothing when no reader plugin is installed", async () => {
    const { adapter, calls, received } = build(
      {},
      selfChatGraph([message("m1", "!prism hi")]),
      {},
      [],
    );
    await adapter.connect();
    await adapter.pollOnce();
    expect(received).toHaveLength(0);
    expect(calls.some((c) => c.path.includes("$top=20"))).toBe(false);
    await adapter.disconnect();
  });
});

describe("TeamsGraphAdapter: resilience", () => {
  it("survives a Graph error during polling and reports it", async () => {
    let fail = true;
    const handler: Handler = (method, path) => {
      if (fail && path.includes(encodeURIComponent(SELF_CHAT)) && !path.includes("$top=1")) {
        return new Error("429 throttled");
      }
      return selfChatGraph([message("m1", "!prism hi")])(method, path);
    };
    const { adapter, received } = build({}, handler);
    const errors: string[] = [];
    adapter.onError((e) => errors.push(e.message));
    await adapter.connect();
    await adapter.pollOnce();
    expect(errors).toEqual(["429 throttled"]);
    fail = false;
    await adapter.pollOnce();
    expect(received).toHaveLength(1);
    await adapter.disconnect();
  });

  it("keeps handling messages when one handler throws", async () => {
    const { adapter, received } = build({}, selfChatGraph([message("m1", "!prism hi")]));
    adapter.onMessage(() => {
      throw new Error("boom");
    });
    const errors: string[] = [];
    adapter.onError((e) => errors.push(e.message));
    await adapter.connect();
    await adapter.pollOnce();
    expect(received).toHaveLength(1);
    expect(errors).toContain("boom");
    await adapter.disconnect();
  });
});
