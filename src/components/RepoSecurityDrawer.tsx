import React, { useEffect, useMemo, useState } from 'react';
import type { Provider, RepoState } from '../../core/types.js';
import type { GitHubSecurityAlert } from '../../core/services/github-security.js';

type SeverityFilter = 'All' | 'Critical' | 'High' | 'Medium' | 'Low';

export function RepoSecurityDrawer({ repo, token, provider, onClose }: { repo: RepoState; token: string; provider: Provider; onClose: () => void }) {
  const [alerts, setAlerts] = useState<GitHubSecurityAlert[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<SeverityFilter>('All');
  const [width, setWidth] = useState(() => Math.max(420, window.innerWidth * 0.5));

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true); setError('');
      try {
        if (provider !== 'github') throw new Error('Security and Quality alerts are available for GitHub repositories.');
        if (!token.trim()) throw new Error('Add a GitHub API token in Settings to load repository security alerts.');
        const remote = await window.api.getRemoteOwnerRepo(repo.path);
        if (!remote) throw new Error('Could not determine the GitHub owner and repository from this remote.');
        const result = await window.api.fetchGitHubSecurityAlerts(remote.owner, remote.repo, token);
        if (!cancelled) setAlerts(result);
      } catch (cause) { if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause)); }
      finally { if (!cancelled) setLoading(false); }
    };
    void load();
    return () => { cancelled = true; };
  }, [repo.path, token, provider]);

  const openGitHubSection = async () => {
    const remote = await window.api.getRemoteOwnerRepo(repo.path);
    if (!remote) { setError('Could not determine the GitHub repository URL.'); return; }
    await window.api.openUrl(`https://github.com/${encodeURIComponent(remote.owner)}/${encodeURIComponent(remote.repo)}/security/overview`);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { onClose(); return; }
      if (event.key.toLowerCase() !== 'o' || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      event.preventDefault(); void openGitHubSection();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, repo.path]);

  const filteredAlerts = useMemo(() => filter === 'All' ? alerts : alerts.filter((alert) => alert.severity === filter.toLowerCase()), [alerts, filter]);
  const counts = useMemo(() => ({
    All: alerts.length,
    Critical: alerts.filter((alert) => alert.severity === 'critical').length,
    High: alerts.filter((alert) => alert.severity === 'high').length,
    Medium: alerts.filter((alert) => alert.severity === 'medium').length,
    Low: alerts.filter((alert) => alert.severity === 'low').length,
  }), [alerts]);
  const resizeStart = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const move = (moveEvent: PointerEvent) => setWidth(Math.max(360, Math.min(window.innerWidth * 0.94, window.innerWidth - moveEvent.clientX)));
    const stop = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop, { once: true });
  };

  return <>
    <button type="button" className="repo-changes-backdrop" onClick={onClose} aria-label="Close Security and Quality drawer" />
    <aside className="repo-changes-drawer repo-security-drawer" style={{ width }} role="dialog" aria-modal="true" aria-labelledby="repo-security-title">
      <button type="button" className="repo-changes-resize" onPointerDown={resizeStart} aria-label="Resize drawer" title="Drag to resize" />
      <header className="repo-changes-header"><div><span className="dashboard-section-kicker">Security and Quality</span><h2 id="repo-security-title">{repo.name}</h2><code>{repo.path}</code></div><button type="button" className="dashboard-drawer-close" onClick={onClose} aria-label="Close drawer">×</button></header>
      <nav className="repo-security-tabs tabs tabs-border" role="tablist" aria-label="Filter security alerts">{(['All', 'Critical', 'High', 'Medium', 'Low'] as SeverityFilter[]).map((tab) => <button type="button" role="tab" key={tab} className={`tab ${filter === tab ? 'tab-active is-active' : ''}`} onClick={() => setFilter(tab)} aria-selected={filter === tab}>{tab}<span className="badge badge-ghost badge-xs">{counts[tab]}</span></button>)}</nav>
      <div className="repo-changes-body repo-security-body">
        {error && <div className="repo-changes-error" role="alert">{error}</div>}
        {loading ? <div className="repo-changes-empty">Loading GitHub security alerts…</div> : !error && filteredAlerts.length === 0 ? <div className="repo-changes-empty">No {filter === 'All' ? 'open' : filter.toLowerCase()} security alerts.</div> : <div className="repo-security-list">{filteredAlerts.map((alert) => <article className="repo-security-alert" key={alert.id}>
          <div className="repo-security-alert-top"><span className={`repo-security-severity is-${alert.severity}`}>{alert.severity === 'unknown' ? 'Unrated' : alert.severity}</span><span className="repo-security-kind">{alert.kind}</span><span className="repo-security-state">{alert.state}</span></div>
          <h3>{alert.title}</h3>{alert.description && <p>{alert.description}</p>}
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => window.api.openUrl(alert.url)}>Open alert <span aria-hidden="true">↗</span></button>
        </article>)}</div>}
      </div>
      <footer className="repo-security-footer"><span><kbd className="kbd kbd-xs">o</kbd> Open Security and Quality in GitHub</span><button type="button" className="btn btn-primary btn-sm" onClick={() => void openGitHubSection()}>Open in GitHub</button></footer>
    </aside>
  </>;
}
