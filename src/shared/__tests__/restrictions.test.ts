import { describe, expect, it } from "vitest";
import {
  EMPTY_RESTRICTIONS,
  isChannelAllowed,
  isSecondaryChannelHidden,
  isTeamsStandalone,
  isSettingsTabHidden,
  mergeRestrictions,
  parseRestrictionManifest,
} from "../restrictions";

const teamsOnly = mergeRestrictions([{ restrictions: { channels: { allow: ["teams"] } } }]);

describe("restrictions", () => {
  it("allows everything by default", () => {
    expect(isChannelAllowed(EMPTY_RESTRICTIONS, "slack")).toBe(true);
    expect(isSettingsTabHidden(EMPTY_RESTRICTIONS, "slack")).toBe(false);
    expect(isSettingsTabHidden(EMPTY_RESTRICTIONS, "morechannels")).toBe(false);
  });

  it("allowlist keeps only teams", () => {
    expect(isChannelAllowed(teamsOnly, "teams")).toBe(true);
    expect(isChannelAllowed(teamsOnly, "slack")).toBe(false);
    expect(isChannelAllowed(teamsOnly, "email")).toBe(false);
  });

  it("intersects allow lists and unions deny lists, so plugins can only narrow", () => {
    const merged = mergeRestrictions([
      { restrictions: { channels: { allow: ["teams", "slack"] } } },
      { restrictions: { channels: { allow: ["teams", "discord"], deny: ["teams"] } } },
    ]);
    expect(merged.channels.allow).toEqual(["teams"]);
    expect(isChannelAllowed(merged, "teams")).toBe(false);
    expect(isChannelAllowed(merged, "slack")).toBe(false);
  });

  it("hides channel tabs for disallowed channels and keeps Teams reachable", () => {
    expect(isSettingsTabHidden(teamsOnly, "whatsapp")).toBe(true);
    expect(isSettingsTabHidden(teamsOnly, "telegram")).toBe(true);
    expect(isSettingsTabHidden(teamsOnly, "slack")).toBe(true);
    expect(isSecondaryChannelHidden(teamsOnly, "teams")).toBe(false);
    expect(isSecondaryChannelHidden(teamsOnly, "discord")).toBe(true);
    expect(isSettingsTabHidden(teamsOnly, "memory")).toBe(false);
  });

  it("swaps More Channels for a dedicated Teams tab when Teams is the only channel", () => {
    expect(isTeamsStandalone(teamsOnly)).toBe(true);
    expect(isSettingsTabHidden(teamsOnly, "teams")).toBe(false);
    expect(isSettingsTabHidden(teamsOnly, "morechannels")).toBe(true);
  });

  it("keeps More Channels and hides the Teams tab when several channels remain", () => {
    expect(isTeamsStandalone(EMPTY_RESTRICTIONS)).toBe(false);
    expect(isSettingsTabHidden(EMPTY_RESTRICTIONS, "teams")).toBe(true);
    expect(isSettingsTabHidden(EMPTY_RESTRICTIONS, "morechannels")).toBe(false);
    const two = mergeRestrictions([{ restrictions: { channels: { allow: ["teams", "email"] } } }]);
    expect(isSettingsTabHidden(two, "teams")).toBe(true);
    expect(isSettingsTabHidden(two, "morechannels")).toBe(false);
  });

  it("hides More Channels when no secondary channel remains", () => {
    const none = mergeRestrictions([{ restrictions: { channels: { allow: [] } } }]);
    expect(isSettingsTabHidden(none, "morechannels")).toBe(true);
  });

  it("supports explicit ui.hide ids", () => {
    const r = mergeRestrictions([{ ui: { hide: ["settings.tab.memory"] } }]);
    expect(isSettingsTabHidden(r, "memory")).toBe(true);
  });

  it("drops malformed manifest fields", () => {
    expect(parseRestrictionManifest(null)).toEqual({});
    const parsed = parseRestrictionManifest({
      restrictions: { channels: { allow: ["teams", 5, ""] } },
      ui: { hide: "nope" },
    });
    expect(parsed.restrictions?.channels?.allow).toEqual(["teams"]);
    expect(parsed.ui?.hide).toBeUndefined();
  });
});
