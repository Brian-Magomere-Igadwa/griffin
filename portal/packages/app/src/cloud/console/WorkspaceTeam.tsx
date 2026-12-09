import { useCallback, useEffect, useId, useState } from 'react';
import { CloudApi } from './types';
import { usePoll } from './api';
import { Button, Empty, Notice, Panel } from './ui';
import { date } from './model';
export type WorkspaceDirectory = {
  userRef: string;
  personalWorkspace: string;
  workspaces: {
    tenant_ref: string;
    display_label: string | null;
    role: 'owner' | 'developer' | 'viewer';
  }[];
  invitations: {
    id: string;
    tenant_ref: string;
    display_label: string | null;
    role: string;
    expires_at: string;
  }[];
};
type Member = { id: string; user_ref: string; role: string; revision: number };
type Team = {
  ownerRef: string;
  members: Member[];
  invitations: {
    id: string;
    invited_user_ref: string;
    role: string;
    expires_at: string;
  }[];
  events: {
    id: string;
    actor_ref: string;
    action: string;
    details: { userRef?: string; role?: string; previousRole?: string };
    created_at: string;
  }[];
};
export function WorkspaceTeam({
  api,
  directory,
  owner,
  refreshDirectory,
  switchWorkspace,
}: {
  api: CloudApi;
  directory?: WorkspaceDirectory;
  owner: boolean;
  refreshDirectory: () => void;
  switchWorkspace: (workspace: string) => void;
}) {
  const load = useCallback(
    (signal: AbortSignal) => api<Team>('/workspace/team', { signal }),
    [api],
  );
  const team = usePoll(load, owner, 30000);
  const prefix = useId();
  const [tab, setTab] = useState<
    'Members' | 'Invitations' | 'Workspace settings'
  >('Members');
  const [inviting, setInviting] = useState(false);
  useEffect(() => {
    const openInvitation = () => {
      setTab('Invitations');
      if (owner) setInviting(true);
    };
    window.addEventListener('griffin:invite-member', openInvitation);
    return () =>
      window.removeEventListener('griffin:invite-member', openInvitation);
  }, [owner]);
  const [target, setTarget] = useState('');
  const [role, setRole] = useState('viewer');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Member>();
  const [chosen, setChosen] = useState('viewer');
  const run = async (work: () => Promise<unknown>, message: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
      team.refresh();
      refreshDirectory();
      setNotice(message);
      setEditing(undefined);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Workspace request failed');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const openInvitation = () => {
    setTab('Invitations');
    setInviting(true);
  };
  const person = (ref: string) => {
    const id = ref.split('/').pop() ?? ref;
    const label = id.length > 24 ? `${id.slice(0, 10)}…${id.slice(-6)}` : id;
    return (
      <span className="hc-team-person">
        <span className="hc-team-avatar" aria-hidden="true">
          {id.replace(/^u-/, '').slice(0, 2).toUpperCase()}
        </span>
        <span>
          <strong>{label}</strong>
          <small>{ref}</small>
        </span>
      </span>
    );
  };
  const roleBadge = (value: string) => (
    <span
      className={`hc-team-role ${
        value === 'owner' ? 'hc-team-role-owner' : ''
      }`}
    >
      {value.charAt(0).toUpperCase() + value.slice(1)}
    </span>
  );
  return (
    <div className="hc-stack hc-team">
      <div
        className="hc-tabs hc-team-tabs"
        role="tablist"
        aria-label="Team sections"
      >
        {(['Members', 'Invitations', 'Workspace settings'] as const).map(
          value => (
            <button
              key={value}
              id={`${prefix}-${value.replace(/ /g, '-')}`}
              type="button"
              role="tab"
              aria-selected={tab === value}
              aria-controls={`${prefix}-panel`}
              onClick={() => setTab(value)}
            >
              {value}
            </button>
          ),
        )}
      </div>
      {error && <Notice error>{error}</Notice>}
      {notice && <Notice>{notice}</Notice>}
      <div
        id={`${prefix}-panel`}
        role="tabpanel"
        aria-labelledby={`${prefix}-${tab.replace(/ /g, '-')}`}
        className="hc-stack"
      >
        {tab === 'Members' && (
          <>
            <Panel
              title="People in your workspace"
              subtitle="Everyone knows what they can do."
              action={
                owner ? (
                  <Button icon="plus" onClick={openInvitation}>
                    Invite someone
                  </Button>
                ) : undefined
              }
            >
              {owner ? (
                <>
                  {team.error && (
                    <Notice error>
                      {team.error}. Refresh the team before making another
                      change.
                    </Notice>
                  )}
                  {team.loading && !team.data && (
                    <p className="hc-pad" role="status">
                      Loading workspace members…
                    </p>
                  )}
                  <div className="hc-tablewrap">
                    <table aria-label="Workspace members">
                      <thead>
                        <tr>
                          <th>Person</th>
                          <th>Role</th>
                          <th>Workspace</th>
                          <th>Manage</th>
                        </tr>
                      </thead>
                      <tbody>
                        {team.data && (
                          <tr>
                            <td>{person(team.data.ownerRef)}</td>
                            <td>{roleBadge('owner')}</td>
                            <td>Current workspace</td>
                            <td>
                              <span className="hc-muted">Workspace owner</span>
                            </td>
                          </tr>
                        )}
                        {team.data?.members.map(member => (
                          <tr key={member.id}>
                            <td>{person(member.user_ref)}</td>
                            <td>{roleBadge(member.role)}</td>
                            <td>Current workspace</td>
                            <td>
                              <Button
                                icon="more"
                                disabled={busy}
                                onClick={() => {
                                  setEditing(member);
                                  setChosen(member.role);
                                  setError('');
                                }}
                              >
                                Manage member
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="hc-pad hc-row hc-between">
                    <span className="hc-muted">
                      {team.data
                        ? `${team.data.members.length + 1} ${
                            team.data.members.length ? 'people' : 'person'
                          } with access`
                        : 'Membership is loading'}
                    </span>
                    <Button
                      icon="refresh"
                      disabled={busy}
                      onClick={() => {
                        setEditing(undefined);
                        team.refresh();
                      }}
                    >
                      Refresh team
                    </Button>
                  </div>
                </>
              ) : (
                <div className="hc-pad">
                  <Notice>
                    Only the workspace owner can view or change its team. Switch
                    to your personal workspace to invite people to your own
                    infrastructure.
                  </Notice>
                </div>
              )}
            </Panel>
            {editing && (
              <Panel
                title="Manage workspace member"
                subtitle={editing.user_ref}
              >
                <div className="hc-pad hc-stack">
                  <label>
                    Member role
                    <select
                      className="hc-label-input"
                      value={chosen}
                      disabled={busy}
                      onChange={e => setChosen(e.target.value)}
                    >
                      <option value="viewer">Viewer</option>
                      <option value="developer">Developer</option>
                    </select>
                  </label>
                  <p>
                    Removing a member blocks subsequent console/API requests. It
                    does not cancel previously admitted operations, remove
                    application-specific access or rotate credentials the owner
                    shared outside this console.
                  </p>
                  <div className="hc-row">
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () =>
                            api(`/workspace/members/${editing.id}`, {
                              method: 'PATCH',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({
                                role: chosen,
                                revision: editing.revision,
                              }),
                            }),
                          'Member role updated.',
                        )
                      }
                    >
                      Save member role
                    </Button>
                    <Button
                      danger
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () =>
                            api(`/workspace/members/${editing.id}`, {
                              method: 'DELETE',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({
                                revision: editing.revision,
                              }),
                            }),
                          'Member removed.',
                        )
                      }
                    >
                      Remove member
                    </Button>
                    <Button
                      disabled={busy}
                      onClick={() => setEditing(undefined)}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              </Panel>
            )}
          </>
        )}
        {tab === 'Invitations' && (
          <div className="hc-stack hc-team-invitations">
            {owner && (
              <Panel
                title="Pending invitations"
                subtitle="Access starts only after the invited account accepts."
                action={
                  <Button
                    icon="plus"
                    disabled={busy}
                    onClick={() => setInviting(value => !value)}
                  >
                    {inviting ? 'Close invitation form' : 'Invite someone'}
                  </Button>
                }
              >
                <div className="hc-pad hc-stack">
                  {team.data?.invitations.map(invitation => (
                    <div className="hc-row hc-between" key={invitation.id}>
                      <div>
                        {person(invitation.invited_user_ref)}
                        <p className="hc-muted">
                          {invitation.role} · expires{' '}
                          {date(invitation.expires_at)}
                        </p>
                      </div>
                      <Button
                        disabled={busy}
                        onClick={() =>
                          void run(
                            () =>
                              api(`/workspace/invitations/${invitation.id}`, {
                                method: 'DELETE',
                              }),
                            'Invitation revoked.',
                          )
                        }
                      >
                        Revoke invitation
                      </Button>
                    </div>
                  ))}
                  {team.data && !team.data.invitations.length && (
                    <Empty title="No outstanding invitations">
                      Invite someone to build in this workspace.
                    </Empty>
                  )}
                </div>
              </Panel>
            )}
            {owner && inviting && (
              <Panel
                title="Invite a workspace member"
                subtitle="The recipient must accept before access is granted. At most 20 members and pending invitations per workspace."
              >
                <form
                  className="hc-pad hc-stack hc-team-form"
                  onSubmit={async e => {
                    e.preventDefault();
                    if (
                      await run(
                        () =>
                          api('/workspace/invitations', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                              userRef: target.trim(),
                              role,
                            }),
                          }),
                        'Invitation created. The recipient can accept it from Team & access.',
                      )
                    ) {
                      setTarget('');
                      setInviting(false);
                    }
                  }}
                >
                  <label>
                    Recipient account ID
                    <input
                      className="hc-label-input"
                      required
                      pattern="user:default/u-[a-f0-9]{40}"
                      value={target}
                      disabled={busy}
                      onChange={e => setTarget(e.target.value)}
                    />
                  </label>
                  <label>
                    Invitation role
                    <select
                      className="hc-label-input"
                      value={role}
                      disabled={busy}
                      onChange={e => setRole(e.target.value)}
                    >
                      <option value="viewer">
                        Viewer — read inventory, health, usage and bills
                      </option>
                      <option value="developer">
                        Developer — also manage applications/services and read
                        logs
                      </option>
                    </select>
                  </label>
                  <button
                    type="submit"
                    className="hc-button hc-primary"
                    disabled={busy}
                  >
                    Create invitation
                  </button>
                </form>
              </Panel>
            )}
            <Panel
              title="Invitations for you"
              subtitle="Invitations are tied to your exact signed-in account and expire after 48 hours."
            >
              <div className="hc-pad hc-stack">
                {directory?.invitations.map(invitation => (
                  <div key={invitation.id} className="hc-row hc-between">
                    <div>
                      <strong>
                        {invitation.display_label ?? invitation.tenant_ref}
                      </strong>
                      <p className="hc-muted">
                        Invited as {invitation.role} · expires{' '}
                        {date(invitation.expires_at)}
                      </p>
                    </div>
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () =>
                            api(
                              `/workspaces/invitations/${invitation.id}/accept`,
                              {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: '{}',
                              },
                            ),
                          'Invitation accepted. Choose the shared workspace from the sidebar.',
                        )
                      }
                    >
                      Accept as {invitation.role}
                    </Button>
                  </div>
                ))}
                {directory && !directory.invitations.length && (
                  <p className="hc-muted">No pending invitations.</p>
                )}
                <Button
                  icon="refresh"
                  disabled={busy}
                  onClick={refreshDirectory}
                >
                  Refresh invitations
                </Button>
              </div>
            </Panel>
          </div>
        )}
        {tab === 'Workspace settings' && (
          <>
            <div className="hc-team-settings">
              <Panel
                title="A clear place for everyone"
                subtitle="Permissions apply only inside the shared workspace."
              >
                <div className="hc-pad hc-stack">
                  <div>
                    <h3>Owner</h3>
                    <p>
                      Manage invitations, memberships, environment lifecycle and
                      credential downloads.
                    </p>
                  </div>
                  <div>
                    <h3>Developer</h3>
                    <p>
                      Manage applications and services, and read workload logs.
                    </p>
                  </div>
                  <div>
                    <h3>Viewer</h3>
                    <p>Inspect inventory, readiness, usage and bills.</p>
                  </div>
                  <details>
                    <summary>More about shared access</summary>
                    <p>
                      Shared members cannot download Kubernetes or service
                      credentials, edit membership, or gain platform
                      administrator access. Access granted by an application
                      itself is separate.
                    </p>
                  </details>
                </div>
              </Panel>
              <Panel
                title="Your account identity"
                subtitle="Share this immutable account ID with a workspace owner."
              >
                <div className="hc-pad hc-stack">
                  <code className="hc-wrap">
                    {directory?.userRef ?? 'Loading account identity…'}
                  </code>
                  <p className="hc-muted">
                    Names and unverified emails are not used to grant access.
                    Accepting an invitation adds a separate shared workspace;
                    your personal resources and billing stay separate.
                  </p>
                </div>
              </Panel>
            </div>
            {directory && (
              <Panel title="Your workspaces">
                <div className="hc-pad hc-stack">
                  {directory.workspaces.map(w => (
                    <div key={w.tenant_ref} className="hc-row hc-between">
                      <div>
                        <strong>
                          {w.display_label ??
                            (w.tenant_ref === directory.personalWorkspace
                              ? 'Personal workspace'
                              : 'Shared workspace')}
                        </strong>
                        <small>{w.role}</small>
                      </div>
                      <Button onClick={() => switchWorkspace(w.tenant_ref)}>
                        Open workspace
                      </Button>
                    </div>
                  ))}
                </div>
              </Panel>
            )}

            {owner && (
              <details className="hc-team-activity">
                <summary>Membership activity</summary>{' '}
                <Panel
                  title="Membership activity"
                  subtitle="Latest 50 changes in this workspace."
                >
                  <div className="hc-tablewrap">
                    <table aria-label="Membership activity">
                      <thead>
                        <tr>
                          <th>Action</th>
                          <th>Account</th>
                          <th>Role</th>
                          <th>Actor</th>
                          <th>When</th>
                        </tr>
                      </thead>
                      <tbody>
                        {team.data?.events.map(e => (
                          <tr key={e.id}>
                            <td>
                              {e.action
                                .replace('Workspace', '')
                                .replace(/([a-z])([A-Z])/g, '$1 $2')}
                            </td>
                            <td className="hc-wrap">{e.details.userRef}</td>
                            <td>
                              {e.details.previousRole
                                ? `${e.details.previousRole} → `
                                : ''}
                              {e.details.role ?? 'Removed'}
                            </td>
                            <td className="hc-wrap">{e.actor_ref}</td>
                            <td>{date(e.created_at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Panel>
              </details>
            )}
          </>
        )}
      </div>
    </div>
  );
}
