/**
 * Teams settings page (fork-only replacement).
 *
 * Uses the env-baked Microsoft sign-in (MSGRAPH_* credentials) instead of the bot form.
 * The signed-in user's self-chat is polled; messages starting with the trigger keyword
 * become agent tasks. See docs/fork-restrictions-plugin-spec.md.
 */
import { useState, useEffect, useCallback } from "react";
import type { TeamsGraphSigninStatus } from "../../electron/ipc/restrictions-handlers";

interface TeamsSettingsProps {
  onStatusChange?: (connected: boolean) => void;
}

type ElectronTeams = {
  teamsGraphSigninStatus: () => Promise<TeamsGraphSigninStatus>;
  teamsGraphSigninStart: () => Promise<TeamsGraphSigninStatus>;
  teamsGraphSignout: () => Promise<void>;
};

function api(): ElectronTeams {
  return (window as unknown as { electronAPI: ElectronTeams }).electronAPI;
}

export function TeamsSettings({ onStatusChange }: TeamsSettingsProps) {
  const [status, setStatus] = useState<TeamsGraphSigninStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const s = await api().teamsGraphSigninStatus();
      setStatus(s);
      onStatusChange?.(s.state === "signed_in");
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
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return <div className="settings-loading">Loading Microsoft Teams settings…</div>;
  }

  return (
    <div className="teams-graph-settings">
      <div className="settings-section">
        <h3>Microsoft Teams</h3>
        <p className="settings-description">
          Sign in with your Microsoft account. The agent will read your Teams self-chat and act on
          messages that start with the trigger keyword (<code>!prism</code>). Outlook email is
          connected automatically with the same sign-in.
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
          <div className="settings-section">
            <div className="test-result success">
              ✓ Signed in as <strong>{status.account}</strong>
            </div>
            <p className="settings-description" style={{ marginTop: 8 }}>
              The agent is reading your Teams self-chat. Send yourself a message starting with{" "}
              <code>!prism</code> followed by your request.
            </p>
            <button
              className="button-secondary"
              onClick={() => void handleSignOut()}
              disabled={busy}
            >
              {busy ? "Signing out…" : "Sign out"}
            </button>
          </div>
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
        <div className="settings-section">
          <h4>How it works</h4>
          <ul className="setup-instructions">
            <li>
              Open Microsoft Teams and send a message to <strong>yourself</strong> (your self-chat
              or Notes).
            </li>
            <li>
              Start the message with <code>!prism</code> followed by your request. For example:{" "}
              <em>!prism what are my unread emails</em>
            </li>
            <li>The agent replies in the same chat, prefixed with [CoWork].</li>
            <li>
              Outlook email is available to the agent via the same sign-in — no second login needed.
            </li>
          </ul>
        </div>
      )}
    </div>
  );
}
