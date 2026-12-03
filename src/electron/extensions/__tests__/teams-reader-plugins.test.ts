import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, describe, expect, it } from "vitest";
import {
  dedupeReaders,
  loadTeamsReadersFromDirs,
  parseTeamsReaderManifest,
} from "../teams-reader-plugins";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function pack(root: string, name: string, manifest: unknown): void {
  fs.mkdirSync(path.join(root, name), { recursive: true });
  fs.writeFileSync(path.join(root, name, "cowork.teams-reader.json"), JSON.stringify(manifest));
}

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "teams-readers-"));
  dirs.push(d);
  return d;
}

describe("parseTeamsReaderManifest", () => {
  it("reads mode, custom keyword, label and the bot (agent role) to route to", () => {
    expect(
      parseTeamsReaderManifest({
        teamsReader: {
          mode: "self-chat",
          keyword: "!Mail",
          agentRoleId: "email-bot",
          label: "Mail",
        },
      }),
    ).toEqual({
      mode: "self-chat",
      keyword: "!mail",
      allowedChatIds: [],
      agentRoleId: "email-bot",
      label: "Mail",
    });
  });

  it("falls back to the default keyword and leaves the bot unset", () => {
    expect(parseTeamsReaderManifest({ teamsReader: { mode: "self-chat" } })).toEqual({
      mode: "self-chat",
      keyword: "!prism",
      allowedChatIds: [],
    });
  });

  it("rejects unknown modes, missing blocks and selected-channels without chats", () => {
    expect(parseTeamsReaderManifest(null)).toBeNull();
    expect(parseTeamsReaderManifest({})).toBeNull();
    expect(parseTeamsReaderManifest({ teamsReader: { mode: "everyone" } })).toBeNull();
    expect(parseTeamsReaderManifest({ teamsReader: { mode: "selected-channels" } })).toBeNull();
    expect(
      parseTeamsReaderManifest({ teamsReader: { mode: "selected-channels", chatIds: [] } }),
    ).toBeNull();
  });

  it("ignores chat ids on modes that never read them", () => {
    expect(
      parseTeamsReaderManifest({ teamsReader: { mode: "self-chat", chatIds: ["x"] } })
        ?.allowedChatIds,
    ).toEqual([]);
  });
});

describe("loadTeamsReadersFromDirs: several bots, one per trigger word", () => {
  it("loads each installed plugin as its own reader", () => {
    const root = tmp();
    pack(root, "mail", { teamsReader: { mode: "self-chat", keyword: "!mail", agentRoleId: "a" } });
    pack(root, "cal", { teamsReader: { mode: "self-chat", keyword: "!cal", agentRoleId: "b" } });
    const readers = loadTeamsReadersFromDirs([root]);
    expect(readers.map((r) => [r.keyword, r.agentRoleId]).sort()).toEqual([
      ["!cal", "b"],
      ["!mail", "a"],
    ]);
  });

  it("returns nothing when no plugin is installed or a manifest is broken", () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, "empty"));
    fs.mkdirSync(path.join(root, "broken"));
    fs.writeFileSync(path.join(root, "broken", "cowork.teams-reader.json"), "{nope");
    expect(loadTeamsReadersFromDirs([root, "/nonexistent"])).toEqual([]);
  });

  it("when two plugins claim the same keyword and mode, the first wins and the other bot is dropped", () => {
    const root = tmp();
    pack(root, "a-first", {
      teamsReader: { mode: "self-chat", keyword: "!x", agentRoleId: "one" },
    });
    pack(root, "b-second", {
      teamsReader: { mode: "self-chat", keyword: "!x", agentRoleId: "two" },
    });
    const loaded = loadTeamsReadersFromDirs([root]);
    expect(loaded.map((r) => r.agentRoleId)).toEqual(["one"]);

    const { readers, conflicts } = dedupeReaders([
      { mode: "self-chat", keyword: "!x", allowedChatIds: [], agentRoleId: "one" },
      { mode: "self-chat", keyword: "!x", allowedChatIds: [], agentRoleId: "two" },
    ]);
    expect(readers.map((r) => r.agentRoleId)).toEqual(["one"]);
    expect(conflicts.map((r) => r.agentRoleId)).toEqual(["two"]);
  });

  it("allows the same keyword in different modes", () => {
    const { readers, conflicts } = dedupeReaders([
      { mode: "self-chat", keyword: "!x", allowedChatIds: [] },
      { mode: "my-messages", keyword: "!x", allowedChatIds: [] },
    ]);
    expect(readers).toHaveLength(2);
    expect(conflicts).toHaveLength(0);
  });
});
