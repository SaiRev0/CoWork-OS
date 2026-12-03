import { describe, expect, it } from "vitest";
import {
  BoundedIdSet,
  evaluateMessage,
  messageText,
  normalizeKeyword,
  splitForTeams,
  stripKeyword,
  withReplyPrefix,
  type GraphChatMessage,
  type TeamsReaderSettings,
  type TriggerContext,
} from "../teams-graph-reader";

const ME = "user-me";
const OTHER = "user-other";

function msg(overrides: Partial<GraphChatMessage> = {}): GraphChatMessage {
  return {
    id: "m1",
    messageType: "message",
    createdDateTime: "2026-12-03T10:00:00Z",
    from: { user: { id: ME, displayName: "Me" } },
    body: { contentType: "text", content: "!prism what are my unread emails" },
    ...overrides,
  };
}

function ctx(
  settings: Partial<TeamsReaderSettings> = {},
  extra: Partial<TriggerContext> = {},
): TriggerContext {
  return {
    settings: { mode: "self-chat", keyword: "!prism", allowedChatIds: [], ...settings },
    selfUserId: ME,
    chatId: "self",
    selfChatId: "self",
    seen: new Set(),
    ...extra,
  };
}

describe("stripKeyword", () => {
  it("matches the keyword as a whole word, case-insensitively", () => {
    expect(stripKeyword("!PRISM hello", "!prism")).toBe("hello");
    expect(stripKeyword("!prism: hello", "!prism")).toBe("hello");
    expect(stripKeyword("!prism - hello", "!prism")).toBe("hello");
  });

  it("rejects look-alikes and empty prompts", () => {
    expect(stripKeyword("!prismatic hello", "!prism")).toBeNull();
    expect(stripKeyword("hello !prism", "!prism")).toBeNull();
    expect(stripKeyword("!prism", "!prism")).toBeNull();
    expect(stripKeyword("!prism   ", "!prism")).toBeNull();
  });
});

describe("messageText", () => {
  it("strips html and decodes entities", () => {
    expect(
      messageText(
        msg({ body: { contentType: "html", content: "<p>a &amp; b</p><p>line<br>two</p>" } }),
      ),
    ).toBe("a & b\nline\ntwo");
  });

  it("leaves plain text alone", () => {
    expect(messageText(msg({ body: { contentType: "text", content: "  hi  " } }))).toBe("hi");
  });
});

describe("evaluateMessage: self-chat mode", () => {
  it("accepts the user's own keyword message in their self-chat", () => {
    expect(evaluateMessage(msg(), ctx())).toMatchObject({
      messageId: "m1",
      prompt: "what are my unread emails",
      senderId: ME,
    });
  });

  it("ignores a message from someone else, even with the keyword", () => {
    const m = msg({ from: { user: { id: OTHER } } });
    expect(evaluateMessage(m, ctx())).toBeNull();
  });

  it("ignores any other chat", () => {
    expect(evaluateMessage(msg(), ctx({}, { chatId: "other-chat" }))).toBeNull();
  });

  it("ignores everything while the self-chat is unknown", () => {
    expect(evaluateMessage(msg(), ctx({}, { selfChatId: undefined }))).toBeNull();
  });

  it("requires the keyword", () => {
    expect(
      evaluateMessage(msg({ body: { contentType: "text", content: "just a note" } }), ctx()),
    ).toBeNull();
  });

  it("ignores the agent's own replies", () => {
    const reply = msg({ body: { contentType: "text", content: "[CoWork] !prism hi" } });
    expect(evaluateMessage(reply, ctx())).toBeNull();
  });

  it("ignores replays, system events, deleted and sender-less messages", () => {
    expect(evaluateMessage(msg(), ctx({}, { seen: new Set(["m1"]) }))).toBeNull();
    expect(evaluateMessage(msg({ messageType: "systemEventMessage" }), ctx())).toBeNull();
    expect(evaluateMessage(msg({ deletedDateTime: "2026-12-03T11:00:00Z" }), ctx())).toBeNull();
    expect(evaluateMessage(msg({ from: null }), ctx())).toBeNull();
    expect(evaluateMessage(msg({ id: undefined }), ctx())).toBeNull();
  });
});

describe("evaluateMessage: my-messages mode", () => {
  const settings = { mode: "my-messages" as const };

  it("accepts the user's own keyword message in any chat", () => {
    expect(evaluateMessage(msg(), ctx(settings, { chatId: "group-1" }))).not.toBeNull();
  });

  it("still ignores other people", () => {
    const m = msg({ from: { user: { id: OTHER } } });
    expect(evaluateMessage(m, ctx(settings, { chatId: "group-1" }))).toBeNull();
  });
});

describe("evaluateMessage: selected-channels mode", () => {
  const settings = { mode: "selected-channels" as const, allowedChatIds: ["team-chat"] };

  it("lets anyone trigger it, but only in an allowed chat", () => {
    const m = msg({ from: { user: { id: OTHER, displayName: "Colleague" } } });
    expect(evaluateMessage(m, ctx(settings, { chatId: "team-chat" }))).toMatchObject({
      senderId: OTHER,
      senderName: "Colleague",
    });
    expect(evaluateMessage(m, ctx(settings, { chatId: "not-allowed" }))).toBeNull();
  });

  it("still requires the keyword", () => {
    const m = msg({
      from: { user: { id: OTHER } },
      body: { contentType: "text", content: "hello team" },
    });
    expect(evaluateMessage(m, ctx(settings, { chatId: "team-chat" }))).toBeNull();
  });

  it("allows nothing when no chat has been selected", () => {
    const empty = { mode: "selected-channels" as const, allowedChatIds: [] };
    expect(evaluateMessage(msg(), ctx(empty, { chatId: "team-chat" }))).toBeNull();
  });
});

describe("helpers", () => {
  it("normalizes the keyword and falls back to the default", () => {
    expect(normalizeKeyword("  !Bot ")).toBe("!bot");
    expect(normalizeKeyword("two words")).toBe("!prism");
    expect(normalizeKeyword("")).toBe("!prism");
    expect(normalizeKeyword(5)).toBe("!prism");
  });

  it("prefixes replies once", () => {
    expect(withReplyPrefix("hi")).toBe("[CoWork] hi");
    expect(withReplyPrefix("[CoWork] hi")).toBe("[CoWork] hi");
  });

  it("splits long replies on paragraph boundaries without losing text", () => {
    const paragraph = "x".repeat(400);
    const text = Array.from({ length: 10 }, () => paragraph).join("\n\n");
    const parts = splitForTeams(text, 1000);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 1000)).toBe(true);
    expect(parts.join("").replace(/\s/g, "")).toBe(text.replace(/\s/g, ""));
    expect(splitForTeams("short")).toEqual(["short"]);
  });

  it("bounds the seen set, dropping the oldest", () => {
    const set = new BoundedIdSet(3);
    ["a", "b", "c", "d"].forEach((id) => set.add(id));
    expect(set.has("a")).toBe(false);
    expect(set.has("d")).toBe(true);
    expect(set.size).toBe(3);
  });
});
