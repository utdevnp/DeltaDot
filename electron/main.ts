import { app, BrowserWindow, ipcMain, shell, dialog, net } from 'electron';
import { join, dirname, resolve, basename, relative, isAbsolute } from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import { writeFile, readFile, mkdtemp, rename, rm, lstat, realpath } from 'fs/promises';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { randomUUID } from 'crypto';
import {
  loadGlobalConfig,
  saveGlobalConfig,
  loadCache,
  saveCache,
  findGitRepos,
  resolveInitialRepos,
  resolveCliConfig,
  loadWorkspaces,
  saveWorkspaces,
  loadWorkspaceConfig,
  saveWorkspaceConfig,
  loadActiveWorkspaceId,
  saveActiveWorkspaceId,
  loadKubeContext,
  saveKubeContext,
} from '../core/config.js';
import { analyzeRepo, countCommitsSinceTag, fetchBranchCommits, fetchCommitDetail, getRepoGitInfo, run } from '../core/git.js';
import { commitLocalChanges, discardAllLocalChanges, discardLocalFile, fetchRepoTags, getLocalChanges } from '../core/local-changes.js';
import { forceReplaceRepo } from '../core/force-fetch.js';
import { getRemoteUrl, getCompareUrl, getPRsUrl, getCommitUrl } from '../core/remote.js';
import { getRemoteOwnerRepo, fetchPRs, fetchPRDetail, createPRComment, approvePR, detectProviderFromRemote } from '../core/pr.js';
import { fetchGitHubSecurityAlerts } from '../core/services/github-security.js';
import { fetchJiraIssue, extractJiraIssueKey } from '../core/services/tasks/jira.js';
import { fetchAIReview, streamAIReview } from '../core/services/ai/review.js';
import { getKubeContexts, getKubeNamespaces, getKubeDeployments, getKubeDeploymentDetail, getKubeResourceExists, getKubeDeploymentPods, getKubePodLogs, streamKubePodLogs, getKubeResources, restartKubeDeployment, restartAllKubeDeployments, deleteKubeJob, deleteKubeResource, describeKubeResource } from '../core/k8s.js';
import { loadKubeContextSettings, saveKubeContextSettings } from '../core/kube-context-settings.js';
import { database, initializeDatabase } from '../core/sqlite-storage.js';
import type { AppConfig, AppNotification, RepoState, CacheFile, PR, Provider, ThemeMode, Workspace, KubeResourceKind, KubeContextSettings, ForceFetchPreflight, InfraProfile, InfraScopeMap, InfraSimulationRun, InfraSimulatorSettings, InfraTokenProfile, InfraScenario, NotificationOperation, NotificationPreferences, JiraPRSearch } from '../core/types.js';
import { parseInfraScopeMapJson } from '../core/infra-scope-map.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

let mainWindow: BrowserWindow | null = null;
const kubeLogStreams = new Map<string, AbortController>();
const activeJiraSearches = new Set<string>();
const jiraSearchDelay: Record<Provider, number> = { github: 5000, gitlab: 1000, bitbucket: 3600 };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type JiraSearchRequest = { workspace: string; key: string; repos: Array<{ path: string; name: string }>; provider?: Provider; token: string; jiraConfig: { url: string; email: string; apiToken: string }; retry?: boolean };

async function runJiraPRSearch(request: JiraSearchRequest): Promise<void> {
  const { workspace, key } = request;
  const jobId = `${workspace}:${key}`;
  if (activeJiraSearches.has(jobId)) return;
  activeJiraSearches.add(jobId);
  try {
    const previous = request.retry ? database().loadJiraPRSearch(workspace, key) : null;
    const jira = previous?.jira ?? await fetchJiraIssue(request.jiraConfig, key);
    const repos: JiraPRSearch['repos'] = request.repos.map((repo) => {
      const old = previous?.repos.find((item) => item.path === repo.path);
      return {
        ...repo,
        status: (request.retry && old?.status === 'completed' ? 'completed' : 'pending') as 'pending' | 'completed' | 'failed',
        error: undefined,
      };
    });
    const saved: JiraPRSearch = { workspace, key, jira, prs: previous?.prs ?? [], repos, status: 'running', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    database().saveJiraPRSearch(saved);
    const candidates = repos.filter((repo) => repo.status !== 'completed');
    for (const [index, repo] of candidates.entries()) {
      let repoProvider: Provider = request.provider ?? 'github';
      try {
        const remote = await getRemoteOwnerRepo(repo.path);
        if (!remote) throw new Error('Could not detect repository remote.');
        const remoteUrl = await getRemoteUrl(repo.path);
        const provider = request.provider ?? detectProviderFromRemote(remoteUrl);
        repoProvider = provider;
        const page = await fetchPRs(remote.owner, remote.repo, provider, request.token, repo.name, 'all-search', 1, 100, undefined, undefined, net.fetch);
        const keyLower = key.toLowerCase();
        const all = page.prs;
        for (const pr of all.filter((item) => `${item.title} ${item.sourceBranch} ${item.repoName}`.toLowerCase().includes(keyLower))) {
          try {
            const detail = await fetchPRDetail(remote.owner, remote.repo, pr.number, provider, request.token);
            if (`${pr.title} ${pr.sourceBranch} ${pr.repoName} ${detail.description ?? ''}`.toLowerCase().includes(keyLower)) {
              saved.prs = [...saved.prs.filter((item) => !(item.repoName === pr.repoName && item.number === pr.number)), { ...pr, mergedAt: detail.mergedAt, mergedBy: detail.mergedBy, additions: detail.additions, deletions: detail.deletions, changedFiles: detail.changedFiles }];
            }
          } catch { /* Keep title/branch matches available when detail lookup fails. */
            saved.prs = [...saved.prs.filter((item) => !(item.repoName === pr.repoName && item.number === pr.number)), pr];
          }
          await pause(jiraSearchDelay[provider]);
        }
        repo.status = 'completed'; delete repo.error;
      } catch (error) {
        repo.status = 'failed'; repo.error = error instanceof Error ? error.message : String(error);
      }
      saved.updatedAt = new Date().toISOString();
      saved.status = repos.some((item) => item.status === 'failed') ? 'partial' : 'running';
      database().saveJiraPRSearch(saved);
      if (index < candidates.length - 1) await pause(jiraSearchDelay[repoProvider]);
    }
    const failed = repos.filter((repo) => repo.status !== 'completed');
    saved.status = failed.length ? 'partial' : 'completed';
    saved.updatedAt = new Date().toISOString();
    database().saveJiraPRSearch(saved);
    const message = failed.length ? `Found ${saved.prs.length} PR${saved.prs.length === 1 ? '' : 's'}; ${failed.length} repository search${failed.length === 1 ? '' : 'es'} failed: ${failed.map((repo) => repo.name).join(', ')}.` : `${saved.prs.length} PR${saved.prs.length === 1 ? '' : 's'} found across ${repos.length} repositories.`;
    persistNotification('prs', failed.length ? 'Jira PR search partially complete' : 'Jira PR search complete', message, { view: 'prs', searchedKey: key });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    persistNotification('prs', 'Jira PR search failed', `${key}: ${message}`, { view: 'prs', searchedKey: key });
  } finally { activeJiraSearches.delete(jobId); }
}

// The Kubernetes client's undici request can surface an intentional abort as
// an uncaught exception after the IPC stop handler has completed. Aborting a
// log stream is normal user activity, so suppress only AbortError here; all
// other uncaught exceptions keep Electron's normal crash behavior.
process.on('uncaughtException', (error) => {
  if (error instanceof Error && error.name === 'AbortError') return;
  throw error;
});

const isDev = process.env.NODE_ENV === 'development' || process.argv.includes('--dev');
let notificationPollInFlight = false;

function kubeResourceLabel(kind: string): string {
  const labels: Record<string, string> = {
    pods: 'Pod', deployments: 'Deployment', configmaps: 'ConfigMap', secrets: 'Secret',
    services: 'Service', statefulsets: 'StatefulSet', daemonsets: 'DaemonSet',
    ingresses: 'Ingress', jobs: 'Job', cronjobs: 'CronJob', nodes: 'Node',
  };
  return labels[kind] ?? 'Resource';
}

function emitNotificationDataChanged(): void {
  mainWindow?.webContents.send('notification-data-changed');
}

function notificationAllowed(category: AppNotification['category'], context?: string): boolean {
  const preferences = database().loadNotificationPreferences();
  if (!preferences.categories[category]) return false;
  if (category !== 'kubernetes') return true;
  if (!context || !preferences.kubeContexts.includes(context)) return false;
  return database().loadKubeContextSettings()[context]?.enabled !== false;
}

function persistNotification(category: AppNotification['category'], title: string, message: string,
  destination: AppNotification['destination'], operationId?: string, requestedAt?: string): void {
  if (!notificationAllowed(category, category === 'kubernetes' ? (destination as Extract<AppNotification['destination'], { view: 'k8s' }>).context : undefined)) return;
  database().addNotification({ id: randomUUID(), category, title, message, createdAt: new Date().toISOString(), ...(requestedAt ? { requestedAt } : {}), readAt: null, destination }, operationId);
  emitNotificationDataChanged();
}

async function pollNotificationOperations(): Promise<void> {
  if (notificationPollInFlight) return;
  notificationPollInFlight = true;
  try {
    const pending = database().listPendingNotificationOperations();
    if (pending.length === 0) return;
    const availableContexts = new Set((await getKubeContexts()).map((context) => context.name));
    for (const operation of pending) {
      if (!availableContexts.has(operation.context) || !notificationAllowed(operation.category, operation.context)) continue;
      let complete = false;
      let failure = '';
      try {
        if (operation.kind === 'kube-delete') {
          complete = !(await getKubeResourceExists(operation.context, operation.namespace, operation.resourceKind, operation.resourceName));
        } else {
          const detail = await getKubeDeploymentDetail(operation.context, operation.namespace, operation.resourceName);
          const restartedAt = detail.annotations['kubectl.kubernetes.io/restartedAt'] ?? '';
          const ready = detail.ready >= detail.replicas && detail.available >= detail.replicas && detail.updated >= detail.replicas;
          complete = restartedAt !== (operation.baselineUpdatedAt ?? '') && ready;
          const stalled = detail.conditions.some((condition) => condition.type === 'Progressing' && condition.status === 'False' && condition.reason === 'ProgressDeadlineExceeded');
          if (stalled) failure = 'The deployment rollout exceeded its progress deadline.';
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        if (/404|not found/i.test(detail) && operation.kind === 'kube-delete') complete = true;
        else if (/404|not found/i.test(detail) && operation.kind === 'kube-restart') failure = 'The deployment no longer exists.';
        else if (Date.now() - new Date(operation.createdAt).getTime() > 30 * 60 * 1000) failure = `Could not confirm the action: ${detail}`;
      }
      if (!complete && !failure && Date.now() - new Date(operation.createdAt).getTime() > 30 * 60 * 1000) failure = 'Timed out while waiting for Kubernetes to finish the action.';
      if (!complete && !failure) continue;
      const status = complete ? 'completed' : 'failed';
      database().updateNotificationOperation(operation.id, status, failure || undefined);
      const label = kubeResourceLabel(operation.resourceKind);
      const action = operation.kind === 'kube-delete' ? 'deletion' : 'restart';
      const title = complete ? `${label} ${operation.kind === 'kube-delete' ? 'deleted' : 'restarted'}` : `${label} ${action} not confirmed`;
      const resource = operation.namespace ? `${operation.namespace}/${operation.resourceName}` : operation.resourceName;
      persistNotification('kubernetes', title,
        complete ? `${resource} in ${operation.context} ${operation.kind === 'kube-delete' ? 'was deleted' : 'finished restarting'}.`
          : `${resource} in ${operation.context}: ${failure}`,
        { view: 'k8s', context: operation.context, namespace: operation.namespace, resourceName: operation.resourceName, resourceKind: operation.resourceKind as KubeResourceKind }, operation.id);
    }
  } finally {
    notificationPollInFlight = false;
  }
}

function isPrivateAddress(address: string): boolean {
  const normalized = address.toLowerCase();
  if (normalized.startsWith('::ffff:')) return isPrivateAddress(normalized.slice(7));
  if (normalized.includes(':')) return normalized === '::' || normalized === '::1'
    || normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('fe8')
    || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')
    || normalized.startsWith('ff') || normalized.startsWith('2001:db8');
  const octets = normalized.split('.').map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = octets as [number, number, number, number];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

async function fetchScopeMapSource(rawUrl: string): Promise<{ name: string; sourceRef: string; entries: ReturnType<typeof parseInfraScopeMapJson> }> {
  const url = new URL(rawUrl);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Scope map URLs must use HTTPS and must not contain credentials.');
  if (url.hostname === 'localhost' || url.hostname.endsWith('.local')) throw new Error('Local network URLs cannot be used as scope map sources.');
  const addresses = isIP(url.hostname) ? [{ address: url.hostname }] : await lookup(url.hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some((entry) => isPrivateAddress(entry.address))) throw new Error('Scope map URL must resolve to a public host.');
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Scope map request failed with HTTP ${response.status}.`);
  const declaredSize = Number(response.headers.get('content-length') ?? 0);
  if (declaredSize > 1_000_000) throw new Error('Scope map JSON is larger than 1 MB.');
  const body = await response.text();
  if (new TextEncoder().encode(body).byteLength > 1_000_000) throw new Error('Scope map JSON is larger than 1 MB.');
  const entries = parseInfraScopeMapJson(body);
  return { name: decodeURIComponent(url.pathname.split('/').filter(Boolean).at(-1) || url.hostname).replace(/\.json$/i, ''), sourceRef: url.toString(), entries };
}

function parseScopeMapFile(name: string, sourceRef: string, content: string) {
  if (new TextEncoder().encode(content).byteLength > 1_000_000) throw new Error('Scope map JSON is larger than 1 MB.');
  return { name: name.replace(/\.json$/i, ''), sourceRef, entries: parseInfraScopeMapJson(content) };
}

// ─── Window ────────────────────────────────────────────────────────────────

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    title: 'DeltaDot',
    backgroundColor: '#0d1117',
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  if (isDev) {
    mainWindow.loadURL('http://127.0.0.1:5173');
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    mainWindow.loadFile(join(__dirname, '..', '..', 'dist', 'index.html'));
  }

  // Diagnostics — surface load failures in the terminal
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error(`[DeltaDot] did-fail-load (${code}): ${desc} — ${url}`);
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    console.error(`[DeltaDot] render-process-gone: ${JSON.stringify(details)}`);
  });
  mainWindow.webContents.on('console-message', (event: any) => {
    // Electron >= 32: single object event { level, message, lineNumber, sourceId }
    const message = event?.message ?? '';
    if (/error|fail|uncaught/i.test(message)) console.error(`[renderer] ${message}`);
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

// ─── State ──────────────────────────────────────────────────────────────────

let currentConfig: AppConfig | null = null;
let currentRepos: RepoState[] = [];
let currentCache: CacheFile | null = null;

// ─── IPC Handlers ───────────────────────────────────────────────────────────

ipcMain.handle('get-app-info', () => ({
  version: app.getVersion(),
  name: app.getName(),
  databasePath: database().databasePath,
}));

ipcMain.handle('initialize', async (_event, cliArgs: Partial<AppConfig>) => {
  const savedCfg = await loadGlobalConfig();
  const merged: AppConfig = {
    ...savedCfg,
    ...cliArgs,
    workspace: cliArgs.workspace ?? savedCfg.workspace ?? '',
    base: cliArgs.base ?? savedCfg.base ?? 'main',
    release: cliArgs.release ?? savedCfg.release ?? 'R10',
    releaseStartDate: cliArgs.releaseStartDate ?? savedCfg.releaseStartDate ?? '',
    syncInterval: cliArgs.syncInterval ?? savedCfg.syncInterval ?? 30,
    token: cliArgs.token ?? savedCfg.token ?? '',
    provider: (cliArgs.provider ?? savedCfg.provider ?? 'github') as Provider,
    taskProvider: savedCfg.taskProvider ?? 'none',
    jiraUrl: savedCfg.jiraUrl ?? '',
    jiraEmail: savedCfg.jiraEmail ?? '',
    jiraApiToken: savedCfg.jiraApiToken ?? '',
    aiProvider: (savedCfg.aiProvider ?? 'none') as any,
    aiApiKey: savedCfg.aiApiKey ?? '',
    aiApiUrl: savedCfg.aiApiUrl ?? '',
    aiModel: savedCfg.aiModel ?? 'gpt-4o',
    aiSystemPrompt: savedCfg.aiSystemPrompt ?? '',
    theme: (savedCfg.theme ?? 'system') as ThemeMode,
    hiddenNavItems: savedCfg.hiddenNavItems ?? ['config', 'prs', 'review', 'mapping', 'infrastructure'],
    defaultView: (savedCfg.defaultView ?? 'list') as 'list' | 'prs',
    activeDeploymentMappingView: savedCfg.activeDeploymentMappingView ?? 'mapping',
  };
  currentConfig = merged;
  return merged;
});

ipcMain.handle('select-workspace', async () => {
  const result = await dialog.showOpenDialog(mainWindow!, {
    properties: ['openDirectory'],
    title: 'Select Workspace Directory',
    message: 'Choose a folder containing Git repositories to monitor',
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

ipcMain.handle('clone-repo', async (_event, cloneUrl: string, workspacePath: string, override = false) => {
  let tempRoot: string | null = null;
  let keepRecoveryCopy = false;
  try {
    const normalizedUrl = cloneUrl.trim().replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/\.git$/i, '');
    const repoName = normalizedUrl.split(/[/:]/).pop() || 'repo';
    if (repoName === '.' || repoName === '..' || repoName !== basename(repoName)) throw new Error('Could not determine a safe repository folder name from this URL.');
    const workspace = resolve(workspacePath);
    const dest = join(workspace, repoName);
    if (resolve(dirname(dest)) !== workspace) throw new Error('The clone destination must be inside the selected workspace.');
    let destinationExists = false;
    try { await lstat(dest); destinationExists = true; }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; }
    if (destinationExists && !override) throw new Error(`A folder named "${repoName}" already exists. Enable Override existing repository to replace it with a clean clone.`);

    tempRoot = await mkdtemp(join(workspace, '.deltadot-clone-'));
    const cloneTarget = join(tempRoot, repoName);
    // Use GIT_SSH_COMMAND to auto-accept new host keys (non-interactive)
    const gitSshCmd = process.env.GIT_SSH_COMMAND || 'ssh -o StrictHostKeyChecking=accept-new';
    execFileSync('git', ['clone', cloneUrl, cloneTarget], {
      cwd: workspace,
      encoding: 'utf8',
      timeout: 120000, // 2 min timeout
      env: {
        ...process.env,
        GIT_SSH_COMMAND: gitSshCmd,
      },
    });
    if (destinationExists) {
      const recoveryPath = join(tempRoot, `${repoName}-previous`);
      await rename(dest, recoveryPath);
      try { await rename(cloneTarget, dest); }
      catch (swapError) {
        try { await rename(recoveryPath, dest); }
        catch (restoreError) {
          keepRecoveryCopy = true;
          throw new Error(`Could not install the clean clone. The previous repository is preserved at ${recoveryPath}. ${String(restoreError)}`);
        }
        throw swapError;
      }
    } else {
      await rename(cloneTarget, dest);
    }
    return { success: true, path: dest, name: repoName };
  } catch (err: any) {
    const msg = err?.stderr?.toString() || err?.message || String(err);
    // Clean up common error messages
    const cleaned = msg
      .replace(/^fatal:\s*/i, '')
      .replace(/^Cloning into.*?\n/i, '')
      .trim();
    return { success: false, error: cleaned };
  } finally {
    if (tempRoot && !keepRecoveryCopy) await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }
});

ipcMain.handle('find-repos', async (_event, workspace: string) => {
  return findGitRepos(workspace);
});

ipcMain.handle('load-cache', async (_event, workspace: string, base?: string, release?: string) => {
  currentCache = await loadCache(workspace, base, release);
  return currentCache;
});

ipcMain.handle('save-cache', async (_event, cache: CacheFile) => {
  currentCache = cache;
  await saveCache(cache);
});

ipcMain.handle('load-open-pr-cache', (_event, workspace: string, repositories: Array<{ path: string; name: string }>) => {
  return database().loadOpenPRCache(workspace, repositories);
});

ipcMain.handle('replace-open-pr-cache-for-repo', (_event, workspace: string, repoPath: string, prs: PR[]) => {
  database().replaceOpenPRCacheForRepo(workspace, repoPath, prs);
});

ipcMain.handle('list-jira-pr-searches', (_event, workspace: string) => {
  return database().listJiraPRSearches(workspace);
});
ipcMain.handle('load-jira-pr-search', (_event, workspace: string, key: string) => database().loadJiraPRSearch(workspace, key));
ipcMain.handle('start-jira-pr-search', (_event, request: JiraSearchRequest) => {
  if (activeJiraSearches.has(`${request.workspace}:${request.key}`)) return { started: false };
  void runJiraPRSearch(request);
  return { started: true };
});

ipcMain.handle('load-current-mapping-report', async (_event, workspaceId: string) => {
  return database().loadCurrentReport<unknown>(workspaceId);
});

ipcMain.handle('save-current-mapping-report', async (_event, workspaceId: string, report: unknown | null) => {
  database().saveCurrentReport(workspaceId, report);
});

ipcMain.handle('infra-list-profiles', (_event, workspaceId: string) => database().listInfraProfiles(workspaceId));
ipcMain.handle('infra-save-profile', (_event, profile: InfraProfile) => database().saveInfraProfile(profile));
ipcMain.handle('infra-delete-profile', (_event, workspaceId: string, profileId: string) => database().deleteInfraProfile(workspaceId, profileId));
ipcMain.handle('infra-list-scope-maps', (_event, workspaceId: string) => database().listInfraScopeMaps(workspaceId));
ipcMain.handle('infra-save-scope-map', (_event, scopeMap: InfraScopeMap) => database().saveInfraScopeMap(scopeMap));
ipcMain.handle('infra-import-scope-map-file', async () => {
  const options = { properties: ['openFile'] as Array<'openFile'>, filters: [{ name: 'JSON scope map', extensions: ['json'] }] };
  const selection = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
  if (selection.canceled || !selection.filePaths[0]) return null;
  const filePath = selection.filePaths[0];
  return parseScopeMapFile(basename(filePath), filePath, await readFile(filePath, 'utf8'));
});
ipcMain.handle('infra-import-scope-map-url', (_event, url: string) => fetchScopeMapSource(url));
ipcMain.handle('infra-list-token-profiles', (_event, workspaceId: string, profileId?: string) => database().listInfraTokenProfiles(workspaceId, profileId));
ipcMain.handle('infra-save-token-profile', (_event, token: InfraTokenProfile) => database().saveInfraTokenProfile(token));
ipcMain.handle('infra-delete-token-profile', (_event, workspaceId: string, tokenId: string) => database().deleteInfraTokenProfile(workspaceId, tokenId));
ipcMain.handle('infra-list-scenarios', (_event, workspaceId: string) => database().listInfraScenarios(workspaceId));
ipcMain.handle('infra-save-scenario', (_event, scenario: InfraScenario) => database().saveInfraScenario(scenario));
ipcMain.handle('infra-save-run', (_event, run: InfraSimulationRun) => database().saveInfraSimulationRun(run));
ipcMain.handle('infra-list-runs', (_event, workspaceId: string, limit?: number) => database().listInfraSimulationRuns(workspaceId, limit));
ipcMain.handle('infra-load-settings', (_event, workspaceId: string) => database().loadInfraSimulatorSettings(workspaceId));
ipcMain.handle('infra-save-settings', (_event, workspaceId: string, settings: InfraSimulatorSettings) => database().saveInfraSimulatorSettings(workspaceId, settings));

ipcMain.handle('load-mapping-column-prefs', async (_event, legacy?: Record<string, string[]>) => {
  return database().loadMappingColumnPrefs(legacy);
});

ipcMain.handle('save-mapping-column-prefs', async (_event, preferences: Record<string, string[]>) => {
  database().saveMappingColumnPrefs(preferences);
});

ipcMain.handle('load-config', async () => {
  return loadGlobalConfig();
});

ipcMain.handle('save-config', async (_event, cfg: AppConfig) => {
  currentConfig = cfg;
  await saveGlobalConfig(cfg);
});

ipcMain.handle('load-notification-preferences', () => database().loadNotificationPreferences());
ipcMain.handle('save-notification-preferences', (_event, preferences: NotificationPreferences) => {
  database().saveNotificationPreferences(preferences);
  void pollNotificationOperations();
});
ipcMain.handle('list-notifications', () => database().listNotifications());
ipcMain.handle('create-notification', (_event, notification: AppNotification) => {
  persistNotification(notification.category, notification.title, notification.message, notification.destination, undefined, notification.requestedAt);
  return database().listNotifications();
});
ipcMain.handle('mark-notification-read', (_event, id: string) => {
  database().markNotificationRead(id);
  emitNotificationDataChanged();
  return database().listNotifications();
});
ipcMain.handle('mark-all-notifications-read', () => {
  database().markAllNotificationsRead();
  emitNotificationDataChanged();
  return database().listNotifications();
});

ipcMain.handle('get-config', () => currentConfig);

ipcMain.handle('sync-one-repo', async (_event, repoPath: string, base: string, release: string, fetchMode: 'all' | 'origin' = 'all') => {
  const result = await analyzeRepo(repoPath, base, release, fetchMode);
  // Update in-memory list
  const idx = currentRepos.findIndex((r) => r.path === repoPath);
  if (idx !== -1) currentRepos[idx] = result;
  else currentRepos.push(result);
  return result;
});

ipcMain.handle('get-local-changes', (_event, repoPath: string) => getLocalChanges(repoPath));
ipcMain.handle('get-repo-git-info', (_event, repoPath: string) => getRepoGitInfo(repoPath));
ipcMain.handle('count-commits-since-tag', (_event, repoPath: string, branch: string, deployedVersion?: string) => countCommitsSinceTag(repoPath, branch, deployedVersion));
ipcMain.handle('remove-repo-folder', async (_event, repoPath: string) => {
  if (!currentConfig?.workspace) throw new Error('No active workspace is configured.');
  const workspaceRoot = await realpath(resolve(currentConfig.workspace));
  const target = await realpath(resolve(repoPath));
  const pathFromWorkspace = relative(workspaceRoot, target);
  if (!pathFromWorkspace || pathFromWorkspace === '..' || pathFromWorkspace.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(pathFromWorkspace)) {
    throw new Error('Only a repository folder inside the active workspace can be removed.');
  }
  const gitRoot = await realpath(await run('git rev-parse --show-toplevel', target));
  if (gitRoot !== target) throw new Error('The selected folder is not the root of a Git repository.');
  await rm(target, { recursive: true, force: false });
  currentRepos = currentRepos.filter((repo) => repo.path !== repoPath);
});
ipcMain.handle('inspect-force-fetch', async (_event, repoPath: string): Promise<ForceFetchPreflight> => {
  let exists = false;
  let remoteUrl = '';
  try {
    const info = await lstat(resolve(repoPath));
    if (!info.isDirectory()) return { exists: false, remoteUrl: '', files: [], commitsAhead: null, aheadCommits: [], error: 'The repository path is not a directory.' };
    exists = true;
    await run('git rev-parse --is-inside-work-tree', repoPath);
    remoteUrl = await run('git remote get-url origin', repoPath);
    if (!remoteUrl) return { exists: true, remoteUrl: '', files: [], commitsAhead: null, aheadCommits: [], error: 'No origin remote is configured.' };
    const local = await getLocalChanges(repoPath);
    return { exists: true, remoteUrl, files: local.files, commitsAhead: local.commitsAhead, aheadCommits: local.aheadCommits };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return { exists, remoteUrl, files: [], commitsAhead: null, aheadCommits: [], error };
  }
});
ipcMain.handle('force-replace-repo', async (event, operationId: string, repoPath: string, remoteUrl: string, base: string, release: string) => {
  const result = await forceReplaceRepo(repoPath, remoteUrl, base, release, (progress) => {
    event.sender.send('force-fetch-progress', operationId, progress);
  });
  const idx = currentRepos.findIndex((repo) => repo.path === repoPath);
  if (idx >= 0) currentRepos[idx] = result;
  else currentRepos.push(result);
  return result;
});
ipcMain.handle('discard-local-file', async (_event, repoPath: string, path: string, untracked: boolean) => {
  await discardLocalFile(repoPath, path, untracked);
  return getLocalChanges(repoPath);
});
ipcMain.handle('discard-all-local-changes', (_event, repoPath: string) => discardAllLocalChanges(repoPath));
ipcMain.handle('fetch-repo-tags', (_event, repoPath: string) => fetchRepoTags(repoPath));
ipcMain.handle('commit-local-changes', (_event, repoPath: string, paths: string[], message: string) => commitLocalChanges(repoPath, paths, message));

ipcMain.handle('sync-all-repos', async (_event, repoPaths: string[], base: string, release: string) => {
  const total = repoPaths.length;
  const results: (RepoState | null)[] = new Array(total).fill(null);

  let lastProgressSent = 0;
  const PROGRESS_THROTTLE = 250;

  const sendProgress = (force = false) => {
    const now = Date.now();
    if (!force && now - lastProgressSent < PROGRESS_THROTTLE) return;
    lastProgressSent = now;
    const done = results.filter((r): r is RepoState => r !== null).length;
    mainWindow?.webContents.send('sync-progress', { done, total });
  };

  const promises = repoPaths.map((p, i) =>
    analyzeRepo(p, base, release)
      .then((result: RepoState) => {
        results[i] = result;
        sendProgress();
      })
      .catch((err: unknown) => {
        results[i] = {
          name: p.split('/').pop() ?? p,
          path: p,
          status: 'error' as const,
          diffCommits: [], latestCommits: [],
          latestVersion: null, latestVersionDate: null,
          currentBranch: '', lastCommitMsg: '', lastCommitAge: '', lastCommitAuthor: '',
          error: err instanceof Error ? err.message : String(err),
        };
        sendProgress();
      })
  );

  await Promise.allSettled(promises);
  sendProgress(true);
  currentRepos = results.filter((r): r is RepoState => r !== null);
  return currentRepos;
});

ipcMain.handle('fetch-commit-detail', async (_event, repoPath: string, hash: string) => {
  return fetchCommitDetail(repoPath, hash);
});

ipcMain.handle('fetch-branch-commits', async (_event, repoPath: string, branch: string) => {
  return fetchBranchCommits(repoPath, branch);
});

ipcMain.handle('get-remote-url', async (_event, repoPath: string) => {
  return getRemoteUrl(repoPath);
});

ipcMain.handle('get-remote-owner-repo', async (_event, repoPath: string) => {
  return getRemoteOwnerRepo(repoPath);
});

ipcMain.handle('fetch-prs', async (_event, owner: string, repo: string, provider: Provider, token: string, repoName?: string, state?: string, page?: number, pageSize?: number, sourceBranch?: string, targetBranch?: string) => {
  return fetchPRs(owner, repo, provider, token, repoName, state, page, pageSize, sourceBranch, targetBranch, net.fetch);
});

ipcMain.handle('fetch-github-security-alerts', async (_event, owner: string, repo: string, token: string) => {
  return fetchGitHubSecurityAlerts(owner, repo, token, net.fetch);
});

ipcMain.handle('fetch-pr-detail', async (_event, owner: string, repo: string, prNumber: number, provider: Provider, token: string) => {
  return fetchPRDetail(owner, repo, prNumber, provider, token);
});

ipcMain.handle('create-pr-comment', async (_event, owner: string, repo: string, prNumber: number, provider: Provider, token: string, body: string) => {
  return createPRComment(owner, repo, prNumber, provider, token, body);
});

ipcMain.handle('approve-pr', async (_event, owner: string, repo: string, prNumber: number, provider: Provider, token: string, body: string) => {
  return approvePR(owner, repo, prNumber, provider, token, body);
});

ipcMain.handle('get-git-user', async (_event, repoPath: string) => {
  // Fetch each value independently so a missing email doesn't swallow the name
  const name = await run('git config user.name', repoPath).catch(() => '');
  const email = await run('git config user.email', repoPath).catch(() => '');
  return { name, email };
});

ipcMain.handle('get-github-user', async (_event, token: string) => {
  try {
    const { getGitHubUser } = await import('../core/services/pr/github.js');
    return await getGitHubUser(token);
  } catch {
    return null;
  }
});

ipcMain.handle('fetch-jira', async (_event, config: { url: string; email: string; apiToken: string }, issueKey: string) => {
  return fetchJiraIssue(config, issueKey);
});

ipcMain.handle('extract-jira-key', async (_event, ...sources: string[]) => {
  return extractJiraIssueKey(...sources);
});

ipcMain.handle('fetch-ai-review', async (_event, aiConfig: any, jiraDescription: string, files: any[]) => {
  return fetchAIReview(aiConfig, jiraDescription, files);
});

ipcMain.handle('stream-ai-review', async (event, aiConfig: any, jiraDescription: string, files: any[]) => {
  try {
    const result = await streamAIReview(aiConfig, jiraDescription, files, (chunk) => {
      event.sender.send('ai-review-chunk', chunk);
    });
    event.sender.send('ai-review-done');
    return result;
  } catch (err: any) {
    event.sender.send('ai-review-error', err?.message ?? String(err));
    throw err;
  }
});

// ─── Kubernetes ──────────────────────────────────────────────────────────────

ipcMain.handle('k8s-contexts', async () => {
  return getKubeContexts();
});

ipcMain.handle('k8s-context-settings', async () => loadKubeContextSettings());

ipcMain.handle('save-k8s-context-settings', async (_event, contextName: string, setting: KubeContextSettings[string]) => {
  await saveKubeContextSettings(contextName, setting);
});

ipcMain.handle('k8s-namespaces', async (_event, contextName: string) => {
  return getKubeNamespaces(contextName);
});

ipcMain.handle('k8s-deployments', async (_event, contextName: string, namespace: string) => {
  return getKubeDeployments(contextName, namespace);
});

ipcMain.handle('k8s-deployment-detail', async (_event, contextName: string, namespace: string, name: string) => {
  return getKubeDeploymentDetail(contextName, namespace, name);
});

ipcMain.handle('k8s-deployment-pods', async (_event, contextName: string, namespace: string, name: string) => {
  return getKubeDeploymentPods(contextName, namespace, name);
});

ipcMain.handle('k8s-pod-logs', async (_event, contextName: string, namespace: string, name: string, container?: string, tailLines?: number) => {
  return getKubePodLogs(contextName, namespace, name, container, tailLines);
});

ipcMain.handle('k8s-pod-log-stream-start', async (_event, streamId: string, contextName: string, namespace: string, name: string, container?: string) => {
  const existing = kubeLogStreams.get(streamId);
  existing?.abort();
  const controller = await streamKubePodLogs(contextName, namespace, name, container,
    (chunk) => mainWindow?.webContents.send('k8s-pod-log-chunk', streamId, chunk),
    () => mainWindow?.webContents.send('k8s-pod-log-stream-status', streamId, 'end'),
    (err) => mainWindow?.webContents.send('k8s-pod-log-stream-status', streamId, 'error', err instanceof Error ? err.message : String(err)),
  );
  kubeLogStreams.set(streamId, controller);
  controller.signal.addEventListener('abort', () => {
    if (kubeLogStreams.get(streamId) === controller) kubeLogStreams.delete(streamId);
  }, { once: true });
});

ipcMain.handle('k8s-pod-log-stream-stop', async (_event, streamId: string) => {
  const controller = kubeLogStreams.get(streamId);
  kubeLogStreams.delete(streamId);
  if (controller && !controller.signal.aborted) {
    try {
      controller.abort();
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) throw err;
    }
  }
});

ipcMain.handle('save-k8s-logs', async (_event, filename: string, content: string) => {
  const result = await dialog.showSaveDialog(mainWindow!, {
    title: 'Save Kubernetes logs',
    defaultPath: filename,
    filters: [{ name: 'Log files', extensions: ['log', 'txt'] }],
  });
  if (result.canceled || !result.filePath) return null;
  await writeFile(result.filePath, content, 'utf8');
  return result.filePath;
});

ipcMain.handle('k8s-restart-deployment', async (_event, contextName: string, namespace: string, name: string) => {
  const track = notificationAllowed('kubernetes', contextName);
  const requestedAt = new Date().toISOString();
  try {
    const result = await restartKubeDeployment(contextName, namespace, name);
    if (track) database().addNotificationOperation({ id: randomUUID(), category: 'kubernetes', kind: 'kube-restart', status: 'pending', context: contextName, namespace, resourceKind: 'deployments', resourceName: name, baselineUpdatedAt: result.baselineUpdatedAt, createdAt: requestedAt });
    return result;
  } catch (error) {
    const operationId = track ? randomUUID() : undefined;
    if (operationId) database().addNotificationOperation({ id: operationId, category: 'kubernetes', kind: 'kube-restart', status: 'failed', context: contextName, namespace, resourceKind: 'deployments', resourceName: name, createdAt: requestedAt, error: error instanceof Error ? error.message : String(error) });
    persistNotification('kubernetes', 'Deployment restart failed', `Could not restart ${namespace}/${name} in ${contextName}: ${error instanceof Error ? error.message : String(error)}`, { view: 'k8s', context: contextName, namespace, resourceName: name, resourceKind: 'deployments' }, operationId);
    throw error;
  }
});

ipcMain.handle('k8s-restart-all-deployments', async (_event, contextName: string, namespace: string) => {
  const track = notificationAllowed('kubernetes', contextName);
  const requestedAt = new Date().toISOString();
  try {
    const result = await restartAllKubeDeployments(contextName, namespace);
    if (track) for (const target of result.targets) database().addNotificationOperation({
      id: randomUUID(), category: 'kubernetes', kind: 'kube-restart', status: 'pending', context: contextName,
      namespace: target.namespace, resourceKind: 'deployments', resourceName: target.name,
      baselineUpdatedAt: target.baselineUpdatedAt, createdAt: requestedAt,
    });
    if (track) for (const failure of result.failures) {
      const operationId = randomUUID();
      const message = `Could not restart deployment ${failure.namespace}/${failure.name}: ${failure.error}`;
      database().addNotificationOperation({ id: operationId, category: 'kubernetes', kind: 'kube-restart', status: 'failed', context: contextName, namespace: failure.namespace, resourceKind: 'deployments', resourceName: failure.name, createdAt: requestedAt, error: failure.error });
      persistNotification('kubernetes', 'Deployment restart failed', `${message} (${contextName})`, { view: 'k8s', context: contextName, namespace: failure.namespace, resourceName: failure.name, resourceKind: 'deployments' }, operationId);
    }
    return result;
  } catch (error) {
    const operationId = track ? randomUUID() : undefined;
    if (operationId) database().addNotificationOperation({ id: operationId, category: 'kubernetes', kind: 'kube-restart', status: 'failed', context: contextName, namespace, resourceKind: 'deployments', resourceName: '*', createdAt: requestedAt, error: error instanceof Error ? error.message : String(error) });
    persistNotification('kubernetes', 'Restart all deployments failed', `Could not restart deployments in ${contextName}/${namespace}: ${error instanceof Error ? error.message : String(error)}`, { view: 'k8s', context: contextName, namespace }, operationId);
    throw error;
  }
});

ipcMain.handle('k8s-delete-job', async (_event, contextName: string, namespace: string, name: string) => {
  return deleteKubeJob(contextName, namespace, name);
});

ipcMain.handle('k8s-delete-resource', async (_event, contextName: string, namespace: string, kind: KubeResourceKind, name: string) => {
  const track = notificationAllowed('kubernetes', contextName);
  const requestedAt = new Date().toISOString();
  try {
    await deleteKubeResource(contextName, namespace, kind, name);
  } catch (error) {
    const operationId = track ? randomUUID() : undefined;
    if (operationId) database().addNotificationOperation({ id: operationId, category: 'kubernetes', kind: 'kube-delete', status: 'failed', context: contextName, namespace, resourceKind: kind, resourceName: name, createdAt: requestedAt, error: error instanceof Error ? error.message : String(error) });
    persistNotification('kubernetes', `${kubeResourceLabel(kind)} deletion failed`, `Could not delete ${namespace ? `${namespace}/` : ''}${name} in ${contextName}: ${error instanceof Error ? error.message : String(error)}`, { view: 'k8s', context: contextName, namespace, resourceName: name, resourceKind: kind }, operationId);
    throw error;
  }
  if (track) {
    database().addNotificationOperation({ id: randomUUID(), category: 'kubernetes', kind: 'kube-delete', status: 'pending', context: contextName, namespace, resourceKind: kind, resourceName: name, createdAt: requestedAt });
  }
});

ipcMain.handle('k8s-describe-resource', async (_event, contextName: string, namespace: string, kind: KubeResourceKind, name: string) => {
  return describeKubeResource(contextName, namespace, kind, name);
});

ipcMain.handle('k8s-resources', async (_event, contextName: string, namespace: string, kind: string) => {
  return getKubeResources(contextName, namespace, kind);
});

ipcMain.handle('load-kube-context', async () => {
  return loadKubeContext();
});

ipcMain.handle('save-kube-context', async (_event, contextName: string) => {
  await saveKubeContext(contextName);
});

// ─── Workspace Management ──────────────────────────────────────────────────

ipcMain.handle('load-workspaces', async () => {
  return loadWorkspaces();
});

ipcMain.handle('add-workspace', async (_event, workspace: Workspace) => {
  const workspaces = await loadWorkspaces();
  const existing = workspaces.findIndex((w) => w.id === workspace.id);
  if (existing !== -1) {
    // Update existing workspace
    workspaces[existing] = workspace;
  } else {
    workspaces.push(workspace);
  }
  await saveWorkspaces(workspaces);
  await saveActiveWorkspaceId(workspace.id);
  return workspaces;
});

ipcMain.handle('remove-workspace', async (_event, id: string) => {
  const workspaces = database().removeWorkspace(id);
  if (workspaces.length === 0) {
    if (currentConfig) currentConfig = { ...currentConfig, workspace: '' };
    currentRepos = [];
    currentCache = null;
  }
  return workspaces;
});

ipcMain.handle('activate-workspace', async (_event, id: string) => {
  const workspaces = await loadWorkspaces();
  const ws = workspaces.find((w) => w.id === id);
  if (!ws) throw new Error('Workspace not found');
  await saveActiveWorkspaceId(id);
  // Return config from per-workspace config file, falling back to workspace's stored config
  const saved = await loadWorkspaceConfig(id);
  const config: AppConfig = { ...ws.config, ...saved, workspace: ws.path };
  // Theme is always global — restore it from the global config, never per-workspace
  const globalCfg = await loadGlobalConfig();
  if (globalCfg?.theme) config.theme = globalCfg.theme;
  config.hiddenNavItems = globalCfg?.hiddenNavItems ?? ['config', 'prs', 'review', 'mapping', 'infrastructure'];
  currentConfig = config;
  return config;
});

ipcMain.handle('load-active-workspace-id', async () => {
  return loadActiveWorkspaceId();
});

ipcMain.handle('save-workspace-config', async (_event, id: string, config: AppConfig) => {
  await saveWorkspaceConfig(id, config);
  const workspaces = await loadWorkspaces();
  const idx = workspaces.findIndex((w) => w.id === id);
  if (idx !== -1) {
    workspaces[idx]!.config = config;
    workspaces[idx]!.path = config.workspace;
    await saveWorkspaces(workspaces);
  }
  currentConfig = config;
});

ipcMain.handle('save-workspaces', async (_event, workspaces: Workspace[]) => {
  await saveWorkspaces(workspaces);
});

ipcMain.handle('open-url', async (_event, url: string) => {
  if (url) await shell.openExternal(url);
});

ipcMain.handle('detect-provider', async (_event, remoteUrl: string) => {
  return detectProviderFromRemote(remoteUrl);
});

ipcMain.handle('get-compare-url', async (_event, remoteUrl: string, base: string, release: string) => {
  return getCompareUrl(remoteUrl, base, release);
});

ipcMain.handle('get-prs-url', async (_event, remoteUrl: string) => {
  return getPRsUrl(remoteUrl);
});

ipcMain.handle('get-commit-url', async (_event, remoteUrl: string, hash: string) => {
  return getCommitUrl(remoteUrl, hash);
});

// ─── App Lifecycle ──────────────────────────────────────────────────────────

app.whenReady().then(() => {
  try {
    initializeDatabase().interruptRunningJiraPRSearches();
  } catch (error) {
    console.error('[DeltaDot] Failed to initialize SQLite storage.', error);
    dialog.showErrorBox('DeltaDot storage error', error instanceof Error ? error.message : String(error));
    app.quit();
    return;
  }
  createWindow();
  setInterval(() => { void pollNotificationOperations(); }, 5000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
