/**
 * Restriction plugins (fork-only). See docs/fork-restrictions-plugin-spec.md.
 *
 * Pure types, parsing, merging and predicates. No I/O, so it is safe in both the
 * main process and the renderer.
 *
 * Merge rules: `allow` lists intersect, `deny` and `hide` lists union. A restriction can
 * only narrow what is allowed; no plugin can widen what another one denies.
 */

export interface RestrictionManifest {
  name?: string;
  restrictions?: {
    channels?: { allow?: string[]; deny?: string[] };
  };
  ui?: { hide?: string[] };
}

export interface Restrictions {
  channels: {
    /** undefined = no allowlist (every channel type is allowed unless denied). */
    allow?: string[];
    deny: string[];
  };
  ui: { hide: string[] };
}

/** Channel types that also have a top-level settings tab of the same name. */
export const PRIMARY_CHANNEL_TABS = ["whatsapp", "telegram", "slack"] as const;

/** Channel types shown inside the "More Channels" settings tab. */
export const SECONDARY_CHANNEL_TABS = [
  "teams",
  "discord",
  "imessage",
  "signal",
  "mattermost",
  "matrix",
  "line",
  "bluebubbles",
  "email",
  "googlechat",
  "feishu",
  "wecom",
  "whatsapp_cloud",
  "twilio_sms",
] as const;

export const EMPTY_RESTRICTIONS: Restrictions = {
  channels: { deny: [] },
  ui: { hide: [] },
};

function toStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
}

/** Validate untrusted JSON into a manifest. Unknown or malformed fields are dropped. */
export function parseRestrictionManifest(raw: unknown): RestrictionManifest {
  if (!raw || typeof raw !== "object") return {};
  const obj = raw as Record<string, unknown>;
  const out: RestrictionManifest = {};
  if (typeof obj.name === "string") out.name = obj.name;

  const restrictions = obj.restrictions as Record<string, unknown> | undefined;
  const channels = restrictions?.channels as Record<string, unknown> | undefined;
  if (channels && typeof channels === "object") {
    out.restrictions = {
      channels: { allow: toStringList(channels.allow), deny: toStringList(channels.deny) },
    };
  }

  const ui = obj.ui as Record<string, unknown> | undefined;
  if (ui && typeof ui === "object") {
    out.ui = { hide: toStringList(ui.hide) };
  }
  return out;
}

export function mergeRestrictions(manifests: RestrictionManifest[]): Restrictions {
  let allow: string[] | undefined;
  const deny = new Set<string>();
  const hide = new Set<string>();

  for (const manifest of manifests) {
    const channels = manifest.restrictions?.channels;
    if (channels?.allow) {
      allow = allow ? allow.filter((type) => channels.allow!.includes(type)) : [...channels.allow];
    }
    for (const type of channels?.deny ?? []) deny.add(type);
    for (const id of manifest.ui?.hide ?? []) hide.add(id);
  }

  return { channels: { allow, deny: [...deny] }, ui: { hide: [...hide] } };
}

export function isChannelAllowed(restrictions: Restrictions, type: string): boolean {
  if (restrictions.channels.deny.includes(type)) return false;
  if (restrictions.channels.allow && !restrictions.channels.allow.includes(type)) return false;
  return true;
}

export function isUiHidden(restrictions: Restrictions, id: string): boolean {
  return restrictions.ui.hide.includes(id);
}

/**
 * Whether a settings sidebar tab should be hidden. A channel tab is hidden when its channel
 * type is not allowed; "More Channels" is hidden when none of its channels remain visible.
 */
export function isSettingsTabHidden(restrictions: Restrictions, tab: string): boolean {
  if (isUiHidden(restrictions, `settings.tab.${tab}`)) return true;
  if ((PRIMARY_CHANNEL_TABS as readonly string[]).includes(tab)) {
    return !isChannelAllowed(restrictions, tab);
  }
  // Teams gets its own sidebar entry only when it is the sole remaining secondary channel;
  // "More Channels" is then redundant and is hidden in its favor.
  if (tab === "teams") return !isTeamsStandalone(restrictions);
  if (tab === "morechannels") {
    const visible = visibleSecondaryChannels(restrictions);
    return visible.length === 0 || isTeamsStandalone(restrictions);
  }
  return false;
}

export function visibleSecondaryChannels(restrictions: Restrictions): string[] {
  return SECONDARY_CHANNEL_TABS.filter((key) => !isSecondaryChannelHidden(restrictions, key));
}

/** True when Teams is the only channel left under "More Channels". */
export function isTeamsStandalone(restrictions: Restrictions): boolean {
  const visible = visibleSecondaryChannels(restrictions);
  return visible.length === 1 && visible[0] === "teams";
}

/** Whether a sub-tab inside "More Channels" should be hidden. */
export function isSecondaryChannelHidden(restrictions: Restrictions, key: string): boolean {
  return (
    isUiHidden(restrictions, `settings.channel.${key}`) || !isChannelAllowed(restrictions, key)
  );
}
