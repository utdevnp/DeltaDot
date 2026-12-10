import { contextBridge, ipcRenderer } from 'electron';
import { homedir } from 'os';
import type { AppConfig, AppNotification, RepoState, RepoGitInfo, DeploymentTagComparison, CacheFile, Provider, CommitDetail, PR, PRDetail, PRPage, JiraIssue, JiraPRSearch, Workspace, KubeContext, KubeContextSettings, KubeDeploymentSummary, KubeDeploymentDetail, KubeResourceKind, KubeResourceList, LocalChangesSnapshot, ForceFetchPreflight, ForceFetchProgress, InfraProfile, InfraScopeMap, InfraSimulationRun, InfraSimulatorSettings, InfraTokenProfile, InfraScenario, NotificationPreferences } from '../core/types.js';


export interface DeltaDotAPI {
  homeDir: string;
  getAppInfo: () => Promise<{ version: string; name: string; databasePath: string }>;
  initialize: (args: Partial<AppConfig>) => Promise<AppConfig>;
  findRepos: (workspace: string) => Promise<string[]>;
  loadCache: (workspace: string, base?: string, release?: string) => Promise<CacheFile | null>;
  saveCache: (cache: CacheFile) => Promise<void>;
  loadOpenPRCache: (workspace: string, repositories: Array<{ path: string; name: string }>) => Promise<PR[]>;
  replaceOpenPRCacheForRepo: (workspace: string, repoPath: string, prs: PR[]) => Promise<void>;
  listJiraPRSearches: (workspace: string) => Promise<JiraPRSearch[]>;
  loadJiraPRSearch: (workspace: string, key: string) => Promise<JiraPRSearch | null>;
  startJiraPRSearch: (request: { workspace: string; key: string; repos: Array<{ path: string; name: string }>; provider?: Provider; token: string; jiraConfig: { url: string; email: string; apiToken: string }; retry?: boolean }) => Promise<{ started: boolean }>;
  loadCurrentMappingReport: (workspaceId: string) => Promise<unknown | null>;
  saveCurrentMappingReport: (workspaceId: string, report: unknown | null) => Promise<void>;
  infraListProfiles: (workspaceId: string) => Promise<InfraProfile[]>;
  infraSaveProfile: (profile: InfraProfile) => Promise<void>;
  infraDeleteProfile: (workspaceId: string, profileId: string) => Promise<void>;
  infraListScopeMaps: (workspaceId: string) => Promise<InfraScopeMap[]>;
  infraSaveScopeMap: (scopeMap: InfraScopeMap) => Promise<void>;
  infraImportScopeMapFile: () => Promise<{ name: string; sourceRef: string; entries: InfraScopeMap['entries'] } | null>;
  infraImportScopeMapUrl: (url: string) => Promise<{ name: string; sourceRef: string; entries: InfraScopeMap['entries'] }>;
  infraListTokenProfiles: (workspaceId: string, profileId?: string) => Promise<InfraTokenProfile[]>;
  infraSaveTokenProfile: (token: InfraTokenProfile) => Promise<void>;
  infraDeleteTokenProfile: (workspaceId: string, tokenId: string) => Promise<void>;
  infraListScenarios: (workspaceId: string) => Promise<InfraScenario[]>;
  infraSaveScenario: (scenario: InfraScenario) => Promise<void>;
  infraSaveRun: (run: InfraSimulationRun) => Promise<void>;
  infraListRuns: (workspaceId: string, limit?: number) => Promise<InfraSimulationRun[]>;
  infraLoadSettings: (workspaceId: string) => Promise<InfraSimulatorSettings>;
  infraSaveSettings: (workspaceId: string, settings: InfraSimulatorSettings) => Promise<void>;
  loadMappingColumnPrefs: (legacy?: Record<string, string[]>) => Promise<Record<string, string[]>>;
  saveMappingColumnPrefs: (preferences: Record<string, string[]>) => Promise<void>;
  loadConfig: () => Promise<Partial<AppConfig>>;
  saveConfig: (cfg: AppConfig) => Promise<void>;
  loadNotificationPreferences: () => Promise<NotificationPreferences>;
  saveNotificationPreferences: (preferences: NotificationPreferences) => Promise<void>;
  listNotifications: () => Promise<AppNotification[]>;
  createNotification: (notification: AppNotification) => Promise<AppNotification[]>;
  markNotificationRead: (id: string) => Promise<AppNotification[]>;
  markAllNotificationsRead: () => Promise<AppNotification[]>;
  onNotificationDataChanged: (callback: () => void) => () => void;
  getConfig: () => Promise<AppConfig | null>;
  syncOneRepo: (repoPath: string, base: string, release: string, fetchMode?: 'all' | 'origin') => Promise<RepoState>;
  syncAllRepos: (repoPaths: string[], base: string, release: string) => Promise<RepoState[]>;
  getLocalChanges: (repoPath: string) => Promise<LocalChangesSnapshot>;
  getRepoGitInfo: (repoPath: string) => Promise<RepoGitInfo>;
  countCommitsSinceTag: (repoPath: string, branch: string, deployedVersion?: string) => Promise<DeploymentTagComparison | null>;
  removeRepoFolder: (repoPath: string) => Promise<void>;
  inspectForceFetch: (repoPath: string) => Promise<ForceFetchPreflight>;
  forceReplaceRepo: (operationId: string, repoPath: string, remoteUrl: string, base: string, release: string, onProgress: (progress: ForceFetchProgress) => void) => Promise<RepoState>;
  discardLocalFile: (repoPath: string, path: string, untracked: boolean) => Promise<LocalChangesSnapshot>;
  discardAllLocalChanges: (repoPath: string) => Promise<void>;
  fetchRepoTags: (repoPath: string) => Promise<void>;
  commitLocalChanges: (repoPath: string, paths: string[], message: string) => Promise<string>;
  fetchCommitDetail: (repoPath: string, hash: string) => Promise<CommitDetail>;
  fetchBranchCommits: (repoPath: string, branch: string) => Promise<import('../core/types.js').LatestCommit[]>;
  getRemoteUrl: (repoPath: string) => Promise<string>;
  getRemoteOwnerRepo: (repoPath: string) => Promise<{ owner: string; repo: string } | null>;
  fetchGitHubSecurityAlerts: (owner: string, repo: string, token: string) => Promise<import('../core/services/github-security.js').GitHubSecurityAlert[]>;
  fetchPRs: (owner: string, repo: string, provider: Provider, token: string, repoName?: string, state?: string, page?: number, pageSize?: number, sourceBranch?: string, targetBranch?: string) => Promise<PRPage>;
  fetchPRDetail: (owner: string, repo: string, prNumber: number, provider: Provider, token: string) => Promise<PRDetail>;
  createPRComment: (owner: string, repo: string, prNumber: number, provider: Provider, token: string, body: string) => Promise<string>;
  approvePR: (owner: string, repo: string, prNumber: number, provider: Provider, token: string, body: string) => Promise<void>;
  getGitUser: (repoPath: string) => Promise<{ name: string; email: string }>;
  getGitHubUser: (token: string) => Promise<{ login: string; name: string } | null>;
  fetchJira: (config: { url: string; email: string; apiToken: string }, issueKey: string) => Promise<JiraIssue>;
  extractJiraKey: (...sources: string[]) => Promise<string | null>;
  fetchAIReview: (aiConfig: any, jiraDescription: string, files: any[]) => Promise<string>;
  streamAIReview: (
    aiConfig: any,
    jiraDescription: string,
    files: any[],
    onChunk: (text: string) => void,
  ) => Promise<string>;
  openUrl: (url: string) => Promise<void>;
  detectProvider: (remoteUrl: string) => Promise<Provider>;
  getCompareUrl: (remoteUrl: string, base: string, release: string) => Promise<string>;
  getPRsUrl: (remoteUrl: string) => Promise<string>;
  getCommitUrl: (remoteUrl: string, hash: string) => Promise<string>;
  selectWorkspace: () => Promise<string | null>;
  cloneRepo: (url: string, workspacePath: string, override?: boolean) => Promise<{ success: boolean; path?: string; name?: string; error?: string }>;
  onSyncProgress: (callback: (progress: { done: number; total: number }) => void) => () => void;
  loadWorkspaces: () => Promise<Workspace[]>;
  loadActiveWorkspaceId: () => Promise<string | null>;
  addWorkspace: (ws: Workspace) => Promise<Workspace[]>;
  removeWorkspace: (id: string) => Promise<Workspace[]>;
  activateWorkspace: (id: string) => Promise<AppConfig>;
  saveWorkspaceConfig: (id: string, config: AppConfig) => Promise<void>;
  saveWorkspaces: (wsList: Workspace[]) => Promise<void>;
  k8sContexts: () => Promise<KubeContext[]>;
  loadKubeContextSettings: () => Promise<KubeContextSettings>;
  saveKubeContextSettings: (contextName: string, setting: KubeContextSettings[string]) => Promise<void>;
  k8sNamespaces: (contextName: string) => Promise<string[]>;
  k8sDeployments: (contextName: string, namespace: string) => Promise<KubeDeploymentSummary[]>;
  k8sDeploymentDetail: (contextName: string, namespace: string, name: string) => Promise<KubeDeploymentDetail>;
  k8sDeploymentPods: (contextName: string, namespace: string, name: string) => Promise<KubeResourceList>;
  k8sPodLogs: (contextName: string, namespace: string, name: string, container?: string, tailLines?: number) => Promise<string>;
  k8sPodLogStreamStart: (streamId: string, contextName: string, namespace: string, name: string, container?: string) => Promise<void>;
  k8sPodLogStreamStop: (streamId: string) => Promise<void>;
  onK8sPodLogChunk: (callback: (streamId: string, chunk: string) => void) => () => void;
  onK8sPodLogStreamStatus: (callback: (streamId: string, status: 'end' | 'error', message?: string) => void) => () => void;
  saveK8sLogs: (filename: string, content: string) => Promise<string | null>;
  k8sRestartDeployment: (contextName: string, namespace: string, name: string) => Promise<{ baselineUpdatedAt: string; restartedAt: string }>;
  k8sRestartAllDeployments: (contextName: string, namespace: string) => Promise<{ count: number; targets: Array<{ namespace: string; name: string; baselineUpdatedAt: string }>; failures: Array<{ namespace: string; name: string; error: string }> }>;
  k8sDeleteJob: (contextName: string, namespace: string, name: string) => Promise<void>;
  k8sDeleteResource: (contextName: string, namespace: string, kind: KubeResourceKind, name: string) => Promise<void>;
  k8sDescribeResource: (contextName: string, namespace: string, kind: KubeResourceKind, name: string) => Promise<string>;
  k8sResources: (contextName: string, namespace: string, kind: string) => Promise<KubeResourceList>;
  loadKubeContext: () => Promise<string | null>;
  saveKubeContext: (contextName: string) => Promise<void>;
}

const api: DeltaDotAPI = {
  homeDir: homedir(),
  getAppInfo: () => ipcRenderer.invoke('get-app-info'),
  initialize: (args) => ipcRenderer.invoke('initialize', args),
  findRepos: (workspace) => ipcRenderer.invoke('find-repos', workspace),
  loadCache: (workspace, base, release) => ipcRenderer.invoke('load-cache', workspace, base, release),
  saveCache: (cache) => ipcRenderer.invoke('save-cache', cache),
  loadOpenPRCache: (workspace, repositories) => ipcRenderer.invoke('load-open-pr-cache', workspace, repositories),
  replaceOpenPRCacheForRepo: (workspace, repoPath, prs) => ipcRenderer.invoke('replace-open-pr-cache-for-repo', workspace, repoPath, prs),
  listJiraPRSearches: (workspace) => ipcRenderer.invoke('list-jira-pr-searches', workspace),
  loadJiraPRSearch: (workspace, key) => ipcRenderer.invoke('load-jira-pr-search', workspace, key),
  startJiraPRSearch: (request) => ipcRenderer.invoke('start-jira-pr-search', request),
  loadCurrentMappingReport: (workspaceId) => ipcRenderer.invoke('load-current-mapping-report', workspaceId),
  saveCurrentMappingReport: (workspaceId, report) => ipcRenderer.invoke('save-current-mapping-report', workspaceId, report),
  infraListProfiles: (workspaceId) => ipcRenderer.invoke('infra-list-profiles', workspaceId),
  infraSaveProfile: (profile) => ipcRenderer.invoke('infra-save-profile', profile),
  infraDeleteProfile: (workspaceId, profileId) => ipcRenderer.invoke('infra-delete-profile', workspaceId, profileId),
  infraListScopeMaps: (workspaceId) => ipcRenderer.invoke('infra-list-scope-maps', workspaceId),
  infraSaveScopeMap: (scopeMap) => ipcRenderer.invoke('infra-save-scope-map', scopeMap),
  infraImportScopeMapFile: () => ipcRenderer.invoke('infra-import-scope-map-file'),
  infraImportScopeMapUrl: (url) => ipcRenderer.invoke('infra-import-scope-map-url', url),
  infraListTokenProfiles: (workspaceId, profileId) => ipcRenderer.invoke('infra-list-token-profiles', workspaceId, profileId),
  infraSaveTokenProfile: (token) => ipcRenderer.invoke('infra-save-token-profile', token),
  infraDeleteTokenProfile: (workspaceId, tokenId) => ipcRenderer.invoke('infra-delete-token-profile', workspaceId, tokenId),
  infraListScenarios: (workspaceId) => ipcRenderer.invoke('infra-list-scenarios', workspaceId),
  infraSaveScenario: (scenario) => ipcRenderer.invoke('infra-save-scenario', scenario),
  infraSaveRun: (run) => ipcRenderer.invoke('infra-save-run', run),
  infraListRuns: (workspaceId, limit) => ipcRenderer.invoke('infra-list-runs', workspaceId, limit),
  infraLoadSettings: (workspaceId) => ipcRenderer.invoke('infra-load-settings', workspaceId),
  infraSaveSettings: (workspaceId, settings) => ipcRenderer.invoke('infra-save-settings', workspaceId, settings),
  loadMappingColumnPrefs: (legacy) => ipcRenderer.invoke('load-mapping-column-prefs', legacy),
  saveMappingColumnPrefs: (preferences) => ipcRenderer.invoke('save-mapping-column-prefs', preferences),
  loadConfig: () => ipcRenderer.invoke('load-config'),
  saveConfig: (cfg) => ipcRenderer.invoke('save-config', cfg),
  loadNotificationPreferences: () => ipcRenderer.invoke('load-notification-preferences'),
  saveNotificationPreferences: (preferences) => ipcRenderer.invoke('save-notification-preferences', preferences),
  listNotifications: () => ipcRenderer.invoke('list-notifications'),
  createNotification: (notification) => ipcRenderer.invoke('create-notification', notification),
  markNotificationRead: (id) => ipcRenderer.invoke('mark-notification-read', id),
  markAllNotificationsRead: () => ipcRenderer.invoke('mark-all-notifications-read'),
  onNotificationDataChanged: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('notification-data-changed', listener);
    return () => { ipcRenderer.removeListener('notification-data-changed', listener); };
  },
  getConfig: () => ipcRenderer.invoke('get-config'),
  syncOneRepo: (repoPath, base, release, fetchMode) => ipcRenderer.invoke('sync-one-repo', repoPath, base, release, fetchMode),
  syncAllRepos: (repoPaths, base, release) => ipcRenderer.invoke('sync-all-repos', repoPaths, base, release),
  getLocalChanges: (repoPath) => ipcRenderer.invoke('get-local-changes', repoPath),
  getRepoGitInfo: (repoPath) => ipcRenderer.invoke('get-repo-git-info', repoPath),
  countCommitsSinceTag: (repoPath, branch, deployedVersion) => ipcRenderer.invoke('count-commits-since-tag', repoPath, branch, deployedVersion),
  removeRepoFolder: (repoPath) => ipcRenderer.invoke('remove-repo-folder', repoPath),
  inspectForceFetch: (repoPath) => ipcRenderer.invoke('inspect-force-fetch', repoPath),
  forceReplaceRepo: (operationId, repoPath, remoteUrl, base, release, onProgress) => {
    const progressHandler = (_event: any, eventOperationId: string, progress: ForceFetchProgress) => {
      if (eventOperationId === operationId) onProgress(progress);
    };
    ipcRenderer.on('force-fetch-progress', progressHandler);
    return ipcRenderer.invoke('force-replace-repo', operationId, repoPath, remoteUrl, base, release)
      .finally(() => ipcRenderer.removeListener('force-fetch-progress', progressHandler));
  },
  discardLocalFile: (repoPath, path, untracked) => ipcRenderer.invoke('discard-local-file', repoPath, path, untracked),
  discardAllLocalChanges: (repoPath) => ipcRenderer.invoke('discard-all-local-changes', repoPath),
  fetchRepoTags: (repoPath) => ipcRenderer.invoke('fetch-repo-tags', repoPath),
  commitLocalChanges: (repoPath, paths, message) => ipcRenderer.invoke('commit-local-changes', repoPath, paths, message),
  fetchCommitDetail: (repoPath, hash) => ipcRenderer.invoke('fetch-commit-detail', repoPath, hash),
  fetchBranchCommits: (repoPath, branch) => ipcRenderer.invoke('fetch-branch-commits', repoPath, branch),
  getRemoteUrl: (repoPath) => ipcRenderer.invoke('get-remote-url', repoPath),
  getRemoteOwnerRepo: (repoPath) => ipcRenderer.invoke('get-remote-owner-repo', repoPath),
  fetchGitHubSecurityAlerts: (owner, repo, token) => ipcRenderer.invoke('fetch-github-security-alerts', owner, repo, token),
  fetchPRs: (owner, repo, provider, token, repoName, state, page, pageSize, sourceBranch, targetBranch) => ipcRenderer.invoke('fetch-prs', owner, repo, provider, token, repoName, state, page, pageSize, sourceBranch, targetBranch),
  fetchPRDetail: (owner, repo, prNumber, provider, token) => ipcRenderer.invoke('fetch-pr-detail', owner, repo, prNumber, provider, token),
  createPRComment: (owner, repo, prNumber, provider, token, body) => ipcRenderer.invoke('create-pr-comment', owner, repo, prNumber, provider, token, body),
  approvePR: (owner, repo, prNumber, provider, token, body) => ipcRenderer.invoke('approve-pr', owner, repo, prNumber, provider, token, body),
  getGitUser: (repoPath) => ipcRenderer.invoke('get-git-user', repoPath),
  getGitHubUser: (token) => ipcRenderer.invoke('get-github-user', token),
  fetchJira: (config, issueKey) => ipcRenderer.invoke('fetch-jira', config, issueKey),
  extractJiraKey: (...sources) => ipcRenderer.invoke('extract-jira-key', ...sources),
  fetchAIReview: (aiConfig, jiraDescription, files) => ipcRenderer.invoke('fetch-ai-review', aiConfig, jiraDescription, files),
  streamAIReview: (aiConfig, jiraDescription, files, onChunk) => {
    const chunkHandler = (_event: any, chunk: string) => onChunk(chunk);
    const doneHandler = () => {
      ipcRenderer.removeListener('ai-review-chunk', chunkHandler);
      ipcRenderer.removeListener('ai-review-done', doneHandler);
      ipcRenderer.removeListener('ai-review-error', errorHandler);
    };
    const errorHandler = (_event: any, err: string) => {
      ipcRenderer.removeListener('ai-review-chunk', chunkHandler);
      ipcRenderer.removeListener('ai-review-done', doneHandler);
      ipcRenderer.removeListener('ai-review-error', errorHandler);
    };
    ipcRenderer.on('ai-review-chunk', chunkHandler);
    ipcRenderer.on('ai-review-done', doneHandler);
    ipcRenderer.on('ai-review-error', errorHandler);
    return ipcRenderer.invoke('stream-ai-review', aiConfig, jiraDescription, files);
  },
  openUrl: (url) => ipcRenderer.invoke('open-url', url),
  detectProvider: (remoteUrl) => ipcRenderer.invoke('detect-provider', remoteUrl),
  getCompareUrl: (remoteUrl, base, release) => ipcRenderer.invoke('get-compare-url', remoteUrl, base, release),
  getPRsUrl: (remoteUrl) => ipcRenderer.invoke('get-prs-url', remoteUrl),
  getCommitUrl: (remoteUrl, hash) => ipcRenderer.invoke('get-commit-url', remoteUrl, hash),
  selectWorkspace: () => ipcRenderer.invoke('select-workspace'),
  cloneRepo: (url, workspacePath, override) => ipcRenderer.invoke('clone-repo', url, workspacePath, override),
  onSyncProgress: (callback) => {
    const handler = (_event: any, progress: { done: number; total: number }) => callback(progress);
    ipcRenderer.on('sync-progress', handler);
    return () => ipcRenderer.removeListener('sync-progress', handler);
  },
  loadWorkspaces: () => ipcRenderer.invoke('load-workspaces'),
  loadActiveWorkspaceId: () => ipcRenderer.invoke('load-active-workspace-id'),
  addWorkspace: (ws) => ipcRenderer.invoke('add-workspace', ws),
  removeWorkspace: (id) => ipcRenderer.invoke('remove-workspace', id),
  activateWorkspace: (id) => ipcRenderer.invoke('activate-workspace', id),
  saveWorkspaceConfig: (id, config) => ipcRenderer.invoke('save-workspace-config', id, config),
  saveWorkspaces: (wsList) => ipcRenderer.invoke('save-workspaces', wsList),
  k8sContexts: () => ipcRenderer.invoke('k8s-contexts'),
  loadKubeContextSettings: () => ipcRenderer.invoke('k8s-context-settings'),
  saveKubeContextSettings: (contextName, setting) => ipcRenderer.invoke('save-k8s-context-settings', contextName, setting),
  k8sNamespaces: (contextName) => ipcRenderer.invoke('k8s-namespaces', contextName),
  k8sDeployments: (contextName, namespace) => ipcRenderer.invoke('k8s-deployments', contextName, namespace),
  k8sDeploymentDetail: (contextName, namespace, name) => ipcRenderer.invoke('k8s-deployment-detail', contextName, namespace, name),
  k8sDeploymentPods: (contextName, namespace, name) => ipcRenderer.invoke('k8s-deployment-pods', contextName, namespace, name),
  k8sPodLogs: (contextName, namespace, name, container, tailLines) => ipcRenderer.invoke('k8s-pod-logs', contextName, namespace, name, container, tailLines),
  k8sPodLogStreamStart: (streamId, contextName, namespace, name, container) => ipcRenderer.invoke('k8s-pod-log-stream-start', streamId, contextName, namespace, name, container),
  k8sPodLogStreamStop: (streamId) => ipcRenderer.invoke('k8s-pod-log-stream-stop', streamId),
  onK8sPodLogChunk: (callback) => {
    const handler = (_event: any, streamId: string, chunk: string) => callback(streamId, chunk);
    ipcRenderer.on('k8s-pod-log-chunk', handler);
    return () => ipcRenderer.removeListener('k8s-pod-log-chunk', handler);
  },
  onK8sPodLogStreamStatus: (callback) => {
    const handler = (_event: any, streamId: string, status: 'end' | 'error', message?: string) => callback(streamId, status, message);
    ipcRenderer.on('k8s-pod-log-stream-status', handler);
    return () => ipcRenderer.removeListener('k8s-pod-log-stream-status', handler);
  },
  saveK8sLogs: (filename, content) => ipcRenderer.invoke('save-k8s-logs', filename, content),
  k8sRestartDeployment: (contextName, namespace, name) => ipcRenderer.invoke('k8s-restart-deployment', contextName, namespace, name),
  k8sRestartAllDeployments: (contextName, namespace) => ipcRenderer.invoke('k8s-restart-all-deployments', contextName, namespace),
  k8sDeleteJob: (contextName, namespace, name) => ipcRenderer.invoke('k8s-delete-job', contextName, namespace, name),
  k8sDeleteResource: (contextName, namespace, kind, name) => ipcRenderer.invoke('k8s-delete-resource', contextName, namespace, kind, name),
  k8sDescribeResource: (contextName, namespace, kind, name) => ipcRenderer.invoke('k8s-describe-resource', contextName, namespace, kind, name),
  k8sResources: (contextName, namespace, kind) => ipcRenderer.invoke('k8s-resources', contextName, namespace, kind),
  loadKubeContext: () => ipcRenderer.invoke('load-kube-context'),
  saveKubeContext: (contextName) => ipcRenderer.invoke('save-kube-context', contextName),
};

contextBridge.exposeInMainWorld('api', api);
