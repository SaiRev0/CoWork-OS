import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, describe, expect, it } from "vitest";
import { isChannelAllowed as isAllowedBy } from "../../../shared/restrictions";
import { loadRestrictionsFromDirs } from "../restriction-service";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "restrictions-"));
  dirs.push(d);
  return d;
}

describe("restriction service", () => {
  it("merges manifests found in immediate subdirectories", () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, "pack-a"));
    fs.writeFileSync(
      path.join(root, "pack-a", "cowork.restrictions.json"),
      JSON.stringify({ restrictions: { channels: { allow: ["teams"] } } }),
    );
    const r = loadRestrictionsFromDirs([root]);
    expect(isAllowedBy(r, "teams")).toBe(true);
    expect(isAllowedBy(r, "slack")).toBe(false);
  });

  it("ignores a malformed manifest instead of throwing", () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, "cowork.restrictions.json"), "{not json");
    expect(isAllowedBy(loadRestrictionsFromDirs([root]), "slack")).toBe(true);
  });

  it("applies no restrictions when no manifest exists", () => {
    expect(isAllowedBy(loadRestrictionsFromDirs([tmp(), "/nonexistent-dir"]), "slack")).toBe(true);
  });
});
