// ─── Types ────────────────────────────────────────────────────────────────────

export type RepoStatus = 'loading' | 'stale' | 'syncing' | 'synced' | 'behind' | 'error';
export type View = 'home' | 'list' | 'commits' | 'detail' | 'config' | 'prs' | 'prdetail' | 'review' | 'k8s' | 'mapping' | 'notifications' | 'infrastructure';
export type InputMode = 'none' | 'search' | 'command';
export type Provider = 'github' | 'gitlab' | 'bitbucket';
export type TaskProvider = 'none' | 'jira' | 'clickup' | 'github';
export type ThemeMode = 'dark' | 'light' | 'system';

export type InfraNodeKind = 'client' | 'network' | 'nat' | 'firewall' | 'gateway' | 'middleware' | 'api' | 'database' | 'external';
export type InfraNodeStatus = 'active' | 'paused' | 'down';
export type InfraNodeDisplayMode = 'details' | 'name' | 'icon';
export type InfraCompareMode = 'old-flow-new-config' | 'new-flow-old-config';
export type InfraTokenKind = 'jwt' | 'api-key' | 'opaque-bearer';
export type InfraScopeMapSource = 'file' | 'url' | 'manual';
export type InfraConditionField = 'tokenType' | 'scope' | 'claim' | 'method' | 'path' | 'protocol' | 'port' | 'query' | 'pathParam' | 'userParam' | 'source' | 'destination';
export type InfraConditionOperator = 'equals' | 'contains' | 'startsWith' | 'exists';

export interface InfraCondition {
  id: string;
  field: InfraConditionField;
  operator: InfraConditionOperator;
  value: string;
}

export interface InfraEndpointPolicy {
  method: string;
  path: string;
  requiredScopes?: string[];
  conditions?: InfraCondition[];
}

export interface InfraFirewallRule {
  action: 'allow' | 'deny';
  conditions: InfraCondition[];
}

export interface InfraNodePolicy {
  conditions?: InfraCondition[];
  address?: string;
  cidr?: string;
  exposure?: 'public' | 'private' | 'restricted';
  allowedSourceCidrs?: string[];
  engine?: string;
  endpoints?: InfraEndpointPolicy[];
  routes?: InfraEndpointPolicy[];
  requiredScopes?: string[];
  middlewareType?: 'jwt' | 'scope' | 'jwt-scope' | 'none';
  defaultAction?: 'allow' | 'deny';
  rules?: InfraFirewallRule[];
  sourceTranslation?: string;
  destinationTranslation?: string;
  protocol?: string;
  port?: number;
  allowedProtocols?: string[];
  ports?: number[];
  operations?: string[];
  [key: string]: unknown;
}

export interface InfraNode {
  id: string;
  kind: InfraNodeKind;
  name: string;
  status: InfraNodeStatus;
  position: { x: number; y: number };
  size?: { width: number; height: number };
  config: InfraNodePolicy;
}

export type InfraEdgeStyle = 'default' | 'straight' | 'step' | 'smoothstep';

export interface InfraEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
  targetHandle?: string;
  type?: InfraEdgeStyle;
  label?: string;
  conditions?: InfraCondition[];
}

export interface InfraGraph {
  nodes: InfraNode[];
  edges: InfraEdge[];
}

export interface InfraScopeEntry {
  method: string;
  path: string;
  requiredScopes: string[];
}

export interface InfraScopeMap {
  id: string;
  workspaceId: string;
  name: string;
  sourceType: InfraScopeMapSource;
  sourceRef?: string;
  entries: InfraScopeEntry[];
  createdAt: string;
}

export interface InfraTokenProfile {
  id: string;
  workspaceId: string;
  profileId: string;
  name: string;
  type: InfraTokenKind;
  scopes: string[];
  claims: Record<string, unknown>;
  enabled: boolean;
  signatureValid: boolean;
  expiresAt?: string;
}

export interface InfraProfile {
  id: string;
  workspaceId: string;
  name: string;
  releaseLabel: string;
  parentProfileId?: string;
  compareProfileId?: string;
  scopeMapId?: string;
  graph: InfraGraph;
  createdAt: string;
  updatedAt: string;
}

export interface InfraScenario {
  id: string;
  workspaceId: string;
  name: string;
  method: string;
  path: string;
  protocol: string;
  port?: number;
  source?: string;
  destination?: string;
  headers?: Record<string, string>;
  queryParams: Record<string, string>;
  pathParams: Record<string, string>;
  userParams: Record<string, string>;
  body?: string;
  tokenProfileId?: string;
  createdAt: string;
  updatedAt: string;
}

export type InfraTraceStatus = 'passed' | 'blocked' | 'unreached';
export interface InfraRequestSnapshot {
  method: string;
  path: string;
  protocol: string;
  port?: number;
  source?: string;
  destination?: string;
  url?: string;
  headers?: Record<string, string>;
  queryParams?: Record<string, string>;
  pathParams?: Record<string, string>;
  userParams?: Record<string, string>;
  body?: string;
}
export interface InfraTraceRequest extends Omit<InfraRequestSnapshot, 'body'> {}
export interface InfraTraceEntry {
  nodeId: string;
  nodeName: string;
  nodeKind: InfraNodeKind;
  status: InfraTraceStatus;
  detail: string;
  elapsedMs: number;
  request?: InfraTraceRequest;
  forwardedRequest?: InfraTraceRequest;
  requirements?: string[];
  requestUrl?: string;
}

export interface InfraSimulationResponse {
  statusCode: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
  originNodeId?: string;
  originNodeName: string;
}

export interface InfraLifecycleEvent {
  phase: 'request' | 'response';
  nodeId?: string;
  nodeName: string;
  detail: string;
  url?: string;
  statusCode?: number;
  headers?: Record<string, string>;
}

export interface InfraSimulationResult {
  outcome: 'allowed' | 'denied' | 'unrouted';
  statusCode: number;
  message: string;
  trace: InfraTraceEntry[];
  reachedNodeIds: string[];
  missingScopes: string[];
  request?: InfraRequestSnapshot;
  response?: InfraSimulationResponse;
  lifecycle?: InfraLifecycleEvent[];
}

export interface InfraSimulationRun {
  id: string;
  workspaceId: string;
  profileId: string;
  compareProfileId?: string;
  mode?: InfraCompareMode;
  scenarioId: string;
  result: InfraSimulationResult;
  createdAt: string;
}

export interface InfraSimulatorSettings {
  selectedProfileId?: string;
  compareProfileId?: string;
  compareMode: InfraCompareMode;
  displayMode: InfraNodeDisplayMode;
  toolboxCollapsed?: boolean;
  inspectorCollapsed?: boolean;
  toolboxWidth?: number;
  inspectorWidth?: number;
}

export type NotificationCategory = 'repositories' | 'prs' | 'kubernetes' | 'mapping';
export type NotificationDestination =
  | { view: 'list'; repoPath?: string }
  | { view: 'prs'; searchedKey?: string }
  | { view: 'k8s'; context: string; namespace?: string; resourceName?: string; resourceKind?: KubeResourceKind }
  | { view: 'mapping'; tabId?: string };

export interface AppNotification {
  id: string;
  category: NotificationCategory;
  title: string;
  message: string;
  createdAt: string;
  requestedAt?: string;
  readAt: string | null;
  destination: NotificationDestination;
}

export interface JiraPRSearchRepoState { name: string; path: string; status: 'pending' | 'completed' | 'failed'; error: string | undefined; }
export interface JiraPRSearch {
  workspace: string; key: string; jira: JiraIssue; prs: Array<PR & { mergedAt?: string; mergedBy?: string }>;
  repos: JiraPRSearchRepoState[]; status: 'running' | 'completed' | 'partial' | 'interrupted';
  updatedAt: string; startedAt: string;
}

export interface NotificationPreferences {
  categories: Record<NotificationCategory, boolean>;
  kubeContexts: string[];
}

export type NotificationOperationStatus = 'pending' | 'completed' | 'failed';
export interface NotificationOperation {
  id: string;
  category: NotificationCategory;
  kind: 'kube-restart' | 'kube-delete';
  status: NotificationOperationStatus;
  context: string;
  namespace: string;
  resourceKind: string;
  resourceName: string;
  baselineUpdatedAt?: string;
  createdAt: string;
  error?: string;
}

export interface Workspace {
  id: string;
  name: string;
  displayName?: string;
  path: string;
  color: string;
  isDefault?: boolean;
  config: AppConfig;
}

export const WORKSPACE_COLORS = [
  '#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#a855f7',
  '#06b6d4', '#f97316', '#ec4899', '#8b5cf6', '#14b8a6',
] as const;

export interface BranchPair {
  id: string;
  base: string;
  release: string;
  releaseStartDate?: string;
}

export interface AppConfig {
  workspace: string;
  base: string;
  release: string;
  releaseStartDate?: string;
  branchPairs?: BranchPair[];
  activeBranchPairId?: string;
  syncInterval: number;
  token: string;
  provider: Provider;
  taskProvider: TaskProvider;
  jiraUrl: string;
  jiraEmail: string;
  jiraApiToken: string;
  aiProvider: 'none' | 'openai' | 'anthropic' | 'gemini' | 'ollama' | 'openrouter' | 'deepseek';
  aiApiKey: string;
  aiApiUrl: string;
  aiModel: string;
  aiSystemPrompt: string;
  theme: ThemeMode;
  hiddenNavItems?: Array<'dashboard' | 'list' | 'prs' | 'review' | 'k8s' | 'mapping' | 'infrastructure' | 'config'>;
  defaultView?: 'list' | 'prs';
  ignoredRepos?: string[];
  deploymentMappings?: DeploymentMapping[];
  mappingContext?: string;
  deploymentMappingTabs?: DeploymentMappingTab[];
  activeDeploymentMappingTab?: string;
  activeDeploymentMappingView?: 'mapping' | 'report';
  deploymentMappingView?: 'all' | 'domain';
}

export interface DeploymentMapping {
  id: string;
  context: string;
  namespace: string;
  deployment: string;
  repoPath: string;
  imageVersionOverride?: string;
  baseBranch?: string;
  noRepo?: boolean;
  domainIds?: string[];
  reportComment?: string;
  comparison?: DeploymentTagComparison;
}

export interface DeploymentMappingDomain {
  id: string;
  name: string;
}

export interface DeploymentTagComparison {
  count: number;
  baseAheadCount: number;
  baseBehindCount: number;
  changed: boolean;
  previousTag: string | null;
  latestTag: string;
  latestTagDate: string | null;
  deployedTag: string | null;
  checkedBranch: string;
  status: 'changed' | 'not-synced' | 'synced' | 'error' | 'unknown';
  error: string | null;
  checkedAt: string;
}

export interface DeploymentMappingTab {
  id: string;
  name: string;
  context: string;
  mappings: DeploymentMapping[];
  domains?: DeploymentMappingDomain[];
  deploymentSnapshot?: KubeDeploymentSummary[];
  lastReleaseContext?: string;
  lastReleaseDeploymentSnapshot?: KubeDeploymentSummary[];
}

export interface CommitEntry {
  hash: string;
  message: string;
  author?: string;
  age?: string;
  date?: string;
}

export interface LatestCommit {
  hash: string;
  subject: string;
  author: string;
  age: string;
  date?: string;
}

export interface CommitDetail {
  hash: string;
  author: string;
  date: string;
  subject: string;
  body: string;
  stat: string;
  files?: CommitFile[];
  rawPatch?: string;
}

export interface CommitFile {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  additions: number;
  deletions: number;
  patch?: string;
}

export interface RepoState {
  name: string;
  path: string;
  status: RepoStatus;
  diffCommits: CommitEntry[];
  latestCommits: LatestCommit[];
  baseCommits?: LatestCommit[];
  lastCommitMsg: string;
  lastCommitAge: string;
  lastCommitAuthor: string;
  latestVersion: string | null;
  latestVersionDate: string | null;
  currentBranch: string;
  error: string | null;
  missingRelease?: boolean;
  localChangesCount?: number;
  localCommitsCount?: number | null;
  fetchMode?: 'all' | 'origin';
  baseAheadCount?: number | null;
  releaseAheadCount?: number | null;
  lastSyncedAt?: string;
}


export interface RepoGitInfo {
  currentBranch: string;
  localBranches: string[];
  remoteBranches: string[];
  headCommit: string;
  headSubject: string;
  headDate: string;
  tags: Array<{ name: string; commit: string; date: string; subject: string }>;
}

export interface LocalAheadCommit {
  hash: string;
  subject: string;
  date: string;
}

export interface LocalChangeFile {
  path: string;
  status: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  additions: number;
  deletions: number;
  patch: string;
}

export interface LocalChangesSnapshot {
  files: LocalChangeFile[];
  commitsAhead: number | null;
  aheadCommits: LocalAheadCommit[];
}

export interface ForceFetchPreflight {
  exists: boolean;
  remoteUrl: string;
  files: LocalChangeFile[];
  commitsAhead: number | null;
  aheadCommits: LocalAheadCommit[];
  error?: string;
}

export type ForceFetchProgress = {
  step: 'check' | 'remote' | 'clone' | 'sync' | 'replace';
  status: 'running' | 'success' | 'error';
  message: string;
};

export interface CacheFile {
  workspace: string;
  base: string;
  release: string;
  lastFullSync: string;
  repos: RepoState[];
  prs?: PR[];
  aiReviews?: Record<string, string>;
}

export interface PR {
  number: number;
  title: string;
  author: string;
  state: string;
  sourceBranch: string;
  targetBranch: string;
  createdAt: string;
  url: string;
  repoName: string;
  approved: boolean;
  hasConflicts?: boolean;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
}

export interface PRPage {
  prs: PR[];
  page: number;
  pageSize: number;
  hasMore: boolean;
}

export interface PRCommit {
  hash: string;
  message: string;
  author: string;
  date: string;
}

export interface PRComment {
  id: string;
  type: 'issue' | 'review' | 'pending';
  author: string;
  body: string;
  createdAt: string;
  updatedAt?: string;
  path?: string;
  line?: string;
}

export interface PRDetail {
  number: number;
  title: string;
  description: string;
  author: string;
  state: string;
  draft?: boolean;
  sourceBranch: string;
  targetBranch: string;
  createdAt: string;
  updatedAt: string;
  url: string;
  mergedBy?: string;
  mergedAt?: string;
  mergeCommitSha?: string;
  commentsCount?: number;
  reviewCommentsCount?: number;
  requestedReviewers?: string[];
  approvedBy?: string[];
  changesRequestedBy?: string[];
  commentedBy?: string[];
  assignees?: string[];
  comments: PRComment[];
  reviewers: string[];
  labels: string[];
  repoName?: string;
  
  // New fields
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  commitsCount?: number;
  commits?: PRCommit[];
  files?: PRFile[];
  aiReview?: string;
}

export interface PRFile {
  path: string;
  additions: number;
  deletions: number;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  previousPath?: string;
  patch?: string;
}

export interface JiraIssue {
  key: string;
  summary: string;
  description: string;
  status: string;
  issueType: string;
  assignee: string;
  reporter: string;
  updatedAt?: string;
  url: string;
}

export type ConfigField = 'workspace' | 'base' | 'release' | 'releaseStartDate' | 'syncInterval' | 'token' | 'provider' | 'taskProvider' | 'jiraUrl' | 'jiraEmail' | 'jiraApiToken' | 'aiProvider' | 'aiApiKey' | 'aiApiUrl' | 'aiModel' | 'aiSystemPrompt' | 'theme';

export const CONFIG_FIELDS: ConfigField[] = ['workspace', 'base', 'release', 'releaseStartDate', 'syncInterval', 'token', 'provider', 'taskProvider', 'jiraUrl', 'jiraEmail', 'jiraApiToken', 'aiProvider', 'aiApiKey', 'aiApiUrl', 'aiModel', 'aiSystemPrompt', 'theme'];

export function getVisibleConfigFields(taskProvider: TaskProvider, aiProvider: string): ConfigField[] {
  const fields: ConfigField[] = ['workspace', 'base', 'release', 'releaseStartDate', 'syncInterval', 'token', 'provider', 'taskProvider'];
  if (taskProvider === 'jira') {
    fields.push('jiraUrl', 'jiraEmail', 'jiraApiToken');
  }
  fields.push('aiProvider');
  if (aiProvider && aiProvider !== 'none') {
    fields.push('aiApiKey', 'aiApiUrl', 'aiModel', 'aiSystemPrompt');
  }
  return fields;
}

export const CONFIG_LABELS: Record<ConfigField, string> = {
  workspace:    'Workspace Path',
  base:         'Base Branch',
  release:      'Release Branch',
  releaseStartDate: 'Release Start Date',
  syncInterval: 'Sync Interval (min)',
  token:        'API Token',
  provider:     'Provider',
  taskProvider: 'Task Provider',
  jiraUrl:      'Jira URL',
  jiraEmail:    'Jira Email',
  jiraApiToken: 'Jira API Token',
  aiProvider:     'AI Provider',
  aiApiKey:       'AI API Key',
  aiApiUrl:       'AI API URL',
  aiModel:        'AI Model',
  aiSystemPrompt: 'AI System Prompt',
  theme: 'Theme',
};

// ─── Kubernetes ──────────────────────────────────────────────────────────────

export interface KubeContext {
  name: string;
  cluster: string;
  namespace: string; // default namespace from the kubeconfig context (may be empty)
  current: boolean;
}

export interface KubeContextSetting {
  displayName?: string;
  environment: 'prod' | 'non-prod';
  enabled?: boolean;
  color?: 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple';
}
export type KubeContextSettings = Record<string, KubeContextSetting>;

export interface KubeDeploymentSummary {
  name: string;
  namespace: string;
  image: string; // primary (first) container image
  replicas: number;
  ready: number;
  available: number;
  updated: number;
  strategy: string;
  createdAt: string; // ISO timestamp
  lastUpdated: string; // newest status-condition update time (ISO), '' when unknown
}

export interface KubeContainerPort {
  name?: string;
  containerPort: number;
  protocol?: string;
}

export interface KubeEnvVar {
  name: string;
  value?: string;
  valueFrom?: string; // human-readable source, e.g. "secretRef:my-secret/KEY"
}

export interface KubeResourceSpec {
  requests?: Record<string, string>;
  limits?: Record<string, string>;
}

export interface KubeProbe {
  type: string;
  detail: string; // human-readable probe definition
  initialDelaySeconds?: number;
  periodSeconds?: number;
}

export interface KubeContainer {
  name: string;
  image: string;
  imagePullPolicy?: string;
  ports: KubeContainerPort[];
  env: KubeEnvVar[];
  resources?: KubeResourceSpec;
  command?: string[];
  args?: string[];
  livenessProbe?: KubeProbe | null;
  readinessProbe?: KubeProbe | null;
  startupProbe?: KubeProbe | null;
}

export interface KubeDeploymentDetail {
  name: string;
  namespace: string;
  createdAt: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  replicas: number;
  ready: number;
  available: number;
  updated: number;
  strategyType: string;
  maxSurge?: string;
  maxUnavailable?: string;
  selector: Record<string, string>;
  containers: KubeContainer[];
  conditions: { type: string; status: string; reason?: string }[];
}

// ─── Kubernetes comparison (pure, renderer-safe) ────────────────────────────

export type KubeDiffStatus = 'same' | 'changed' | 'left-only' | 'right-only';

export interface KubeDiffRow {
  key: string;
  label: string;
  left?: string;
  right?: string;
  status: KubeDiffStatus;
}

export interface KubeDiffSection {
  title: string;
  rows: KubeDiffRow[];
}

// ─── Kubernetes tabs (renderer state) ───────────────────────────────────────

export interface KubeWorkloadTab {
  id: string; // `${namespace}/${name}`
  sourceTabId?: string; // tab to return to when this is a pod-logs tab
  context: string;
  name: string;
  namespace: string;
  label?: string; // custom tab label (rename), defaults to `${namespace}/${name}`
  mode?: 'deployment' | 'pod-containers' | 'pod-logs';
  detail: KubeDeploymentDetail | null;
  pods?: KubeResourceList | null;
  selectedPod?: number;
  containers?: string[];
  selectedContainer?: number;
  logs?: string;
  container?: string;
  watch?: boolean;
  streamStatus?: 'stopped' | 'connecting' | 'connected' | 'reconnecting' | 'error';
  watchInterval?: number;
  wrap?: boolean;
  loading: boolean;
  podsLoading?: boolean;
  logsLoading?: boolean;
  logsRefreshing?: boolean;
  logsLoadingPrevious?: boolean;
  logsHasMore?: boolean;
  logsExpanded?: boolean;
  error?: string;
}

export interface KubePodDrilldown {
  podName: string;
  namespace: string;
  containers: string[];
  containerStatuses?: Record<string, string>;
  selectedContainer: number;
  loading?: boolean;
  error?: string;
}

export interface KubeCompareSide {
  context: string; // kube context name (dynamic column label)
  label?: string; // tab label when the context is open as a renamed tab
  deployments: KubeDeploymentSummary[]; // deployments in the compared namespace
  loaded: boolean;
}

export interface KubeCompareTab {
  sides: KubeCompareSide[]; // >= 2 contexts being compared
  namespace: string; // namespace the comparison ran in
  label?: string; // custom tab label (rename), defaults to "ctxA vs ctxB"
  loading: boolean;
  error: string;
}

export interface KubeContextTab {
  id: string; // context name (stable tab id)
  context: string;
  label?: string; // custom tab label (rename), defaults to the context name
  namespace: string; // current namespace shown in this tab
  namespaces: string[]; // namespaces available in this context
  kind: string; // selected resource kind id (deployments, pods, configmaps, …)
  resources: KubeResourceList; // table for the selected kind in the current namespace
  podFilters: string[]; // pods only: subset of owner kinds, combinable
  podAgeFilter: string; // pods only: age preset key, e.g. '10m' or 'older'
  podStatusFilter?: 'all' | 'running' | 'succeeded' | 'error' | 'terminating' | 'notReady';
  watch: boolean; // live watch mode: poll the current resource table
  watchInterval: number; // seconds between polls (default 2)
  selected: number;
  selectionMode?: boolean;
  selectedResourceKeys?: string[];
  loading: boolean;
  refreshing?: boolean;
  podStatus?: KubePodStatusSummary;
  error: string;
  podDrilldown?: KubePodDrilldown;
}

export interface KubePodStatusSummary {
  running: number;
  succeeded: number;
  error: number;
  terminating: number;
  notReady: number;
  total: number;
}

// ─── Kubernetes generic resource tables (renderer-safe) ─────────────────────

export interface KubeResourceColumn {
  key: string;
  label: string;
  format?: 'text' | 'age' | 'ready' | 'image' | 'pod-status' | 'usage';
}

export interface KubeResourceItem {
  key: string; // unique within the list (namespace/name)
  name: string;
  namespace: string;
  updatedAt?: string; // newest meaningful status/update timestamp when available
  cells: Record<string, string>;
  containerStatuses?: Record<string, string>;
  containers?: string[];
  loading?: boolean;
}

export interface KubeResourceList {
  kind: string;
  columns: KubeResourceColumn[];
  items: KubeResourceItem[];
}

export type KubeResourceKind =
  | 'deployments'
  | 'pods'
  | 'configmaps'
  | 'secrets'
  | 'services'
  | 'statefulsets'
  | 'daemonsets'
  | 'ingresses'
  | 'jobs'
  | 'cronjobs'
  | 'nodes';

export const KUBE_RESOURCE_OPTIONS: { id: string; label: string }[] = [
  { id: 'deployments', label: 'Deployments' },
  { id: 'pods', label: 'Pods' },
  { id: 'configmaps', label: 'ConfigMaps' },
  { id: 'secrets', label: 'Secrets' },
  { id: 'services', label: 'Services' },
  { id: 'statefulsets', label: 'StatefulSets' },
  { id: 'daemonsets', label: 'DaemonSets' },
  { id: 'ingresses', label: 'Ingresses' },
  { id: 'jobs', label: 'Jobs' },
  { id: 'cronjobs', label: 'CronJobs' },
  { id: 'nodes', label: 'Nodes' },
];
