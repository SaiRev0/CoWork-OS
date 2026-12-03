import { describe, expect, it } from "vitest";
import {
  DEFAULT_TEAMS_TRIGGERS,
  MAX_TEAMS_TRIGGERS,
  mergeReaders,
  parseTriggers,
  readersFromTriggers,
  validateTriggers,
} from "../teams-graph-triggers";

describe("validateTriggers", () => {
  it("accepts several bots on different keywords and normalizes the keyword", () => {
    expect(
      validateTriggers([
        { keyword: " !Mail ", agentRoleId: "email-bot", label: "Email" },
        { keyword: "!cal", agentRoleId: "cal-bot" },
        { keyword: "!ask" },
      ]),
    ).toEqual({
      ok: true,
      triggers: [
        { keyword: "!mail", agentRoleId: "email-bot", label: "Email" },
        { keyword: "!cal", agentRoleId: "cal-bot" },
        { keyword: "!ask" },
      ],
    });
  });

  it.each([
    [[{ keyword: "" }], "needs a keyword"],
    [[{ keyword: "two words" }], "must not contain spaces"],
    [[{ keyword: "!a" }, { keyword: "!A" }], "used more than once"],
    [[{ keyword: "x".repeat(51) }], "too long"],
    ["nope", "must be a list"],
    [[null], "Invalid trigger"],
  ])("rejects %j", (input, message) => {
    const result = validateTriggers(input);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain(message);
  });

  it("caps the number of triggers", () => {
    const many = Array.from({ length: MAX_TEAMS_TRIGGERS + 1 }, (_, i) => ({ keyword: `!k${i}` }));
    expect(validateTriggers(many).ok).toBe(false);
  });

  it("allows an empty list (the channel then reads nothing)", () => {
    expect(validateTriggers([])).toEqual({ ok: true, triggers: [] });
  });
});

describe("parseTriggers (stored config)", () => {
  it("keeps the valid triggers and drops the broken or duplicate ones", () => {
    expect(
      parseTriggers([
        { keyword: "!a" },
        { keyword: "bad word" },
        { keyword: "!a" },
        { keyword: "!b" },
      ]),
    ).toEqual([{ keyword: "!a" }, { keyword: "!b" }]);
  });

  it("returns nothing for missing or non-list config", () => {
    expect(parseTriggers(undefined)).toEqual([]);
    expect(parseTriggers("x")).toEqual([]);
  });

  it("ships a default trigger the user can edit or remove", () => {
    expect(DEFAULT_TEAMS_TRIGGERS).toEqual([{ keyword: "!prism" }]);
  });
});

describe("readersFromTriggers and mergeReaders", () => {
  it("turns triggers into self-chat readers only, carrying the bot", () => {
    expect(readersFromTriggers([{ keyword: "!mail", agentRoleId: "email-bot" }])).toEqual([
      { mode: "self-chat", keyword: "!mail", allowedChatIds: [], agentRoleId: "email-bot" },
    ]);
  });

  it("lets an admin plugin keep a keyword a user also defines", () => {
    const merged = mergeReaders(
      [{ mode: "self-chat", keyword: "!mail", allowedChatIds: [], agentRoleId: "admin-bot" }],
      readersFromTriggers([{ keyword: "!mail", agentRoleId: "user-bot" }, { keyword: "!cal" }]),
    );
    expect(merged.map((r) => [r.keyword, r.agentRoleId])).toEqual([
      ["!mail", "admin-bot"],
      ["!cal", undefined],
    ]);
  });
});
