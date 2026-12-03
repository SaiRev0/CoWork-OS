import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../utils/safe-storage", () => ({
  getSafeStorage: () => ({
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value, "utf8"),
    decryptString: (value: Buffer) => value.toString("utf8"),
  }),
}));

const nativeSqliteAvailable = await import("better-sqlite3")
  .then((module) => {
    try {
      const Database = module.default;
      const probe = new Database(":memory:");
      probe.close();
      return true;
    } catch {
      return false;
    }
  })
  .catch(() => false);

const describeWithSqlite = nativeSqliteAvailable ? describe : describe.skip;

describeWithSqlite("SecurityManager Teams-over-Graph channels", () => {
  let tmpDir: string;
  let previousUserDataDir: string | undefined;
  let manager: import("../../database/schema").DatabaseManager;
  let repos: typeof import("../../database/repositories");
  let SecurityManagerCtor: typeof import("../security").SecurityManager;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cowork-teams-graph-security-"));
    previousUserDataDir = process.env.COWORK_USER_DATA_DIR;
    process.env.COWORK_USER_DATA_DIR = tmpDir;

    const [{ DatabaseManager }, repositories, { SecurityManager }] = await Promise.all([
      import("../../database/schema"),
      import("../../database/repositories"),
      import("../security"),
    ]);
    manager = new DatabaseManager();
    repos = repositories;
    SecurityManagerCtor = SecurityManager;
  });

  afterEach(() => {
    manager?.close();
    if (previousUserDataDir === undefined) {
      delete process.env.COWORK_USER_DATA_DIR;
    } else {
      process.env.COWORK_USER_DATA_DIR = previousUserDataDir;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const message = (userId: string, chatId = "self") => ({
    messageId: "m1",
    channel: "teams" as const,
    userId,
    userName: "Me",
    chatId,
    text: "hello",
    timestamp: new Date(),
  });

  it("does not ask a signed-in Teams-over-Graph user for a pairing code", async () => {
    const db = manager.getDatabase();
    const channelRepo = new repos.ChannelStore(db);
    const security = new SecurityManagerCtor(db);
    const channel = channelRepo.create({
      type: "teams",
      name: "Microsoft Teams",
      enabled: true,
      config: { graph: true, account: "me@corp.com" },
      securityConfig: { mode: "open" },
      status: "connected",
    });

    // The per-context policy is created lazily and defaults to "pairing"; it must not win.
    const result = await security.checkAccess(channel, message("me-id"));

    expect(result.allowed).toBe(true);
    expect(result.pairingRequired).toBeUndefined();
    expect(result.user?.allowed).toBe(true);
  });

  it("still requires pairing for a Bot Framework Teams channel", async () => {
    const db = manager.getDatabase();
    const channelRepo = new repos.ChannelStore(db);
    const security = new SecurityManagerCtor(db);
    const channel = channelRepo.create({
      type: "teams",
      name: "Teams bot",
      enabled: true,
      config: { appId: "app", appPassword: "pw" },
      securityConfig: { mode: "pairing" },
      status: "connected",
    });

    const result = await security.checkAccess(channel, message("stranger"));

    expect(result.allowed).toBe(false);
    expect(result.pairingRequired).toBe(true);
  });
});
