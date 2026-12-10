import React, { useState, useEffect, useCallback, useRef } from 'react';
import type { AppConfig, AppNotification, NotificationCategory, NotificationPreferences, NotificationDestination, RepoState, View, CommitDetail, CacheFile, PR, PRDetail, JiraIssue, JiraPRSearch, ConfigField, ThemeMode, Workspace, Provider, KubeContext, KubeContextSettings, KubeDeploymentSummary, KubeDeploymentDetail, KubeContextTab, KubeWorkloadTab, KubeCompareTab, KubeResourceKind, DeploymentMappingTab, BranchPair } from '../core/types.js';
import type { KubeActivityEntry } from './components/dashboard/types.js';
import { summarizeKubePods } from '../core/k8s-compare.js';
import { nextBranchPair, workspaceNeedsInitialSync } from '../core/workspace-cache.js';
import { getVisibleConfigFields, KUBE_RESOURCE_OPTIONS, WORKSPACE_COLORS } from '../core/types.js';
import { getPRsUrl } from '../core/urls.js';
import { TopBar } from './components/TopBar';
import { BottomBar } from './components/BottomBar';
import { RepoList, type RepoStatusFilter } from './components/RepoList';
import { CommitsView } from './components/CommitsView';
import { DetailView } from './components/DetailView';
import { ConfigDialog } from './components/ConfigDialog';
import { PRsView } from './components/PRsView';
import type { PRSearchResult, PRSearchViewState } from './components/PRsView';
import { PRDetailView } from './components/PRDetailView';
import { ReviewView } from './components/ReviewView';
import { K8sView, KubeConfirmDialog, KubeProdConfirmDrawer, KubeDescribeDialog, KubeBulkConfirmDialog } from './components/K8sView';
import { CommandBar } from './components/CommandBar';
import { WelcomeScreen } from './components/WelcomeScreen';
import { WorkspacePanel } from './components/WorkspacePanel';
import { AppNav } from './components/AppNav';
import { AddWorkspaceDialog } from './components/AddWorkspaceDialog';
import { CloneDialog } from './components/CloneDialog';
import { Dashboard } from './components/Dashboard';
import { RepoPRInspector, type RepoPRInspectorTab } from './components/RepoPRInspector';
import { CommitFilterControls, RepoCommitInspector, type RepoCommitInspectorTab } from './components/RepoCommitInspector';
import { RepoInspector, type RepoInspectorTab } from './components/RepoInspector';
import { MappingView } from './components/MappingView';
import { NotificationsView } from './components/NotificationsView';
import { InfrastructureSimulator } from './components/InfrastructureSimulator';

const PR_PAGE_SIZE = 10;
type PRPagination = { page: number; hasMore: boolean };

// Jira search can inspect many pages per repository. Keep the fan-out below
// provider burst thresholds instead of starting every repository at once.
const SEARCH_REPO_DELAY_MS: Record<Provider, number> = {
  github: 5000,
  gitlab: 1000,
  bitbucket: 3600,
};
const SEARCH_DETAIL_DELAY_MS: Record<Provider, number> = {
  github: 5000,
  gitlab: 1000,
  bitbucket: 3600,
};

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

const PR_REFRESH_REQUEST_GAP_MS: Record<Provider, number> = { github: 1000, gitlab: 300, bitbucket: 500 };

function createPRRequestPacer() {
  let nextRequestAt = 0;
  return async (provider: Provider) => {
    const waitMs = Math.max(0, nextRequestAt - Date.now());
    if (waitMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
    nextRequestAt = Date.now() + PR_REFRESH_REQUEST_GAP_MS[provider];
  };
}

async function fetchAllOpenPRPages(
  owner: string,
  repo: string,
  provider: Provider,
  token: string,
  repoName: string,
  waitForRequest: (provider: Provider) => Promise<void>,
  shouldContinue: () => boolean,
): Promise<{ prs: PR[]; lastPage: number }> {
  const results: PR[] = [];
  const seenNumbers = new Set<number>();
  let page = 1;
  let hasMore = true;
  while (hasMore) {
    if (!shouldContinue()) throw new Error('Pull request refresh was superseded.');
    await waitForRequest(provider);
    if (!shouldContinue()) throw new Error('Pull request refresh was superseded.');
    const result = await window.api.fetchPRs(owner, repo, provider, token, repoName, 'open', page, PR_PAGE_SIZE);
    if (!shouldContinue()) throw new Error('Pull request refresh was superseded.');
    for (const pr of result.prs) {
      if (seenNumbers.has(pr.number)) continue;
      seenNumbers.add(pr.number);
      results.push(pr);
    }
    page = result.page;
    hasMore = result.hasMore;
    if (hasMore) page += 1;
  }
  results.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  return { prs: results, lastPage: page };
}

function isPRRateLimitError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('429') || /rate limit|secondary rate|abuse detection/i.test(message);
}

function sortPRs(prs: PR[]): PR[] {
  return [...prs].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

const KUBE_LOG_INITIAL_LINES = 500;
const KUBE_LOG_PAGE_LINES = 500;
const KUBE_LOG_MAX_SCREEN_LINES = 5000;

function trimKubeLogTail(logs: string): string {
  const lines = logs.split('\n');
  return lines.length > KUBE_LOG_MAX_SCREEN_LINES
    ? lines.slice(-KUBE_LOG_MAX_SCREEN_LINES).join('\n')
    : logs;
}

function getKubeLogLines(logs: string): string[] {
  return logs.split('\n').filter((line, index, all) => !(index === all.length - 1 && line === ''));
}

function prepareInitialKubeLogWindow(logs: string): { logs: string; hasMore: boolean } {
  const lines = getKubeLogLines(logs);
  return {
    logs: lines.slice(-KUBE_LOG_INITIAL_LINES).join('\n'),
    hasMore: lines.length > KUBE_LOG_INITIAL_LINES,
  };
}

function mergeKubeLogSnapshot(previous: string, next: string): string {
  if (!previous) return next;
  if (!next || next === previous) return previous;
  if (next.startsWith(previous)) return next;
  if (previous.endsWith(next)) return previous;
  // Kubernetes returns a moving tail window. Merge only on complete lines so
  // a matching fragment inside a log message cannot create duplicate output.
  const previousLines = previous.split('\n');
  const nextLines = next.split('\n');
  if (previousLines.at(-1) === '') previousLines.pop();
  if (nextLines.at(-1) === '') nextLines.pop();
  const maxOverlap = Math.min(previousLines.length, nextLines.length);
  for (let length = maxOverlap; length > 0; length -= 1) {
    const previousTail = previousLines.slice(-length);
    const nextHead = nextLines.slice(0, length);
    if (previousTail.every((line, i) => line === nextHead[i])) {
      const appended = nextLines.slice(length).join('\n');
      if (!appended) return previous;
      return `${previous}${previous.endsWith('\n') ? '' : '\n'}${appended}`;
    }
  }
  return `${previous}${previous.endsWith('\n') ? '' : '\n'}${next}`;
}

function getKubeLogDelta(previous: string, next: string): string {
  if (!previous) return next;
  if (!next || next === previous) return '';
  if (next.startsWith(previous)) return next.slice(previous.length).replace(/^\n/, '');
  const previousLines = previous.split('\n');
  const nextLines = next.split('\n');
  if (previousLines.at(-1) === '') previousLines.pop();
  if (nextLines.at(-1) === '') nextLines.pop();
  const maxOverlap = Math.min(previousLines.length, nextLines.length);
  for (let length = maxOverlap; length > 0; length -= 1) {
    if (previousLines.slice(-length).every((line, i) => line === nextLines[i])) {
      return nextLines.slice(length).join('\n');
    }
  }
  // A restarted pod or a rotated log has no common tail. Treat the new
  // snapshot as the beginning of a new stream.
  return next;
}

function containerStatusMap(json: string): Record<string, string> {
  try {
    const pod = JSON.parse(json) as any;
    return Object.fromEntries((pod?.status?.containerStatuses ?? []).map((container: any) => {
      const waiting = container?.state?.waiting;
      const terminated = container?.state?.terminated;
      const status = waiting?.reason
        ?? (terminated ? (terminated.exitCode === 0 ? 'Succeeded' : (terminated.reason || 'Error')) : undefined)
        ?? (container?.state?.running ? (container.ready ? 'Running' : 'Running (not ready)') : 'Unknown');
      return [container.name, status];
    }));
  } catch {
    return {};
  }
}

type KubeConfirmAction = {
  type: 'deployment' | 'all-deployments' | 'delete-resource';
  productionGuard: boolean;
  context: string;
  namespace: string;
  name?: string;
  kind?: string;
  kindLabel?: string;
  tabId: string;
};

type KubeBulkConfirmAction = {
  action: 'delete' | 'restart';
  context: string;
  kind: 'pods' | 'deployments';
  kindLabel: string;
  tabId: string;
  targets: Array<{ key: string; name: string; namespace: string }>;
};

type StatusTone = 'success' | 'error' | 'warning';

export function App() {
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [repos, setRepos] = useState<RepoState[]>([]);
  const [repoPaths, setRepoPaths] = useState<string[]>([]);
  const [view, setView] = useState<View>('list');
  const notificationReturnViewRef = useRef<View>('list');
  const [mappingEditing, setMappingEditing] = useState(false);
  const [selectedRepo, setSelectedRepo] = useState(0);
  const [selectedCommit, setSelectedCommit] = useState(0);
  const [detail, setDetail] = useState<CommitDetail | null>(null);
  const [lastSync, setLastSync] = useState('');
  const [lastPRSync, setLastPRSync] = useState('');
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncProgress, setSyncProgress] = useState({ done: 0, total: 0 });
  const [workspacePath, setWorkspacePath] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [statusTone, setStatusTone] = useState<StatusTone>('success');
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Workspace management
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const workspaceGenerationRef = useRef(0);
  const prRefreshRunRef = useRef(0);
  const cancelPRSearchRef = useRef(false);
  const workspaceReadyRef = useRef(false);
  const syncRunRef = useRef<number | null>(null);
  const [pendingInitialSync, setPendingInitialSync] = useState<number | null>(null);
  // Keep the workspace rail compact by default; users can expand it from the rail control.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(true);

  // Auto-clear status message after 8 seconds
  const showStatus = useCallback((msg: string, isError = false, isWarning = false) => {
    if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    setStatusMessage(msg);
    setStatusTone(isError ? 'error' : isWarning ? 'warning' : 'success');
    if (!isError) {
      statusTimerRef.current = setTimeout(() => setStatusMessage(''), 8000);
    }
  }, []);

  // Config dialog
  const [showConfig, setShowConfig] = useState(false);
  const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = { categories: { repositories: true, prs: true, kubernetes: true, mapping: true }, kubeContexts: [] };
  const [notificationPreferences, setNotificationPreferences] = useState<NotificationPreferences>(DEFAULT_NOTIFICATION_PREFERENCES);
  const notificationPreferencesRef = useRef(notificationPreferences);
  notificationPreferencesRef.current = notificationPreferences;
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [notificationMappingTabId, setNotificationMappingTabId] = useState('');
  const unreadNotificationCount = notifications.reduce((count, notification) => count + (notification.readAt ? 0 : 1), 0);

  useEffect(() => {
    // During development the renderer can reload before Electron's preload is restarted.
    if (typeof window.api?.loadNotificationPreferences !== 'function'
      || typeof window.api?.listNotifications !== 'function'
      || typeof window.api?.onNotificationDataChanged !== 'function') return;
    let live = true;
    void Promise.all([window.api.loadNotificationPreferences(), window.api.listNotifications()]).then(([preferences, savedNotifications]) => {
      if (!live) return;
      setNotificationPreferences(preferences);
      setNotifications(savedNotifications);
    }).catch(() => undefined);
    const unsubscribe = window.api.onNotificationDataChanged(() => {
      void window.api.listNotifications().then((items) => { if (live) setNotifications(items); }).catch(() => undefined);
    });
    return () => { live = false; unsubscribe(); };
  }, []);

  const saveNotificationPreferences = useCallback(async (preferences: NotificationPreferences) => {
    const previous = notificationPreferencesRef.current;
    notificationPreferencesRef.current = preferences;
    setNotificationPreferences(preferences);
    try { await window.api.saveNotificationPreferences(preferences); }
    catch (error) { notificationPreferencesRef.current = previous; setNotificationPreferences(previous); throw error; }
  }, []);

  const createAppNotification = useCallback(async (category: NotificationCategory, title: string, message: string, destination: NotificationDestination, requestedAt?: string) => {
    if (!notificationPreferencesRef.current.categories[category]) return;
    try { setNotifications(await window.api.createNotification({ id: crypto.randomUUID(), category, title, message, createdAt: new Date().toISOString(), ...(requestedAt ? { requestedAt } : {}), readAt: null, destination })); }
    catch { /* Notification persistence must not interrupt the operation. */ }
  }, []);

  const markNotificationRead = useCallback(async (id: string) => {
    try { setNotifications(await window.api.markNotificationRead(id)); } catch { /* Keep the current list visible. */ }
  }, []);

  const markAllNotificationsRead = useCallback(async () => {
    try { setNotifications(await window.api.markAllNotificationsRead()); } catch { /* Keep the current list visible. */ }
  }, []);

  // Clone dialog
  const [showCloneDialog, setShowCloneDialog] = useState(false);
  const [showAddWorkspace, setShowAddWorkspace] = useState(false);
  const [duplicateWorkspace, setDuplicateWorkspace] = useState<Workspace | null>(null);
  const [editWorkspace, setEditWorkspace] = useState<Workspace | null>(null);

  // Search / Command
  const [inputMode, setInputMode] = useState<'none' | 'search' | 'command'>('none');
  const [repoSearchQuery, setRepoSearchQuery] = useState('');
  const [repoStatusFilter, setRepoStatusFilter] = useState<RepoStatusFilter>('all');
  const [kubeSearchQuery, setKubeSearchQuery] = useState('');
  const [commandQuery, setCommandQuery] = useState('');

  // PR state
  const [prs, setPRs] = useState<PR[]>([]);
  const [selectedPR, setSelectedPR] = useState(0);
  const [prLoading, setPRLoading] = useState(false);
  const [prError, setPRError] = useState('');
  const [prFilter, setPRFilter] = useState<'open' | 'closed' | 'all'>('open');
  const [prStatusFilter, setPRStatusFilter] = useState<'all' | 'review' | 'conflicts' | 'approved'>('all');
  const [prAllRepos, setPrAllRepos] = useState(false);
  const [prPagination, setPRPagination] = useState<Record<string, PRPagination>>({});
  const [prDetail, setPRDetail] = useState<PRDetail | null>(null);
  const [prDetailLoading, setPRDetailLoading] = useState(false);
  const [prDetailError, setPRDetailError] = useState('');
  const [prSearchState, setPRSearchState] = useState<PRSearchViewState>({ query: '', result: null, selectedPR: 0, selectedPRs: new Set() });
  const [jiraPRSearches, setJiraPRSearches] = useState<JiraPRSearch[]>([]);
  const [selectedSearchedKey, setSelectedSearchedKey] = useState('');
  const [autoPRSearchQuery, setAutoPRSearchQuery] = useState('');
  const [repoPRTabs, setRepoPRTabs] = useState<RepoPRInspectorTab[]>([]);
  const [activeRepoPRTab, setActiveRepoPRTab] = useState('');
  const [repoCommitTabs, setRepoCommitTabs] = useState<RepoCommitInspectorTab[]>([]);
  const [activeRepoCommitTab, setActiveRepoCommitTab] = useState('');
  const [commitBranchFilter, setCommitBranchFilter] = useState<'all' | 'release' | 'base'>('all');
  const [commitAuthorFilters, setCommitAuthorFilters] = useState<string[]>([]);
  const [commitDateFrom, setCommitDateFrom] = useState('');
  const [commitDateTo, setCommitDateTo] = useState('');
  useEffect(() => { setCommitAuthorFilters([]); }, [commitBranchFilter]);
  useEffect(() => { setCommitDateFrom(cfg?.releaseStartDate ?? ''); setCommitDateTo(''); }, [cfg?.releaseStartDate]);
  const [activeRepoInspectorTab, setActiveRepoInspectorTab] = useState('');
  const [openPRCounts, setOpenPRCounts] = useState<Record<string, number | string | null>>({});

  // Review state
  const [reviewContext, setReviewContext] = useState<{
    repoPath: string; prNumber: number; returnView: 'prs' | 'prdetail';
  }>({ repoPath: '', prNumber: 0, returnView: 'prs' });
  const [reviewRelatedPRs, setReviewRelatedPRs] = useState<Array<PR & { repoPath?: string }>>([]);
  const [reviewJira, setReviewJira] = useState<JiraIssue | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState('');
  // Guards against stale async review/Jira results overwriting a newer review
  const reviewGenRef = useRef(0);
  // Token-owner GitHub login + local git user name (for comment display)
  const [ownAuthor, setOwnAuthor] = useState('');
  const [gitUserName, setGitUserName] = useState('');

  // Kubernetes state
  const [kubeContexts, setKubeContexts] = useState<KubeContext[]>([]);
  const [kubeContextSettings, setKubeContextSettings] = useState<KubeContextSettings>({});
  const kubeContextSettingsRef = useRef(kubeContextSettings);
  kubeContextSettingsRef.current = kubeContextSettings;
  const [kubeContextTabs, setKubeContextTabs] = useState<KubeContextTab[]>([]);
  const [kubeWorkloadTabs, setKubeWorkloadTabs] = useState<KubeWorkloadTab[]>([]);
  const [kubeActiveTab, setKubeActiveTab] = useState(''); // '' | 'compare' | context/workload tab id
  const [kubeCompareTab, setKubeCompareTab] = useState<KubeCompareTab | null>(null);
  const [kubeError, setKubeError] = useState('');
  const [kubeConfirm, setKubeConfirm] = useState<KubeConfirmAction | null>(null);
  const [kubeBulkConfirm, setKubeBulkConfirm] = useState<KubeBulkConfirmAction | null>(null);
  const [kubeDescription, setKubeDescription] = useState<{ title: string; json: string; query: string; error?: string } | null>(null);
  const kubeResourceRequestRef = useRef<Record<string, number>>({});
  const kubePodDrilldownRequestRef = useRef<Record<string, number>>({});
  const kubeWorkloadRequestRef = useRef<Record<string, number>>({});
  const kubeCompareRequestRef = useRef(0);
  const refreshKubeContextTabRef = useRef<(tabId: string) => void>(() => {});
  const activateKubeTabRef = useRef<(tabId: string) => void>(() => {});
  const kubeResourceInFlightRef = useRef(new Set<string>());
  const kubeLogSnapshotsRef = useRef<Record<string, string>>({});
  const kubeClearedLogsRef = useRef(new Set<string>());
  const kubeLogRetryCountsRef = useRef(new Map<string, number>());
  const kubeLogRetryTimersRef = useRef(new Map<string, number>());

  useEffect(() => {
    if (typeof window.api.onK8sPodLogChunk !== 'function') return undefined;
    return window.api.onK8sPodLogChunk((streamId, chunk) => {
    const retryTimer = kubeLogRetryTimersRef.current.get(streamId);
    if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    kubeLogRetryTimersRef.current.delete(streamId);
    const previousSnapshot = kubeLogSnapshotsRef.current[streamId] ?? '';
    const incoming = kubeClearedLogsRef.current.has(streamId)
      ? getKubeLogDelta(previousSnapshot, chunk)
      : chunk;
    const expanded = kubeWorkloadTabsRef.current.find((tab) => tab.id === streamId)?.logsExpanded;
    kubeLogSnapshotsRef.current[streamId] = expanded
      ? `${previousSnapshot}${chunk}`
      : trimKubeLogTail(`${previousSnapshot}${chunk}`);
    setKubeWorkloadTabs((prev) => prev.map((t) => t.id === streamId && t.mode === 'pod-logs'
      ? { ...t, logs: t.logsExpanded ? `${t.logs ?? ''}${incoming}` : trimKubeLogTail(`${t.logs ?? ''}${incoming}`), streamStatus: 'connected', error: '' }
      : t));
    });
  }, []);

  useEffect(() => {
    if (typeof window.api.onK8sPodLogStreamStatus !== 'function') return undefined;
    return window.api.onK8sPodLogStreamStatus((streamId, status, message) => {
      const tab = kubeWorkloadTabsRef.current.find((item) => item.id === streamId && item.mode === 'pod-logs');
      if (!tab?.watch) return;
      const attempt = (kubeLogRetryCountsRef.current.get(streamId) ?? 0) + 1;
      kubeLogRetryCountsRef.current.set(streamId, attempt);
      if (attempt > 5) {
        setKubeWorkloadTabs((prev) => prev.map((item) => item.id === streamId ? { ...item, watch: false, streamStatus: 'error', error: message || 'Log stream failed after 5 retry attempts.' } : item));
        return;
      }
      setKubeWorkloadTabs((prev) => prev.map((item) => item.id === streamId ? { ...item, streamStatus: 'reconnecting', error: `Log stream disconnected; retrying… (${attempt}/5)` } : item));
      if (kubeLogRetryTimersRef.current.has(streamId)) return;
      const retryTimer = window.setTimeout(() => {
        kubeLogRetryTimersRef.current.delete(streamId);
        const current = kubeWorkloadTabsRef.current.find((item) => item.id === streamId && item.mode === 'pod-logs');
        if (!current?.watch) return;
        if (typeof window.api.k8sPodLogStreamStart !== 'function') return;
        setKubeWorkloadTabs((prev) => prev.map((item) => item.id === streamId ? { ...item, streamStatus: 'reconnecting', error: 'Retrying log stream…' } : item));
        void window.api.k8sPodLogStreamStart(streamId, current.context, current.namespace, current.name, current.container).catch((err) => {
          setKubeWorkloadTabs((prev) => prev.map((item) => item.id === streamId ? { ...item, error: err instanceof Error ? err.message : String(err) } : item));
        });
      }, 2000);
      kubeLogRetryTimersRef.current.set(streamId, retryTimer);
    });
  }, []);

  const beginKubeResourceRequest = useCallback((tabId: string): number => {
    const next = (kubeResourceRequestRef.current[tabId] ?? 0) + 1;
    kubeResourceRequestRef.current[tabId] = next;
    return next;
  }, []);

  const isCurrentKubeResourceRequest = useCallback((tabId: string, requestId: number): boolean => {
    return kubeResourceRequestRef.current[tabId] === requestId;
  }, []);

  // Recognize which GitHub account the token belongs to
  useEffect(() => {
    if (cfg?.token && cfg.provider === 'github') {
      window.api.getGitHubUser(cfg.token).then((u) => {
        if (u?.login) setOwnAuthor(u.login);
      }).catch(() => { /* non-fatal */ });
    }
  }, [cfg?.token, cfg?.provider]);

  useEffect(() => {
    const selectedRepoState = repos[selectedRepo];
    if (!cfg?.token?.trim() || !selectedRepoState) { setOpenPRCounts({}); return; }
    let cancelled = false;
    const loadCounts = async () => {
      const repoPath = selectedRepoState.path;
      setOpenPRCounts((previous) => ({ ...previous, [repoPath]: null }));
      try {
        const remoteInfo = await window.api.getRemoteOwnerRepo(repoPath);
        if (!remoteInfo) throw new Error('remote unavailable');
        const provider = cfg.provider || await window.api.detectProvider(await window.api.getRemoteUrl(repoPath));
        if (!provider) throw new Error('provider unavailable');
        const result = await window.api.fetchPRs(remoteInfo.owner, remoteInfo.repo, provider, cfg.token, selectedRepoState.name, 'open-count', 1, 100);
        const count = result.prs.filter((pr) => pr.targetBranch === cfg.release).length;
        if (!cancelled) setOpenPRCounts((previous) => ({ ...previous, [repoPath]: result.hasMore ? `${count}+` : count }));
      } catch { if (!cancelled) setOpenPRCounts((previous) => ({ ...previous, [repoPath]: null })); }
    };
    void loadCounts();
    return () => { cancelled = true; };
  }, [cfg, repos, selectedRepo]);

  // Local git identity for the currently selected repo
  const currentRepoPath = repos[selectedRepo]?.path;
  useEffect(() => {
    if (currentRepoPath) {
      window.api.getGitUser(currentRepoPath).then((u) => setGitUserName(u.name)).catch(() => { /* non-fatal */ });
    } else {
      setGitUserName('');
    }
  }, [currentRepoPath]);

  // ─── Initialize ──────────────────────────────────────────────────────────

  useEffect(() => {
    const generation = workspaceGenerationRef.current;
    (async () => {
      try {
        const wsList = await window.api.loadWorkspaces();
        if (generation !== workspaceGenerationRef.current) return;
        setWorkspaces(wsList);

        let config: AppConfig | null = null;
        let wsId: string | null = null;

        if (wsList.length > 0) {
          // Use the last active workspace (saved to active-workspace file), or first one
          const activeId = await window.api.loadActiveWorkspaceId();
          wsId = wsList.some((workspace) => workspace.id === activeId) ? activeId : wsList[0]!.id;
          if (wsId) {
            try {
              config = await window.api.activateWorkspace(wsId);
            } catch { config = null; }
          }
        }

        // Fallback: load legacy global config
        if (!config) {
          config = await window.api.initialize({});
        }

        // Auto-create workspace from legacy config if workspace list is empty
        if (wsList.length === 0 && config.workspace) {
          const normalizedPath = config.workspace.replace(/\/+$/, '');
          const name = normalizedPath.split('/').pop() ?? normalizedPath;
          const legacyWs: Workspace = {
            id: normalizedPath,
            name,
            displayName: name,
            path: normalizedPath,
            color: WORKSPACE_COLORS[0] ?? '#3b82f6',
            isDefault: true,
            config: { ...config, workspace: normalizedPath },
          };
          await window.api.addWorkspace(legacyWs);
          wsList.push(legacyWs);
          setWorkspaces([...wsList]);
          wsId = normalizedPath;
        }

        if (generation !== workspaceGenerationRef.current) return;
        setCfg(config);
        setWorkspacePath(config.workspace || '');
        if (wsId) setActiveWorkspaceId(wsId);
        // Set initial view from config
        if (config.defaultView === 'prs') {
          setView('prs');
          setPrAllRepos(true);
          // PR fetch will trigger via initialSyncDone effect
        }

        if (config.workspace) {
          const paths = await window.api.findRepos(config.workspace);
          const repositories = paths.map((path) => ({ path, name: path.split(/[\\/]/).pop() ?? path }));
          const [cache, cachedOpenPRs] = await Promise.all([
            window.api.loadCache(config.workspace, config.base, config.release),
            window.api.loadOpenPRCache(config.workspace, repositories),
          ]);
          if (generation !== workspaceGenerationRef.current) return;
          setRepoPaths(paths);
          let initialRepos: RepoState[];
          let lastSyncTime = '';

          if (cache && cache.base === config.base && cache.release === config.release) {
            initialRepos = paths.map((p: string) => {
              const name = p.split('/').pop() ?? p;
              const cached = cache.repos.find((r: RepoState) => r.path === p);
              return cached
                ? cached
                : { name, path: p, status: 'stale' as const, diffCommits: [], latestCommits: [], latestVersion: null, latestVersionDate: null, currentBranch: '', lastCommitMsg: '', lastCommitAge: '', lastCommitAuthor: '', error: null };
            });
            lastSyncTime = cache.lastFullSync;
          } else {
            initialRepos = paths.map((p: string) => ({
              name: p.split('/').pop() ?? p, path: p, status: 'stale' as const,
              diffCommits: [], latestCommits: [], latestVersion: null, latestVersionDate: null,
              currentBranch: '', lastCommitMsg: '', lastCommitAge: '', lastCommitAuthor: '', error: null,
            }));
          }

          setPRs(sortPRs(cachedOpenPRs));
          setRepos(initialRepos);
          setLastSync(lastSyncTime);
          workspaceReadyRef.current = true;
          if (workspaceNeedsInitialSync(paths, cache, config)) {
            setPendingInitialSync(generation);
          }
        }
      } catch (err) {
        if (generation !== workspaceGenerationRef.current) return;
        setStatusMessage('Failed to initialize: ' + (err instanceof Error ? err.message : String(err)));
      }
    })();
  }, []);

  // ─── Theme ────────────────────────────────────────────────────────────────

  const effectiveTheme = (() => {
    if (!cfg || cfg.theme === 'system') {
      try {
        return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      } catch { return 'dark'; }
    }
    return cfg.theme;
  })();

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = 'deltadot';
    root.style.colorScheme = effectiveTheme;
    if (effectiveTheme === 'light') {
      root.classList.add('theme-light');
    } else {
      root.classList.remove('theme-light');
    }
  }, [effectiveTheme]);

  // Listen for system theme changes
  useEffect(() => {
    if (!cfg || cfg.theme !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => { setCfg((prev) => prev ? { ...prev } : prev); }; // force re-render
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [cfg?.theme]);

  const toggleTheme = useCallback(() => {
    setCfg((prev) => {
      if (!prev) return prev;
      const order: ThemeMode[] = ['dark', 'light', 'system'];
      const idx = order.indexOf(prev.theme);
      const next = order[(idx + 1) % order.length];
      window.api.saveConfig({ ...prev, theme: next });
      return { ...prev, theme: next };
    });
  }, []);

  // ─── Workspace Management ─────────────────────────────────────────────────

  const switchWorkspace = useCallback(async (ws: Workspace, preserveView = false) => {
    const generation = ++workspaceGenerationRef.current;
    workspaceReadyRef.current = false;
    syncRunRef.current = null;
    setPendingInitialSync(null);
    setIsSyncing(false);
    setSyncProgress({ done: 0, total: 0 });
    try {
      const config = await window.api.activateWorkspace(ws.id);
      if (generation !== workspaceGenerationRef.current) return;
      const paths = config.workspace ? await window.api.findRepos(config.workspace) : [];
      const repositoryRefs = paths.map((path) => ({ path, name: path.split(/[\\/]/).pop() ?? path }));
      let cache: CacheFile | null = null;
      let cachedOpenPRs: PR[] = [];
      if (config.workspace) {
        [cache, cachedOpenPRs] = await Promise.all([
          window.api.loadCache(config.workspace, config.base, config.release),
          window.api.loadOpenPRCache(config.workspace, repositoryRefs),
        ]);
      }
      if (generation !== workspaceGenerationRef.current) return;
      const matchesCache = !!cache && cache.base === config.base && cache.release === config.release;
      const newRepos: RepoState[] = paths.map((path: string) => {
        const cached = matchesCache ? cache.repos.find((repo) => repo.path === path) : undefined;
        if (cached) return cached;
        return { name: path.split('/').pop() ?? path, path, status: 'stale', diffCommits: [], latestCommits: [], latestVersion: null, latestVersionDate: null, currentBranch: '', lastCommitMsg: '', lastCommitAge: '', lastCommitAuthor: '', error: null };
      });
      setActiveWorkspaceId(ws.id);
      setCfg(config);
      setWorkspacePath(config.workspace);
      setRepoPaths(paths);
      setRepos(newRepos);
      setPRs(sortPRs(cachedOpenPRs));
      setLastPRSync('');
      setPRLoading(false);
      setPRError('');
      setLastSync(matchesCache ? cache.lastFullSync : '');
      setRepoPRTabs([]);
      setActiveRepoPRTab('');
      setRepoCommitTabs([]);
      setActiveRepoCommitTab('');
      setActiveRepoInspectorTab('');
      if (!preserveView) {
        setView(config.defaultView === 'prs' ? 'prs' : 'list');
        setPrAllRepos(config.defaultView === 'prs');
      }
      setSelectedRepo(0);
      workspaceReadyRef.current = true;
      if (workspaceNeedsInitialSync(paths, cache, config)) {
        setPendingInitialSync(generation);
      }
    } catch (err) {
      if (generation !== workspaceGenerationRef.current) return;
      console.error('switchWorkspace error:', err);
      showStatus('Failed to switch workspace: ' + (err instanceof Error ? err.message : String(err)), true);
    }
  }, []);

  const handleSwitchBranchPair = useCallback(async (id: string) => {
    if (!cfg || !activeWorkspaceId || !workspaceReadyRef.current) return;
    const pairs: BranchPair[] = cfg.branchPairs?.length ? cfg.branchPairs : [{ id: 'default', base: cfg.base, release: cfg.release, releaseStartDate: cfg.releaseStartDate ?? '' }];
    const pair = pairs.find((item) => item.id === id);
    if (!pair || (cfg.activeBranchPairId ?? pairs[0]!.id) === id) return;
    const generation = ++workspaceGenerationRef.current;
    workspaceReadyRef.current = false;
    syncRunRef.current = null;
    setPendingInitialSync(null);
    setIsSyncing(false);
    setSyncProgress({ done: 0, total: 0 });
    try {
      const workspaces = await window.api.loadWorkspaces();
      const workspace = workspaces.find((item) => item.id === activeWorkspaceId);
      if (!workspace || generation !== workspaceGenerationRef.current) return;
      const { theme: _theme, ...config } = { ...cfg, branchPairs: pairs, activeBranchPairId: pair.id, base: pair.base, release: pair.release, releaseStartDate: pair.releaseStartDate ?? '' };
      await window.api.saveWorkspaceConfig(workspace.id, config as AppConfig);
      if (generation !== workspaceGenerationRef.current) return;
      const updated = { ...workspace, config: config as AppConfig };
      setWorkspaces((previous) => previous.map((item) => item.id === workspace.id ? updated : item));
      await switchWorkspace(updated, true);
    } catch (error) {
      if (generation === workspaceGenerationRef.current) { workspaceReadyRef.current = true; showStatus('Failed to switch branch comparison: ' + (error instanceof Error ? error.message : String(error)), true); }
    }
  }, [cfg, activeWorkspaceId, switchWorkspace, showStatus]);

  const cycleBranchPair = useCallback(() => {
    const pair = nextBranchPair(cfg?.branchPairs ?? [], cfg?.activeBranchPairId);
    if (pair) void handleSwitchBranchPair(pair.id);
    else showStatus('Add another branch pair in workspace settings to switch comparisons.', true);
  }, [cfg, handleSwitchBranchPair, showStatus]);

  // Sync all repos with given config directly (bypasses stale closure in syncAll)
  const syncOneRepoDirect = useCallback(async (paths: string[], config: AppConfig) => {
    const requestedAt = new Date().toISOString();
    const generation = workspaceGenerationRef.current;
    setIsSyncing(true);
    setSyncProgress({ done: 0, total: paths.length });
    const results: RepoState[] = [];
    let done = 0;
    for (const p of paths) {
      try {
        const result = await window.api.syncOneRepo(p, config.base, config.release);
        results.push(result);
      } catch (err) {
        results.push({ name: p.split('/').pop() ?? p, path: p, status: 'error' as const, diffCommits: [], latestCommits: [], latestVersion: null, latestVersionDate: null, currentBranch: '', lastCommitMsg: '', lastCommitAge: '', lastCommitAuthor: '', error: err instanceof Error ? err.message : String(err) });
      }
      if (generation !== workspaceGenerationRef.current) return;
      done++;
      setSyncProgress({ done, total: paths.length });
      setRepos((prev) => {
        const updated = [...prev];
        const idx = updated.findIndex((r) => r.path === p);
        if (idx !== -1) updated[idx] = results[results.length - 1]!;
        return updated;
      });
    }
    setLastSync(new Date().toISOString());
    setIsSyncing(false);
    const failed = results.filter((result) => result.status === 'error');
    if (failed.length) await createAppNotification('repositories', 'Repository sync failed', `${failed.length} repo${failed.length === 1 ? '' : 's'} failed: ${failed.map((repo) => repo.name).join(', ')}`, { view: 'list', repoPath: failed[0]?.path }, requestedAt);
    else await createAppNotification('repositories', 'Repository sync completed', `${results.length} repos synced successfully.`, { view: 'list' }, requestedAt);
    try {
      await window.api.saveCache({ workspace: config.workspace, base: config.base, release: config.release, lastFullSync: new Date().toISOString(), repos: results });
    } catch {}
  }, [createAppNotification]);

  const updateWorkspace = useCallback(async (ws: Workspace) => {
    setWorkspaces((prev) => prev.map((w) => w.id === ws.id ? ws : w));
    try {
      const current = await window.api.loadWorkspaces();
      const updated = current.map((w: Workspace) => w.id === ws.id ? ws : w);
      await window.api.saveWorkspaces(updated);
    } catch { /* non-fatal */ }
  }, []);

  const handleChangeView = useCallback(async (newView: 'list' | 'prs' | 'k8s' | 'mapping' | 'infrastructure') => {
    setView(newView);
    if (newView === 'mapping') { setMappingEditing(false); return; }
    if (newView === 'infrastructure') return;
    if (newView !== 'k8s') {
      if (cfg) {
        const updatedCfg = { ...cfg, defaultView: newView };
        setCfg(updatedCfg);
        if (activeWorkspaceId) {
          await window.api.saveWorkspaceConfig(activeWorkspaceId, updatedCfg);
        } else {
          await window.api.saveConfig(updatedCfg);
        }
      }
      // Auto-fetch PRs when switching to PR view
      if (newView === 'prs' && repos.length > 0 && cfg?.token) {
        setPrAllRepos(true);
        setPRError('');
        fetchAllPRsRef.current();
      }
      return;
    }
    // Load contexts on first entry; keep the selected tab when returning.
    setKubeError('');
    if (kubeContextTabsRef.current.length === 0) {
      loadKubeContextsRef.current();
    }
  }, [cfg, activeWorkspaceId, repos]);

  // ─── Workspace Selection ──────────────────────────────────────────────────

  const selectWorkspace = useCallback(async () => {
    setDuplicateWorkspace(null);
    setShowAddWorkspace(true);
  }, []);

  const handleDuplicateWorkspace = useCallback((workspace: Workspace) => {
    setDuplicateWorkspace(workspace);
    setShowAddWorkspace(true);
  }, []);

  const handleAddWorkspaceSave = useCallback(async (name: string, folder: string, base: string, release: string, syncInterval: number, color: string, releaseStartDate: string, branchPairs: BranchPair[], activeBranchPairId: string) => {
    const normalizedPath = folder.replace(/[\\/]+$/, '') || folder;
    const currentWorkspaces = await window.api.loadWorkspaces();
    const source = duplicateWorkspace && currentWorkspaces.find((workspace) => workspace.id === duplicateWorkspace.id);
    if (duplicateWorkspace && !source) throw new Error('The workspace to duplicate no longer exists.');
    const sourceConfig = source?.config ?? cfg;
    if (!sourceConfig) throw new Error('Workspace settings are not available.');
    const { theme: _theme, ...copiedConfig } = sourceConfig;
    const workspaceConfig = source ? copiedConfig : {
      token: sourceConfig.token, provider: sourceConfig.provider,
      taskProvider: sourceConfig.taskProvider, jiraUrl: sourceConfig.jiraUrl,
      jiraEmail: sourceConfig.jiraEmail, jiraApiToken: sourceConfig.jiraApiToken,
      aiProvider: sourceConfig.aiProvider, aiApiKey: sourceConfig.aiApiKey,
      aiApiUrl: sourceConfig.aiApiUrl, aiModel: sourceConfig.aiModel,
      aiSystemPrompt: sourceConfig.aiSystemPrompt,
    };
    const ws: Workspace = {
      id: crypto.randomUUID(),
      name,
      displayName: name,
      path: normalizedPath,
      color,
      isDefault: currentWorkspaces.length === 0,
      config: { ...workspaceConfig, workspace: normalizedPath, base, release, syncInterval, releaseStartDate, branchPairs, activeBranchPairId } as AppConfig,
    };
    const wsList = await window.api.addWorkspace(ws);
    setWorkspaces(wsList);
    setShowAddWorkspace(false);
    setDuplicateWorkspace(null);
    setShowConfig(false);
    await switchWorkspace(ws);
  }, [duplicateWorkspace, cfg, switchWorkspace]);

  const handleEditWorkspaceSave = useCallback(async (
    id: string, name: string, folder: string, base: string, release: string, syncInterval: number, color: string, releaseStartDate: string, branchPairs: BranchPair[], activeBranchPairId: string
  ) => {
    const currentWorkspaces = await window.api.loadWorkspaces();
    const ws = currentWorkspaces.find((workspace: Workspace) => workspace.id === id);
    if (!ws) throw new Error('Workspace not found for editing.');
    const path = folder.replace(/[\\/]+$/, '') || folder;
    const updated: Workspace = {
      ...ws, name, displayName: name, path, color,
      config: { ...ws.config, base, release, syncInterval, releaseStartDate, branchPairs, activeBranchPairId, workspace: path },
    };
    const newList = currentWorkspaces.map((workspace: Workspace) => workspace.id === id ? updated : workspace);
    await window.api.saveWorkspaces(newList);
    setWorkspaces(newList);
    setEditWorkspace(null);
    if (id === activeWorkspaceId) {
      setShowConfig(false);
      await switchWorkspace(updated);
    }
  }, [activeWorkspaceId, switchWorkspace]);

  const handleDeleteWorkspace = useCallback(async (workspace: Workspace) => {
    const deletingActive = workspace.id === activeWorkspaceId;
    if (deletingActive) {
      ++workspaceGenerationRef.current;
      workspaceReadyRef.current = false;
      syncRunRef.current = null;
      setPendingInitialSync(null);
      setIsSyncing(false);
      setSyncProgress({ done: 0, total: 0 });
    }
    try {
      const remaining = await window.api.removeWorkspace(workspace.id);
      setWorkspaces(remaining);
      if (!deletingActive) return;
      if (remaining.length > 0) {
        setShowConfig(false);
        await switchWorkspace(remaining[0]!);
      } else {
        setActiveWorkspaceId(null);
        setWorkspacePath('');
        setCfg((previous) => previous ? { ...previous, workspace: '' } : previous);
        setRepoPaths([]);
        setRepos([]);
        setPRs([]);
        setLastSync('');
        setLastPRSync('');
        setShowConfig(false);
        setView('list');
      }
    } catch (error) {
      if (deletingActive) workspaceReadyRef.current = true;
      throw error;
    }
  }, [activeWorkspaceId, switchWorkspace]);

  // Simple folder picker — just returns path, no side effects
  const browseWorkspace = useCallback(async (): Promise<string | null> => {
    try {
      return await window.api.selectWorkspace();
    } catch {
      return null;
    }
  }, []);

  // ─── Sync ─────────────────────────────────────────────────────────────────

  const syncAll = useCallback(async () => {
    if (!cfg || repoPaths.length === 0 || !workspaceReadyRef.current) return;
    const generation = workspaceGenerationRef.current;
    if (syncRunRef.current === generation) return;
    const requestedAt = new Date().toISOString();
    syncRunRef.current = generation;
    setIsSyncing(true);
    setSyncProgress({ done: 0, total: repoPaths.length });

    const results: RepoState[] = new Array(repoPaths.length);
    let completed = 0;

    const promises = repoPaths.map((path, i) =>
      window.api.syncOneRepo(path, cfg.base, cfg.release)
        .then((result) => {
          results[i] = result;
          if (generation !== workspaceGenerationRef.current) return;
          completed++;
          setRepos((prev) => {
            if (i >= prev.length) return prev;
            const next = [...prev];
            next[i] = result;
            return next;
          });
          setSyncProgress({ done: completed, total: repoPaths.length });
        })
        .catch((err) => {
          const errorResult: RepoState = {
            name: path.split('/').pop() ?? path,
            path,
            status: 'error',
            diffCommits: [], latestCommits: [],
            latestVersion: null, latestVersionDate: null,
            currentBranch: '', lastCommitMsg: '', lastCommitAge: '', lastCommitAuthor: '',
            error: err instanceof Error ? err.message : String(err),
          };
          results[i] = errorResult;
          if (generation !== workspaceGenerationRef.current) return;
          completed++;
          setRepos((prev) => {
            if (i >= prev.length) return prev;
            const next = [...prev];
            next[i] = errorResult;
            return next;
          });
          setSyncProgress({ done: completed, total: repoPaths.length });
        })
    );

    await Promise.allSettled(promises);
    if (generation !== workspaceGenerationRef.current) return;
    setLastSync(new Date().toISOString());
    setIsSyncing(false);
    const failed = results.filter((result) => result.status === 'error');
    if (failed.length) await createAppNotification('repositories', 'Repository sync failed', `${failed.length} repo${failed.length === 1 ? '' : 's'} failed: ${failed.map((repo) => repo.name).join(', ')}`, { view: 'list', repoPath: failed[0]?.path }, requestedAt);
    else await createAppNotification('repositories', 'Repository sync completed', `${results.length} repos synced successfully.`, { view: 'list' }, requestedAt);

    try {
      await window.api.saveCache({
        workspace: cfg.workspace,
        base: cfg.base,
        release: cfg.release,
        lastFullSync: new Date().toISOString(),
        repos: results,
        prs: prs,
      });
    } catch { /* non-fatal */ }
    finally { if (syncRunRef.current === generation) syncRunRef.current = null; }
  }, [cfg, repoPaths, prs, createAppNotification]);

  const syncOne = useCallback(async (repoPath: string, fetchMode: 'all' | 'origin' = 'all') => {
    if (!cfg) return;
    const requestedAt = new Date().toISOString();
    const generation = workspaceGenerationRef.current;
    try {
      const result = await window.api.syncOneRepo(repoPath, cfg.base, cfg.release, fetchMode);
      if (generation !== workspaceGenerationRef.current) return;
      setRepos((prev) => prev.map((r) => r.path === repoPath ? result : r));
      if (result.status === 'error') await createAppNotification('repositories', 'Repository sync failed', `${result.name}: ${result.error || 'Sync failed.'}`, { view: 'list', repoPath }, requestedAt);
      else await createAppNotification('repositories', 'Repository sync completed', `${result.name} synced successfully.`, { view: 'list', repoPath }, requestedAt);
      const now = new Date().toISOString();
      setLastSync(now);
      // Save cache
      await window.api.saveCache({
        workspace: cfg.workspace,
        base: cfg.base,
        release: cfg.release,
        lastFullSync: now,
        repos: repos.map((r) => r.path === repoPath ? result : r),
        prs: prs,
      });
    } catch (err) {
      if (generation !== workspaceGenerationRef.current) return;
      setStatusMessage('Sync failed for ' + repoPath.split('/').pop());
      await createAppNotification('repositories', 'Repository sync failed', `${repoPath.split(/[\\/]/).pop()}: ${err instanceof Error ? err.message : String(err)}`, { view: 'list', repoPath }, requestedAt);
    }
  }, [cfg, repos, prs, createAppNotification]);

  // ─── Sync Progress Listener ─────────────────────────────────────────────

  const syncProgressRef = useRef(syncProgress);
  useEffect(() => {
    let rafId: number | null = null;
    const cleanup = window.api.onSyncProgress((progress) => {
      syncProgressRef.current = progress;
      if (rafId === null) {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          setSyncProgress(syncProgressRef.current);
        });
      }
    });
    return () => {
      cleanup();
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);

  // Sync only when a workspace has no compatible complete cache.
  useEffect(() => {
    if (pendingInitialSync === null || pendingInitialSync !== workspaceGenerationRef.current || !cfg || repoPaths.length === 0) return;
    setPendingInitialSync(null);
    void syncAll();
  }, [pendingInitialSync, cfg, repoPaths, syncAll]);

  // ─── Auto-sync ───────────────────────────────────────────────────────────

  useEffect(() => {
    if (!cfg || cfg.syncInterval <= 0) return;
    const interval = setInterval(syncAll, cfg.syncInterval * 60 * 1000);
    return () => clearInterval(interval);
  }, [cfg, syncAll]);

  // ─── PR Fetching ─────────────────────────────────────────────────────────

  const fetchPRsForRepo = useCallback(async (repoPath: string, filterOverride?: 'open' | 'closed' | 'all') => {
    if (!cfg) return;
    const requestedAt = new Date().toISOString();
    const generation = workspaceGenerationRef.current;
    const runId = ++prRefreshRunRef.current;
    const filter = filterOverride ?? prFilter;
    const repo = reposRef.current.find((item) => item.path === repoPath);
    const repoName = repo?.name ?? repoPath.split(/[\\/]/).pop() ?? repoPath;
    setPRLoading(true);
    setPRError('');
    try {
      if (filter === 'open' && cfg.workspace) {
        const repositoryRefs = reposRef.current.map((item) => ({ path: item.path, name: item.name }));
        const cachedPRs = await window.api.loadOpenPRCache(cfg.workspace, repositoryRefs);
        if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
        setPRs(sortPRs(cachedPRs.filter((pr) => pr.repoName === repoName)));
      }
      // Validate config before API calls
      if (!cfg.token || cfg.token.trim() === '') {
        setPRError('API token not configured. Press e to open settings and add your token.');
        await createAppNotification('prs', 'PR refresh failed', 'Add an API token in Settings before refreshing pull requests.', { view: 'prs' }, requestedAt);
        return;
      }

      const remoteInfo = await window.api.getRemoteOwnerRepo(repoPath);
      if (!remoteInfo) {
        setPRError('Could not detect remote repository URL. Make sure the repo has a remote origin configured.');
        setPRLoading(false);
        await createAppNotification('prs', 'PR refresh failed', `Could not detect the remote repository for ${repoPath.split(/[\\/]/).pop()}.`, { view: 'prs' }, requestedAt);
        return;
      }
      let provider = cfg.provider;
      if (!provider) {
        const remoteUrl = await window.api.getRemoteUrl(repoPath);
        provider = await window.api.detectProvider(remoteUrl);
      }
      if (!provider) {
        setPRError('Could not determine provider (github/gitlab/bitbucket). Set it in settings (press e).');
        await createAppNotification('prs', 'PR refresh failed', 'Could not determine the Git provider. Check Settings.', { view: 'prs' }, requestedAt);
        return;
      }
      const waitForRequest = createPRRequestPacer();
      if (filter === 'open') {
        const result = await fetchAllOpenPRPages(remoteInfo.owner, remoteInfo.repo, provider, cfg.token, repoName, waitForRequest, () => generation === workspaceGenerationRef.current && runId === prRefreshRunRef.current);
        if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
        if (cfg.workspace) await window.api.replaceOpenPRCacheForRepo(cfg.workspace, repoPath, result.prs);
        if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
        setPRPagination({ [repoPath]: { page: result.lastPage, hasMore: false } });
        setPRs(result.prs);
      } else {
        await waitForRequest(provider);
        if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
        const result = await window.api.fetchPRs(remoteInfo.owner, remoteInfo.repo, provider, cfg.token, repoName, filter, 1, PR_PAGE_SIZE);
        if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
        setPRPagination({ [repoPath]: { page: result.page, hasMore: result.hasMore } });
        setPRs(sortPRs(result.prs));
      }
    } catch (err) {
      if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
      const raw = err instanceof Error ? err.message : String(err);
      if (isPRRateLimitError(err)) {
        setPRError('API rate limit reached. Cached pull requests were kept; try refreshing again later.');
      } else if (raw.includes('401')) {
        setPRError('Authentication failed. Your API token may be invalid or expired. Press e to update it.');
      } else if (raw.includes('403')) {
        setPRError('Access forbidden. Your token may lack permissions for this repository.');
      } else if (raw.includes('404')) {
        setPRError('Repository or pull requests not found. Check the remote URL and repository name.');
      } else {
        setPRError(`${raw}`);
      }
      await createAppNotification('prs', 'PR refresh failed', `${repoPath.split(/[\\/]/).pop()}: ${raw}`, { view: 'prs' }, requestedAt);
    } finally {
      if (generation === workspaceGenerationRef.current && runId === prRefreshRunRef.current) {
        setPRLoading(false);
        setLastPRSync(new Date().toISOString());
      }
    }
  }, [cfg, prFilter, createAppNotification]);

  const fetchRepoPRInspector = useCallback(async (repoPath: string, filter: 'open' | 'closed' | 'all', page = 1) => {
    if (!cfg) return;
    const repo = reposRef.current.find((item) => item.path === repoPath);
    if (!repo) return;
    setRepoPRTabs((previous) => previous.map((tab) => tab.id === repoPath ? { ...tab, loading: true, error: '' } : tab));
    try {
      if (!cfg.token.trim()) throw new Error('API token not configured. Press e to open settings and add your token.');
      const remoteInfo = await window.api.getRemoteOwnerRepo(repoPath);
      if (!remoteInfo) throw new Error('Could not detect remote repository URL.');
      const provider = cfg.provider || await window.api.detectProvider(await window.api.getRemoteUrl(repoPath));
      if (!provider) throw new Error('Could not determine repository provider.');
      const result = await window.api.fetchPRs(remoteInfo.owner, remoteInfo.repo, provider, cfg.token, repo.name, filter, page, PR_PAGE_SIZE);
      result.prs.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      setRepoPRTabs((previous) => previous.map((tab) => tab.id === repoPath ? { ...tab, prs: page === 1 ? result.prs : [...tab.prs, ...result.prs], page: result.page, hasMore: result.hasMore, loading: false } : tab));
    } catch (err) {
      setRepoPRTabs((previous) => previous.map((tab) => tab.id === repoPath ? { ...tab, loading: false, error: err instanceof Error ? err.message : String(err) } : tab));
    }
  }, [cfg]);

  const openRepoPRInspector = useCallback((repo: RepoState) => {
    if (!cfg?.token?.trim()) { showStatusRef.current('API token not configured. Press e to open settings.', true); return; }
    setSelectedRepo(reposRef.current.findIndex((item) => item.path === repo.path));
    setRepoPRTabs((previous) => previous.some((tab) => tab.id === repo.path) ? previous : [...previous, { id: repo.path, repo, prs: [], loading: false, error: '', filter: 'open', selected: 0, page: 0, hasMore: false }]);
    setActiveRepoPRTab(repo.path);
    setActiveRepoInspectorTab(`pr:${repo.path}`);
    void fetchRepoPRInspector(repo.path, 'open');
  }, [cfg, fetchRepoPRInspector]);

  const openRepoCommitInspector = useCallback((repo: RepoState) => {
    setSelectedRepo(reposRef.current.findIndex((item) => item.path === repo.path));
    setRepoCommitTabs((previous) => previous.some((tab) => tab.id === repo.path) ? previous : [...previous, { id: repo.path, repo, selected: 0 }]);
    setActiveRepoCommitTab(repo.path);
    setActiveRepoInspectorTab(`commit:${repo.path}`);
    if (cfg) {
      void Promise.all([window.api.fetchBranchCommits(repo.path, cfg.base), window.api.fetchBranchCommits(repo.path, cfg.release)]).then(([baseCommits, latestCommits]) => {
        setRepoCommitTabs((previous) => previous.map((tab) => tab.id === repo.path ? { ...tab, repo: { ...tab.repo, baseCommits, latestCommits } } : tab));
      });
    }
  }, [cfg]);

  const fetchAllPRs = useCallback(async (filterOverride?: 'open' | 'closed' | 'all', reposOverride?: RepoState[]) => {
    const requestedAt = new Date().toISOString();
    const generation = workspaceGenerationRef.current;
    const runId = ++prRefreshRunRef.current;
    const currentCfg = cfgRef.current;
    const currentRepos = reposOverride ?? reposRef.current;
    if (!currentCfg || currentRepos.length === 0) return;
    const filter = filterOverride ?? prFilter;
    setPRLoading(true);
    setPRError('');
    setPRPagination({});
    const errors: string[] = [];
    let currentPRs: PR[] = [];
    if (filter === 'open') {
      try {
        const repositoryRefs = currentRepos.map((repo) => ({ path: repo.path, name: repo.name }));
        currentPRs = sortPRs(await window.api.loadOpenPRCache(currentCfg.workspace, repositoryRefs));
        if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
        setPRs(currentPRs);
      } catch (err) {
        errors.push(`Could not load cached pull requests: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      setPRs([]);
    }

    const waitForRequest = createPRRequestPacer();
    if (!currentCfg.token.trim()) {
      errors.push('API token not configured. Press e to open settings and add your token.');
    } else for (const repo of currentRepos) {
      if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
      try {
        const remoteInfo = await window.api.getRemoteOwnerRepo(repo.path);
        if (!remoteInfo) throw new Error('Could not detect the remote repository URL.');
        let provider = currentCfg.provider;
        if (!provider) {
          const remoteUrl = await window.api.getRemoteUrl(repo.path);
          provider = await window.api.detectProvider(remoteUrl);
        }
        if (!provider) throw new Error('Could not determine the Git provider.');

        if (filter === 'open') {
          const result = await fetchAllOpenPRPages(remoteInfo.owner, remoteInfo.repo, provider, currentCfg.token, repo.name, waitForRequest, () => generation === workspaceGenerationRef.current && runId === prRefreshRunRef.current);
          if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
          await window.api.replaceOpenPRCacheForRepo(currentCfg.workspace, repo.path, result.prs);
          if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
          currentPRs = sortPRs([...currentPRs.filter((pr) => pr.repoName !== repo.name), ...result.prs]);
          setPRs(currentPRs);
          setPRPagination((previous) => ({ ...previous, [repo.path]: { page: result.lastPage, hasMore: false } }));
        } else {
          await waitForRequest(provider);
          if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
          const result = await window.api.fetchPRs(remoteInfo.owner, remoteInfo.repo, provider, currentCfg.token, repo.name, filter, 1, PR_PAGE_SIZE);
          if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
          const existingKeys = new Set(currentPRs.map((pr) => `${pr.repoName}-${pr.number}`));
          currentPRs = sortPRs([...currentPRs, ...result.prs.filter((pr) => !existingKeys.has(`${pr.repoName}-${pr.number}`))]);
          setPRs(currentPRs);
          setPRPagination((previous) => ({ ...previous, [repo.path]: { page: result.page, hasMore: result.hasMore } }));
        }
      } catch (err) {
        if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
        const raw = err instanceof Error ? err.message : String(err);
        const reason = isPRRateLimitError(err)
          ? 'API rate limit reached; cached pull requests were kept.'
          : raw.includes('401')
            ? 'Authentication failed. Your token may be invalid or expired.'
            : raw.includes('403')
              ? 'Access forbidden. Your token may lack permissions for this repository.'
              : raw.includes('404')
                ? 'Repository or pull requests not found. Check the remote URL and repository name.'
                : raw;
        errors.push(`${repo.name}: ${reason}`);
        if (isPRRateLimitError(err)) break;
      }
    }

    if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
    if (errors.length > 0) {
      setPRError(errors.length === 1 ? errors[0]! : `${errors.length} repositories could not be refreshed. Cached PRs were kept for those repositories. ${errors[0]}`);
      await createAppNotification('prs', 'PR refresh failed', `${errors.length} ${errors.length === 1 ? 'repository' : 'repositories'} could not be refreshed.`, { view: 'prs' }, requestedAt);
    }
    if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
    setPRLoading(false);
    setLastPRSync(new Date().toISOString());
  }, [cfg, repos, prFilter, createAppNotification]);

  const loadMorePRs = useCallback(async () => {
    const currentCfg = cfgRef.current;
    const currentRepos = reposRef.current;
    const generation = workspaceGenerationRef.current;
    const runId = ++prRefreshRunRef.current;
    const targets = prAllReposRef.current
      ? currentRepos.filter((repo) => prPagination[repo.path]?.hasMore)
      : (currentRepos[selectedRepo] && prPagination[currentRepos[selectedRepo].path]?.hasMore
        ? [currentRepos[selectedRepo]]
        : []);
    if (!currentCfg || targets.length === 0) return;
    setPRLoading(true);
    setPRError('');
    const waitForRequest = createPRRequestPacer();
    try {
      for (const repo of targets) {
        if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
        const currentPage = prPagination[repo.path]?.page ?? 0;
        const remoteInfo = await window.api.getRemoteOwnerRepo(repo.path);
        if (!remoteInfo) continue;
        let provider = currentCfg.provider;
        if (!provider) {
          const remoteUrl = await window.api.getRemoteUrl(repo.path);
          provider = await window.api.detectProvider(remoteUrl);
        }
        if (!provider) continue;
        await waitForRequest(provider);
        if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
        const result = await window.api.fetchPRs(remoteInfo.owner, remoteInfo.repo, provider, currentCfg.token, repo.name, prFilter, currentPage + 1, PR_PAGE_SIZE);
        if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
        setPRPagination((prev) => ({ ...prev, [repo.path]: { page: result.page, hasMore: result.hasMore } }));
        setPRs((prev) => {
          const existing = new Set(prev.map((pr) => `${pr.repoName}-${pr.number}`));
          const merged = [...prev, ...result.prs.filter((pr) => !existing.has(`${pr.repoName}-${pr.number}`))];
          merged.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
          return merged;
        });
      }
    } catch (err) {
      if (generation !== workspaceGenerationRef.current || runId !== prRefreshRunRef.current) return;
      setPRError(err instanceof Error ? err.message : String(err));
    } finally {
      if (generation === workspaceGenerationRef.current && runId === prRefreshRunRef.current) {
        setPRLoading(false);
        setLastPRSync(new Date().toISOString());
      }
    }
  }, [prFilter, prPagination, selectedRepo]);

  // Find a PR by Jira key across every repository, then open the normal review view.
  const searchPRByJiraKey = useCallback(async (query: string, onUpdate: (result: PRSearchResult) => void) => {
    cancelPRSearchRef.current = false;
    const currentCfg = cfgRef.current;
    const currentRepos = reposRef.current;
    const keyMatch = query.toUpperCase().match(/\b[A-Z][A-Z0-9]+-\d+\b/);
    const issueKey = keyMatch?.[0];
    if (!issueKey) throw new Error('Enter a Jira ticket key such as NUVEI-123.');
    if (!currentCfg?.token) {
      throw new Error('API token not configured. Press e to open settings and add your token.');
    }
    if (currentRepos.length === 0) {
      throw new Error('Repositories are still loading. Please wait and search again.');
    }
    if (!currentCfg.jiraUrl || !currentCfg.jiraEmail || !currentCfg.jiraApiToken) {
      throw new Error('Jira is not configured. Press e to open settings and configure Jira.');
    }
    try {
      const jira = await window.api.fetchJira(
        { url: currentCfg.jiraUrl, email: currentCfg.jiraEmail, apiToken: currentCfg.jiraApiToken },
        issueKey,
      );
      if (cancelPRSearchRef.current) return;
      const queryLower = issueKey.toLowerCase();
      onUpdate({ jira, prs: [], phase: 'prs', searchedRepos: 0, totalRepos: currentRepos.length });
      let searchedRepos = 0;
      let discoveredPRs: PR[] = [];
      const repoResults: PromiseSettledResult<PR[]>[] = [];
      for (const [index, repo] of currentRepos.entries()) {
        if (cancelPRSearchRef.current) break;
        onUpdate({
          jira,
          prs: discoveredPRs.filter((pr) => `${pr.title} ${pr.sourceBranch} ${pr.repoName}`.toLowerCase().includes(queryLower)),
          phase: 'prs',
          searchingRepo: repo.name,
          searchedRepos,
          totalRepos: currentRepos.length,
        });
        let repoProvider: Provider = currentCfg.provider || 'github';
        try {
          const remoteInfo = await window.api.getRemoteOwnerRepo(repo.path);
          if (cancelPRSearchRef.current) break;
          if (!remoteInfo) {
            repoResults.push({ status: 'fulfilled', value: [] });
          } else {
            let provider = currentCfg.provider;
            if (!provider) {
              const remoteUrl = await window.api.getRemoteUrl(repo.path);
              if (cancelPRSearchRef.current) break;
              provider = await window.api.detectProvider(remoteUrl);
            }
            repoProvider = provider;
            const result = await window.api.fetchPRs(remoteInfo.owner, remoteInfo.repo, provider, currentCfg.token, repo.name, 'all-search', 1, 100);
            if (cancelPRSearchRef.current) break;
            repoResults.push({ status: 'fulfilled', value: result.prs });
            discoveredPRs = [...discoveredPRs, ...result.prs];
          }
        } catch (error) {
          repoResults.push({ status: 'rejected', reason: error });
        }
        searchedRepos += 1;
        onUpdate({
          jira,
          prs: discoveredPRs.filter((pr) => `${pr.title} ${pr.sourceBranch} ${pr.repoName}`.toLowerCase().includes(queryLower)),
          phase: 'prs',
          searchingRepo: repo.name,
          searchedRepos,
          totalRepos: currentRepos.length,
        });
        if (index < currentRepos.length - 1) await wait(SEARCH_REPO_DELAY_MS[repoProvider]);
      }
      const allPRs = repoResults
        .filter((result): result is PromiseFulfilledResult<PR[]> => result.status === 'fulfilled')
        .flatMap((result) => result.value)
      // Jira keys are commonly placed in the PR body, so list metadata alone
      // is not enough to find every related PR (especially older merged PRs).
      // Jira keys are normally present in the PR title or source branch. Only
      // spend the expensive detail calls on metadata candidates; this avoids
      // one detail fan-out for every historical PR in every repository.
      const detailCandidates = allPRs.filter((pr) => `${pr.title} ${pr.sourceBranch} ${pr.repoName}`.toLowerCase().includes(queryLower));
      const detailedResults: PromiseSettledResult<{ pr: PR; detail: PRDetail | null }>[] = [];
      for (const [index, pr] of detailCandidates.entries()) {
        if (cancelPRSearchRef.current) break;
        const repo = currentRepos.find((item) => item.name === pr.repoName);
        let detailProvider: Provider = currentCfg.provider || 'github';
        try {
          if (!repo) {
            detailedResults.push({ status: 'fulfilled', value: { pr, detail: null } });
            continue;
          }
          const remoteInfo = await window.api.getRemoteOwnerRepo(repo.path);
          if (cancelPRSearchRef.current) break;
          if (!remoteInfo) {
            detailedResults.push({ status: 'fulfilled', value: { pr, detail: null } });
            continue;
          }
          let provider = currentCfg.provider;
          if (!provider) {
            const remoteUrl = await window.api.getRemoteUrl(repo.path);
            if (cancelPRSearchRef.current) break;
            provider = await window.api.detectProvider(remoteUrl);
          }
          detailProvider = provider;
          const detail = await window.api.fetchPRDetail(remoteInfo.owner, pr.repoName, pr.number, provider, currentCfg.token);
          if (cancelPRSearchRef.current) break;
          detailedResults.push({ status: 'fulfilled', value: { pr, detail } });
        } catch {
          // Keep list metadata usable when a historical detail request is
          // rate-limited; title/branch matching can still find the PR.
          detailedResults.push({ status: 'fulfilled', value: { pr, detail: null } });
        }
        if (index < allPRs.length - 1) await wait(SEARCH_DETAIL_DELAY_MS[detailProvider]);
      }
      if (cancelPRSearchRef.current) return;
      const matches = detailedResults
        .filter((result): result is PromiseFulfilledResult<{ pr: PR; detail: PRDetail | null }> => result.status === 'fulfilled')
        .map((result) => result.value)
        .filter(({ pr, detail }) => `${pr.title} ${pr.sourceBranch} ${pr.repoName} ${detail?.description ?? ''}`.toLowerCase().includes(queryLower));
      if (matches.length === 0) {
        onUpdate({ jira, prs: [], phase: 'ready' });
        return;
      }
      const enrichedPRs = matches.map(({ pr, detail }) => ({ ...pr, mergedAt: detail?.mergedAt, mergedBy: detail?.mergedBy, additions: detail?.additions, deletions: detail?.deletions, changedFiles: detail?.changedFiles }));
      onUpdate({ jira, prs: enrichedPRs, phase: 'ready' });
    } catch (err) {
      throw err instanceof Error ? err : new Error(String(err));
    }
  }, []);

  const refreshJiraPRSearches = useCallback(async () => {
    const workspace = cfgRef.current?.workspace;
    if (workspace) setJiraPRSearches(await window.api.listJiraPRSearches(workspace));
  }, []);
  useEffect(() => {
    void refreshJiraPRSearches();
    const timer = window.setInterval(() => { void refreshJiraPRSearches(); }, 1500);
    return () => window.clearInterval(timer);
  }, [cfg?.workspace, refreshJiraPRSearches]);

  const startBackgroundJiraSearch = useCallback(async (query: string, retry = false) => {
    cancelPRSearchRef.current = true;
    const currentCfg = cfgRef.current;
    const issueKey = query.toUpperCase().match(/\b[A-Z][A-Z0-9]+-\d+\b/)?.[0];
    if (!issueKey) throw new Error('Enter a Jira ticket key such as NUVEI-123.');
    if (!currentCfg?.token || !currentCfg.jiraUrl || !currentCfg.jiraEmail || !currentCfg.jiraApiToken) throw new Error('Configure Git and Jira API credentials in Settings first.');
    if (reposRef.current.length === 0) throw new Error('No repositories are loaded in this workspace.');
    const response = await window.api.startJiraPRSearch({
      workspace: currentCfg.workspace, key: issueKey,
      repos: reposRef.current.map(({ path, name }) => ({ path, name })),
      provider: currentCfg.provider, token: currentCfg.token,
      jiraConfig: { url: currentCfg.jiraUrl, email: currentCfg.jiraEmail, apiToken: currentCfg.jiraApiToken }, retry,
    });
    if (!response.started) throw new Error('A search for this ticket is already running.');
    setSelectedSearchedKey('');
    setPRSearchState((previous) => ({ ...previous, result: null }));
    showStatus(`Background search started for ${issueKey}.`);
    void refreshJiraPRSearches();
  }, [refreshJiraPRSearches, showStatus]);

  const openSearchPRReview = useCallback(async (selectedPRs: PR[], jira: JiraIssue) => {
    const pr = selectedPRs[0];
    if (!pr) return;
    const currentCfg = cfgRef.current;
    const repo = reposRef.current.find((item) => item.name === pr.repoName);
    if (!currentCfg || !repo) throw new Error('Could not locate the repository for this pull request.');
    setReviewContext({ repoPath: repo.path, prNumber: pr.number, returnView: 'prs' });
    setReviewRelatedPRs(selectedPRs.map((item) => ({ ...item, repoPath: reposRef.current.find((candidate) => candidate.name === item.repoName)?.path })));
    setReviewJira(jira);
    setReviewError('');
    setReviewLoading(true);
    setView('review');
    try {
      const remoteInfo = await window.api.getRemoteOwnerRepo(repo.path);
      if (!remoteInfo) throw new Error(`Could not detect the remote repository for ${repo.name}.`);
      const provider = currentCfg.provider || await window.api.detectProvider(await window.api.getRemoteUrl(repo.path));
      const detail = await window.api.fetchPRDetail(remoteInfo.owner, pr.repoName, pr.number, provider, currentCfg.token);
      setPRs(selectedPRs);
      setSelectedPR(0);
      setPRDetail(detail);
      setReviewLoading(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setReviewError(message);
      setReviewLoading(false);
      throw new Error(message);
    }
  }, []);

  // ─── Kubernetes ─────────────────────────────────────────────────────────

  // Create a context tab (fetch its namespaces + deployments); activates it when asked.
  const createKubeContextTab = useCallback(async (ctxName: string, activate: boolean, target?: { namespace: string; kind: KubeResourceKind; resourceName?: string }) => {
    const existing = kubeContextTabsRef.current.find((t) => t.id === ctxName);
    if (existing) {
      if (activate) {
        setKubeActiveTab(ctxName);
        if (!target) refreshKubeContextTabRef.current(ctxName);
      }
      if (target) {
        const requestId = beginKubeResourceRequest(ctxName);
        setKubeContextTabs((prev) => prev.map((t) => t.id === ctxName ? {
          ...t, namespace: target.namespace, kind: target.kind, selected: 0, selectedResourceKeys: [], loading: true,
          refreshing: false, error: '', podDrilldown: undefined,
          resources: { ...t.resources, kind: target.kind, columns: [], items: [] },
        } : t));
        try {
          const resources = await window.api.k8sResources(ctxName, target.namespace, target.kind);
          if (!isCurrentKubeResourceRequest(ctxName, requestId)) return;
          setKubeContextTabs((prev) => prev.map((t) => t.id === ctxName ? { ...t, resources, selected: Math.max(0, resources.items.findIndex((item) => item.name === target.resourceName)), loading: false, error: '' } : t));
        } catch (error) {
          if (!isCurrentKubeResourceRequest(ctxName, requestId)) return;
          setKubeContextTabs((prev) => prev.map((t) => t.id === ctxName ? { ...t, loading: false, refreshing: false, error: error instanceof Error ? error.message : String(error) } : t));
        }
      }
      return;
    }
    const ctxObj = kubeContextsRef.current.find((c) => c.name === ctxName);
    const defaultNs = target?.namespace || ctxObj?.namespace || 'default';
    const tab: KubeContextTab = {
      id: ctxName, context: ctxName, namespace: defaultNs, namespaces: target ? [defaultNs] : [],
      kind: target?.kind ?? 'pods', resources: { kind: target?.kind ?? 'pods', columns: [], items: [] },
      podFilters: ['ReplicaSet'], podAgeFilter: 'all', watch: false, watchInterval: 2,
      selected: 0, selectionMode: false, selectedResourceKeys: [], loading: true, error: '',
    };
    const requestId = beginKubeResourceRequest(ctxName);
    setKubeContextTabs((prev) => [...prev, tab]);
    if (activate) setKubeActiveTab(ctxName);
    try {
      if (target) {
        const resources = await window.api.k8sResources(ctxName, defaultNs, target.kind);
        if (!isCurrentKubeResourceRequest(ctxName, requestId)) return;
        setKubeContextTabs((prev) => prev.map((t) => t.id === ctxName ? { ...t, resources, selected: Math.max(0, resources.items.findIndex((item) => item.name === target.resourceName)) , loading: false } : t));
        return;
      }
      // Fetch namespaces and the default pod list in parallel.
      const [nsList, res] = await Promise.all([
        window.api.k8sNamespaces(ctxName).catch(() => []),
        window.api.k8sResources(ctxName, defaultNs, 'pods'),
      ]);
      if (!isCurrentKubeResourceRequest(ctxName, requestId)) return;
      setKubeContextTabs((prev) => prev.map((t) => t.id === ctxName ? { ...t, namespaces: nsList, resources: res, podStatus: summarizeKubePods(res.items), loading: false } : t));
    } catch (err) {
      if (!isCurrentKubeResourceRequest(ctxName, requestId)) return;
      setKubeContextTabs((prev) => prev.map((t) => t.id === ctxName ? { ...t, loading: false, error: err instanceof Error ? err.message : String(err) } : t));
    }
  }, [beginKubeResourceRequest, isCurrentKubeResourceRequest]);

  const openNotification = useCallback(async (notification: AppNotification) => {
    const destination = notification.destination;
    if (destination.view === 'list') {
      if (destination.repoPath) {
        const index = reposRef.current.findIndex((repo) => repo.path === destination.repoPath);
        if (index >= 0) setSelectedRepo(index);
      }
      setView('list');
      return;
    }
    if (destination.view === 'prs') {
      if (destination.searchedKey) setSelectedSearchedKey(destination.searchedKey);
      else {
        setPRFilter('open');
        setPrAllRepos(true);
      }
      setView('prs');
      if (!destination.searchedKey) void fetchAllPRsRef.current('open');
      return;
    }
    if (destination.view === 'mapping') {
      setNotificationMappingTabId(destination.tabId ?? '');
      setView('mapping');
      return;
    }
    setView('k8s');
    try {
      const [contexts, settings] = await Promise.all([window.api.k8sContexts(), window.api.loadKubeContextSettings()]);
      kubeContextsRef.current = contexts;
      kubeContextSettingsRef.current = settings;
      setKubeContexts(contexts);
      setKubeContextSettings(settings);
      if (settings[destination.context]?.enabled === false) {
        showStatus(`Kubernetes context ${destination.context} is disabled in DeltaDot.`, true);
        return;
      }
      await createKubeContextTab(destination.context, true, destination.resourceKind ? { namespace: destination.namespace || 'default', kind: destination.resourceKind, resourceName: destination.resourceName } : undefined);
    } catch (error) {
      showStatus(error instanceof Error ? error.message : String(error), true);
    }
  }, [createKubeContextTab, showStatus]);

  const handleMappingReportResult = useCallback((success: boolean, tabId: string, tabName: string, requestedAt: string, error?: string) => {
    void createAppNotification('mapping', success ? 'Mapping report generated' : 'Mapping report failed',
      success ? `Report for ${tabName} is ready.` : `${tabName}: ${error || 'Report generation failed.'}`,
      { view: 'mapping', tabId }, requestedAt);
  }, [createAppNotification]);

  const handleMappingDiffDetected = useCallback((tabId: string, tabName: string, mappingNames: string[], requestedAt: string) => {
    void createAppNotification('mapping', 'Mapping sync detected changes',
      `${mappingNames.length} mapping${mappingNames.length === 1 ? '' : 's'} changed in ${tabName}: ${mappingNames.join(', ')}.`,
      { view: 'mapping', tabId }, requestedAt);
  }, [createAppNotification]);

  // First entry: build the first context tab from the LAST selected context
  // (remembered across launches), falling back to the kubeconfig current context.
  const loadKubeContexts = useCallback(async () => {
    setKubeError('');
    try {
      const [ctxs, settings] = await Promise.all([window.api.k8sContexts(), window.api.loadKubeContextSettings()]);
      setKubeContexts(ctxs);
      setKubeContextSettings(settings);
      const enabled = ctxs.filter((context) => settings[context.name]?.enabled !== false);
      if (enabled.length === 0) {
        setKubeError(ctxs.length ? 'All Kubernetes contexts are disabled in DeltaDot. Enable one from the context menu.' : 'No Kubernetes contexts found in your kubeconfig (~/.kube/config). Add a cluster and try again.');
        return;
      }
      const saved = await window.api.loadKubeContext().catch(() => null);
      const start = enabled.find((c) => c.name === saved) ?? enabled.find((c) => c.current) ?? enabled[0]!;
      await createKubeContextTab(start.name, true);
    } catch (err) {
      setKubeError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const refreshKubeContexts = useCallback(async () => {
    const discovered = await window.api.k8sContexts();
    const existingNames = new Set(kubeContexts.map((context) => context.name));
    const newContexts = discovered.filter((context) => !existingNames.has(context.name));
    if (newContexts.length === 0) return;
    const merged = [...kubeContexts, ...newContexts];
    setKubeContexts(merged);
    const enabled = merged.filter((context) => kubeContextSettings[context.name]?.enabled !== false);
    setKubeError(enabled.length ? '' : 'All Kubernetes contexts are disabled in DeltaDot. Enable one from the context menu.');
  }, [kubeContexts, kubeContextSettings]);

  const saveKubeContextSetting = useCallback(async (contextName: string, setting: KubeContextSettings[string]) => {
    const normalized = { ...setting, enabled: setting.enabled !== false, displayName: setting.displayName?.trim() || undefined };
    setKubeContextSettings((current) => ({ ...current, [contextName]: normalized }));
    try { await window.api.saveKubeContextSettings(contextName, normalized); }
    catch (err) {
      const persisted = await window.api.loadKubeContextSettings().catch(() => null);
      if (persisted) setKubeContextSettings(persisted);
      throw err;
    }
    if (setting.enabled === false) {
      const remainingContextTabs = kubeContextTabsRef.current.filter((tab) => tab.context !== contextName);
      const removedWorkloads = kubeWorkloadTabsRef.current.filter((tab) => tab.context === contextName);
      const remainingWorkloads = kubeWorkloadTabsRef.current.filter((tab) => tab.context !== contextName);
      kubeCompareRequestRef.current += 1;
      for (const tab of removedWorkloads) if (tab.mode === 'pod-logs') void window.api.k8sPodLogStreamStop(tab.id);
      setKubeContextTabs(remainingContextTabs);
      setKubeWorkloadTabs(remainingWorkloads);
      setKubeCompareTab((previous) => {
        if (!previous) return previous;
        const sides = previous.sides.filter((side) => side.context !== contextName);
        return sides.length >= 2 ? { ...previous, sides } : null;
      });
      const fallback = remainingContextTabs[0]?.id ?? remainingWorkloads[0]?.id ?? '';
      if (kubeActiveTabRef.current === 'compare') {
        if ((kubeCompareTabRef.current?.sides.filter((side) => side.context !== contextName).length ?? 0) < 2) activateKubeTabRef.current(fallback);
      } else if (kubeContextTabsRef.current.some((tab) => tab.id === kubeActiveTabRef.current && tab.context === contextName)
        || removedWorkloads.some((tab) => tab.id === kubeActiveTabRef.current)) activateKubeTabRef.current(fallback);
      const enabledCount = kubeContextsRef.current.filter((context) => context.name !== contextName && next[context.name]?.enabled !== false).length;
      setKubeError(enabledCount ? '' : 'All Kubernetes contexts are disabled in DeltaDot. Enable one from the context menu.');
    } else {
      setKubeError('');
    }
  }, []);

  // Open (or activate) a context in its own tab; remember it as the last selected context.
  const openKubeContextTab = useCallback(async (ctxName: string) => {
    await createKubeContextTab(ctxName, true);
    window.api.saveKubeContext(ctxName);
  }, []);

  const loadKubeContextTab = useCallback(async (tabId: string, changes: { namespace?: string; kind?: string; selectedResourceName?: string } = {}) => {
    const current = kubeContextTabsRef.current.find((tab) => tab.id === tabId);
    if (!current) return;
    const namespace = changes.namespace ?? current.namespace;
    const kind = changes.kind ?? current.kind;
    const priorDrilldown = current.podDrilldown;
    const preserveDrilldown = Boolean(priorDrilldown && kind === 'pods' && namespace === current.namespace);
    const drilldownRequestId = (kubePodDrilldownRequestRef.current[tabId] ?? 0) + 1;
    kubePodDrilldownRequestRef.current[tabId] = drilldownRequestId;
    const requestId = beginKubeResourceRequest(tabId);
    setKubeContextTabs((previous) => previous.map((tab) => tab.id === tabId ? {
      ...tab,
      namespace,
      kind,
      selected: 0,
      selectedResourceKeys: [],
      podDrilldown: preserveDrilldown && priorDrilldown
        ? { ...priorDrilldown, containers: [], containerStatuses: undefined, loading: true, error: '' }
        : undefined,
      loading: true,
      refreshing: false,
      error: '',
      resources: { ...tab.resources, kind, columns: [], items: [] },
    } : tab));

    try {
      const [resources, podResources] = await Promise.all([
        window.api.k8sResources(current.context, namespace, kind),
        kind === 'pods' ? Promise.resolve(null) : window.api.k8sResources(current.context, namespace, 'pods'),
      ]);
      if (!isCurrentKubeResourceRequest(tabId, requestId)) return;
      let refreshedDrilldown = preserveDrilldown ? priorDrilldown : undefined;
      if (preserveDrilldown && priorDrilldown) {
        const pod = resources.items.find((item) => item.name === priorDrilldown.podName && item.namespace === priorDrilldown.namespace);
        if (!pod) {
          refreshedDrilldown = {
            ...priorDrilldown, containers: [], containerStatuses: undefined, loading: false,
            error: `Pod ${priorDrilldown.podName} is no longer available in ${namespace}.`,
          };
        } else {
          let containerStatuses = pod.containerStatuses;
          try {
            const description = await window.api.k8sDescribeResource(current.context, pod.namespace, 'pods', pod.name);
            containerStatuses = containerStatusMap(description);
          } catch {
            // The fresh pod row still provides a usable container list.
          }
          if (!isCurrentKubeResourceRequest(tabId, requestId)
            || kubePodDrilldownRequestRef.current[tabId] !== drilldownRequestId) return;
          refreshedDrilldown = {
            ...priorDrilldown, containers: pod.containers ?? [], containerStatuses, loading: false, error: '',
          };
        }
      }
      if (!isCurrentKubeResourceRequest(tabId, requestId)
        || (preserveDrilldown && kubePodDrilldownRequestRef.current[tabId] !== drilldownRequestId)) return;
      setKubeContextTabs((previous) => previous.map((tab) => tab.id === tabId ? {
        ...tab,
        resources,
        selected: changes.selectedResourceName
          ? Math.max(0, resources.items.findIndex((item) => item.name === changes.selectedResourceName))
          : 0,
        podStatus: summarizeKubePods(podResources?.items ?? resources.items),
        podDrilldown: refreshedDrilldown,
        loading: false,
        refreshing: false,
        error: '',
      } : tab));
    } catch (error) {
      if (!isCurrentKubeResourceRequest(tabId, requestId)
        || (preserveDrilldown && kubePodDrilldownRequestRef.current[tabId] !== drilldownRequestId)) return;
      setKubeContextTabs((previous) => previous.map((tab) => tab.id === tabId ? {
        ...tab,
        loading: false,
        refreshing: false,
        error: error instanceof Error ? error.message : String(error),
        ...(preserveDrilldown && tab.podDrilldown ? { podDrilldown: { ...tab.podDrilldown, loading: false, error: error instanceof Error ? error.message : String(error) } } : {}),
      } : tab));
    }
  }, [beginKubeResourceRequest, isCurrentKubeResourceRequest]);

  const handleKubeTabNamespaceChange = useCallback((tabId: string, namespace: string) => {
    void loadKubeContextTab(tabId, { namespace });
  }, [loadKubeContextTab]);

  // A kind selection always starts with an empty table, even when the same kind is selected again.
  const handleKubeTabKindChange = useCallback((tabId: string, kind: string) => {
    void loadKubeContextTab(tabId, { kind });
  }, [loadKubeContextTab]);

  // Pod filters (combinable): owner kinds present in the list.
  const handleKubeTabPodFilterToggle = useCallback((tabId: string, category: string) => {
    setKubeContextTabs((prev) => prev.map((t) => t.id === tabId ? {
      ...t,
      podFilters: t.podFilters.includes(category) ? t.podFilters.filter((c) => c !== category) : [...t.podFilters, category],
      selected: 0,
    } : t));
  }, []);

  const handleKubeTabPodAgeFilterChange = useCallback((tabId: string, ageFilter: string) => {
    setKubeContextTabs((prev) => prev.map((t) => t.id === tabId ? {
      ...t, podAgeFilter: ageFilter, selected: 0,
    } : t));
  }, []);

  const handleKubeTabPodStatusFilterChange = useCallback((tabId: string, statusFilter: NonNullable<KubeContextTab['podStatusFilter']>) => {
    setKubeContextTabs((prev) => prev.map((t) => t.id === tabId ? { ...t, podStatusFilter: statusFilter, selected: 0 } : t));
  }, []);

  // Watch mode: toggle live polling of the tab's resource table.
  const handleKubeTabWatchToggle = useCallback((tabId: string, enabled: boolean) => {
    setKubeContextTabs((prev) => prev.map((t) => t.id === tabId ? { ...t, watch: enabled } : t));
    if (enabled) silentRefreshKubeTabRef.current(tabId); // update in place when watch starts
  }, []);
  // Watch interval in seconds (minimum 1).
  const handleKubeTabWatchInterval = useCallback((tabId: string, seconds: number) => {
    setKubeContextTabs((prev) => prev.map((t) => t.id === tabId ? { ...t, watchInterval: Math.max(1, seconds) } : t));
  }, []);

  const refreshKubeTab = useCallback((tabId: string) => {
    const tab = kubeContextTabsRef.current.find((t) => t.id === tabId);
    if (tab) handleKubeTabNamespaceChange(tabId, tab.namespace);
  }, [handleKubeTabNamespaceChange]);
  refreshKubeContextTabRef.current = refreshKubeTab;

  // Silent refresh for watch mode: update the table in place without the
  // loading state; keep the current list on transient errors.
  const silentRefreshKubeTab = useCallback(async (tabId: string) => {
    const tab = kubeContextTabsRef.current.find((t) => t.id === tabId);
    if (!tab || tab.loading) return;
    if (kubeResourceInFlightRef.current.has(tabId)) return;
    kubeResourceInFlightRef.current.add(tabId);
    const requestId = beginKubeResourceRequest(tabId);
    setKubeContextTabs((prev) => prev.map((t) => t.id === tabId ? {
      ...t,
      refreshing: true,
      resources: { ...t.resources, items: t.resources.items.map((item) => ({ ...item, loading: true })) },
    } : t));
    try {
      const [res, podRes] = await Promise.all([
        window.api.k8sResources(tab.context, tab.namespace, tab.kind),
        tab.kind === 'pods' ? Promise.resolve(null) : window.api.k8sResources(tab.context, tab.namespace, 'pods'),
      ]);
      if (!isCurrentKubeResourceRequest(tabId, requestId)) return;
      setKubeContextTabs((prev) => prev.map((t) => t.id === tabId ? {
        ...t,
        refreshing: false,
        resources: { ...res, items: res.items.map((item) => ({ ...item, loading: false })) },
        selectedResourceKeys: (t.selectedResourceKeys ?? []).filter((key) => res.items.some((item) => item.key === key)),
        podStatus: summarizeKubePods(podRes?.items ?? res.items),
        selected: res.items.length > 0 ? Math.min(t.selected, res.items.length - 1) : 0,
      } : t));
    } catch {
      if (!isCurrentKubeResourceRequest(tabId, requestId)) return;
      setKubeContextTabs((prev) => prev.map((t) => t.id === tabId ? {
        ...t,
        refreshing: false,
        resources: { ...t.resources, items: t.resources.items.map((item) => ({ ...item, loading: false })) },
      } : t));
    } finally {
      kubeResourceInFlightRef.current.delete(tabId);
    }
  }, [beginKubeResourceRequest, isCurrentKubeResourceRequest]);

  // Select a resource row inside the active context tab.
  const selectKubeDeployment = useCallback((i: number) => {
    setKubeContextTabs((prev) => prev.map((t) => t.id === kubeActiveTabRef.current ? { ...t, selected: i } : t));
  }, []);

  const toggleKubeSelectionMode = useCallback((tabId: string) => {
    setKubeContextTabs((prev) => prev.map((tab) => tab.id === tabId ? {
      ...tab,
      selectionMode: !tab.selectionMode,
      selectedResourceKeys: tab.selectionMode ? [] : (tab.selectedResourceKeys ?? []),
    } : tab));
  }, []);

  const toggleKubeResourceSelection = useCallback((tabId: string, key: string) => {
    setKubeContextTabs((prev) => prev.map((tab) => {
      if (tab.id !== tabId) return tab;
      const selected = new Set(tab.selectedResourceKeys ?? []);
      if (selected.has(key)) selected.delete(key); else selected.add(key);
      return { ...tab, selectedResourceKeys: [...selected] };
    }));
  }, []);

  const selectVisibleKubeResources = useCallback((tabId: string, keys: string[], checked: boolean) => {
    setKubeContextTabs((prev) => prev.map((tab) => {
      if (tab.id !== tabId) return tab;
      const selected = new Set(tab.selectedResourceKeys ?? []);
      for (const key of keys) if (checked) selected.add(key); else selected.delete(key);
      return { ...tab, selectedResourceKeys: [...selected] };
    }));
  }, []);

  const requestKubeBulkAction = useCallback((tabId: string, action: 'delete' | 'restart') => {
    const tab = kubeContextTabsRef.current.find((item) => item.id === tabId);
    if (!tab || (tab.kind !== 'pods' && tab.kind !== 'deployments')) return;
    if (action === 'restart' && tab.kind !== 'deployments') return;
    if (kubeContextSettingsRef.current[tab.context]?.environment === 'prod') {
      showStatus('Bulk actions are disabled for prod contexts.', true);
      return;
    }
    const selected = new Set(tab.selectedResourceKeys ?? []);
    const targets = tab.resources.items.filter((item) => selected.has(item.key)).map((item) => ({
      key: item.key,
      name: item.name,
      namespace: item.namespace,
    }));
    if (targets.length === 0) return;
    setKubeBulkConfirm({
      action,
      context: tab.context,
      kind: tab.kind,
      kindLabel: KUBE_RESOURCE_OPTIONS.find((option) => option.id === tab.kind)?.label ?? tab.kind,
      tabId,
      targets,
    });
  }, [showStatus]);

  const setKubeActionRowsLoading = useCallback((tabId: string, kind: string, keys: string[], loading: boolean) => {
    const keySet = new Set(keys);
    setKubeContextTabs((previous) => previous.map((tab) => tab.id === tabId && tab.kind === kind ? {
      ...tab,
      resources: { ...tab.resources, items: tab.resources.items.map((item) => keySet.has(item.key) ? { ...item, loading } : item) },
    } : tab));
  }, []);

  const updateKubeRowsAfterAction = useCallback((tabId: string, kind: string, pendingKeys: string[], deletedKeys: string[], deploymentDetails: Map<string, KubeDeploymentDetail>) => {
    const pendingSet = new Set(pendingKeys);
    const deletedSet = new Set(deletedKeys);
    setKubeContextTabs((previous) => previous.map((tab) => {
      if (tab.id !== tabId || tab.kind !== kind) return tab;
      let removedBeforeSelection = 0;
      const items = tab.resources.items.flatMap((item, index) => {
        if (deletedSet.has(item.key)) {
          if (index < tab.selected) removedBeforeSelection += 1;
          return [];
        }
        const detail = deploymentDetails.get(item.key);
        return [{
          ...item,
          ...(pendingSet.has(item.key) ? { loading: false } : {}),
          ...(detail ? {
            updatedAt: detail.lastUpdated || item.updatedAt,
            cells: {
              ...item.cells,
              ready: `${detail.ready}/${detail.replicas}`,
              image: detail.containers[0]?.image ?? item.cells.image ?? '',
              strategy: detail.strategyType ?? item.cells.strategy ?? '',
            },
          } : {}),
        }];
      });
      const selectedResourceKeys = (tab.selectedResourceKeys ?? []).filter((key) => !deletedSet.has(key));
      return {
        ...tab,
        resources: { ...tab.resources, items },
        selectedResourceKeys,
        selected: items.length ? Math.min(Math.max(0, tab.selected - removedBeforeSelection), items.length - 1) : 0,
        ...(kind === 'pods' ? { podStatus: summarizeKubePods(items) } : {}),
      };
    }));
  }, []);

  const confirmKubeBulkAction = useCallback(async () => {
    const action = kubeBulkConfirm;
    if (!action) return;
    if (kubeContextSettingsRef.current[action.context]?.environment === 'prod') {
      setKubeBulkConfirm(null);
      showStatus('Bulk actions are disabled for prod contexts.', true);
      return;
    }
    setKubeBulkConfirm(null);
    const targetKeys = action.targets.map((target) => target.key);
    setKubeActionRowsLoading(action.tabId, action.kind, targetKeys, true);
    const completed: string[] = [];
    const failures: Array<{ target: string; message: string }> = [];
    for (const target of action.targets) {
      try {
        if (action.action === 'delete') {
          await window.api.k8sDeleteResource(action.context, target.namespace, action.kind, target.name);
        } else {
          await window.api.k8sRestartDeployment(action.context, target.namespace, target.name);
        }
        completed.push(target.key);
      } catch (err) {
        failures.push({ target: `${target.namespace ? `${target.namespace}/` : ''}${target.name}`, message: err instanceof Error ? err.message : String(err) });
      }
    }
    const deletedKeys = action.action === 'delete' ? completed : [];
    const deploymentDetails = new Map<string, KubeDeploymentDetail>();
    if (action.action === 'restart') {
      await Promise.all(action.targets.filter((target) => completed.includes(target.key)).map(async (target) => {
        try {
          const detail = await window.api.k8sDeploymentDetail(action.context, target.namespace, target.name);
          deploymentDetails.set(target.key, detail);
        } catch {
          // Keep the existing row values if its targeted detail read fails.
        }
      }));
    }
    updateKubeRowsAfterAction(action.tabId, action.kind, targetKeys, deletedKeys, deploymentDetails);
    setKubeContextTabs((prev) => prev.map((tab) => tab.id === action.tabId
      ? { ...tab, selectionMode: false, selectedResourceKeys: [] }
      : tab));
    const operation = action.action === 'delete' ? 'deleted' : 'restarted';
    const failureByTarget = new Map(failures.map((failure) => [failure.target, failure.message]));
    const results = action.targets.map((target) => {
      const label = `${target.namespace ? `${target.namespace}/` : ''}${target.name}`;
      const failure = failureByTarget.get(label);
      return failure ? `Failed · ${label}: ${failure}` : `Success · ${label} ${operation}`;
    });
    showStatus(`${completed.length} ${operation}; ${failures.length} failed.\n${results.join('\n')}`, failures.length > 0);
  }, [kubeBulkConfirm, setKubeActionRowsLoading, showStatus, updateKubeRowsAfterAction]);

  const requestKubeRestart = useCallback((all: boolean) => {
    const tab = kubeContextTabsRef.current.find((t) => t.id === kubeActiveTabRef.current);
    if (!tab || tab.kind !== 'deployments') return;
    const productionGuard = kubeContextSettingsRef.current[tab.context]?.environment === 'prod';
    if (all && productionGuard) {
      showStatus('Restart all deployments is disabled for prod contexts.', true);
      return;
    }
    const row = tab.resources.items[tab.selected];
    if (!all && !row) return;
    setKubeConfirm({
      type: all ? 'all-deployments' : 'deployment',
      productionGuard,
      context: tab.context,
      namespace: tab.namespace,
      name: row?.name,
      tabId: tab.id,
    });
  }, [showStatus]);

  const requestKubeRestartAt = useCallback((index: number, all: boolean) => {
    const tab = kubeContextTabsRef.current.find((t) => t.id === kubeActiveTabRef.current);
    if (!tab || tab.kind !== 'deployments') return;
    const productionGuard = kubeContextSettingsRef.current[tab.context]?.environment === 'prod';
    if (all && productionGuard) {
      showStatus('Restart all deployments is disabled for prod contexts.', true);
      return;
    }
    const row = tab.resources.items[index];
    if (!all && !row) return;
    setKubeConfirm({
      type: all ? 'all-deployments' : 'deployment',
      productionGuard,
      context: tab.context,
      namespace: tab.namespace,
      name: row?.name,
      tabId: tab.id,
    });
  }, [showStatus]);

  const confirmKubeRestart = useCallback(async (typedName?: string) => {
    const action = kubeConfirm;
    if (!action) return;
    if (action.productionGuard && (action.type === 'all-deployments' || typedName !== action.name)) return;
    setKubeConfirm(null);
    const tab = kubeContextTabsRef.current.find((item) => item.id === action.tabId);
    const kind = action.kind ?? tab?.kind;
    const targets = tab && kind ? tab.resources.items.filter((item) => {
      if (action.type === 'all-deployments') return !action.namespace || action.namespace === '*' || item.namespace === action.namespace;
      return item.name === action.name && item.namespace === action.namespace;
    }) : [];
    const targetKeys = targets.map((item) => item.key);
    if (kind && targetKeys.length) setKubeActionRowsLoading(action.tabId, kind, targetKeys, true);
    try {
      if (action.type === 'delete-resource' && action.name && action.kind) {
        await window.api.k8sDeleteResource(action.context, action.namespace, action.kind as any, action.name);
        updateKubeRowsAfterAction(action.tabId, kind ?? action.kind, targetKeys, targetKeys, new Map());
        showStatus(`Deleted ${action.kindLabel?.toLowerCase() ?? 'resource'} ${action.name}`);
      } else if (action.type === 'deployment' && action.name) {
        await window.api.k8sRestartDeployment(action.context, action.namespace, action.name);
        const details = new Map<string, KubeDeploymentDetail>();
        const target = targets[0];
        if (target) {
          try {
            details.set(target.key, await window.api.k8sDeploymentDetail(action.context, target.namespace, target.name));
          } catch {
            // Preserve the current row values if the targeted detail read fails.
          }
        }
        updateKubeRowsAfterAction(action.tabId, kind ?? 'deployments', targetKeys, [], details);
        showStatus(`Restart requested for ${action.name}`);
      } else {
        const result = await window.api.k8sRestartAllDeployments(action.context, action.namespace);
        const details = new Map<string, KubeDeploymentDetail>();
        await Promise.all(targets.map(async (target) => {
          try {
            details.set(target.key, await window.api.k8sDeploymentDetail(action.context, target.namespace, target.name));
          } catch {
            // Preserve the current row values if the targeted detail read fails.
          }
        }));
        updateKubeRowsAfterAction(action.tabId, kind ?? 'deployments', targetKeys, [], details);
        showStatus(`Restart requested for ${result.count}; ${result.failures.length} failed`, result.failures.length > 0);
      }
    } catch (err) {
      if (kind && targetKeys.length) updateKubeRowsAfterAction(action.tabId, kind, targetKeys, [], new Map());
      showStatus(err instanceof Error ? err.message : String(err), true);
    }
  }, [kubeConfirm, setKubeActionRowsLoading, showStatus, updateKubeRowsAfterAction]);

  const requestKubeResourceDelete = useCallback(() => {
    const tab = kubeContextTabsRef.current.find((t) => t.id === kubeActiveTabRef.current);
    if (!tab || !KUBE_RESOURCE_OPTIONS.some((option) => option.id === tab.kind)) return;
    const row = tab.resources.items[tab.selected];
    if (!row) return;
    const kindLabel = KUBE_RESOURCE_OPTIONS.find((option) => option.id === tab.kind)?.label ?? tab.kind;
    setKubeConfirm({ type: 'delete-resource', productionGuard: kubeContextSettingsRef.current[tab.context]?.environment === 'prod', context: tab.context, namespace: row.namespace, name: row.name, kind: tab.kind, kindLabel, tabId: tab.id });
  }, []);

  const requestKubeResourceDeleteAt = useCallback((index: number) => {
    const tab = kubeContextTabsRef.current.find((t) => t.id === kubeActiveTabRef.current);
    if (!tab || !KUBE_RESOURCE_OPTIONS.some((option) => option.id === tab.kind)) return;
    const row = tab.resources.items[index];
    if (!row) return;
    const kindLabel = KUBE_RESOURCE_OPTIONS.find((option) => option.id === tab.kind)?.label ?? tab.kind;
    setKubeConfirm({ type: 'delete-resource', productionGuard: kubeContextSettingsRef.current[tab.context]?.environment === 'prod', context: tab.context, namespace: row.namespace, name: row.name, kind: tab.kind, kindLabel, tabId: tab.id });
  }, []);

  const copyKubeResourceAt = useCallback((index: number, qualified: boolean) => {
    const tab = kubeContextTabsRef.current.find((t) => t.id === kubeActiveTabRef.current);
    const row = tab?.resources.items[index];
    if (!tab || !row) return;
    const value = qualified && row.namespace ? `${row.namespace}/${row.name}` : row.name;
    navigator.clipboard.writeText(value).then(() => showStatus(`${value} copied`)).catch(() => showStatus('Unable to copy resource name', true));
  }, [showStatus]);

  const describeKubeSelection = useCallback(async () => {
    const tab = kubeContextTabsRef.current.find((t) => t.id === kubeActiveTabRef.current);
    if (!tab || !KUBE_RESOURCE_OPTIONS.some((option) => option.id === tab.kind)) return;
    const row = tab.resources.items[tab.selected];
    if (!row) return;
    const kindLabel = KUBE_RESOURCE_OPTIONS.find((option) => option.id === tab.kind)?.label ?? tab.kind;
    const qualifiedName = row.namespace ? `${row.namespace}/${row.name}` : row.name;
    setKubeDescription({ title: `${kindLabel.replace(/s$/, '')} ${qualifiedName}`, json: '', query: '' });
    try {
      const json = await window.api.k8sDescribeResource(tab.context, row.namespace, tab.kind as KubeResourceKind, row.name);
      setKubeDescription((prev) => prev ? { ...prev, json } : prev);
    } catch (err) {
      setKubeDescription((prev) => prev ? { ...prev, error: err instanceof Error ? err.message : String(err) } : prev);
    }
  }, []);

  const describeKubeResourceAt = useCallback(async (index: number) => {
    const tab = kubeContextTabsRef.current.find((t) => t.id === kubeActiveTabRef.current);
    if (!tab || !KUBE_RESOURCE_OPTIONS.some((option) => option.id === tab.kind)) return;
    const row = tab.resources.items[index];
    if (!row) return;
    const kindLabel = KUBE_RESOURCE_OPTIONS.find((option) => option.id === tab.kind)?.label ?? tab.kind;
    const qualifiedName = row.namespace ? `${row.namespace}/${row.name}` : row.name;
    setKubeDescription({ title: `${kindLabel.replace(/s$/, '')} ${qualifiedName}`, json: '', query: '' });
    try {
      const json = await window.api.k8sDescribeResource(tab.context, row.namespace, tab.kind as KubeResourceKind, row.name);
      setKubeDescription((prev) => prev ? { ...prev, json } : prev);
    } catch (err) {
      setKubeDescription((prev) => prev ? { ...prev, error: err instanceof Error ? err.message : String(err) } : prev);
    }
  }, []);

  const viewKubeResourceAt = useCallback(async (index: number): Promise<KubeDeploymentDetail | string | null> => {
    const tab = kubeContextTabsRef.current.find((t) => t.id === kubeActiveTabRef.current);
    const row = tab?.resources.items[index];
    if (!tab || !row) return null;
    if (tab.kind === 'deployments') return window.api.k8sDeploymentDetail(tab.context, row.namespace, row.name);
    return window.api.k8sDescribeResource(tab.context, row.namespace, tab.kind as KubeResourceKind, row.name);
  }, []);

  const loadKubeWorkloadTab = useCallback(async (workload: KubeWorkloadTab) => {
    if (workload.mode === 'pod-logs') return;
    const requestId = (kubeWorkloadRequestRef.current[workload.id] ?? 0) + 1;
    kubeWorkloadRequestRef.current[workload.id] = requestId;
    setKubeWorkloadTabs((previous) => previous.map((tab) => tab.id === workload.id ? {
      ...tab,
      detail: null,
      pods: null,
      containers: workload.mode === 'pod-containers' ? [] : tab.containers,
      loading: true,
      podsLoading: workload.mode !== 'pod-containers',
      error: '',
    } : tab));

    try {
      if (workload.mode === 'pod-containers') {
        const pods = await window.api.k8sResources(workload.context, workload.namespace, 'pods');
        if (kubeWorkloadRequestRef.current[workload.id] !== requestId) return;
        const pod = pods.items.find((item) => item.name === workload.name);
        if (!pod) throw new Error(`Pod ${workload.name} was not found in ${workload.context}/${workload.namespace}.`);
        setKubeWorkloadTabs((previous) => previous.map((tab) => tab.id === workload.id ? {
          ...tab,
          containers: pod.containers ?? [],
          selectedContainer: Math.min(tab.selectedContainer ?? 0, Math.max(0, (pod.containers?.length ?? 1) - 1)),
          loading: false,
          podsLoading: false,
          error: '',
        } : tab));
        return;
      }

      const [detail, pods] = await Promise.all([
        window.api.k8sDeploymentDetail(workload.context, workload.namespace, workload.name),
        window.api.k8sDeploymentPods(workload.context, workload.namespace, workload.name),
      ]);
      if (kubeWorkloadRequestRef.current[workload.id] !== requestId) return;
      setKubeWorkloadTabs((previous) => previous.map((tab) => tab.id === workload.id ? {
        ...tab, detail, pods, loading: false, podsLoading: false, error: '',
      } : tab));
    } catch (error) {
      if (kubeWorkloadRequestRef.current[workload.id] !== requestId) return;
      setKubeWorkloadTabs((previous) => previous.map((tab) => tab.id === workload.id ? {
        ...tab, detail: null, pods: null, loading: false, podsLoading: false,
        error: error instanceof Error ? error.message : String(error),
      } : tab));
    }
  }, []);

  // Open a deployment in its own workload tab (reuses the tab if already open).
  const openKubeWorkload = useCallback(async (i: number) => {
    const tab = kubeContextTabsRef.current.find((t) => t.id === kubeActiveTabRef.current) ?? kubeContextTabsRef.current[0];
    const row = tab?.resources.items[i];
    if (!tab || !row || tab.kind !== 'deployments') return;
    setKubeContextTabs((prev) => prev.map((t) => t.id === tab.id ? { ...t, selected: i } : t));
    const id = `${row.namespace}/${row.name}`;
    const existing = kubeWorkloadTabsRef.current.find((t) => t.id === id);
    if (existing) {
      setKubeActiveTab(id);
      void loadKubeWorkloadTab(existing);
      return;
    }
    const newTab: KubeWorkloadTab = {
      id, context: tab.context, name: row.name, namespace: row.namespace, mode: 'deployment',
      detail: null, pods: null, selectedPod: 0, loading: true, podsLoading: true,
    };
    setKubeWorkloadTabs((prev) => [...prev, newTab]);
    setKubeActiveTab(id);
    void loadKubeWorkloadTab(newTab);
  }, [loadKubeWorkloadTab]);

  const openKubeContextPod = useCallback(async (i: number) => {
    const tab = kubeContextTabsRef.current.find((t) => t.id === kubeActiveTabRef.current);
    const pod = tab?.resources.items[i];
    if (!tab || !pod || tab.kind !== 'pods') return;
    const requestId = (kubePodDrilldownRequestRef.current[tab.id] ?? 0) + 1;
    kubePodDrilldownRequestRef.current[tab.id] = requestId;
    setKubeContextTabs((prev) => prev.map((t) => t.id === tab.id ? {
      ...t,
      podDrilldown: {
        podName: pod.name,
        namespace: pod.namespace,
        containers: pod.containers ?? [],
        containerStatuses: pod.containerStatuses,
        selectedContainer: 0,
      },
    } : t));
    setKubeActiveTab(tab.id);
    try {
      const json = await window.api.k8sDescribeResource(tab.context, pod.namespace, 'pods', pod.name);
      if (kubePodDrilldownRequestRef.current[tab.id] !== requestId) return;
      const statuses = containerStatusMap(json);
      setKubeContextTabs((prev) => prev.map((t) => t.id === tab.id && t.podDrilldown?.podName === pod.name
        ? { ...t, podDrilldown: { ...t.podDrilldown, containerStatuses: statuses } }
        : t));
    } catch {
      // The container list remains usable even when status lookup is unavailable.
    }
  }, []);

  const selectKubeContextContainer = useCallback((i: number) => {
    setKubeContextTabs((prev) => prev.map((t) => t.id === kubeActiveTabRef.current && t.podDrilldown ? {
      ...t, podDrilldown: { ...t.podDrilldown, selectedContainer: i },
    } : t));
  }, []);

  const openKubeContextContainerLogs = useCallback(async (i?: number) => {
    const tab = kubeContextTabsRef.current.find((t) => t.id === kubeActiveTabRef.current);
    const drilldown = tab?.podDrilldown;
    if (!tab || !drilldown) return;
    const container = drilldown.containers[i ?? drilldown.selectedContainer];
    if (!container) return;
    const id = `${tab.context}/${drilldown.namespace}/${drilldown.podName}/${container}/logs`;
    const existing = kubeWorkloadTabsRef.current.find((t) => t.id === id);
    if (existing) {
      setKubeWorkloadTabs((prev) => prev.map((t) => t.id === id ? { ...t, sourceTabId: tab.id } : t));
      setKubeActiveTab(id);
      return;
    }
    const logTab: KubeWorkloadTab = {
      id, sourceTabId: tab.id, context: tab.context, name: drilldown.podName, namespace: drilldown.namespace,
      label: `logs · ${container}`, mode: 'pod-logs', detail: null, container, logs: '', watch: false, watchInterval: 2, wrap: false, loading: true, logsLoading: true,
    };
    setKubeWorkloadTabs((prev) => [...prev, logTab]);
    setKubeActiveTab(id);
    try {
      const result = await window.api.k8sPodLogs(tab.context, drilldown.namespace, drilldown.podName, container, KUBE_LOG_INITIAL_LINES + 1);
      const { logs, hasMore } = prepareInitialKubeLogWindow(result);
      kubeLogSnapshotsRef.current[id] = logs;
      setKubeWorkloadTabs((prev) => prev.map((t) => t.id === id ? { ...t, logs, logsHasMore: hasMore, loading: false, logsLoading: false } : t));
    } catch (err) {
      setKubeWorkloadTabs((prev) => prev.map((t) => t.id === id ? { ...t, loading: false, logsLoading: false, error: err instanceof Error ? err.message : String(err) } : t));
    }
  }, []);

  const closeKubePodDrilldown = useCallback(() => {
    const tabId = kubeActiveTabRef.current;
    kubePodDrilldownRequestRef.current[tabId] = (kubePodDrilldownRequestRef.current[tabId] ?? 0) + 1;
    setKubeContextTabs((prev) => prev.map((t) => t.id === tabId ? { ...t, podDrilldown: undefined } : t));
  }, []);

  const toggleKubeLogWatch = useCallback((enabled: boolean) => {
    const tab = kubeWorkloadTabsRef.current.find((t) => t.id === kubeActiveTabRef.current && t.mode === 'pod-logs');
    if (!tab) return;
    if (typeof window.api.k8sPodLogStreamStart !== 'function' || typeof window.api.k8sPodLogStreamStop !== 'function') {
      setKubeWorkloadTabs((prev) => prev.map((t) => t.id === tab.id ? { ...t, watch: false, error: 'Log streaming API is unavailable. Fully restart DeltaDot to reload the app bridge.' } : t));
      return;
    }
    if (!enabled) {
      kubeLogRetryCountsRef.current.delete(tab.id);
      const retryTimer = kubeLogRetryTimersRef.current.get(tab.id);
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      kubeLogRetryTimersRef.current.delete(tab.id);
    } else {
      kubeLogRetryCountsRef.current.delete(tab.id);
    }
    setKubeWorkloadTabs((prev) => prev.map((t) => t.id === tab.id ? { ...t, watch: enabled, streamStatus: enabled ? 'connecting' : 'stopped', error: enabled ? t.error : '' } : t));
    if (enabled) {
      void window.api.k8sPodLogStreamStart(tab.id, tab.context, tab.namespace, tab.name, tab.container)
        .then(() => {
          setKubeWorkloadTabs((prev) => prev.map((t) => t.id === tab.id && t.watch ? { ...t, streamStatus: 'connected', error: '' } : t));
        })
        .catch((err) => {
          setKubeWorkloadTabs((prev) => prev.map((t) => t.id === tab.id ? { ...t, watch: false, streamStatus: 'error', error: err instanceof Error ? err.message : String(err) } : t));
        });
    } else {
      void window.api.k8sPodLogStreamStop(tab.id);
    }
  }, []);

  const toggleKubeLogWrap = useCallback((enabled: boolean) => {
    setKubeWorkloadTabs((prev) => prev.map((t) => t.id === kubeActiveTabRef.current ? { ...t, wrap: enabled } : t));
  }, []);


  const refreshKubeLogs = useCallback(async () => {
    const tab = kubeWorkloadTabsRef.current.find((t) => t.id === kubeActiveTabRef.current && t.mode === 'pod-logs');
    if (!tab || !tab.container) return;
    setKubeWorkloadTabs((prev) => prev.map((t) => t.id === tab.id ? { ...t, logsRefreshing: true } : t));
    try {
      const logs = await window.api.k8sPodLogs(tab.context, tab.namespace, tab.name, tab.container, KUBE_LOG_INITIAL_LINES);
      const previousSnapshot = kubeLogSnapshotsRef.current[tab.id] ?? '';
      const wasCleared = kubeClearedLogsRef.current.has(tab.id);
      const incoming = wasCleared ? getKubeLogDelta(previousSnapshot, logs) : logs;
      kubeLogSnapshotsRef.current[tab.id] = logs;
      setKubeWorkloadTabs((prev) => prev.map((t) => t.id === tab.id
        ? { ...t, logs: mergeKubeLogSnapshot(t.logs ?? '', incoming), error: '', logsRefreshing: false }
        : t));
    } catch (err) {
      setKubeWorkloadTabs((prev) => prev.map((t) => t.id === tab.id ? { ...t, logsRefreshing: false, error: err instanceof Error ? err.message : String(err) } : t));
    }
  }, []);

  const loadPreviousKubeLogs = useCallback(async () => {
    const tab = kubeWorkloadTabsRef.current.find((item) => item.id === kubeActiveTabRef.current && item.mode === 'pod-logs');
    if (!tab?.container || tab.logsLoadingPrevious || !tab.logsHasMore) return;
    const currentLineCount = getKubeLogLines(tab.logs ?? '').length;
    const targetLineCount = currentLineCount + KUBE_LOG_PAGE_LINES;
    setKubeWorkloadTabs((previous) => previous.map((item) => item.id === tab.id ? { ...item, logsLoadingPrevious: true } : item));
    try {
      const result = await window.api.k8sPodLogs(tab.context, tab.namespace, tab.name, tab.container, targetLineCount + 1);
      const resultLines = getKubeLogLines(result);
      const olderWindow = resultLines.slice(-targetLineCount).join('\n');
      const hasMore = resultLines.length > targetLineCount;
      const latestSnapshot = kubeLogSnapshotsRef.current[tab.id] ?? tab.logs ?? '';
      const logs = mergeKubeLogSnapshot(olderWindow, latestSnapshot);
      kubeLogSnapshotsRef.current[tab.id] = logs;
      setKubeWorkloadTabs((previous) => previous.map((item) => item.id === tab.id
        ? { ...item, logs, logsHasMore: hasMore, logsExpanded: true, logsLoadingPrevious: false, error: '' }
        : item));
    } catch (error) {
      setKubeWorkloadTabs((previous) => previous.map((item) => item.id === tab.id
        ? { ...item, logsLoadingPrevious: false, error: error instanceof Error ? error.message : String(error) }
        : item));
    }
  }, []);

  const downloadKubeLogs = useCallback(async (mode: 'visible' | 'entire', logContent: string) => {
    const tab = kubeWorkloadTabsRef.current.find((t) => t.id === kubeActiveTabRef.current && t.mode === 'pod-logs');
    if (!tab || !tab.container) return;
    try {
      const content = mode === 'entire'
        ? await window.api.k8sPodLogs(tab.context, tab.namespace, tab.name, tab.container, undefined)
        : logContent;
      const safe = `${tab.namespace}-${tab.name}-${tab.container}`.replace(/[^a-zA-Z0-9._-]+/g, '-');
      const savedPath = await window.api.saveK8sLogs(`${safe}.log`, content);
      if (savedPath) showStatusRef.current(`Logs saved to ${savedPath}`);
    } catch (err) {
      showStatusRef.current(err instanceof Error ? err.message : String(err), true);
    }
  }, []);

  const clearKubeLogs = useCallback(() => {
    const tabId = kubeActiveTabRef.current;
    kubeClearedLogsRef.current.add(tabId);
    setKubeWorkloadTabs((prev) => prev.map((t) => t.id === tabId && t.mode === 'pod-logs'
      ? { ...t, logs: '', error: '', logsRefreshing: false }
      : t));
  }, []);

  const selectKubeWorkloadPod = useCallback((workloadId: string, i: number) => {
    setKubeWorkloadTabs((prev) => prev.map((t) => t.id === workloadId ? { ...t, selectedPod: i } : t));
  }, []);

  const selectKubeWorkloadContainer = useCallback((workloadId: string, i: number) => {
    setKubeWorkloadTabs((prev) => prev.map((t) => t.id === workloadId ? { ...t, selectedContainer: i } : t));
  }, []);

  const openKubePodContainers = useCallback(async (workloadId: string, i?: number) => {
    const workload = kubeWorkloadTabsRef.current.find((t) => t.id === workloadId);
    if (!workload?.pods?.items.length) return;
    const index = i ?? workload.selectedPod ?? 0;
    const pod = workload.pods.items[index];
    if (!pod) return;
    const container = pod.containers?.[0];
    const id = `${workload.context}/${pod.namespace}/${pod.name}/logs`;
    const existing = kubeWorkloadTabsRef.current.find((t) => t.id === id);
    if (existing) {
      setKubeWorkloadTabs((prev) => prev.map((t) => t.id === id ? { ...t, sourceTabId: workloadId } : t));
      setKubeActiveTab(id);
      return;
    }
    const logTab: KubeWorkloadTab = {
      id, sourceTabId: workloadId, context: workload.context, name: pod.name, namespace: pod.namespace,
      label: container ? `logs · ${container}` : 'logs',
      mode: 'pod-logs', detail: null, container, label: container ? `logs · ${container}` : 'logs', logs: '', watch: false, watchInterval: 2, wrap: false, loading: true, logsLoading: true,
    };
    setKubeWorkloadTabs((prev) => [...prev, logTab]);
    setKubeActiveTab(id);
    try {
      const result = await window.api.k8sPodLogs(workload.context, pod.namespace, pod.name, container, KUBE_LOG_INITIAL_LINES + 1);
      const { logs, hasMore } = prepareInitialKubeLogWindow(result);
      kubeLogSnapshotsRef.current[id] = logs;
      setKubeWorkloadTabs((prev) => prev.map((t) => t.id === id ? { ...t, logs, logsHasMore: hasMore, loading: false, logsLoading: false } : t));
    } catch (err) {
      setKubeWorkloadTabs((prev) => prev.map((t) => t.id === id ? { ...t, loading: false, logsLoading: false, error: err instanceof Error ? err.message : String(err) } : t));
    }
  }, []);

  const openKubeContainerLogs = useCallback(async (containerTabId: string, i?: number) => {
    const containerTab = kubeWorkloadTabsRef.current.find((t) => t.id === containerTabId);
    if (!containerTab?.containers?.length) return;
    const container = containerTab.containers[i ?? containerTab.selectedContainer ?? 0];
    if (!container) return;
    const id = `${containerTab.context}/${containerTab.namespace}/${containerTab.name}/${container}/logs`;
    const existing = kubeWorkloadTabsRef.current.find((t) => t.id === id);
    if (existing) {
      setKubeWorkloadTabs((prev) => prev.map((t) => t.id === id ? { ...t, sourceTabId: containerTabId } : t));
      setKubeActiveTab(id);
      return;
    }
    const logTab: KubeWorkloadTab = {
      id, sourceTabId: containerTabId, context: containerTab.context, name: containerTab.name, namespace: containerTab.namespace,
      mode: 'pod-logs', detail: null, container, logs: '', watch: false, watchInterval: 2, wrap: false, loading: true, logsLoading: true,
    };
    setKubeWorkloadTabs((prev) => [...prev, logTab]);
    setKubeActiveTab(id);
    try {
      const result = await window.api.k8sPodLogs(containerTab.context, containerTab.namespace, containerTab.name, container, KUBE_LOG_INITIAL_LINES + 1);
      const { logs, hasMore } = prepareInitialKubeLogWindow(result);
      kubeLogSnapshotsRef.current[id] = logs;
      setKubeWorkloadTabs((prev) => prev.map((t) => t.id === id ? { ...t, logs, logsHasMore: hasMore, loading: false, logsLoading: false } : t));
    } catch (err) {
      setKubeWorkloadTabs((prev) => prev.map((t) => t.id === id ? { ...t, loading: false, logsLoading: false, error: err instanceof Error ? err.message : String(err) } : t));
    }
  }, []);

  const openDashboardKubeLogs = useCallback(async (entry: KubeActivityEntry) => {
    setView('k8s');
    setKubeError('');
    const namespace = entry.namespace || 'default';
    const id = `${entry.context}/${namespace}/${entry.name}/logs/dashboard-${Date.now()}`;
    const sourceTabId = kubeContextTabsRef.current.find((tab) => tab.context === entry.context)?.id
      ?? kubeContextTabsRef.current[0]?.id;
    const pendingLogTab: KubeWorkloadTab = {
      id, sourceTabId, context: entry.context, name: entry.name, namespace,
      label: 'logs', mode: 'pod-logs', detail: null, container: undefined,
      logs: '', watch: false, watchInterval: 2, wrap: false, loading: true, logsLoading: true,
    };
    setKubeWorkloadTabs((previous) => [...previous, pendingLogTab]);
    setKubeActiveTab(id);
    try {
      const pods = entry.kind === 'Deployment'
        ? await window.api.k8sDeploymentPods(entry.context, namespace, entry.name)
        : await window.api.k8sResources(entry.context, namespace, 'pods');
      const pod = entry.kind === 'Pod' ? pods.items.find((item) => item.name === entry.name) : pods.items[0];
      const container = pod?.containers?.[0];
      if (!pod || !container) {
        showStatusRef.current(`No container is available for pod ${entry.name}.`, true);
        setKubeWorkloadTabs((previous) => previous.map((tab) => tab.id === id ? { ...tab, loading: false, logsLoading: false, error: `No container is available for pod ${entry.name}.` } : tab));
        return;
      }
      setKubeWorkloadTabs((previous) => previous.map((tab) => tab.id === id ? { ...tab, name: pod.name, namespace: pod.namespace, label: `logs · ${container}`, container } : tab));
      const result = await window.api.k8sPodLogs(entry.context, pod.namespace, pod.name, container, KUBE_LOG_INITIAL_LINES + 1);
      const { logs, hasMore } = prepareInitialKubeLogWindow(result);
      kubeLogSnapshotsRef.current[id] = logs;
      setKubeWorkloadTabs((previous) => previous.map((tab) => tab.id === id ? { ...tab, logs, logsHasMore: hasMore, loading: false, logsLoading: false } : tab));
    } catch (error) {
      showStatusRef.current(error instanceof Error ? error.message : String(error), true);
    }
  }, []);

  const openDashboardKubeDetail = useCallback(async (entry: KubeActivityEntry) => {
    setView('k8s');
    setKubeError('');
    const namespace = entry.namespace || 'default';
    let activeRequest: { id: string; requestId: number } | undefined;
    try {
      if (entry.kind === 'Deployment') {
        const id = `${namespace}/${entry.name}/dashboard-${Date.now()}`;
        const requestId = (kubeWorkloadRequestRef.current[id] ?? 0) + 1;
        kubeWorkloadRequestRef.current[id] = requestId;
        activeRequest = { id, requestId };
        const pendingWorkload: KubeWorkloadTab = {
          id, context: entry.context, name: entry.name, namespace, mode: 'deployment',
          detail: null, pods: null, selectedPod: 0, loading: true, podsLoading: true,
        };
        setKubeWorkloadTabs((previous) => [...previous, pendingWorkload]);
        setKubeActiveTab(id);
        const [detail, pods] = await Promise.all([
          window.api.k8sDeploymentDetail(entry.context, namespace, entry.name),
          window.api.k8sDeploymentPods(entry.context, namespace, entry.name),
        ]);
        if (kubeWorkloadRequestRef.current[id] !== requestId) return;
        const workload: KubeWorkloadTab = {
          id, context: entry.context, name: entry.name, namespace, mode: 'deployment',
          detail, pods, selectedPod: 0, loading: false, podsLoading: false,
        };
        setKubeWorkloadTabs((previous) => previous.map((tab) => tab.id === id ? workload : tab));
        return;
      }
      const id = `${entry.context}/${namespace}/${entry.name}/containers/dashboard-${Date.now()}`;
      const requestId = (kubeWorkloadRequestRef.current[id] ?? 0) + 1;
      kubeWorkloadRequestRef.current[id] = requestId;
      activeRequest = { id, requestId };
      const pendingPodTab: KubeWorkloadTab = {
        id, context: entry.context, name: entry.name, namespace,
        mode: 'pod-containers', detail: null, containers: [], selectedContainer: 0, loading: true,
      };
      setKubeWorkloadTabs((previous) => [...previous, pendingPodTab]);
      setKubeActiveTab(id);
      const pods = await window.api.k8sResources(entry.context, namespace, 'pods');
      if (kubeWorkloadRequestRef.current[id] !== requestId) return;
      const pod = pods.items.find((item) => item.name === entry.name);
      if (!pod) {
        showStatusRef.current(`Pod ${entry.name} was not found in ${entry.context}/${namespace}.`, true);
        setKubeWorkloadTabs((previous) => previous.map((tab) => tab.id === id ? { ...tab, loading: false, error: `Pod ${entry.name} was not found.` } : tab));
        return;
      }
      const podTab: KubeWorkloadTab = {
        id, context: entry.context, name: pod.name, namespace: pod.namespace,
        mode: 'pod-containers', detail: null, containers: pod.containers ?? [],
        selectedContainer: 0, loading: false,
      };
      setKubeWorkloadTabs((previous) => previous.map((tab) => tab.id === id ? podTab : tab));
    } catch (error) {
      const failedRequest = activeRequest;
      if (failedRequest && kubeWorkloadRequestRef.current[failedRequest.id] === failedRequest.requestId) {
        setKubeWorkloadTabs((previous) => previous.map((tab) => tab.id === failedRequest.id ? {
          ...tab, loading: false, podsLoading: false, error: error instanceof Error ? error.message : String(error),
        } : tab));
        showStatusRef.current(error instanceof Error ? error.message : String(error), true);
      }
    }
  }, []);

  // Tab-by-tab compare: right-click a context tab → pick another context →
  // new compare tab; deployments are fetched for both contexts in the source
  // tab's namespace.
  const loadKubeCompareTab = useCallback(async (compareTab: KubeCompareTab) => {
    const requestId = kubeCompareRequestRef.current + 1;
    kubeCompareRequestRef.current = requestId;
    const loadingTab: KubeCompareTab = {
      ...compareTab,
      sides: compareTab.sides.map((side) => ({ ...side, deployments: [], loaded: false })),
      loading: true,
      error: '',
    };
    setKubeCompareTab(loadingTab);
    try {
      const deployments = await Promise.all(loadingTab.sides.map((side) => window.api.k8sDeployments(side.context, loadingTab.namespace)));
      if (kubeCompareRequestRef.current !== requestId) return;
      setKubeCompareTab((current) => current ? {
        ...current,
        sides: current.sides.map((side, index) => ({ ...side, deployments: deployments[index] ?? [], loaded: true })),
        loading: false,
        error: '',
      } : current);
    } catch (error) {
      if (kubeCompareRequestRef.current !== requestId) return;
      setKubeCompareTab((current) => current ? {
        ...current,
        loading: false,
        error: error instanceof Error ? error.message : String(error),
      } : current);
    }
  }, []);

  const openKubeContextCompare = useCallback(async (sourceCtx: string, otherCtx: string) => {
    if (!sourceCtx || otherCtx === sourceCtx) return;
    const sourceTab = kubeContextTabs.find((t) => t.context === sourceCtx) ?? kubeContextTabs.find((t) => t.id === kubeActiveTab) ?? kubeContextTabs[0];
    if (!sourceTab) return;
    const ns = sourceTab.namespace;
    const nextCompareTab: KubeCompareTab = {
      sides: [
        { context: sourceTab.context, label: sourceTab.label, deployments: [], loaded: false },
        { context: otherCtx, deployments: [], loaded: false },
      ],
      namespace: ns,
      loading: true,
      error: '',
    };
    setKubeCompareTab(nextCompareTab);
    setKubeActiveTab('compare');
    await loadKubeCompareTab(nextCompareTab);
  }, [kubeActiveTab, kubeContextTabs, loadKubeCompareTab]);

  // Append another context column to the compare table.
  const addKubeCompareContext = useCallback(async (ctx: string) => {
    const tab = kubeCompareTabRef.current;
    if (!tab || tab.sides.some((s) => s.context === ctx)) return;
    const openTab = kubeContextTabsRef.current.find((t) => t.context === ctx);
    const nextCompareTab = { ...tab, sides: [...tab.sides, { context: ctx, label: openTab?.label, deployments: [], loaded: false }] };
    await loadKubeCompareTab(nextCompareTab);
  }, [loadKubeCompareTab]);

  // Remove a context column from the compare table (keep at least 2).
  const removeKubeCompareSide = useCallback((index: number) => {
    const tab = kubeCompareTabRef.current;
    if (!tab || tab.sides.length <= 2) return;
    kubeCompareRequestRef.current += 1;
    setKubeCompareTab({ ...tab, sides: tab.sides.filter((_, i) => i !== index), loading: false, error: '' });
  }, []);

  // Rename a tab (context, workload or compare) via double-click.
  const renameKubeTab = useCallback((id: string, label: string) => {
    const trimmed = label.trim();
    if (id === 'compare') {
      setKubeCompareTab((prev) => prev ? { ...prev, label: trimmed || undefined } : prev);
      return;
    }
    const next = trimmed || undefined;
    setKubeContextTabs((prev) => prev.some((t) => t.id === id) ? prev.map((t) => t.id === id ? { ...t, label: next } : t) : prev);
    setKubeWorkloadTabs((prev) => prev.some((t) => t.id === id) ? prev.map((t) => t.id === id ? { ...t, label: next } : t) : prev);
  }, []);

  const activateKubeTab = useCallback((id: string) => {
    setKubeActiveTab(id);
    const contextTab = kubeContextTabsRef.current.find((tab) => tab.id === id);
    if (contextTab) {
      const hasLoadedResources = contextTab.resources.kind === contextTab.kind && contextTab.resources.columns.length > 0;
      if (hasLoadedResources) void silentRefreshKubeTab(id);
      else void loadKubeContextTab(id);
      // Remember the last selected context across launches.
      window.api.saveKubeContext(id);
      return;
    }
    const workloadTab = kubeWorkloadTabsRef.current.find((tab) => tab.id === id);
    if (workloadTab) {
      if (workloadTab.mode !== 'pod-logs') void loadKubeWorkloadTab(workloadTab);
      return;
    }
    if (id === 'compare' && kubeCompareTabRef.current) void loadKubeCompareTab(kubeCompareTabRef.current);
  }, [loadKubeContextTab, silentRefreshKubeTab, loadKubeWorkloadTab, loadKubeCompareTab]);
  activateKubeTabRef.current = activateKubeTab;

  const closeKubeTab = useCallback((id: string) => {
    const fallbackId = (sourceTabId?: string) => {
      if (sourceTabId && (kubeContextTabs.some((tab) => tab.id === sourceTabId)
        || kubeWorkloadTabs.some((tab) => tab.id === sourceTabId))) return sourceTabId;
      return kubeContextTabs[0]?.id ?? '';
    };
    if (id === 'compare') {
      kubeCompareRequestRef.current += 1;
      setKubeCompareTab(null);
      if (kubeActiveTab === 'compare') activateKubeTab(fallbackId());
      return;
    }
    if (kubeWorkloadTabs.some((t) => t.id === id)) {
      const closingWorkload = kubeWorkloadTabs.find((t) => t.id === id);
      if (closingWorkload?.mode === 'pod-logs' && typeof window.api.k8sPodLogStreamStop === 'function') void window.api.k8sPodLogStreamStop(id);
      if (kubeActiveTab === id) activateKubeTab(fallbackId(closingWorkload?.sourceTabId));
      setKubeWorkloadTabs((prev) => {
        const next = prev.filter((t) => t.id !== id);
        return next;
      });
      return;
    }
    // Context tab — keep at least one open.
    const contexts = kubeContextTabsRef.current;
    if (contexts.length <= 1) return;
    const next = contexts.filter((tab) => tab.id !== id);
    setKubeContextTabs(next);
    if (kubeActiveTab === id) activateKubeTab(next[0]!.id);
  }, [kubeActiveTab, kubeWorkloadTabs, kubeContextTabs, activateKubeTab]);

  const closeActiveKubeTab = useCallback(() => {
    if (kubeActiveTab === 'compare') closeKubeTab('compare');
    else if (kubeWorkloadTabs.some((t) => t.id === kubeActiveTab)) closeKubeTab(kubeActiveTab);
    else setView('list'); // context tab or empty state → back to repos
  }, [kubeActiveTab, kubeWorkloadTabs, closeKubeTab]);

  // ─── Keyboard Handler ────────────────────────────────────────────────────

  const showStatusRef = useRef(showStatus);
  showStatusRef.current = showStatus;
  const syncOneRef = useRef(syncOne);
  syncOneRef.current = syncOne;
  const syncAllRef = useRef(syncAll);
  syncAllRef.current = syncAll;
  const fetchPRsForRepoRef = useRef(fetchPRsForRepo);
  fetchPRsForRepoRef.current = fetchPRsForRepo;
  const fetchAllPRsRef = useRef(fetchAllPRs);
  fetchAllPRsRef.current = fetchAllPRs;
  const prAllReposRef = useRef(prAllRepos);
  prAllReposRef.current = prAllRepos;
  const prAutoLoadKeyRef = useRef('');
  useEffect(() => {
    if (view !== 'prs' || !cfg?.token || repoPaths.length === 0) return;
    const key = `${cfg.workspace}:${repoPaths.join('|')}`;
    if (prAutoLoadKeyRef.current === key) return;
    prAutoLoadKeyRef.current = key;
    setPrAllRepos(true);
    // Run only after cfg/repoPaths have been committed, avoiding the startup
    // race where the fetch function reads the previous workspace refs.
    fetchAllPRsRef.current('open');
  }, [cfg?.token, cfg?.workspace, repoPaths, view]);
  const switchWorkspaceRef = useRef(switchWorkspace);
  switchWorkspaceRef.current = switchWorkspace;
  const selectWorkspaceRef = useRef(selectWorkspace);
  selectWorkspaceRef.current = selectWorkspace;
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;
  const cycleBranchPairRef = useRef(cycleBranchPair);
  cycleBranchPairRef.current = cycleBranchPair;
  const reposRef = useRef(repos);
  reposRef.current = repos;
  const handleForceFetchComplete = useCallback(async (updatedRepo: RepoState): Promise<{ openPRCount: number | string | null; error?: string }> => {
    const syncedAt = updatedRepo.lastSyncedAt || new Date().toISOString();
    const nextRepos = reposRef.current.map((repo) => repo.path === updatedRepo.path ? updatedRepo : repo);
    setRepos(nextRepos);
    setLastSync(syncedAt);
    if (cfg) {
      try {
        await window.api.saveCache({ workspace: cfg.workspace, base: cfg.base, release: cfg.release, lastFullSync: syncedAt, repos: nextRepos, prs });
      } catch { /* the refreshed repo remains available in memory */ }
    }
    if (!cfg?.token?.trim()) return { openPRCount: null, error: 'PR count unavailable because no provider API token is configured.' };
    setOpenPRCounts((previous) => ({ ...previous, [updatedRepo.path]: null }));
    try {
      const remoteInfo = await window.api.getRemoteOwnerRepo(updatedRepo.path);
      if (!remoteInfo) throw new Error('Could not determine the remote repository for PR lookup.');
      const provider = cfg.provider || await window.api.detectProvider(await window.api.getRemoteUrl(updatedRepo.path));
      if (!provider) throw new Error('Could not determine the repository provider.');
      const prResult = await window.api.fetchPRs(remoteInfo.owner, remoteInfo.repo, provider, cfg.token, updatedRepo.name, 'open-count', 1, 100);
      const count = prResult.prs.filter((pr) => pr.targetBranch === cfg.release).length;
      const displayCount = prResult.hasMore ? `${count}+` : count;
      setOpenPRCounts((previous) => ({ ...previous, [updatedRepo.path]: displayCount }));
      return { openPRCount: displayCount };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setOpenPRCounts((previous) => ({ ...previous, [updatedRepo.path]: null }));
      return { openPRCount: null, error: message };
    }
  }, [cfg, prs]);
  const kubeContextsRef = useRef(kubeContexts);
  kubeContextsRef.current = kubeContexts;
  const kubeContextTabsRef = useRef(kubeContextTabs);
  kubeContextTabsRef.current = kubeContextTabs;
  const kubeWorkloadTabsRef = useRef(kubeWorkloadTabs);
  kubeWorkloadTabsRef.current = kubeWorkloadTabs;
  const kubeActiveTabRef = useRef(kubeActiveTab);
  kubeActiveTabRef.current = kubeActiveTab;
  const loadKubeContextsRef = useRef(loadKubeContexts);
  loadKubeContextsRef.current = loadKubeContexts;
  const openKubeWorkloadRef = useRef(openKubeWorkload);
  openKubeWorkloadRef.current = openKubeWorkload;
  const openKubeContextPodRef = useRef(openKubeContextPod);
  openKubeContextPodRef.current = openKubeContextPod;
  const selectKubeContextContainerRef = useRef(selectKubeContextContainer);
  selectKubeContextContainerRef.current = selectKubeContextContainer;
  const openKubeContextContainerLogsRef = useRef(openKubeContextContainerLogs);
  openKubeContextContainerLogsRef.current = openKubeContextContainerLogs;
  const openKubePodContainersRef = useRef(openKubePodContainers);
  openKubePodContainersRef.current = openKubePodContainers;
  const openKubeContainerLogsRef = useRef(openKubeContainerLogs);
  openKubeContainerLogsRef.current = openKubeContainerLogs;
  const selectKubeWorkloadPodRef = useRef(selectKubeWorkloadPod);
  selectKubeWorkloadPodRef.current = selectKubeWorkloadPod;
  const selectKubeWorkloadContainerRef = useRef(selectKubeWorkloadContainer);
  selectKubeWorkloadContainerRef.current = selectKubeWorkloadContainer;
  const kubeCompareTabRef = useRef(kubeCompareTab);
  kubeCompareTabRef.current = kubeCompareTab;
  const refreshKubeTabRef = useRef(refreshKubeTab);
  refreshKubeTabRef.current = refreshKubeTab;
  const silentRefreshKubeTabRef = useRef(silentRefreshKubeTab);
  silentRefreshKubeTabRef.current = silentRefreshKubeTab;
  const handleKubeTabWatchToggleRef = useRef(handleKubeTabWatchToggle);
  handleKubeTabWatchToggleRef.current = handleKubeTabWatchToggle;
  const closeActiveKubeTabRef = useRef(closeActiveKubeTab);
  closeActiveKubeTabRef.current = closeActiveKubeTab;
  const closeKubePodDrilldownRef = useRef(closeKubePodDrilldown);
  closeKubePodDrilldownRef.current = closeKubePodDrilldown;
  const toggleKubeLogWatchRef = useRef(toggleKubeLogWatch);
  toggleKubeLogWatchRef.current = toggleKubeLogWatch;
  const toggleKubeLogWrapRef = useRef(toggleKubeLogWrap);
  toggleKubeLogWrapRef.current = toggleKubeLogWrap;
  const requestKubeRestartRef = useRef(requestKubeRestart);
  requestKubeRestartRef.current = requestKubeRestart;
  const describeKubeSelectionRef = useRef(describeKubeSelection);
  describeKubeSelectionRef.current = describeKubeSelection;
  const confirmKubeRestartRef = useRef(confirmKubeRestart);
  confirmKubeRestartRef.current = confirmKubeRestart;
  const requestKubeResourceDeleteRef = useRef(requestKubeResourceDelete);
  requestKubeResourceDeleteRef.current = requestKubeResourceDelete;
  const toggleKubeSelectionModeRef = useRef(toggleKubeSelectionMode);
  toggleKubeSelectionModeRef.current = toggleKubeSelectionMode;

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (inputMode !== 'none') return;
      if (kubeDescription && e.key === 'Escape') {
        e.preventDefault();
        setKubeDescription(null);
        return;
      }
      if (view === 'k8s' && e.key === 'Escape') {
        const activeContext = kubeContextTabs.find((tab) => tab.id === kubeActiveTab);
        const activeWorkload = kubeWorkloadTabs.find((tab) => tab.id === kubeActiveTab);
        if (!kubeConfirm && !kubeBulkConfirm && !showConfig && !showCloneDialog && !showAddWorkspace && !editWorkspace
          && activeContext?.selectionMode && !activeContext.podDrilldown && kubeActiveTab !== 'compare' && !activeWorkload) {
          e.preventDefault();
          toggleKubeSelectionModeRef.current(activeContext.id);
          return;
        }
      }
      // Never hijack keys while typing in an input/select (tab rename, watch interval, …)
      const evtTarget = e.target as HTMLElement | null;
      const focusedBranchSelector = evtTarget?.tagName === 'SELECT' && evtTarget.getAttribute('aria-label') === 'Branch comparison';
      if (evtTarget && (evtTarget.tagName === 'INPUT' || evtTarget.tagName === 'TEXTAREA' || (evtTarget.tagName === 'SELECT' && !focusedBranchSelector) || evtTarget.isContentEditable)) return;
      if (focusedBranchSelector && e.key !== 'x') return;
      if (showConfig) return;
      if (showCloneDialog) return;
      if (showAddWorkspace) return;
      if (editWorkspace) return;
      if (kubeConfirm) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setKubeConfirm(null);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          confirmKubeRestartRef.current();
        }
        return;
      }
      if (kubeBulkConfirm) {
        if (e.key === 'Escape') { e.preventDefault(); setKubeBulkConfirm(null); }
        return;
      }

      // Cycle saved branch comparisons without intercepting typing or modified shortcuts.
      if (e.key === 'x' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.repeat
        && ['home', 'list', 'commits', 'detail', 'prs', 'prdetail', 'review'].includes(view)) {
        e.preventDefault();
        cycleBranchPairRef.current();
        return;
      }

      // Global workspace shortcuts ('w' switches workspace EXCEPT in the k8s
      // view, where 'w' toggles watch mode on the active context tab).
      if (e.key === 'w' && !e.metaKey && !e.ctrlKey && view !== 'k8s') {
        if (workspaces.length > 1) {
          e.preventDefault();
          const idx = workspaces.findIndex((w) => w.id === activeWorkspaceId);
          const next = idx === -1 ? 0 : (idx + 1) % workspaces.length;
          switchWorkspaceRef.current(workspaces[next]!);
        }
        return;
      }
      if (e.key === 'W') {
        e.preventDefault();
        selectWorkspaceRef.current();
        return;
      }
      if (e.key === 'S') {
        if (repos.length === 0) {
          showStatusRef.current('No repositories to sync. Select a workspace first.', true);
        } else {
          const syncPromise = syncAllRef.current();
          // In PR view, refresh the PR list after the sync completes
          if (view === 'prs' && syncPromise) {
            syncPromise.then(() => {
              if (prAllReposRef.current) {
                fetchAllPRsRef.current();
              } else if (reposRef.current[selectedRepo]) {
                fetchPRsForRepoRef.current(reposRef.current[selectedRepo].path);
              }
            }).catch(() => {});
          }
        }
        return;
      }

      switch (view) {
        case 'notifications':
          if (e.key === 'Escape' || e.key === 'b') { e.preventDefault(); setView(notificationReturnViewRef.current); }
          break;
        case 'config':
          if (e.key === 'Escape' || e.key === 'b') {
            e.preventDefault();
            setView('list');
          } else if (e.key === 'q') {
            e.preventDefault();
            window.api.getAppInfo().then(() => window.close());
          }
          break;
        case 'list': {
          switch (e.key) {
            case 'j': case 'ArrowDown':
              e.preventDefault();
              setSelectedRepo((i) => Math.min(i + 1, repos.length - 1));
              break;
            case 'k': case 'ArrowUp':
              e.preventDefault();
              setSelectedRepo((i) => Math.max(i - 1, 0));
              break;
            case 'g':
              if (!e.shiftKey) setSelectedRepo(0);
              break;
            case 'G':
              setSelectedRepo(repos.length - 1);
              break;
            case 'c': case 'Enter': {
              if (repos.length === 0) {
                showStatusRef.current('No repositories to inspect. Select a workspace first.', true);
              } else if (!repos[selectedRepo]) {
                showStatusRef.current('No repo selected.', true);
              } else if (repos[selectedRepo].status === 'loading' || repos[selectedRepo].status === 'syncing') {
                showStatusRef.current('Repo still loading. Wait for sync to finish.', true);
              } else {
                const repo = repos[selectedRepo];
                void Promise.all([window.api.fetchBranchCommits(repo.path, cfg.base), window.api.fetchBranchCommits(repo.path, cfg.release)]).then(([baseCommits, latestCommits]) => {
                  setRepos((previous) => previous.map((item) => item.path === repo.path ? { ...item, baseCommits, latestCommits } : item));
                });
                setView('commits');
                setSelectedCommit(0);
              }
              break;
            }
            case 's': {
              if (repos.length === 0) {
                showStatusRef.current('No repositories to sync. Select a workspace first.', true);
              } else if (selectedRepo < repos.length && repos[selectedRepo]) {
                if (repos[selectedRepo].status === 'syncing') {
                  showStatusRef.current('Already syncing this repo.', true);
                } else {
                  syncOneRef.current(repos[selectedRepo].path);
                }
              }
              break;
            }
            case 'r':
              if (repos[selectedRepo]) syncOneRef.current(repos[selectedRepo].path);
              break;
            case 'e':
              setView('config');
              break;
            case 'p': {
              if (repos.length === 0) {
                showStatusRef.current('No workspace selected.', true);
              } else if (!repos[selectedRepo]) {
                showStatusRef.current('No repo selected.', true);
              } else if (!cfg?.token || cfg.token.trim() === '') {
                showStatusRef.current('API token not configured. Press e to open settings.', true);
              } else {
                setView('prs');
                setPRError('');
                setPrAllRepos(false);
                fetchPRsForRepoRef.current(repos[selectedRepo].path);
              }
              break;
            }
            case 'P': {
              if (repos.length === 0) {
                showStatusRef.current('No workspace selected.', true);
              } else if (!cfg?.token || cfg.token.trim() === '') {
                showStatusRef.current('API token not configured. Press e to open settings.', true);
              } else {
                setView('prs');
                setPRError('');
                setPrAllRepos(true);
                fetchAllPRsRef.current();
              }
              break;
            }
            case 'K': {
              setView('k8s');
              setKubeError('');
              if (kubeContextTabsRef.current.length === 0) {
                loadKubeContextsRef.current();
              }
              break;
            }
            case '/':
              setInputMode('search');
              if (view === 'k8s') setKubeSearchQuery('');
              else setRepoSearchQuery('');
              break;
            case ':':
              setInputMode('command');
              setCommandQuery('');
              break;
            case 'o': {
              if (repos.length === 0 || !repos[selectedRepo]) {
                showStatusRef.current('No repo selected to open.', true);
              } else if (!cfg) {
                showStatusRef.current('Config not loaded.', true);
              } else {
                window.api.getRemoteUrl(repos[selectedRepo].path).then((url) => {
                  if (!url) {
                    showStatusRef.current('No remote URL found for this repository.', true);
                    return;
                  }
                  window.api.getCompareUrl(url, cfg.base, cfg.release).then((compareUrl) => {
                    if (!compareUrl) {
                      showStatusRef.current('Could not generate compare URL.', true);
                      return;
                    }
                    window.api.openUrl(compareUrl);
                  });
                });
              }
              break;
            }
            case 'n': {
              if ((e.ctrlKey || e.metaKey) && workspacePath) {
                e.preventDefault();
                setShowCloneDialog(true);
              }
              break;
            }
            case 'q':
              window.api.getAppInfo().then(() => window.close());
              break;
          }
          break;
        }
        case 'commits': {
          const repo = repos[selectedRepo];
          const allCommits = [...(repo?.diffCommits ?? []), ...(repo?.latestCommits ?? []).map(c => ({ hash: c.hash, message: c.subject }))];
          switch (e.key) {
            case 'j': case 'ArrowDown':
              e.preventDefault();
              setSelectedCommit((i) => Math.min(i + 1, allCommits.length - 1));
              break;
            case 'k': case 'ArrowUp':
              e.preventDefault();
              setSelectedCommit((i) => Math.max(i - 1, 0));
              break;
            case 'Enter':
              if (allCommits[selectedCommit]) {
                window.api.fetchCommitDetail(repo.path, allCommits[selectedCommit].hash).then(setDetail);
                setView('detail');
              }
              break;
            case 'o': {
              const commit = allCommits[selectedCommit];
              if (!repo || !commit) break;
              window.api.getRemoteUrl(repo.path).then((remoteUrl) => {
                if (!remoteUrl) {
                  showStatusRef.current('No remote URL found for this repository.', true);
                  return;
                }
                return window.api.getCommitUrl(remoteUrl, commit.hash).then((commitUrl) => {
                  if (commitUrl) window.api.openUrl(commitUrl);
                  else showStatusRef.current('Could not generate commit URL.', true);
                });
              }).catch((error) => showStatusRef.current(error instanceof Error ? error.message : String(error), true));
              break;
            }
            case 'b': case 'Escape':
              setView('list');
              break;
            case 'q':
              window.api.getAppInfo().then(() => window.close());
              break;
          }
          break;
        }
        case 'detail': {
          switch (e.key) {
            case 'o':
              if (detail && repos[selectedRepo]) {
                window.api.getRemoteUrl(repos[selectedRepo].path).then((remoteUrl) => {
                  if (!remoteUrl) {
                    showStatusRef.current('No remote URL found for this repository.', true);
                    return;
                  }
                  return window.api.getCommitUrl(remoteUrl, detail.hash).then((commitUrl) => {
                    if (commitUrl) window.api.openUrl(commitUrl);
                    else showStatusRef.current('Could not generate commit URL.', true);
                  });
                }).catch((error) => showStatusRef.current(error instanceof Error ? error.message : String(error), true));
              }
              break;
            case 'b': case 'Escape':
              setView('commits');
              setDetail(null);
              break;
            case 'q':
              window.api.getAppInfo().then(() => window.close());
              break;
          }
          break;
        }
        case 'prs': {
          switch (e.key) {
            case 'j': case 'ArrowDown':
              e.preventDefault();
              setSelectedPR((i) => Math.min(i + 1, prs.length - 1));
              break;
            case 'k': case 'ArrowUp':
              e.preventDefault();
              setSelectedPR((i) => Math.max(i - 1, 0));
              break;
            case 'g':
              if (!e.shiftKey) setSelectedPR(0);
              break;
            case 'G':
              setSelectedPR(prs.length - 1);
              break;

            case 'o': {
              const pr = prs[selectedPR];
              if (pr?.url) window.api.openUrl(pr.url);
              break;
            }
            case 'f': {
              e.preventDefault();
              const next = prFilter === 'open' ? 'closed' : prFilter === 'closed' ? 'all' : 'open';
              setPRFilter(next);
              setSelectedPR(0);
              if (prAllReposRef.current) {
                fetchAllPRsRef.current(next);
              } else if (repos[selectedRepo]) {
                fetchPRsForRepoRef.current(repos[selectedRepo].path, next);
              }
              break;
            }
            case 'R':
            case 'Enter': {
              // Enter opens the AI review for the selected PR.
              e.preventDefault();
              const pr = prs[selectedPR];
              if (pr && repos.length > 0) {
                // Find the correct repo — PR may be from a different repo than repos[selectedRepo]
                const prRepo = pr.repoName ? repos.find((r) => r.name === pr.repoName) : null;
                const repo = prRepo ?? repos[selectedRepo];
                if (!repo) break;
                setReviewContext({
                  repoPath: repo.path,
                  prNumber: pr.number,
                  returnView: 'prs',
                });
                setReviewRelatedPRs([{ ...pr, repoPath: repo.path }]);
                setView('review');
                const gen = ++reviewGenRef.current;
                setReviewLoading(true);
                setReviewError('');
                setReviewJira(null);
                // Load Jira + PR detail
                (async () => {
                  try {
                    const remoteInfo = await window.api.getRemoteOwnerRepo(repo.path);
                    const owner = remoteInfo?.owner ?? '';
                    const prDetail = await window.api.fetchPRDetail(
                      owner,
                      pr.repoName || repo.name,
                      pr.number,
                      cfg?.provider ?? 'github',
                      cfg?.token ?? '',
                    );
                    if (gen === reviewGenRef.current) setPRDetail(prDetail);
                    const jiraConfig = cfg ? { url: cfg.jiraUrl, email: cfg.jiraEmail, apiToken: cfg.jiraApiToken } : null;
                    if (jiraConfig?.url && jiraConfig.email) {
                      const key = await window.api.extractJiraKey(
                        pr.title, prDetail.description || '', pr.sourceBranch,
                      );
                      if (key) {
                        try {
                          const jira = await window.api.fetchJira(jiraConfig, key);
                          if (gen === reviewGenRef.current) setReviewJira(jira);
                        } catch { /* jira optional */ }
                      }
                    }
                    if (gen === reviewGenRef.current) setReviewLoading(false);
                  } catch (err) {
                    if (gen === reviewGenRef.current) {
                      setReviewError(err instanceof Error ? err.message : String(err));
                      setReviewLoading(false);
                    }
                  }
                })();
              }
              break;
            }
            case 'r':
              e.preventDefault();
              if (prAllReposRef.current) fetchAllPRsRef.current();
              else if (repos[selectedRepo]) fetchPRsForRepoRef.current(repos[selectedRepo].path);
              break;
            case 'b': case 'Escape':
              setView('list');
              break;
            case 'q':
              window.api.getAppInfo().then(() => window.close());
              break;
          }
          break;
        }
        case 'prdetail': {
          switch (e.key) {
            case 'o':
              if (prDetail?.url) window.api.openUrl(prDetail.url);
              break;
            case 'R': {
              if (prDetail) {
                const prRepo = prDetail.repoName ? repos.find((r) => r.name === prDetail.repoName) : null;
                const repoPath = prRepo?.path ?? repos[selectedRepo]?.path ?? '';
                setReviewContext({
                  repoPath,
                  prNumber: prDetail.number,
                  returnView: 'prdetail',
                });
                setReviewRelatedPRs([{ ...prDetail, repoName: prDetail.repoName ?? prRepo?.name ?? repos[selectedRepo]?.name ?? '', approved: Boolean(prDetail.approvedBy?.length), repoPath }]);
                setView('review');
                const gen = ++reviewGenRef.current;
                setReviewLoading(true);
                setReviewError('');
                setReviewJira(null);
                (async () => {
                  try {
                    const jiraConfig = cfg ? { url: cfg.jiraUrl, email: cfg.jiraEmail, apiToken: cfg.jiraApiToken } : null;
                    if (jiraConfig?.url && jiraConfig.email) {
                      const key = await window.api.extractJiraKey(
                        prDetail.title, prDetail.description, prDetail.sourceBranch,
                      );
                      if (key) {
                        try {
                          const jira = await window.api.fetchJira(jiraConfig, key);
                          if (gen === reviewGenRef.current) setReviewJira(jira);
                        } catch { /* jira optional */ }
                      }
                    }
                    if (gen === reviewGenRef.current) setReviewLoading(false);
                  } catch (err) {
                    if (gen === reviewGenRef.current) {
                      setReviewError(err instanceof Error ? err.message : String(err));
                      setReviewLoading(false);
                    }
                  }
                })();
              }
              break;
            }
            case 'b': case 'Escape':
              setView('prs');
              break;
            case 'q':
              window.api.getAppInfo().then(() => window.close());
              break;
          }
          break;
        }
        case 'review': {
          switch (e.key) {
            case 'b': case 'Escape':
              setView(reviewContext.returnView);
              setReviewJira(null);
              break;
            case 'o': {
              // Open the PR in git
              if (prDetail?.url) {
                window.api.openUrl(prDetail.url);
              } else if (reviewContext.repoPath) {
                window.api.getRemoteUrl(reviewContext.repoPath)
                  .then((remoteUrl) => {
                    const pulls = getPRsUrl(remoteUrl);
                    if (pulls) window.api.openUrl(`${pulls}/${reviewContext.prNumber}`);
                  })
                  .catch(() => { /* non-fatal */ });
              }
              break;
            }
            case 'q':
              window.api.getAppInfo().then(() => window.close());
              break;
          }
          break;
        }
        case 'k8s': {
          const ctxTab = kubeContextTabs.find((t) => t.id === kubeActiveTab) ?? kubeContextTabs[0];
          const activeWorkload = kubeWorkloadTabs.find((t) => t.id === kubeActiveTab);
          const onContextList = !!ctxTab && kubeActiveTab !== 'compare' && !activeWorkload && !ctxTab.podDrilldown;
          switch (e.key) {
            case 'B':
              if (e.shiftKey && onContextList && (ctxTab.kind === 'pods' || ctxTab.kind === 'deployments')) {
                e.preventDefault();
                toggleKubeSelectionModeRef.current(ctxTab.id);
              }
              break;
            case 'j': case 'ArrowDown':
              e.preventDefault();
              if (onContextList) selectKubeDeployment(Math.min(ctxTab.selected + 1, ctxTab.resources.items.length - 1));
              else if (activeWorkload?.pods?.items.length) selectKubeWorkloadPodRef.current(activeWorkload.id, Math.min((activeWorkload.selectedPod ?? 0) + 1, activeWorkload.pods.items.length - 1));
              else if (activeWorkload?.containers?.length) selectKubeWorkloadContainerRef.current(activeWorkload.id, Math.min((activeWorkload.selectedContainer ?? 0) + 1, activeWorkload.containers.length - 1));
              else if (ctxTab?.podDrilldown?.containers.length) selectKubeContextContainerRef.current(Math.min(ctxTab.podDrilldown.selectedContainer + 1, ctxTab.podDrilldown.containers.length - 1));
              break;
            case 'k': case 'ArrowUp':
              e.preventDefault();
              if (onContextList) selectKubeDeployment(Math.max(ctxTab.selected - 1, 0));
              else if (activeWorkload?.pods?.items.length) selectKubeWorkloadPodRef.current(activeWorkload.id, Math.max((activeWorkload.selectedPod ?? 0) - 1, 0));
              else if (activeWorkload?.containers?.length) selectKubeWorkloadContainerRef.current(activeWorkload.id, Math.max((activeWorkload.selectedContainer ?? 0) - 1, 0));
              else if (ctxTab?.podDrilldown?.containers.length) selectKubeContextContainerRef.current(Math.max(ctxTab.podDrilldown.selectedContainer - 1, 0));
              break;
            case 'g':
              if (!e.shiftKey && onContextList) selectKubeDeployment(0);
              break;
            case 'G':
              if (onContextList) selectKubeDeployment(ctxTab.resources.items.length - 1);
              break;
            case 'Enter':
              e.preventDefault();
              if (onContextList && ctxTab.resources.items[ctxTab.selected]) {
                if (ctxTab.kind === 'pods') openKubeContextPodRef.current(ctxTab.selected);
                else if (ctxTab.kind === 'deployments') openKubeWorkloadRef.current(ctxTab.selected);
              } else if (activeWorkload?.mode === 'deployment') {
                openKubePodContainersRef.current(activeWorkload.id, activeWorkload.selectedPod ?? 0);
              } else if (activeWorkload?.mode === 'pod-containers') {
                openKubeContainerLogsRef.current(activeWorkload.id, activeWorkload.selectedContainer ?? 0);
              } else if (ctxTab?.podDrilldown) {
                openKubeContextContainerLogsRef.current(ctxTab.podDrilldown.selectedContainer);
              }
              break;
            case 'r':
              if (onContextList && ctxTab.kind === 'deployments') requestKubeRestartRef.current(false);
              else if (ctxTab) refreshKubeTabRef.current(ctxTab.id);
              break;
            case 'R':
              if (onContextList && ctxTab.kind === 'deployments') {
                e.preventDefault();
                requestKubeRestartRef.current(true);
              }
              break;
            case 'd':
              if (onContextList && ctxTab && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                requestKubeResourceDeleteRef.current();
              } else if (onContextList && ctxTab) {
                e.preventDefault();
                describeKubeSelectionRef.current();
              }
              break;
            case 'w':
              if (activeWorkload?.mode === 'pod-logs') {
                e.preventDefault();
                toggleKubeLogWatchRef.current(!activeWorkload.watch);
              } else if (ctxTab) {
                e.preventDefault();
                handleKubeTabWatchToggleRef.current(ctxTab.id, !ctxTab.watch);
              }
              break;
            case 'z':
              if (activeWorkload?.mode === 'pod-logs') {
                e.preventDefault();
                toggleKubeLogWrapRef.current(!activeWorkload.wrap);
              }
              break;
            case 'b':
              if (ctxTab?.podDrilldown) closeKubePodDrilldownRef.current();
              else closeActiveKubeTabRef.current();
              break;
            case 'Escape':
              if (ctxTab?.podDrilldown) closeKubePodDrilldownRef.current();
              else closeActiveKubeTabRef.current();
              break;
            case 'q':
              window.api.getAppInfo().then(() => window.close());
              break;
          }
          break;
        }
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [view, repos, selectedRepo, selectedCommit, prs, selectedPR, prDetail, cfg, inputMode, showConfig, showCloneDialog, showAddWorkspace, editWorkspace, workspaces, activeWorkspaceId, reviewContext, kubeContexts, kubeContextTabs, kubeWorkloadTabs, kubeActiveTab, kubeDescription, kubeConfirm, kubeBulkConfirm, selectKubeDeployment]);

  // ─── Filtered Repos ──────────────────────────────────────────────────────

  const filteredRepos = repoSearchQuery
    ? repos.filter((repo) => repo.name.toLowerCase().includes(repoSearchQuery.toLowerCase()))
    : repos;

  // ─── Config Save ─────────────────────────────────────────────────────────

  const handleConfigSave = useCallback(async (newConfig: AppConfig) => {
    // Theme is always global — never save to workspace config
    if (activeWorkspaceId) {
      const { theme: _unused, hiddenNavItems: _hiddenNavItems, ...wsConfig } = newConfig;
      await window.api.saveWorkspaceConfig(activeWorkspaceId, wsConfig as AppConfig);
      setWorkspaces(await window.api.loadWorkspaces());
    }
    // Always save theme to global config
    await window.api.saveConfig(newConfig);
    setCfg(newConfig);
    setWorkspacePath(newConfig.workspace);
    setShowConfig(false);
    setView('list');
    if (newConfig.workspace) {
      const paths = await window.api.findRepos(newConfig.workspace);
      setRepoPaths(paths);
      setRepos(paths.map((p: string) => ({
        name: p.split('/').pop() ?? p, path: p, status: 'stale' as const,
        diffCommits: [], latestCommits: [], latestVersion: null, latestVersionDate: null,
        currentBranch: '', lastCommitMsg: '', lastCommitAge: '', lastCommitAuthor: '', error: null,
      })));
      // Re-sync immediately with the freshly saved config so repos aren't left stale
      syncOneRepoDirect(paths, newConfig);
    }
  }, [activeWorkspaceId, syncOneRepoDirect]);

  const handleCloned = useCallback(async (name: string, path: string) => {
    setShowCloneDialog(false);
    // Refresh repos
    const newRepo: RepoState = {
      name,
      path,
      status: 'syncing',
      diffCommits: [], latestCommits: [],
      latestVersion: null, latestVersionDate: null,
      currentBranch: '', lastCommitMsg: '', lastCommitAge: '', lastCommitAuthor: '',
      error: null,
    };
    setRepos((prev) => [newRepo, ...prev]);
    setRepoPaths((prev) => [path, ...prev]);
    showStatusRef.current(`Cloned ${name}. Syncing...`);

    if (cfg) {
      try {
        const result = await window.api.syncOneRepo(path, cfg.base, cfg.release);
        setRepos((prev) => prev.map((r) => r.path === path ? result : r));
        showStatusRef.current(`${name} synced`);
      } catch {
        showStatusRef.current(`Failed to sync ${name}`, true);
      }
    }
  }, [cfg, showStatus]);

  // ─── Render ──────────────────────────────────────────────────────────────

  const openDashboardPRDetail = async (pr: PR) => {
    const repo = reposRef.current.find((item) => item.name === pr.repoName);
    if (!repo || !cfg.token) { setView('prs'); return; }
    setSelectedRepo(reposRef.current.findIndex((item) => item.path === repo.path));
    setSelectedPR(0);
    setPRDetail(null);
    setPRDetailError('');
    setPRDetailLoading(true);
    setView('prdetail');
    try {
      const remoteInfo = await window.api.getRemoteOwnerRepo(repo.path);
      if (!remoteInfo) throw new Error(`Could not detect the remote repository for ${repo.name}.`);
      const provider = cfg.provider || await window.api.detectProvider(await window.api.getRemoteUrl(repo.path));
      const detail = await window.api.fetchPRDetail(remoteInfo.owner, pr.repoName || repo.name, pr.number, provider, cfg.token);
      setPRDetail({ ...detail, repoName: detail.repoName || pr.repoName || repo.name });
    } catch (err) {
      setPRDetailError(err instanceof Error ? err.message : String(err));
    } finally {
      setPRDetailLoading(false);
    }
  };

  if (!cfg) {
    return (
      <div className="app-container">
        <div className="state-message">
          {statusMessage || 'Loading DeltaDot...'}
        </div>
      </div>
    );
  }

  const renderView = () => {
    switch (view) {
      case 'home':
        return (
          <Dashboard
            workspaceName={workspaces.find((workspace) => workspace.id === activeWorkspaceId)?.displayName || workspaces.find((workspace) => workspace.id === activeWorkspaceId)?.name || workspacePath.split(/[\\/]/).pop() || workspacePath}
            workspacePath={workspacePath}
            base={cfg.base}
            release={cfg.release}
            repos={repos.filter((repo) => !(cfg.ignoredRepos ?? []).includes(repo.path))}
            prs={prs}
            kubeContexts={kubeContexts.filter((context) => kubeContextSettings[context.name]?.enabled !== false)}
            kubeContextTabs={kubeContextTabs}
            lastSync={lastSync}
            prLastUpdated={lastPRSync}
            prLoading={prLoading}
            syncInterval={cfg.syncInterval || 10}
            isSyncing={isSyncing}
            syncProgress={syncProgress}
            onSyncAll={() => syncAllRef.current()}
            onRefreshPRs={() => { if (cfg.token) fetchAllPRsRef.current('open', reposRef.current); }}
            onOpenRepositories={() => setView('list')}
            onOpenPRs={(statusFilter) => { setPRStatusFilter(statusFilter ?? 'all'); void handleChangeView('prs'); }}
            onOpenKubernetes={() => handleChangeView('k8s')}
            onOpenJira={() => cfg.jiraUrl?.trim() ? window.api.openUrl(cfg.jiraUrl.trim()) : setView('config')}
            onCreatePR={async () => {
              const targetRepo = repos.find((repo) => repo.status !== 'error') ?? repos[0];
              if (!targetRepo) {
                showStatusRef.current('Add a repository before creating a pull request.', true);
                return;
              }
              try {
                const remoteUrl = await window.api.getRemoteUrl(targetRepo.path);
                const compareUrl = await window.api.getCompareUrl(remoteUrl, cfg.base, cfg.release);
                if (!compareUrl) {
                  showStatusRef.current(`Could not build a pull request link for ${targetRepo.name}.`, true);
                  return;
                }
                await window.api.openUrl(compareUrl);
              } catch (error) {
                showStatusRef.current(error instanceof Error ? error.message : String(error), true);
              }
            }}
            onOpenSettings={() => setView('config')}
            onOpenCommitList={(repo, commitHash) => {
              const allCommits = [...repo.diffCommits, ...repo.latestCommits.map((commit) => ({ hash: commit.hash, message: commit.subject }))];
              const selectedIndex = commitHash ? allCommits.findIndex((commit) => commit.hash === commitHash) : 0;
              setSelectedRepo(repos.findIndex((item) => item.path === repo.path));
              setSelectedCommit(selectedIndex >= 0 ? selectedIndex : 0);
              setDetail(null);
              setView('commits');
            }}
            onOpenPRDetail={(pr) => { void openDashboardPRDetail(pr); }}
            onOpenKubeDetail={(entry) => { void openDashboardKubeDetail(entry); }}
            onOpenKubeLogs={(entry) => { void openDashboardKubeLogs(entry); }}
            onViewMetric={(metric) => {
              if (metric === 'pullRequests') {
                setPRFilter('open');
                setPrAllRepos(true);
                setSelectedPR(0);
                setView('prs');
                if (cfg.token) fetchAllPRsRef.current('open', reposRef.current);
                return;
              }
              setRepoSearchQuery('');
              setRepoStatusFilter(metric === 'behind' ? 'notSynced' : metric === 'errors' ? 'error' : 'all');
              setView('list');
            }}
          />
        );
      case 'config':
        return (
          <ConfigDialog
            config={cfg}
            fullPage
            onSave={handleConfigSave}
            onClose={() => setView('list')}
            onBrowseWorkspace={browseWorkspace}
            onCreateWorkspace={selectWorkspace}
            onDuplicateWorkspace={handleDuplicateWorkspace}
            workspaces={workspaces}
            activeWorkspaceId={activeWorkspaceId}
            onEditWorkspace={setEditWorkspace}
            onDeleteWorkspace={handleDeleteWorkspace}
            notificationPreferences={notificationPreferences}
            onNotificationPreferencesChange={saveNotificationPreferences}
          />
        );
      case 'notifications':
        return <NotificationsView notifications={notifications} unreadCount={unreadNotificationCount}
          onBack={() => setView(notificationReturnViewRef.current)}
          onMarkAllRead={() => { void markAllNotificationsRead(); }}
          onOpen={(notification) => { void markNotificationRead(notification.id); void openNotification(notification); }} />;
      case 'list':
        return (
          <>
          <RepoList
            onSwitchBranchPair={cycleBranchPair}
            repos={filteredRepos}
            token={cfg.token}
            provider={cfg.provider}
            selected={repos[selectedRepo]?.path ?? ''}
            onSelect={(repo) => setSelectedRepo(repos.findIndex((item) => item.path === repo.path))}
            searchQuery={repoSearchQuery}
            onSearchQueryChange={setRepoSearchQuery}
            ignoredRepoPaths={cfg.ignoredRepos ?? []}
            openPRCounts={openPRCounts}
            statusFilter={repoStatusFilter}
            onStatusFilterChange={setRepoStatusFilter}
            onToggleIgnoreRepo={(repo) => {
              const ignored = new Set(cfg.ignoredRepos ?? []);
              if (ignored.has(repo.path)) ignored.delete(repo.path);
              else ignored.add(repo.path);
              const nextConfig = { ...cfg, ignoredRepos: [...ignored] };
              setCfg(nextConfig);
              const { theme: _theme, ...workspaceConfig } = nextConfig;
              if (activeWorkspaceId) window.api.saveWorkspaceConfig(activeWorkspaceId, workspaceConfig as AppConfig);
              showStatusRef.current(ignored.has(repo.path) ? `${repo.name} ignored` : `${repo.name} is visible again`);
            }}
            onOpenCommits={(repo) => {
              if (repo.status === 'loading' || repo.status === 'syncing') {
                showStatusRef.current('Repo still loading. Wait for sync to finish.', true);
                return;
              }
              openRepoCommitInspector(repo);
            }}
            onRemoveRepo={async (repo) => {
              await window.api.removeRepoFolder(repo.path);
              const previousRepos = reposRef.current;
              const removedIndex = previousRepos.findIndex((item) => item.path === repo.path);
              const nextRepos = previousRepos.filter((item) => item.path !== repo.path);
              setRepos(nextRepos);
              setRepoPaths((paths) => paths.filter((path) => path !== repo.path));
              setSelectedRepo((index) => index > removedIndex ? index - 1 : Math.min(index, Math.max(0, nextRepos.length - 1)));
              setRepoPRTabs((tabs) => tabs.filter((tab) => tab.repo.path !== repo.path));
              setRepoCommitTabs((tabs) => tabs.filter((tab) => tab.repo.path !== repo.path));
              if (cfg) {
                const nextConfig = { ...cfg, ignoredRepos: (cfg.ignoredRepos ?? []).filter((path) => path !== repo.path) };
                setCfg(nextConfig);
                try {
                  if (activeWorkspaceId) {
                    const { theme: _theme, ...workspaceConfig } = nextConfig;
                    await window.api.saveWorkspaceConfig(activeWorkspaceId, workspaceConfig as AppConfig);
                  }
                  await window.api.saveCache({ workspace: cfg.workspace, base: cfg.base, release: cfg.release, lastFullSync: new Date().toISOString(), repos: nextRepos, prs });
                } catch { showStatusRef.current('Folder removed; workspace cache will refresh on the next sync.', true); }
              }
              showStatusRef.current(`${repo.name} folder removed`);
            }}
            onOpenPRs={(repo) => {
              openRepoPRInspector(repo);
            }}
            onSyncRepo={(repo, fetchMode) => syncOneRef.current(repo.path, fetchMode)}
            onForceFetchComplete={handleForceFetchComplete}
            onOpenCompare={(repo) => {
              setSelectedRepo(repos.findIndex((item) => item.path === repo.path));
              window.api.getRemoteUrl(repo.path).then((url) => {
                if (!url) {
                  showStatusRef.current('No remote URL found for this repository.', true);
                  return;
                }
                window.api.getCompareUrl(url, cfg.base, cfg.release).then((compareUrl) => {
                  if (compareUrl) window.api.openUrl(compareUrl);
                  else showStatusRef.current('Could not generate compare URL.', true);
                });
              });
            }}
            onOpenRemote={(repo) => {
              window.api.getRemoteUrl(repo.path).then((url) => {
                if (url) window.api.openUrl(url);
                else showStatusRef.current('No remote URL found for this repository.', true);
              });
            }}
            onCopyPath={(repo) => {
              navigator.clipboard.writeText(repo.path).then(() => showStatusRef.current('Repository path copied'));
            }}
            onCopyRemote={(repo) => {
              window.api.getRemoteUrl(repo.path).then((url) => {
                if (url) navigator.clipboard.writeText(url).then(() => showStatusRef.current('Remote URL copied'));
                else showStatusRef.current('No remote URL found for this repository.', true);
              });
            }}
            isSyncing={isSyncing}
            syncProgress={syncProgress}
            base={cfg.base}
            release={cfg.release}
            onSyncAll={() => syncAllRef.current()}
          />
          {(repoPRTabs.length > 0 || repoCommitTabs.length > 0) && (
            <RepoInspector
              tabs={[...repoPRTabs.map((tab): RepoInspectorTab => ({ id: `pr:${tab.id}`, label: tab.repo.name, kind: 'prs' })), ...repoCommitTabs.map((tab): RepoInspectorTab => ({ id: `commit:${tab.id}`, label: tab.repo.name, kind: 'commits' }))]}
              activeId={activeRepoInspectorTab}
              onActivate={(id) => {
                setActiveRepoInspectorTab(id);
                const [kind, ...parts] = id.split(':');
                if (kind === 'pr') setActiveRepoPRTab(parts.join(':'));
                else setActiveRepoCommitTab(parts.join(':'));
              }}
              onClose={(id) => {
                const [kind, ...parts] = id.split(':');
                const path = parts.join(':');
                if (kind === 'pr') {
                  setRepoPRTabs((previous) => previous.filter((tab) => tab.id !== path));
                  const next = repoPRTabs.find((tab) => tab.id !== path);
                  const fallback = next ? `pr:${next.id}` : repoCommitTabs[0] ? `commit:${repoCommitTabs[0].id}` : '';
                  setActiveRepoInspectorTab(fallback);
                  if (next) setActiveRepoPRTab(next.id);
                  else if (repoCommitTabs[0]) setActiveRepoCommitTab(repoCommitTabs[0].id);
                } else {
                  setRepoCommitTabs((previous) => previous.filter((tab) => tab.id !== path));
                  const next = repoCommitTabs.find((tab) => tab.id !== path);
                  const fallback = next ? `commit:${next.id}` : repoPRTabs[0] ? `pr:${repoPRTabs[0].id}` : '';
                  setActiveRepoInspectorTab(fallback);
                  if (next) setActiveRepoCommitTab(next.id);
                  else if (repoPRTabs[0]) setActiveRepoPRTab(repoPRTabs[0].id);
                }
              }}
              headerActions={activeRepoInspectorTab === `commit:${activeRepoCommitTab}` ? (() => {
                const tab = repoCommitTabs.find((item) => item.id === activeRepoCommitTab);
                const releaseCommits = [...(tab?.repo.latestCommits ?? []), ...(tab?.repo.diffCommits ?? [])];
                const commits = commitBranchFilter === 'base' ? (tab?.repo.baseCommits ?? []) : commitBranchFilter === 'release' ? releaseCommits : [...releaseCommits, ...(tab?.repo.baseCommits ?? [])];
                const authors = Array.from(new Set(commits.map((commit) => commit.author).filter(Boolean))).sort((a, b) => a.localeCompare(b));
                return <><CommitFilterControls branchFilter={commitBranchFilter} authorFilters={commitAuthorFilters} authors={authors} baseBranch={cfg.base} releaseBranch={cfg.release} dateFrom={commitDateFrom} dateTo={commitDateTo} onBranchFilterChange={(value) => { setCommitBranchFilter(value); setCommitAuthorFilters([]); }} onAuthorFilterChange={setCommitAuthorFilters} onDateFromChange={setCommitDateFrom} onDateToChange={setCommitDateTo} /><button type="button" className="commit-reset-filter" onClick={() => { setCommitBranchFilter('all'); setCommitAuthorFilters([]); setCommitDateFrom(cfg.releaseStartDate ?? ''); setCommitDateTo(''); }}>Reset</button></>;
              })() : null}
            >
          {repoPRTabs.length > 0 && activeRepoInspectorTab === `pr:${activeRepoPRTab}` && (
            <RepoPRInspector
              tabs={repoPRTabs}
              activeId={activeRepoPRTab}
              onActivate={setActiveRepoPRTab}
              onClose={(id) => {
                setRepoPRTabs((previous) => {
                  const next = previous.filter((tab) => tab.id !== id);
                  if (activeRepoPRTab === id) setActiveRepoPRTab(next[next.length - 1]?.id ?? '');
                  return next;
                });
              }}
              onRefresh={(id) => {
                const tab = repoPRTabs.find((item) => item.id === id);
                if (tab) void fetchRepoPRInspector(id, tab.filter);
              }}
              onFilterChange={(id, filter) => {
                setRepoPRTabs((previous) => previous.map((tab) => tab.id === id ? { ...tab, filter, selected: 0, prs: [] } : tab));
                void fetchRepoPRInspector(id, filter);
              }}
              onSelect={(id, index) => setRepoPRTabs((previous) => previous.map((tab) => tab.id === id ? { ...tab, selected: index } : tab))}
              onOpenPR={(id, index) => {
                const tab = repoPRTabs.find((item) => item.id === id);
                const pr = tab?.prs[index];
                if (!tab || !pr) return;
                setSelectedRepo(reposRef.current.findIndex((item) => item.path === tab.repo.path));
                setPRs(tab.prs);
                setSelectedPR(index);
                setPrAllRepos(false);
                setPRDetail(null);
                setView('prdetail');
                setPRDetailLoading(true);
                setPRDetailError('');
                window.api.getRemoteOwnerRepo(tab.repo.path).then((remoteInfo) => window.api.fetchPRDetail(remoteInfo?.owner ?? '', pr.repoName || tab.repo.name, pr.number, cfg.provider, cfg.token)).then((detail) => setPRDetail({ ...detail, repoName: detail.repoName || pr.repoName || tab.repo.name })).catch((err) => setPRDetailError(err instanceof Error ? err.message : String(err))).finally(() => setPRDetailLoading(false));
              }}
              onLoadMore={(id) => {
                const tab = repoPRTabs.find((item) => item.id === id);
                if (tab) void fetchRepoPRInspector(id, tab.filter, tab.page + 1);
              }}
              onOpenConfig={() => setView('config')}
              embedded
            />
          )}
          {repoCommitTabs.length > 0 && activeRepoInspectorTab === `commit:${activeRepoCommitTab}` && (
            <RepoCommitInspector
              tabs={repoCommitTabs}
              activeId={activeRepoCommitTab}
              onActivate={setActiveRepoCommitTab}
              onClose={(id) => {
                setRepoCommitTabs((previous) => {
                  const next = previous.filter((tab) => tab.id !== id);
                  if (activeRepoCommitTab === id) setActiveRepoCommitTab(next[next.length - 1]?.id ?? '');
                  return next;
                });
              }}
              onSelect={(id, index) => setRepoCommitTabs((previous) => previous.map((tab) => tab.id === id ? { ...tab, selected: index } : tab))}
              onOpenDetail={(id, hash) => {
                const tab = repoCommitTabs.find((item) => item.id === id);
                if (!tab) return;
                setSelectedRepo(reposRef.current.findIndex((item) => item.path === tab.repo.path));
                setSelectedCommit(tab.selected);
                window.api.fetchCommitDetail(tab.repo.path, hash).then(setDetail);
                setView('detail');
              }}
              branchFilter={commitBranchFilter}
              authorFilters={commitAuthorFilters}
              onBranchFilterChange={(value) => { setCommitBranchFilter(value); setCommitAuthorFilters([]); }}
              onAuthorFilterChange={setCommitAuthorFilters}
              dateFrom={commitDateFrom}
              dateTo={commitDateTo}
              onDateFromChange={setCommitDateFrom}
              onDateToChange={setCommitDateTo}
              embedded
            />
          )}
            </RepoInspector>
          )}
          </>
        );
      case 'commits': {
        const repo = repos[selectedRepo];
        if (!repo) return <div className="state-message">No repo selected</div>;
        return (
              <CommitsView
            repo={repo}
            selectedCommit={selectedCommit}
            base={cfg.base}
                release={cfg.release}
                releaseStartDate={cfg.releaseStartDate}
            onSelectCommit={setSelectedCommit}
            onBack={() => setView('list')}
            onCommitDetail={(hash: string) => {
              window.api.fetchCommitDetail(repo.path, hash).then(setDetail);
              setView('detail');
            }}
          />
        );
      }
      case 'detail':
        return detail ? (
          <DetailView detail={detail} onBack={() => { setView('commits'); setDetail(null); }} />
        ) : null;
      case 'prs':
        return (
          <PRsView
            prs={prs}
            loading={prLoading}
            error={prError}
            selected={selectedPR}
            filter={prFilter}
            statusFilter={prStatusFilter}
            hasMore={prAllRepos
              ? Object.values(prPagination).some((page) => page.hasMore)
              : Boolean(repos[selectedRepo] && prPagination[repos[selectedRepo]!.path]?.hasMore)}
            onLoadMore={loadMorePRs}
            searchState={prSearchState}
            autoSearchQuery={autoPRSearchQuery}
            onSearchStateChange={setPRSearchState}
            onFindJiraTicket={searchPRByJiraKey}
            savedSearches={jiraPRSearches}
            selectedSearchedKey={selectedSearchedKey}
            releaseBranch={cfg.release}
            onStartBackgroundSearch={startBackgroundJiraSearch}
            onSelectSearchedKey={setSelectedSearchedKey}
            onSelect={setSelectedPR}
            onBack={() => setView('list')}
            onOpenConfig={() => setView('config')}
            onFilterChange={(f) => {
              setPRFilter(f);
              setSelectedPR(0);
              if (prAllRepos) {
                fetchAllPRsRef.current(f);
              } else if (repos[selectedRepo]) {
                fetchPRsForRepoRef.current(repos[selectedRepo].path, f);
              }
            }}
            onStatusFilterChange={setPRStatusFilter}
            onReviewSearchResult={openSearchPRReview}
            onSelectPR={(selectedPRItem) => {
              const pr = selectedPRItem ?? prs[selectedPR];
              if (pr && repos.length > 0) {
                const prRepo = pr.repoName ? repos.find((r) => r.name === pr.repoName) : null;
                const repo = prRepo ?? repos[selectedRepo];
                if (!repo) return;
                setPRDetail(null);
                setView('prdetail');
                setPRDetailLoading(true);
                setPRDetailError('');
                window.api.getRemoteOwnerRepo(repo.path).then((remoteInfo) => {
                  const owner = remoteInfo?.owner ?? '';
                  window.api.fetchPRDetail(
                    owner,
                    pr.repoName ?? repo.name,
                    pr.number,
                    cfg.provider,
                    cfg.token,
                  ).then((detail) => {
                    setPRDetail({ ...detail, repoName: detail.repoName || pr.repoName || repo.name });
                    setPRDetailLoading(false);
                  }).catch((err) => {
                    setPRDetailError(err instanceof Error ? err.message : String(err));
                    setPRDetailLoading(false);
                  });
                }).catch((err) => {
                  setPRDetailError(err instanceof Error ? err.message : String(err));
                  setPRDetailLoading(false);
                });
              }
            }}
          />
        );
      case 'prdetail':
        return (
          <PRDetailView
            prDetail={prDetail}
            loading={prDetailLoading}
            error={prDetailError}
            ownAuthor={ownAuthor}
            gitUserName={gitUserName}
            onBack={() => { setView('prs'); setPRDetail(null); setPRDetailError(''); setPRDetailLoading(false); }}
            onApprove={async (comment) => {
              const prRepo = prDetail.repoName ? repos.find((repo) => repo.name === prDetail.repoName) : null;
              const repoPath = prRepo?.path ?? repos[selectedRepo]?.path;
              if (!repoPath) throw new Error('Repository not found for this pull request.');
              const remoteInfo = await window.api.getRemoteOwnerRepo(repoPath);
              if (!remoteInfo) throw new Error('Could not determine the remote repository.');
              let owner = remoteInfo.owner;
              let repo = remoteInfo.repo;
              try {
                const prUrl = new URL(prDetail.url);
                const match = prUrl.pathname.match(/^\/([^/]+)\/([^/]+)\/pull\/\d+/);
                if (match) {
                  owner = match[1]!;
                  repo = match[2]!;
                }
              } catch { /* Fall back to the repository's configured remote. */ }
              await window.api.approvePR(owner, repo, prDetail.number, cfg.provider, cfg.token, comment);
            }}
            onFindRelatedPRs={async () => {
              const jiraConfig = cfg ? { url: cfg.jiraUrl, email: cfg.jiraEmail, apiToken: cfg.jiraApiToken } : null;
              if (!jiraConfig?.url || !jiraConfig.email || !jiraConfig.apiToken) {
                throw new Error('Jira is not configured. Press e to open settings and configure Jira.');
              }
              const key = await window.api.extractJiraKey(prDetail.title, prDetail.description, prDetail.sourceBranch);
              if (!key) throw new Error('No Jira ticket key was found in this PR title, description, or branch.');
              setPRSearchState({ query: key, result: null, selectedPR: 0, selectedPRs: new Set() });
              setAutoPRSearchQuery(key);
              setPRDetail(null);
              setPRDetailError('');
              setPRDetailLoading(false);
              setView('prs');
            }}
            onReview={() => {
              const prRepo = prDetail.repoName ? repos.find((r) => r.name === prDetail.repoName) : null;
              setReviewContext({
                repoPath: prRepo?.path ?? repos[selectedRepo]?.path ?? '',
                prNumber: prDetail.number,
                returnView: 'prdetail',
              });
              setReviewRelatedPRs([{ ...prDetail, repoName: prDetail.repoName ?? prRepo?.name ?? repos[selectedRepo]?.name ?? '', approved: Boolean(prDetail.approvedBy?.length), repoPath: prRepo?.path ?? repos[selectedRepo]?.path ?? '' }]);
              setView('review');
              const gen = ++reviewGenRef.current;
              setReviewLoading(true);
              setReviewError('');
              setReviewJira(null);
              (async () => {
                try {
                  const jiraConfig = cfg ? { url: cfg.jiraUrl, email: cfg.jiraEmail, apiToken: cfg.jiraApiToken } : null;
                  if (jiraConfig?.url && jiraConfig.email) {
                    const key = await window.api.extractJiraKey(
                      prDetail.title, prDetail.description, prDetail.sourceBranch,
                    );
                    if (key) {
                      try {
                        const jira = await window.api.fetchJira(jiraConfig, key);
                        if (gen === reviewGenRef.current) setReviewJira(jira);
                      } catch { /* jira optional */ }
                    }
                  }
                } catch {}
                if (gen === reviewGenRef.current) setReviewLoading(false);
              })();
            }}
          />
        );
      case 'review':
        return (
          <ReviewView
            cfg={cfg}
            repoPath={reviewContext.repoPath}
            prNumber={reviewContext.prNumber}
            prTitle={prDetail?.title}
            relatedPRs={reviewRelatedPRs}
            jiraIssue={reviewJira}
            loading={reviewLoading}
            error={reviewError}
            onBack={() => { setView(reviewContext.returnView); setReviewJira(null); }}
          />
        );
      case 'mapping':
        return (
          <MappingView
            key={activeWorkspaceId ?? workspacePath}
            workspaceId={activeWorkspaceId ?? workspacePath}
            repos={repos.filter((repo) => !(cfg.ignoredRepos ?? []).includes(repo.path))}
            baseBranch={cfg.base}
            releaseBranch={cfg.release}
            provider={cfg.provider}
            token={cfg.token}
            mappingTabs={cfg.deploymentMappingTabs ?? []}
            legacyMappings={cfg.deploymentMappings ?? []}
            preferredContext={cfg.mappingContext}
            preferredTabId={notificationMappingTabId || cfg.activeDeploymentMappingTab}
            preferredView={notificationMappingTabId ? 'mapping' : (cfg.activeDeploymentMappingView ?? 'mapping')}
            preferredDisplay={cfg.deploymentMappingView ?? 'all'}
            editing={mappingEditing}
            syncing={isSyncing}
            onEdit={() => setMappingEditing(true)}
            onCancel={() => setMappingEditing(false)}
            onOpenPR={openDashboardPRDetail}
            onMappingReportResult={handleMappingReportResult}
            onMappingDiffDetected={handleMappingDiffDetected}
            onDisplayChange={(deploymentMappingView) => {
              const nextCfg = { ...cfg, deploymentMappingView };
              setCfg(nextCfg);
              void (activeWorkspaceId
                ? window.api.saveWorkspaceConfig(activeWorkspaceId, nextCfg)
                : window.api.saveConfig(nextCfg));
            }}
            onPersist={(deploymentMappingTabs: DeploymentMappingTab[], activeDeploymentMappingTab: string, activeDeploymentMappingView) => {
              // Notification navigation can select a specific mapping tab once.
              // After any tab state is persisted, let the workspace's saved active tab win.
              setNotificationMappingTabId('');
              const activeTab = deploymentMappingTabs.find((tab) => tab.id === activeDeploymentMappingTab);
              const nextCfg = {
                ...cfg,
                deploymentMappingTabs,
                activeDeploymentMappingTab,
                activeDeploymentMappingView: activeDeploymentMappingView ?? cfg.activeDeploymentMappingView ?? 'mapping',
                deploymentMappings: deploymentMappingTabs.flatMap((tab) => tab.mappings),
                mappingContext: activeTab?.context ?? cfg.mappingContext,
              };
              setCfg(nextCfg);
              void (activeWorkspaceId
                ? window.api.saveWorkspaceConfig(activeWorkspaceId, nextCfg)
                : window.api.saveConfig(nextCfg));
            }}
          />
        );
      case 'infrastructure':
        return <InfrastructureSimulator key={activeWorkspaceId ?? workspacePath} workspaceId={activeWorkspaceId ?? workspacePath} />;
      case 'k8s':
        return (
          <K8sView
            contexts={kubeContexts}
            enabledContexts={kubeContexts.filter((context) => kubeContextSettings[context.name]?.enabled !== false)}
            contextSettings={kubeContextSettings}
            contextTabs={kubeContextTabs}
            activeTab={kubeActiveTab}
            workloadTabs={kubeWorkloadTabs}
            compareTab={kubeCompareTab}
            error={kubeError}
            searchQuery={kubeSearchQuery}
            onSearchQueryChange={setKubeSearchQuery}
            onOpenContextTab={openKubeContextTab}
            onRefreshContexts={refreshKubeContexts}
            onSaveContextSetting={saveKubeContextSetting}
            onTabNamespaceChange={handleKubeTabNamespaceChange}
            onTabKindChange={handleKubeTabKindChange}
            onTabPodFilterToggle={handleKubeTabPodFilterToggle}
            onTabPodAgeFilterChange={handleKubeTabPodAgeFilterChange}
            onTabPodStatusFilterChange={handleKubeTabPodStatusFilterChange}
            onTabWatchToggle={handleKubeTabWatchToggle}
            onTabWatchInterval={handleKubeTabWatchInterval}
            onRefreshTab={refreshKubeTab}
            onSilentRefreshTab={silentRefreshKubeTab}
            onDescribeResource={describeKubeResourceAt}
            onDeleteResource={requestKubeResourceDeleteAt}
            onCopyResource={copyKubeResourceAt}
            onViewResource={viewKubeResourceAt}
            onRestartDeployment={requestKubeRestartAt}
            onSelect={selectKubeDeployment}
            onToggleSelectionMode={toggleKubeSelectionMode}
            onToggleResourceSelection={toggleKubeResourceSelection}
            onSelectVisibleResources={selectVisibleKubeResources}
            onRequestBulkAction={requestKubeBulkAction}
            onOpenWorkload={openKubeWorkload}
            onOpenPod={openKubeContextPod}
            onSelectContextContainer={selectKubeContextContainer}
            onOpenContextContainerLogs={openKubeContextContainerLogs}
            onClosePodDrilldown={closeKubePodDrilldown}
            onToggleLogWatch={toggleKubeLogWatch}
            onRefreshLogs={refreshKubeLogs}
            onLoadPreviousLogs={loadPreviousKubeLogs}
            onDownloadLogs={downloadKubeLogs}
            onClearLogs={clearKubeLogs}
            onToggleLogWrap={toggleKubeLogWrap}
            onSelectWorkloadPod={selectKubeWorkloadPod}
            onOpenPodLogs={openKubePodContainers}
            onSelectWorkloadContainer={selectKubeWorkloadContainer}
            onOpenContainerLogs={openKubeContainerLogs}
            onCompareContext={openKubeContextCompare}
            onAddCompareContext={addKubeCompareContext}
            onRemoveCompareSide={removeKubeCompareSide}
            onActivateTab={activateKubeTab}
            onCloseTab={closeKubeTab}
            onRenameTab={renameKubeTab}
            onBack={closeActiveKubeTab}
          />
        );
      default:
        return null;
    }
  };

  return (
    <div className="app-container">
      {workspacePath ? (
        <>
          <AppNav
            currentView={view}
            hiddenItems={cfg?.hiddenNavItems}
            onHome={() => setView('home')}
            onNavigate={(nextView) => nextView === 'review'
              ? (reviewContext.prNumber ? setView('review') : setView('prs'))
              : handleChangeView(nextView)}
            onOpenSettings={() => setView('config')}
          />
          <div className="app-workspace-shell">
            <TopBar
            workspacePath={workspacePath}
            base={cfg.base}
            release={cfg.release}
            branchPairs={cfg.branchPairs?.length ? cfg.branchPairs : [{ id: 'default', base: cfg.base, release: cfg.release, releaseStartDate: cfg.releaseStartDate }]}
            activeBranchPairId={cfg.activeBranchPairId ?? cfg.branchPairs?.[0]?.id ?? 'default'}
            onSwitchBranchPair={handleSwitchBranchPair}
            repoCount={repos.length}
            isSyncing={isSyncing}
            syncProgress={syncProgress}
            lastSync={lastSync}
            workspaces={workspaces}
            activeWorkspaceId={activeWorkspaceId}
            onSwitchWorkspace={switchWorkspace}
            onAddWorkspace={selectWorkspace}
            onSyncAll={() => syncAllRef.current()}
            onEditWorkspace={() => {
              const activeWorkspace = workspaces.find((ws) => ws.id === activeWorkspaceId);
              if (activeWorkspace) setEditWorkspace(activeWorkspace);
            }}
            onOpenConfig={() => setView('config')}
            theme={cfg.theme}
            onToggleTheme={toggleTheme}
            notifications={notifications}
            unreadNotificationCount={unreadNotificationCount}
            onMarkNotificationRead={(id) => { void markNotificationRead(id); }}
            onMarkAllNotificationsRead={() => { void markAllNotificationsRead(); }}
            onOpenNotification={(notification) => { void openNotification(notification); }}
            onSeeAllNotifications={() => { if (view !== 'notifications') notificationReturnViewRef.current = view; setView('notifications'); }}
          />

            <div className="main-content">
              {renderView()}
            </div>

          <BottomBar
            currentView={view}
            k8sMenuMode={view !== 'k8s' ? undefined : (() => {
              const activeWorkload = kubeWorkloadTabs.find((tab) => tab.id === kubeActiveTab);
              if (activeWorkload?.mode === 'pod-logs') return 'logs' as const;
              if (activeWorkload) return 'workload' as const;
              const activeContext = kubeContextTabs.find((tab) => tab.id === kubeActiveTab);
              if (activeContext?.podDrilldown) return 'pod-drilldown' as const;
              if (activeContext?.kind === 'deployments') return 'deployments' as const;
              if (activeContext?.kind === 'pods') return 'pods' as const;
              if (activeContext?.kind === 'jobs') return 'jobs' as const;
              return 'other' as const;
            })()}
          />

          {statusMessage && !statusMessage.includes('Loading') && (
            <div style={{
              padding: '6px 16px',
              background: statusTone === 'error' ? 'var(--tint-red)' : statusTone === 'warning' ? 'var(--tint-yellow)' : 'var(--tint-green)',
              borderTop: statusTone === 'error' ? '1px solid var(--border-red)' : statusTone === 'warning' ? '1px solid var(--border-yellow)' : '1px solid var(--border-green)',
              color: statusTone === 'error' ? 'var(--accent-red)' : statusTone === 'warning' ? 'var(--accent-yellow)' : 'var(--accent-green)',
              fontSize: 12,
              maxHeight: 112,
              overflowY: 'auto',
              whiteSpace: 'pre-wrap',
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}>
              <span>{statusMessage}</span>
            </div>
          )}
          </div>
        </>
      ) : (
        <WelcomeScreen
          workspaces={workspaces}
          onSelectWorkspace={selectWorkspace}
          onSwitchWorkspace={switchWorkspace}
          onOpenConfig={() => setView('config')}
          statusMessage={statusMessage}
          statusTone={statusTone}
        />
      )}

      {inputMode === 'search' && (
        <CommandBar
          mode="search"
          value={view === 'k8s' ? kubeSearchQuery : repoSearchQuery}
          onChange={view === 'k8s' ? setKubeSearchQuery : setRepoSearchQuery}
          placeholder={view === 'k8s' ? 'Search pods or deployments...' : 'Search repos...'}
          onClose={() => { setInputMode('none'); }}
          onSubmit={() => setInputMode('none')}
        />
      )}

      {inputMode === 'command' && (
        <CommandBar
          mode="command"
          value={commandQuery}
          onChange={setCommandQuery}
          onClose={() => { setInputMode('none'); setCommandQuery(''); }}
          onSubmit={(cmd: string) => {
            setInputMode('none');
            switch (cmd.trim().toLowerCase()) {
              case 'q': case 'quit': case 'exit':
                window.api.getAppInfo().then(() => window.close());
                break;
              case 'config': case 'settings':
                setView('config');
                break;
              case 'sync':
                syncAllRef.current();
                break;
              case 'prs':
                if (repos[selectedRepo]) {
                  setView('prs');
                  fetchPRsForRepoRef.current(repos[selectedRepo].path);
                }
                break;
            }
          }}
        />
      )}

      {showConfig && cfg && (
        <ConfigDialog
          config={cfg}
          onSave={handleConfigSave}
          onClose={() => setShowConfig(false)}
          onBrowseWorkspace={browseWorkspace}
          onCreateWorkspace={selectWorkspace}
          onDuplicateWorkspace={handleDuplicateWorkspace}
          workspaces={workspaces}
          activeWorkspaceId={activeWorkspaceId}
          onEditWorkspace={setEditWorkspace}
          onDeleteWorkspace={handleDeleteWorkspace}
          notificationPreferences={notificationPreferences}
          onNotificationPreferencesChange={saveNotificationPreferences}
        />
      )}

      {showCloneDialog && workspacePath && (
        <CloneDialog
          workspacePath={workspacePath}
          onClose={() => setShowCloneDialog(false)}
          onCloned={handleCloned}
        />
      )}

      {kubeConfirm?.productionGuard && kubeConfirm.type !== 'all-deployments' && kubeConfirm.name ? (
        <KubeProdConfirmDrawer
          context={kubeConfirm.context}
          namespace={kubeConfirm.namespace}
          name={kubeConfirm.name}
          kindLabel={kubeConfirm.type === 'delete-resource' ? kubeConfirm.kindLabel ?? 'Resource' : 'Deployment'}
          actionLabel={kubeConfirm.type === 'delete-resource' ? 'Delete' : 'Restart'}
          warning={kubeConfirm.type === 'delete-resource'
            ? 'This permanently deletes the selected production resource and cannot be undone.'
            : 'This triggers a rolling restart of the production deployment.'}
          onConfirm={confirmKubeRestart}
          onCancel={() => setKubeConfirm(null)}
        />
      ) : kubeConfirm && (
        <KubeConfirmDialog
          title={kubeConfirm.type === 'delete-resource' ? `Confirm ${kubeConfirm.kindLabel?.toLowerCase() ?? 'resource'} deletion` : 'Confirm deployment restart'}
          message={kubeConfirm.type === 'all-deployments'
            ? `Restart all deployments in ${kubeConfirm.context}/${kubeConfirm.namespace}?`
            : kubeConfirm.type === 'delete-resource'
              ? `Delete ${kubeConfirm.kindLabel?.toLowerCase() ?? 'resource'} ${kubeConfirm.namespace ? `${kubeConfirm.namespace}/` : ''}${kubeConfirm.name}?`
              : `Restart deployment ${kubeConfirm.namespace}/${kubeConfirm.name}?`}
          warning={kubeConfirm.type === 'delete-resource'
            ? 'This permanently deletes the selected Kubernetes resource and cannot be undone.'
            : 'This updates the deployment pod template and triggers a rolling restart.'}
          confirmLabel={kubeConfirm.type === 'delete-resource' ? 'Delete' : 'Restart'}
          onConfirm={confirmKubeRestart}
          onCancel={() => setKubeConfirm(null)}
        />
      )}

      {kubeBulkConfirm && <KubeBulkConfirmDialog
        action={kubeBulkConfirm.action}
        context={kubeBulkConfirm.context}
        kindLabel={kubeBulkConfirm.kindLabel}
        targets={kubeBulkConfirm.targets}
        onConfirm={confirmKubeBulkAction}
        onCancel={() => setKubeBulkConfirm(null)}
      />}

      {kubeDescription && (
        <KubeDescribeDialog
          title={kubeDescription.title}
          json={kubeDescription.json}
          query={kubeDescription.query}
          error={kubeDescription.error}
          onQueryChange={(query) => setKubeDescription((prev) => prev ? { ...prev, query } : prev)}
          onClose={() => setKubeDescription(null)}
        />
      )}

      {showAddWorkspace && (
        <AddWorkspaceDialog
          onSave={handleAddWorkspaceSave}
          duplicateWorkspace={duplicateWorkspace ?? undefined}
          onClose={() => { setShowAddWorkspace(false); setDuplicateWorkspace(null); }}
          onBrowse={browseWorkspace}
          defaultBase={cfg?.base ?? 'main'}
          defaultRelease={cfg?.release ?? 'R10'}
          defaultSyncInterval={cfg?.syncInterval ?? 10}
        />
      )}

      {editWorkspace && (
        <AddWorkspaceDialog
          editWorkspace={editWorkspace}
          onEditSave={handleEditWorkspaceSave}
          onClose={() => setEditWorkspace(null)}
          onBrowse={browseWorkspace}
        />
      )}
    </div>
  );
}
