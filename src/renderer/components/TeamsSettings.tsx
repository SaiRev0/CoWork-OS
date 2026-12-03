/**
 * Teams settings page (fork-only replacement).
 *
 * Uses the env-baked Microsoft sign-in. Each trigger keyword can optionally route to a specific
 * bot (agent role). Admin-installed reader plugins may add further reader modes.
 * See docs/fork-restrictions-plugin-spec.md.
 */
import { useState, useEffect, useCallback, useRef } from "react";
import type { TeamsGraphSigninStatus } from "../../electron/ipc/restrictions-handlers";
import {
  DEFAULT_TEAMS_TRIGGERS,
  validateTriggers,
  type TeamsTrigger,
} from "../../electron/gateway/channels/teams-graph-triggers";

interface TeamsSettingsProps {
  onStatusChange?: (connected: boolean) => void;
}

interface AgentRoleOption {
  id: string;
  displayName: string;
}

type ElectronTeams = {
  teamsGraphSigninStatus: () => Promise<TeamsGraphSigninStatus & { triggers?: TeamsTrigger[] }>;
  teamsGraphSigninStart: () => Promise<TeamsGraphSigninStatus>;
  teamsGraphSignout: () => Promise<void>;
  updateGatewayChannel: (data: { id: string; config?: Record<string, unknown> }) => Promise<void>;
  getGatewayChannels: () => Promise<
    Array<{ id: string; type: string; config?: Record<string, unknown> }>
  >;
  getAgentRoles: (includeInactive?: boolean) => Promise<AgentRoleOption[]>;
};

function api(): ElectronTeams {
  return (window as unknown as { electronAPI: ElectronTeams }).electronAPI;
}

function TriggerRow({
  trigger,
  agents,
  onChange,
  onRemove,
  disableRemove,
}: {
  trigger: TeamsTrigger;
  agents: AgentRoleOption[];
  onChange: (t: TeamsTrigger) => void;
  onRemove: () => void;
  disableRemove: boolean;
}) {
  return (
    <div className="settings-field" style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
      <div style={{ flex: "0 0 140px" }}>
        <label>Keyword</label>
        <input
          type="text"
          className="settings-input"
          placeholder="!prism"
          value={trigger.keyword}
          onChange={(e) => onChange({ ...trigger, keyword: e.target.value })}
        />
      </div>
      <div style={{ flex: "0 0 180px" }}>
        <label>Bot (optional)</label>
        <select
          className="settings-input"
          value={trigger.agentRoleId ?? ""}
          onChange={(e) => {
            const { value } = e.target;
            onChange({ ...trigger, agentRoleId: value || undefined });
          }}
        >
          <option value="">Default assistant</option>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.displayName}
            </option>
          ))}
        </select>
      </div>
      <div style={{ flex: 1 }}>
        <label>Label (optional)</label>
        <input
          type="text"
          className="settings-input"
          placeholder="e.g. Email assistant"
          value={trigger.label ?? ""}
          onChange={(e) => onChange({ ...trigger, label: e.target.value || undefined })}
        />
      </div>
      <button
        className="button-danger"
        style={{ marginBottom: 2 }}
        onClick={onRemove}
        disabled={disableRemove}
        title={disableRemove ? "At least one trigger is required" : "Remove"}
      >
        ✕
      </button>
    </div>
  );
}

export function TeamsSettings({ onStatusChange }: TeamsSettingsProps) {
  const [status, setStatus] = useState<TeamsGraphSigninStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [channelId, setChannelId] = useState<string | null>(null);
  const [triggers, setTriggers] = useState<TeamsTrigger[]>(DEFAULT_TEAMS_TRIGGERS);
  const [agents, setAgents] = useState<AgentRoleOption[]>([]);
  const [triggerError, setTriggerError] = useState<string | null>(null);
  const [savingTriggers, setSavingTriggers] = useState(false);
  const savedTriggersRef = useRef<string>("");

  const refresh = useCallback(async () => {
    try {
      const [s, channels, roles] = await Promise.all([
        api().teamsGraphSigninStatus(),
        api().getGatewayChannels(),
        api().getAgentRoles(false),
      ]);
      setStatus(s);
      onStatusChange?.(s.state === "signed_in");
      setAgents(roles);
      const teamsChannel = channels.find((c) => c.type === "teams");
      if (teamsChannel) {
        setChannelId(teamsChannel.id);
        const stored = teamsChannel.config?.triggers;
        const loaded =
          Array.isArray(stored) && stored.length > 0
            ? (stored as TeamsTrigger[])
            : DEFAULT_TEAMS_TRIGGERS;
        setTriggers(loaded);
        savedTriggersRef.current = JSON.stringify(loaded);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [onStatusChange]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleSignIn = async () => {
    setBusy(true);
    setError(null);
    try {
      const s = await api().teamsGraphSigninStart();
      setStatus(s);
      onStatusChange?.(s.state === "signed_in");
      if (s.state === "config_error") setError(s.message);
      else await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = async () => {
    setBusy(true);
    setError(null);
    try {
      await api().teamsGraphSignout();
      setStatus({ state: "signed_out" });
      onStatusChange?.(false);
      setChannelId(null);
      setTriggers(DEFAULT_TEAMS_TRIGGERS);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveTriggers = async () => {
    setTriggerError(null);
    const validation = validateTriggers(triggers);
    if (!validation.ok) {
      setTriggerError(validation.error);
      return;
    }
    if (!channelId) return;
    setSavingTriggers(true);
    try {
      await api().updateGatewayChannel({
        id: channelId,
        config: { triggers: validation.triggers },
      });
      savedTriggersRef.current = JSON.stringify(validation.triggers);
    } catch (err) {
      setTriggerError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingTriggers(false);
    }
  };

  const triggersDirty = JSON.stringify(triggers) !== savedTriggersRef.current;

  if (loading) {
    return <div className="settings-loading">Loading Microsoft Teams settings…</div>;
  }

  return (
    <div className="teams-graph-settings">
      <div className="settings-section">
        <h3>Microsoft Teams</h3>
        <p className="settings-description">
          Sign in with your Microsoft account. The agent reads your Teams self-chat and acts on
          messages that start with a trigger keyword. Each keyword can route to a different bot.
          Outlook email is connected with the same sign-in.
        </p>

        {status?.state === "config_error" && (
          <div className="settings-warning">
            <strong>Configuration error:</strong> {status.message}
          </div>
        )}
        {error && (
          <div className="test-result error">
            <strong>Error:</strong> {error}
          </div>
        )}

        {status?.state === "signed_in" ? (
          <>
            <div className="test-result success" style={{ marginBottom: 8 }}>
              ✓ Signed in as <strong>{status.account}</strong>
            </div>
            <button
              className="button-secondary"
              onClick={() => void handleSignOut()}
              disabled={busy}
            >
              {busy ? "Signing out…" : "Sign out"}
            </button>
          </>
        ) : (
          <button
            className="button-primary"
            onClick={() => void handleSignIn()}
            disabled={busy || status?.state === "config_error"}
          >
            {busy ? "Opening sign-in…" : "Sign in with Microsoft"}
          </button>
        )}
      </div>

      {status?.state === "signed_in" && (
        <>
          <div className="settings-section">
            <h4>Trigger keywords</h4>
            <p className="settings-description">
              Each keyword triggers the agent in your self-chat. You can assign a different bot per
              keyword. Send yourself a Teams message starting with the keyword to run a task.
            </p>

            {triggers.map((trigger, i) => (
              <TriggerRow
                key={i}
                trigger={trigger}
                agents={agents}
                onChange={(updated) =>
                  setTriggers((prev) => prev.map((t, idx) => (idx === i ? updated : t)))
                }
                onRemove={() => setTriggers((prev) => prev.filter((_, idx) => idx !== i))}
                disableRemove={triggers.length <= 1}
              />
            ))}

            {triggerError && (
              <p className="settings-description" style={{ color: "var(--color-error, #c33)" }}>
                {triggerError}
              </p>
            )}

            <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
              <button
                className="button-secondary"
                onClick={() => setTriggers((prev) => [...prev, { keyword: "" }])}
                disabled={triggers.length >= 10}
              >
                + Add keyword
              </button>
              <button
                className="button-primary"
                onClick={() => void handleSaveTriggers()}
                disabled={!triggersDirty || savingTriggers}
              >
                {savingTriggers ? "Saving…" : "Save keywords"}
              </button>
            </div>
          </div>

          <div className="settings-section">
            <h4>How it works</h4>
            <ul className="setup-instructions">
              <li>
                Open Microsoft Teams and send a message to <strong>yourself</strong>.
              </li>
              <li>
                Start with a keyword (e.g. <code>!prism what are my unread emails</code>). The agent
                replies in the same chat, prefixed with [CoWork].
              </li>
              <li>Outlook email is available to the agent — no second sign-in needed.</li>
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
