import React, { useState } from 'react';
import type { AppConfig, ConfigField, KubeContext, KubeContextSettings, NotificationCategory, NotificationPreferences, Workspace } from '../../core/types.js';
import { CONFIG_LABELS } from '../../core/types.js';

interface ConfigDialogProps {
  config: AppConfig;
  onSave: (cfg: AppConfig) => Promise<void>;
  onClose: () => void;
  onBrowseWorkspace?: () => Promise<string | null>;
  fullPage?: boolean;
  onCreateWorkspace?: () => void;
  onDuplicateWorkspace?: (workspace: Workspace) => void;
  workspaces?: Workspace[];
  activeWorkspaceId?: string | null;
  onEditWorkspace?: (workspace: Workspace) => void;
  onDeleteWorkspace?: (workspace: Workspace) => Promise<void>;
  notificationPreferences: NotificationPreferences;
  onNotificationPreferencesChange: (preferences: NotificationPreferences) => Promise<void> | void;
}

type ConfigTab = 'workspace' | 'git' | 'jira' | 'ai' | 'appearance' | 'navigation' | 'notifications' | 'shortcuts' | 'advanced';

const SENSITIVE_FIELDS: ConfigField[] = ['token', 'jiraApiToken', 'aiApiKey'];

const TABS: { id: ConfigTab; label: string }[] = [
  { id: 'workspace', label: 'Workspace' },
  { id: 'git', label: 'Git Provider' },
  { id: 'jira', label: 'Task / Jira' },
  { id: 'ai', label: 'AI Review' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'navigation', label: 'Navigation' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'shortcuts', label: 'Shortcuts' },
  { id: 'advanced', label: 'Advanced' },
];

const TAB_FIELDS: Record<ConfigTab, ConfigField[]> = {
  workspace: [],
  git: ['provider', 'token'],
  jira: ['taskProvider', 'jiraUrl', 'jiraEmail', 'jiraApiToken'],
  ai: ['aiProvider', 'aiApiKey', 'aiApiUrl', 'aiModel', 'aiSystemPrompt'],
  appearance: ['theme'],
  navigation: [],
  notifications: [],
  shortcuts: [],
  advanced: [],
};

const TAB_ICONS: Record<ConfigTab, string> = {
  workspace: '',
  git: '',
  jira: '',
  ai: '',
  appearance: '',
  navigation: '',
  notifications: '',
  shortcuts: '',
  advanced: '',
};

const DROPDOWN_OPTIONS: Partial<Record<ConfigField, { value: string; label: string }[]>> = {
  provider: [
    { value: 'github', label: 'GitHub' },
    { value: 'gitlab', label: 'GitLab' },
    { value: 'bitbucket', label: 'Bitbucket' },
  ],
  taskProvider: [
    { value: 'none', label: 'None' },
    { value: 'jira', label: 'Jira' },
    { value: 'clickup', label: 'ClickUp' },
    { value: 'github', label: 'GitHub Issues' },
  ],
  aiProvider: [
    { value: 'none', label: 'None (disabled)' },
    { value: 'openai', label: 'OpenAI' },
    { value: 'anthropic', label: 'Anthropic' },
    { value: 'gemini', label: 'Gemini' },
    { value: 'ollama', label: 'Ollama (local)' },
    { value: 'openrouter', label: 'OpenRouter' },
    { value: 'deepseek', label: 'DeepSeek' },
  ],
  theme: [
    { value: 'dark', label: 'Dark' },
    { value: 'light', label: 'Light' },
    { value: 'system', label: 'System' },
  ],
};

export function ConfigDialog({ config, onSave, onClose, onBrowseWorkspace, onCreateWorkspace, onDuplicateWorkspace, workspaces = [], activeWorkspaceId, onEditWorkspace, onDeleteWorkspace, notificationPreferences, onNotificationPreferencesChange, fullPage = false }: ConfigDialogProps) {
  const defaultHiddenNavItems: NonNullable<AppConfig['hiddenNavItems']> = ['config', 'prs', 'review', 'mapping', 'infrastructure'];
  const [form, setForm] = useState<AppConfig>({ ...config, hiddenNavItems: config.hiddenNavItems ?? defaultHiddenNavItems });
  const [activeTab, setActiveTab] = useState<ConfigTab>('workspace');
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [visibleFields, setVisibleFields] = useState<Set<ConfigField>>(new Set());
  const [notificationContexts, setNotificationContexts] = useState<KubeContext[]>([]);
  const [kubeContextSettings, setKubeContextSettings] = useState<KubeContextSettings>({});
  const [notificationError, setNotificationError] = useState('');
  const [databasePath, setDatabasePath] = useState('');
  const [databasePathError, setDatabasePathError] = useState('');
  const [databasePathCopied, setDatabasePathCopied] = useState(false);

  React.useEffect(() => {
    if (activeTab !== 'advanced') return;
    let live = true;
    void window.api.getAppInfo().then((info) => {
      if (!live) return;
      if (info.databasePath) setDatabasePath(info.databasePath);
      else setDatabasePathError('Restart DeltaDot to load the database location.');
    }).catch(() => { if (live) setDatabasePathError('Could not load the database location.'); });
    return () => { live = false; };
  }, [activeTab]);

  React.useEffect(() => {
    if (activeTab !== 'notifications') return;
    let live = true;
    void Promise.all([window.api.k8sContexts(), window.api.loadKubeContextSettings()]).then(([contexts, settings]) => {
      if (!live) return;
      setNotificationContexts(contexts);
      setKubeContextSettings(settings);
    }).catch((error) => { if (live) setNotificationError(error instanceof Error ? error.message : String(error)); });
    return () => { live = false; };
  }, [activeTab]);

  const updateNotificationPreferences = async (next: NotificationPreferences) => {
    setNotificationError('');
    try { await onNotificationPreferencesChange(next); }
    catch (error) { setNotificationError(error instanceof Error ? error.message : String(error)); }
  };

  const toggleVisible = (field: ConfigField) => {
    setVisibleFields((prev) => {
      const next = new Set(prev);
      if (next.has(field)) next.delete(field);
      else next.add(field);
      return next;
    });
  };

  // Auto-populate API URL and model when provider changes
  React.useEffect(() => {
    const provider = form.aiProvider;
    if (!provider || provider === 'none') return;

    const defaults: Record<string, { url?: string; model?: string }> = {
      openai:    { url: 'https://api.openai.com/v1', model: 'gpt-4o' },
      anthropic: { url: 'https://api.anthropic.com', model: 'claude-sonnet-4-20250514' },
      gemini:    { url: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.0-flash' },
      ollama:    { url: 'http://localhost:11434', model: 'llama3' },
      openrouter:{ url: 'https://openrouter.ai', model: 'anthropic/claude-sonnet-4' },
      deepseek:  { url: 'https://api.deepseek.com', model: 'deepseek-chat' },
    };

    const d = defaults[provider];
    if (!d) return;

    setForm((prev) => ({
      ...prev,
      aiApiUrl: prev.aiApiUrl || d.url || '',
      aiModel:  prev.aiModel  || d.model || '',
    }));
  }, [form.aiProvider]);

  const handleChange = (field: ConfigField, value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave(form);
    } finally {
      setSaving(false);
    }
  };

  // ── Dynamic field visibility based on dropdown selections ──────────────

  const isFieldVisible = (field: ConfigField): boolean => {
    const provider = form.provider;
    const taskProvider = form.taskProvider;
    const aiProvider = form.aiProvider;

    switch (field) {
      // Git tab
      case 'token':
        return true; // always visible with dynamic placeholder

      // Jira tab
      case 'jiraUrl':
      case 'jiraEmail':
      case 'jiraApiToken':
        return taskProvider === 'jira';
      case 'taskProvider':
        return true;

      // AI tab
      case 'aiApiKey':
        return aiProvider !== 'none' && aiProvider !== 'ollama';
      case 'aiApiUrl':
      case 'aiModel':
      case 'aiSystemPrompt':
        return aiProvider !== 'none';
      case 'aiProvider':
        return true;

      default:
        return true;
    }
  };

  // ── Dynamic placeholder and default hints based on selections ──────────

  const getFieldHint = (field: ConfigField): { placeholder: string; hint?: string } => {
    const provider = form.provider;
    const aiProvider = form.aiProvider;

    switch (field) {
      case 'token':
        switch (provider) {
          case 'gitlab': return { placeholder: 'glpat-...', hint: 'GitLab personal access token with api scope' };
          case 'bitbucket': return { placeholder: 'Bitbucket app password', hint: 'Bitbucket app password with pull requests:read permission' };
          case 'github':
          default: return { placeholder: 'ghp_... or github_pat_...', hint: 'GitHub personal access token with repo scope' };
        }
      case 'aiApiKey':
        switch (aiProvider) {
          case 'openai': return { placeholder: 'sk-...', hint: 'OpenAI API key' };
          case 'anthropic': return { placeholder: 'sk-ant-...', hint: 'Anthropic API key' };
          case 'gemini': return { placeholder: 'AIza...', hint: 'Gemini API key' };
          case 'openrouter': return { placeholder: 'sk-or-...', hint: 'OpenRouter API key' };
          case 'deepseek': return { placeholder: 'sk-...', hint: 'DeepSeek API key' };
          default: return { placeholder: 'API key', hint: '' };
        }
      case 'aiApiUrl':
        switch (aiProvider) {
          case 'openai': return { placeholder: 'https://api.openai.com/v1', hint: '' };
          case 'anthropic': return { placeholder: 'https://api.anthropic.com', hint: '' };
          case 'gemini': return { placeholder: 'https://generativelanguage.googleapis.com/v1beta', hint: '' };
          case 'ollama': return { placeholder: 'http://localhost:11434', hint: 'Local Ollama instance URL' };
          case 'openrouter': return { placeholder: 'https://openrouter.ai', hint: '' };
          case 'deepseek': return { placeholder: 'https://api.deepseek.com', hint: '' };
          default: return { placeholder: 'API URL', hint: '' };
        }
      case 'aiModel':
        switch (aiProvider) {
          case 'openai': return { placeholder: 'gpt-4o', hint: 'e.g. gpt-4o, gpt-4o-mini, o3-mini' };
          case 'anthropic': return { placeholder: 'claude-sonnet-4-20250514', hint: 'e.g. claude-sonnet-4-20250514, claude-haiku-3-5-sonnet' };
          case 'gemini': return { placeholder: 'gemini-2.0-flash', hint: 'e.g. gemini-2.0-flash, gemini-2.5-pro' };
          case 'ollama': return { placeholder: 'llama3', hint: 'e.g. llama3, mistral, codellama' };
          case 'openrouter': return { placeholder: 'anthropic/claude-sonnet-4', hint: 'e.g. anthropic/claude-sonnet-4, openai/gpt-4o' };
          case 'deepseek': return { placeholder: 'deepseek-chat', hint: 'e.g. deepseek-chat, deepseek-reasoner' };
          default: return { placeholder: 'Model name', hint: '' };
        }
      default:
        return { placeholder: CONFIG_LABELS[field], hint: '' };
    }
  };

  // ── Filtered fields for current tab ───────────────────────────────────

  const currentFields = TAB_FIELDS[activeTab].filter(isFieldVisible);

  // ── Info messages when a section is inactive ──────────────────────────

  const renderInactiveInfo = () => {
    const taskProvider = form.taskProvider;
    const aiProvider = form.aiProvider;

    if (activeTab === 'jira' && taskProvider !== 'jira') {
      const msgs: Record<string, string> = {
        none: 'Task provider is set to None. Select Jira above to configure Jira integration.',
        clickup: 'ClickUp integration is not yet implemented. Select Jira to use the task review feature.',
        github: 'GitHub Issues integration is not yet implemented. Select Jira to use the task review feature.',
      };
      return (
        <div className={fullPage ? 'settings-info-card' : undefined} style={{
          padding: '12px 16px',
          borderRadius: 6,
          background: 'var(--tint-yellow)',
          border: '1px solid var(--border-yellow)',
          color: 'var(--accent-yellow)',
          fontSize: 12,
          lineHeight: 1.5,
          marginTop: 8,
        }}>
          {msgs[taskProvider] ?? 'Select a provider above to see configuration options.'}
        </div>
      );
    }
    if (activeTab === 'ai' && aiProvider === 'none') {
      return (
        <div className={fullPage ? 'settings-info-card' : undefined} style={{
          padding: '12px 16px',
          borderRadius: 6,
          background: 'var(--bg-tertiary)',
          border: '1px solid var(--border)',
          color: 'var(--text-secondary)',
          fontSize: 12,
          lineHeight: 1.5,
          marginTop: 8,
        }}>
          AI review is disabled. Select an AI provider above to configure API keys and model preferences.
        </div>
      );
    }
    if (activeTab === 'appearance') {
      return <div className="settings-info-card">Choose the global appearance for DeltaDot. This preference applies across all workspaces.</div>;
    }
    if (activeTab === 'shortcuts') {
      const shortcuts = [
        ['j / k', 'Navigate lists'], ['Enter', 'Open selected item'], ['r / R', 'Refresh / review'],
        ['s / S', 'Sync repo / all'], ['p / P', 'Open PRs'], ['K', 'Kubernetes'],
        ['w / W', 'Workspace menu'], ['x', 'Next branch pair (repository views)'], ['f / /', 'Filter / search'], [':', 'Command palette'],
        ['Esc / b', 'Back or close'], ['q', 'Quit'],
      ];
      return <div className="settings-info-card"><div>Shortcuts are global and remain active even when their hints are hidden from the footer.</div><div className="settings-shortcut-grid">{shortcuts.map(([key, label]) => <div className="settings-shortcut" key={key}><kbd>{key}</kbd><span>{label}</span></div>)}</div></div>;
    }
    if (activeTab === 'notifications') {
      const notificationsAvailable = typeof window.api.saveNotificationPreferences === 'function';
      const categories: Array<{ id: NotificationCategory; label: string; description: string }> = [
        { id: 'repositories', label: 'Repositories', description: 'Sync completion and failures.' },
        { id: 'prs', label: 'Pull requests', description: 'PR refresh failures.' },
        { id: 'kubernetes', label: 'Kubernetes', description: 'Kubernetes action results for selected contexts.' },
        { id: 'mapping', label: 'Mapping', description: 'Mapping report results and detected sync changes.' },
      ];
      const availableContexts = notificationContexts.filter((context) => kubeContextSettings[context.name]?.enabled !== false);
      return <section className="settings-notifications" aria-label="Notification preferences">
        <div className="settings-info-card">Choose which in-app notifications DeltaDot stores and shows in the header.</div>
        {!notificationsAvailable && <p className="settings-workspace-error" role="alert">Restart DeltaDot to enable notification settings.</p>}
        {categories.map((category) => <label className="settings-notification-row" key={category.id}>
          <span><strong>{category.label}</strong><small>{category.description}</small></span>
          <input type="checkbox" disabled={!notificationsAvailable} checked={notificationPreferences.categories[category.id]} onChange={(event) => void updateNotificationPreferences({ ...notificationPreferences, categories: { ...notificationPreferences.categories, [category.id]: event.target.checked } })} aria-label={`Enable ${category.label} notifications`} />
        </label>)}
        <div className="settings-notification-contexts">
          <div><strong>Kubernetes contexts</strong><small>Only selected, enabled contexts are checked for action completion.</small></div>
          {notificationContexts.length === 0 ? <p>No Kubernetes contexts found.</p> : notificationContexts.map((context) => {
            const enabled = kubeContextSettings[context.name]?.enabled !== false;
            const checked = notificationPreferences.kubeContexts.includes(context.name);
            return <label className={`settings-notification-context${enabled ? '' : ' is-disabled'}`} key={context.name}>
              <span><strong>{kubeContextSettings[context.name]?.displayName || context.name}</strong><small>{enabled ? context.cluster : 'Enable this context in Kubernetes settings first.'}</small></span>
              <input type="checkbox" checked={checked && enabled} disabled={!notificationsAvailable || !enabled || !notificationPreferences.categories.kubernetes} onChange={(event) => {
                const kubeContexts = event.target.checked
                  ? [...new Set([...notificationPreferences.kubeContexts, context.name])]
                  : notificationPreferences.kubeContexts.filter((name) => name !== context.name);
                void updateNotificationPreferences({ ...notificationPreferences, kubeContexts });
              }} aria-label={`Enable notifications for ${context.name}`} />
            </label>;
          })}
          {availableContexts.length === 0 && notificationContexts.length > 0 && <p>Enable a Kubernetes context in the Kubernetes context menu to select it here.</p>}
        </div>
        {notificationError && <p className="settings-workspace-error" role="alert">{notificationError}</p>}
      </section>;
    }
    if (activeTab === 'advanced') {
      return <section className="settings-database" aria-label="Database location">
        <h3>Database location</h3>
        <p>DeltaDot stores its data in this local SQLite database.</p>
        {databasePath ? <div className="settings-database-card"><div className="settings-database-details"><span>SQLite database</span><code>{databasePath}</code></div><button type="button" className="btn btn-outline btn-sm settings-database-copy" onClick={() => {
          void navigator.clipboard.writeText(databasePath).then(() => { setDatabasePathCopied(true); setDatabasePathError(''); }).catch(() => setDatabasePathError('Could not copy the database path.'));
        }}>{databasePathCopied ? 'Copied' : 'Copy path'}</button></div> : !databasePathError && <p>Loading database location…</p>}
        {databasePathError && <p className="settings-workspace-error" role="alert">{databasePathError}</p>}
      </section>;
    }
    return null;
  };

  return (
    <div className={fullPage ? 'settings-page-shell' : 'command-overlay'} onClick={fullPage ? undefined : onClose}>
      <div
        className={fullPage ? 'settings-page-card' : undefined}
        style={fullPage ? undefined : {
          width: 560,
          maxWidth: '90vw',
          maxHeight: '85vh',
          background: 'var(--bg-secondary)',
          border: '1px solid var(--border)',
          borderRadius: 10,
          boxShadow: 'var(--shadow-pop)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div style={{
          padding: '16px 20px 0 20px',
          borderBottom: '1px solid var(--border)',
        }}>
          <h2 style={{
            fontSize: 18,
            fontWeight: 600,
            color: 'var(--text-primary)',
            marginBottom: 14,
          }}>
            Settings
          </h2>

          {!fullPage && <div style={{ display: 'flex', gap: 0 }}>
            {TABS.map((tab) => (
              <button key={tab.id} onClick={() => setActiveTab(tab.id)} style={{ padding: '8px 18px', fontSize: 13, fontWeight: activeTab === tab.id ? 600 : 400, color: activeTab === tab.id ? 'var(--accent-blue)' : 'var(--text-secondary)', background: 'transparent', border: 'none', borderBottom: activeTab === tab.id ? '2px solid var(--accent-blue)' : '2px solid transparent', cursor: 'pointer', fontFamily: 'inherit', transition: 'color 0.15s, border-color 0.15s', marginBottom: -1, outline: 'none' }}>
                {tab.label}
              </button>
            ))}
          </div>}
        </div>

        {fullPage && <aside className="settings-page-nav" aria-label="Settings sections">
          <div className="settings-page-nav-title">Settings</div>
          {TABS.map((tab) => (
            <button key={tab.id} type="button" className={activeTab === tab.id ? 'active' : ''} onClick={() => setActiveTab(tab.id)}>
              {tab.label}
            </button>
          ))}
        </aside>}

        {/* Form body */}
        <div className={fullPage ? 'settings-page-form-body' : undefined} style={{
          flex: 1,
          overflowY: 'auto',
          padding: '20px',
        }}>
          <form id="config-form" onSubmit={handleSubmit}>
            {/* Section description */}
            {activeTab === 'workspace' && onCreateWorkspace && (
              <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
                {onCreateWorkspace && <button type="button" className="btn btn-primary btn-sm settings-workspace-create" onClick={onCreateWorkspace}>Create Workspace</button>}
              </div>
            )}
            {activeTab === 'workspace' && workspaces.length > 0 && (
              <section className="settings-workspaces" aria-label="Saved workspaces">
                <div className="settings-workspaces-heading">Saved workspaces <span>{workspaces.length}</span></div>
                <p className="settings-workspaces-description">Manage your workspaces. Deleting a workspace does not delete its folder or repositories.</p>
                <ul className="settings-workspaces-list">
                  {workspaces.map((workspace) => (
                    <li key={workspace.id} className="settings-workspace-row">
                      <div className="settings-workspace-details">
                        <div className="settings-workspace-name">{workspace.displayName || workspace.name}{workspace.id === activeWorkspaceId && <span className="settings-workspace-active">Active</span>}</div>
                        <div className="settings-workspace-path" title={workspace.path}>{workspace.path}</div>
                        <div className="settings-workspace-pair-count">{workspace.config.branchPairs?.length || 1} {(workspace.config.branchPairs?.length || 1) === 1 ? 'branch pair' : 'branch pairs'}</div>
                        {deletingId === workspace.id && <div className="settings-workspace-confirm" role="status">Remove this workspace from DeltaDot?</div>}
                      </div>
                      <div className="settings-workspace-actions">
                        {deletingId === workspace.id ? <>
                          <button type="button" className="btn btn-outline btn-sm" disabled={deleting} onClick={() => { setDeletingId(null); setDeleteError(''); }}>Cancel</button>
                          <button type="button" className="btn btn-error btn-sm" disabled={deleting} onClick={async () => {
                            if (!onDeleteWorkspace) return;
                            setDeleting(true);
                            setDeleteError('');
                            try { await onDeleteWorkspace(workspace); setDeletingId(null); }
                            catch (error) { setDeleteError(error instanceof Error ? error.message : String(error)); }
                            finally { setDeleting(false); }
                          }}>{deleting ? 'Deleting…' : 'Confirm delete'}</button>
                        </> : <>
                          <button type="button" className="btn btn-outline btn-sm" disabled={deleting} aria-label={`Edit ${workspace.displayName || workspace.name}`} onClick={() => onEditWorkspace?.(workspace)}>Edit</button>
                          {onDuplicateWorkspace && <button type="button" className="btn btn-outline btn-sm" disabled={deleting} aria-label={`Duplicate ${workspace.displayName || workspace.name}`} onClick={() => onDuplicateWorkspace(workspace)}>Duplicate</button>}
                          <button type="button" className="btn btn-outline btn-error btn-sm" disabled={deleting} aria-label={`Delete ${workspace.displayName || workspace.name}`} onClick={() => { setDeleteError(''); setDeletingId(workspace.id); }}>Delete</button>
                        </>}
                      </div>
                    </li>
                  ))}
                </ul>
                {deleteError && <p role="alert" className="settings-workspace-error">{deleteError}</p>}
              </section>
            )}
            {activeTab === 'git' && (
              <div style={{
                fontSize: 12,
                color: 'var(--text-dim)',
                marginBottom: 16,
                lineHeight: 1.5,
                padding: '8px 12px',
                background: 'var(--bg-tertiary)',
                borderRadius: 6,
              }}>
                Set up the Git provider and authentication token for fetching pull requests. Supported providers: GitHub, GitLab, Bitbucket.
              </div>
            )}
            {activeTab === 'jira' && (
              <div style={{
                fontSize: 12,
                color: 'var(--text-dim)',
                marginBottom: 16,
                lineHeight: 1.5,
                padding: '8px 12px',
                background: 'var(--bg-tertiary)',
                borderRadius: 6,
              }}>
                Connect a task provider for the review view. When reviewing a PR, DeltaDot extracts the issue key from the branch or title and fetches its description.
              </div>
            )}
            {activeTab === 'ai' && (
              <div style={{
                fontSize: 12,
                color: 'var(--text-dim)',
                marginBottom: 16,
                lineHeight: 1.5,
                padding: '8px 12px',
                background: 'var(--bg-tertiary)',
                borderRadius: 6,
              }}>
                Configure AI-powered code review. The PR diff combined with the Jira ticket description is sent to the AI provider for analysis. Supports OpenAI, Anthropic, Gemini, Ollama (local), and OpenRouter.
              </div>
            )}

            {activeTab === 'navigation' && <section className="settings-navigation" aria-label="Sidebar navigation settings">
              <div className="settings-navigation-header">
                <div><strong>Sidebar navigation</strong><span>Choose which sections appear in the main menu. Hidden sections remain available through shortcuts and other entry points.</span></div>
                <button type="button" className="settings-navigation-reset" onClick={() => setForm((previous) => ({ ...previous, hiddenNavItems: [...defaultHiddenNavItems] }))}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 2.6-6.4L3 8"/><path d="M3 3v5h5"/></svg>
                  <span>Reset to defaults</span>
                </button>
              </div>
              <div className="settings-navigation-list">
              {([
                ['dashboard', 'Dashboard'],
                ['list', 'Repositories'],
                ['prs', 'Pull requests'],
                ['review', 'AI review'],
                ['k8s', 'Kubernetes'],
                ['mapping', 'Deployment Mapping'],
                ['infrastructure', 'Infrastructure Simulator'],
                ['config', 'Settings'],
              ] as const).map(([id, label]) => {
                const hidden = (form.hiddenNavItems ?? defaultHiddenNavItems).includes(id);
                return <label className="settings-notification-row settings-navigation-row" key={id}>
                  <span><strong>{label}</strong><small>{hidden ? 'Hidden from the sidebar' : 'Shown in the sidebar'}</small></span>
                  <input type="checkbox" checked={!hidden} aria-label={`Show ${label} in sidebar`} onChange={(event) => {
                    const current = form.hiddenNavItems ?? defaultHiddenNavItems;
                    const hiddenNavItems = event.target.checked ? current.filter((item) => item !== id) : [...current, id];
                    setForm((previous) => ({ ...previous, hiddenNavItems }));
                  }} />
                </label>;
              })}
              </div>
            </section>}

            {renderInactiveInfo()}

            {currentFields.map((field) => {
              const isSensitive = SENSITIVE_FIELDS.includes(field);
              const value = String(form[field] ?? '');
              const dropdownOpts = DROPDOWN_OPTIONS[field];
              const { placeholder, hint } = getFieldHint(field);

              return (
                <div className="config-field" key={field}>
                  <label>{CONFIG_LABELS[field]}</label>
                  {dropdownOpts ? (
                    <select
                      value={value}
                      onChange={(e) => handleChange(field, e.target.value)}
                      style={{
                        width: '100%',
                        padding: '8px 12px',
                        background: 'var(--bg-secondary)',
                        border: '1px solid var(--border)',
                        borderRadius: 6,
                        color: 'var(--text-primary)',
                        fontSize: 14,
                        fontFamily: 'inherit',
                        outline: 'none',
                        cursor: 'pointer',
                        transition: 'border-color 0.2s',
                        appearance: 'auto',
                      }}
                      onFocus={(e) => { e.currentTarget.style.borderColor = 'var(--accent-blue)'; }}
                      onBlur={(e) => { e.currentTarget.style.borderColor = 'var(--border)'; }}
                    >
                      {dropdownOpts.map((opt) => (
                        <option
                          key={opt.value}
                          value={opt.value}
                          style={{ background: 'var(--bg-primary)', color: 'var(--text-primary)' }}
                        >
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  ) : field === 'workspace' && onBrowseWorkspace ? (
                    <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                      <input
                        type="text"
                        value={value}
                        onChange={(e) => handleChange(field, e.target.value)}
                        placeholder={placeholder}
                        style={{
                          flex: 1,
                          padding: '8px 12px',
                          background: 'var(--bg-secondary)',
                          border: '1px solid var(--border)',
                          borderRadius: 6,
                          color: 'var(--text-primary)',
                          fontSize: 14,
                          fontFamily: 'var(--font-mono)',
                          outline: 'none',
                          transition: 'border-color 0.2s',
                        }}
                        onFocus={(e) => { e.currentTarget.style.borderColor = 'var(--accent-blue)'; }}
                        onBlur={(e) => { e.currentTarget.style.borderColor = 'var(--border)'; }}
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          const folder = await onBrowseWorkspace();
                          if (folder) handleChange('workspace', folder);
                        }}
                        style={{
                          padding: '8px 16px',
                          borderRadius: 6,
                          background: 'var(--bg-tertiary)',
                          border: '1px solid var(--border)',
                          color: 'var(--text-primary)',
                          fontSize: 13,
                          fontWeight: 500,
                          cursor: 'pointer',
                          fontFamily: 'inherit',
                          whiteSpace: 'nowrap',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                        }}
                        onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--border)'; }}
                        onMouseLeave={(e) => { e.currentTarget.style.background = 'var(--bg-tertiary)'; }}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
                        </svg>
                        Browse
                      </button>
                    </div>
                  ) : field === 'aiSystemPrompt' ? (
                    <textarea
                      value={value}
                      onChange={(e) => handleChange(field, e.target.value)}
                      placeholder={CONFIG_LABELS[field]}
                      style={{
                        width: '100%',
                        padding: '8px 12px',
                        background: 'var(--bg-secondary)',
                        border: '1px solid var(--border)',
                        borderRadius: 6,
                        color: 'var(--text-primary)',
                        fontSize: 13,
                        fontFamily: 'var(--font-mono)',
                        outline: 'none',
                        resize: 'vertical',
                        minHeight: 80,
                        lineHeight: 1.5,
                      }}
                      rows={3}
                    />
                  ) : (
                    <div style={{ position: 'relative' }}>
                      <input
                        type={field === 'releaseStartDate' ? 'date' : isSensitive && !visibleFields.has(field) ? 'password' : 'text'}
                        value={value}
                        onChange={(e) => handleChange(field, e.target.value)}
                        placeholder={placeholder}
                        style={{
                          width: '100%',
                          padding: '8px 12px',
                          paddingRight: isSensitive ? 40 : 12,
                          background: 'var(--bg-secondary)',
                          border: '1px solid var(--border)',
                          borderRadius: 6,
                          color: 'var(--text-primary)',
                          fontSize: 14,
                          fontFamily: isSensitive ? 'inherit' : 'var(--font-mono)',
                          outline: 'none',
                          transition: 'border-color 0.2s',
                        }}
                        onFocus={(e) => { e.currentTarget.style.borderColor = 'var(--accent-blue)'; }}
                        onBlur={(e) => { e.currentTarget.style.borderColor = 'var(--border)'; }}
                      />
                      {isSensitive && value && (
                        <button
                          type="button"
                          onClick={() => toggleVisible(field)}
                          tabIndex={-1}
                          style={{
                            position: 'absolute',
                            right: 8,
                            top: '50%',
                            transform: 'translateY(-50%)',
                            background: 'none',
                            border: 'none',
                            cursor: 'pointer',
                            padding: 4,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: visibleFields.has(field) ? 'var(--accent-blue)' : 'var(--text-dim)',
                            opacity: 0.7,
                            transition: 'opacity 0.15s, color 0.15s',
                          }}
                          onMouseEnter={(e) => { e.currentTarget.style.opacity = '1'; }}
                          onMouseLeave={(e) => { e.currentTarget.style.opacity = '0.7'; }}
                        >
                          {visibleFields.has(field) ? (
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/>
                              <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/>
                              <line x1="1" y1="1" x2="23" y2="23"/>
                              <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/>
                            </svg>
                          ) : (
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                              <circle cx="12" cy="12" r="3"/>
                            </svg>
                          )}
                        </button>
                      )}
                    </div>
                  )}
                  {isSensitive && value && (
                    <div style={{
                      fontSize: 11,
                      color: 'var(--text-dim)',
                      marginTop: 4,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                    }}>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
                        <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
                      </svg>
                      Stored securely in local config
                    </div>
                  )}
                  {hint && (
                    <div style={{
                      fontSize: 11,
                      color: 'var(--text-dim)',
                      marginTop: 4,
                      lineHeight: 1.4,
                    }}>
                      {hint}
                    </div>
                  )}
                </div>
              );
            })}
          </form>
        </div>

        {/* Footer */}
        <div style={{
          padding: '12px 20px',
          borderTop: '1px solid var(--border)',
          display: 'flex',
          justifyContent: 'flex-end',
          gap: 8,
          background: 'var(--bg-tertiary)',
        }}>
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: '8px 20px',
              borderRadius: 6,
              background: 'transparent',
              border: '1px solid var(--border)',
              color: 'var(--text-secondary)',
              fontSize: 13,
              fontWeight: 500,
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
            onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg-tertiary)'; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
          >
            {activeTab === 'workspace' ? 'Close' : 'Cancel'}
          </button>
          {activeTab !== 'workspace' && <button
            type="submit"
            form="config-form"
            disabled={saving}
            style={{
              padding: '8px 24px',
              borderRadius: 6,
              background: saving ? 'var(--btn-blue-dark)' : 'linear-gradient(135deg, var(--btn-blue), var(--btn-blue-dark))',
              border: 'none',
              color: '#fff',
              fontSize: 13,
              fontWeight: 600,
              cursor: saving ? 'wait' : 'pointer',
              fontFamily: 'inherit',
              opacity: saving ? 0.7 : 1,
              transition: 'background 0.15s',
            }}
            onMouseEnter={(e) => {
              if (!saving) e.currentTarget.style.background = 'color-mix(in srgb, var(--btn-blue) 88%, #fff)';
            }}
            onMouseLeave={(e) => {
              if (!saving) e.currentTarget.style.background = 'linear-gradient(135deg, var(--btn-blue), var(--btn-blue-dark))';
            }}
          >
            {saving ? 'Saving...' : 'Save & Apply'}
          </button>}
        </div>
      </div>
    </div>
  );
}
