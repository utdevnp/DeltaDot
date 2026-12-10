import React from 'react';
import { createPortal } from 'react-dom';
import type { JiraIssue, JiraPRSearch, PR } from '../../core/types.js';
import { timeAgo } from '../../core/utils.js';

export interface PRSearchResult {
  jira: JiraIssue | null;
  prs: Array<PR & { mergedAt?: string; mergedBy?: string }>;
  phase: 'jira' | 'prs' | 'ready';
  searchingRepo?: string;
  searchedRepos?: number;
  totalRepos?: number;
}

export interface PRSearchViewState {
  query: string;
  result: PRSearchResult | null;
  selectedPR: number;
  selectedPRs: Set<string>;
}

interface PRsViewProps {
  prs: PR[];
  loading: boolean;
  error: string;
  selected: number;
  filter: 'open' | 'closed' | 'all';
  statusFilter: 'all' | 'review' | 'conflicts' | 'approved';
  onSelect: (i: number) => void;
  onBack: () => void;
  onSelectPR: (pr?: PR) => void;
  onOpenConfig: () => void;
  onFilterChange: (f: 'open' | 'closed' | 'all') => void;
  onStatusFilterChange: (filter: 'all' | 'review' | 'conflicts' | 'approved') => void;
  onFindJiraTicket: (query: string, onUpdate: (result: PRSearchResult) => void) => Promise<void>;
  onReviewSearchResult: (prs: PR[], jira: JiraIssue) => Promise<void>;
  hasMore: boolean;
  onLoadMore: () => void;
  searchState?: PRSearchViewState;
  onSearchStateChange?: (state: PRSearchViewState) => void;
  autoSearchQuery?: string;
  releaseBranch: string;
  savedSearches: JiraPRSearch[];
  selectedSearchedKey: string;
  onStartBackgroundSearch: (key: string, retry?: boolean) => Promise<void>;
  onSelectSearchedKey: (key: string) => void;
}

function relativeDate(iso?: string): string {
  if (!iso) return '—';
  const value = timeAgo(iso);
  return value === 'now' ? 'just now' : value.replace(/^(\d+)([smhdw]|mo|y)$/, (_, amount, unit) => `${amount} ${({ s: 'second', m: 'minute', h: 'hour', d: 'day', w: 'week', mo: 'month', y: 'year' } as Record<string, string>)[unit]}${amount === '1' ? '' : 's'} ago`);
}

function jiraKeyForPR(pr: PR): string {
  return (pr.title + ' ' + pr.sourceBranch).match(/\b[A-Z][A-Z0-9]+-\d+\b/)?.[0] ?? '';
}

function PRStatusIcon({ state }: { state: string }) {
  const normalized = state.toLowerCase();
  if (normalized === 'merged') {
    return <svg className="pr-state-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="4" cy="3" r="1.5"/><circle cx="4" cy="13" r="1.5"/><circle cx="12" cy="13" r="1.5"/><path d="M4 4.5v7M5.5 4.5c0 4.5 6.5 3 6.5 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg>;
  }
  if (normalized === 'closed' || normalized === 'declined') {
    return <svg className="pr-state-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="4" cy="3" r="1.5"/><circle cx="4" cy="13" r="1.5"/><path d="M4 4.5v7M5.5 4.5c0 4.5 6.5 3 6.5 7M10.5 10.5l3 3m0-3-3 3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg>;
  }
  if (normalized === 'open' || normalized === 'opened') {
    return <svg className="pr-state-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="4" cy="3" r="1.5"/><circle cx="4" cy="13" r="1.5"/><path d="M4 4.5v7M5.5 3h3a3 3 0 0 1 3 3v2m0 0-2-2m2 2 2-2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg>;
  }
  if (normalized === 'draft') {
    return <svg className="pr-state-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.4" strokeDasharray="2 1.5"/></svg>;
  }
  return null;
}

export function PRsView({ prs, loading, error, selected, filter, statusFilter, onSelect, onBack, onSelectPR, onOpenConfig, onFilterChange, onStatusFilterChange, onFindJiraTicket, onReviewSearchResult, hasMore, onLoadMore, searchState, onSearchStateChange, autoSearchQuery, releaseBranch, savedSearches, selectedSearchedKey, onStartBackgroundSearch, onSelectSearchedKey }: PRsViewProps) {
  const [searchQuery, setSearchQuery] = React.useState(() => searchState?.query ?? '');
  const [searching, setSearching] = React.useState(false);
  const [searchError, setSearchError] = React.useState('');
  const [jiraFilters, setJiraFilters] = React.useState<Set<'linked' | 'unlinked'>>(() => new Set());
  const [reviewFilters, setReviewFilters] = React.useState<Set<'review' | 'conflicts' | 'approved'>>(() => statusFilter === 'all' ? new Set() : new Set([statusFilter]));
  const [prFiltersTouched, setPrFiltersTouched] = React.useState(false);
  const [repoFilter, setRepoFilter] = React.useState<Set<string>>(() => new Set());
  const [repoSearch, setRepoSearch] = React.useState('');
  const [repoFilterOpen, setRepoFilterOpen] = React.useState(false);
  const repoFilterRef = React.useRef<HTMLDetailsElement>(null);
  const [authorFilter, setAuthorFilter] = React.useState<Set<string>>(() => new Set());
  const [authorSearch, setAuthorSearch] = React.useState('');
  const [authorFilterOpen, setAuthorFilterOpen] = React.useState(false);
  const authorFilterRef = React.useRef<HTMLDetailsElement>(null);
  const unifiedFilterRef = React.useRef<HTMLDetailsElement>(null);
  const viewModeRef = React.useRef<HTMLDetailsElement>(null);
  const [searchResult, setSearchResult] = React.useState<PRSearchResult | null>(() => searchState?.result ?? null);
  const [listMode, setListMode] = React.useState<'prs' | 'searched'>('prs');
  const [existingSearchMatch, setExistingSearchMatch] = React.useState<JiraPRSearch | null>(null);
  const [backgroundError, setBackgroundError] = React.useState('');
  const [searchedPRIndex, setSearchedPRIndex] = React.useState(0);
  const [selectedSearchedPRs, setSelectedSearchedPRs] = React.useState<Set<string>>(() => new Set());
  const [showAllSearchedRepos, setShowAllSearchedRepos] = React.useState(false);
  const [targetBranchFilter, setTargetBranchFilter] = React.useState<'release' | 'all' | 'missing' | `branch:${string}`>('release');
  const [searchedSidebarWidth, setSearchedSidebarWidth] = React.useState(300);
  const searchedLayoutRef = React.useRef<HTMLDivElement>(null);
  const [contextMenu, setContextMenu] = React.useState<{ x: number; y: number; pr: PR; jiraKey: string } | null>(null);
  const [selectedSearchPR, setSelectedSearchPR] = React.useState(() => searchState?.selectedPR ?? 0);
  const [selectedSearchPRs, setSelectedSearchPRs] = React.useState<Set<string>>(() => searchState?.selectedPRs ?? new Set());
  const searchRunRef = React.useRef(0);
  const previousPRKeysRef = React.useRef(new Set(prs.map((pr) => `${pr.repoName}-${pr.number}`)));
  const [arrivingPRKeys, setArrivingPRKeys] = React.useState<Set<string>>(() => new Set());
  const wasLoadingRef = React.useRef(loading);
  const [showRefreshComplete, setShowRefreshComplete] = React.useState(false);
  React.useEffect(() => {
    const currentKeys = new Set(prs.map((pr) => `${pr.repoName}-${pr.number}`));
    const addedKeys = [...currentKeys].filter((key) => !previousPRKeysRef.current.has(key));
    previousPRKeysRef.current = currentKeys;
    if (addedKeys.length === 0) return;
    setArrivingPRKeys((previous) => new Set([...previous, ...addedKeys]));
    window.setTimeout(() => {
      setArrivingPRKeys((previous) => {
        const next = new Set(previous);
        addedKeys.forEach((key) => next.delete(key));
        return next;
      });
    }, 700);
  }, [prs]);
  React.useEffect(() => {
    if (wasLoadingRef.current && !loading && listMode === 'prs') {
      setShowRefreshComplete(true);
      const timeout = window.setTimeout(() => setShowRefreshComplete(false), 1800);
      wasLoadingRef.current = loading;
      return () => window.clearTimeout(timeout);
    }
    wasLoadingRef.current = loading;
  }, [loading, listMode]);
  React.useEffect(() => { setShowAllSearchedRepos(false); }, [selectedSearchedKey]);
  React.useEffect(() => { setSelectedSearchedPRs(new Set()); setSearchedPRIndex(0); }, [selectedSearchedKey]);
  const filterLabel = filter === 'open' ? 'Open' : filter === 'closed' ? 'Closed' : 'All';
  const repoNames = React.useMemo(() => [...new Set(prs.map((pr) => pr.repoName).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [prs]);
  const authorNames = React.useMemo(() => [...new Set(prs.map((pr) => pr.author || 'unknown'))].sort((a, b) => a.localeCompare(b)), [prs]);
  const savedSearchForPR = (pr: PR) => {
    const key = jiraKeyForPR(pr);
    return key ? savedSearches.find((search) => search.key.toLocaleLowerCase() === key.toLocaleLowerCase()) : undefined;
  };
  React.useEffect(() => {
    if (repoFilter.size === 0) return;
    const valid = new Set([...repoFilter].filter((name) => repoNames.includes(name)));
    if (valid.size !== repoFilter.size) setRepoFilter(valid);
  }, [repoFilter, repoNames]);
  React.useEffect(() => {
    if (authorFilter.size === 0) return;
    const valid = new Set([...authorFilter].filter((name) => authorNames.includes(name)));
    if (valid.size !== authorFilter.size) setAuthorFilter(valid);
  }, [authorFilter, authorNames]);
  React.useEffect(() => {
    if (!repoFilterOpen && !authorFilterOpen) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (!repoFilterRef.current?.contains(event.target as Node)) setRepoFilterOpen(false);
      if (!authorFilterRef.current?.contains(event.target as Node)) setAuthorFilterOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setRepoFilterOpen(false);
        setAuthorFilterOpen(false);
      }
    };
    document.addEventListener('pointerdown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [repoFilterOpen, authorFilterOpen]);
  React.useEffect(() => {
    const closeUnifiedFilter = (event: PointerEvent) => {
      if (unifiedFilterRef.current?.open && !unifiedFilterRef.current.contains(event.target as Node)) unifiedFilterRef.current.open = false;
      if (viewModeRef.current?.open && !viewModeRef.current.contains(event.target as Node)) viewModeRef.current.open = false;
    };
    const closeUnifiedFilterOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (unifiedFilterRef.current?.open) unifiedFilterRef.current.open = false;
        if (viewModeRef.current?.open) viewModeRef.current.open = false;
      }
    };
    document.addEventListener('pointerdown', closeUnifiedFilter);
    document.addEventListener('keydown', closeUnifiedFilterOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeUnifiedFilter);
      document.removeEventListener('keydown', closeUnifiedFilterOnEscape);
    };
  }, []);
  const visiblePRs = prs.filter((pr) => {
    const statusMatches = reviewFilters.size === 0 || (reviewFilters.has('review') && !pr.approved && !pr.hasConflicts) || (reviewFilters.has('conflicts') && pr.hasConflicts) || (reviewFilters.has('approved') && pr.approved);
    const jiraLinked = Boolean(jiraKeyForPR(pr));
    const jiraMatches = jiraFilters.size === 0 || (jiraFilters.has('linked') && jiraLinked) || (jiraFilters.has('unlinked') && !jiraLinked);
    const repoMatches = repoFilter.size === 0 || repoFilter.has(pr.repoName);
    const authorMatches = authorFilter.size === 0 || authorFilter.has(pr.author || 'unknown');
    const query = searchQuery.trim().toLocaleLowerCase();
    const searchMatches = !query || [pr.title, pr.repoName, pr.author, pr.sourceBranch, jiraKeyForPR(pr)].some((value) => value.toLocaleLowerCase().includes(query));
    return statusMatches && jiraMatches && repoMatches && authorMatches && searchMatches;
  });

  React.useEffect(() => {
    onSearchStateChange?.({ query: searchQuery, result: searchResult, selectedPR: selectedSearchPR, selectedPRs: selectedSearchPRs });
  }, [searchQuery, searchResult, selectedSearchPR, selectedSearchPRs, onSearchStateChange]);

  React.useEffect(() => {
    if (!searchResult) return;
    setSelectedSearchPRs((previous) => {
      const next = new Set(previous);
      searchResult.prs.forEach((pr) => next.add(`${pr.repoName}-${pr.number}`));
      return next;
    });
  }, [searchResult?.prs]);

  const findJiraTicket = async (query: string) => {
    if (!query) return;
    if (!/^[A-Z][A-Z0-9]+-\d+$/i.test(query)) {
      setSearchError('Enter a Jira ticket key such as NUVEI-123 to find related PRs.');
      return;
    }
    const existingSearch = savedSearches.find((search) => search.key.toLocaleLowerCase() === query.toLocaleLowerCase());
    if (existingSearch) {
      setExistingSearchMatch(existingSearch);
      setSearchResult({ jira: existingSearch.jira, prs: existingSearch.prs, phase: 'ready' });
      setSelectedSearchPRs(new Set(existingSearch.prs.map((pr) => `${pr.repoName}-${pr.number}`)));
      return;
    }
    setExistingSearchMatch(null);
    setSearching(true);
    setSearchError('');
    setSearchResult({ jira: null, prs: [], phase: 'jira' });
    setSelectedSearchPRs(new Set());
    const searchRun = ++searchRunRef.current;
    try {
      await onFindJiraTicket(query, (result) => {
        if (searchRun === searchRunRef.current) setSearchResult(result);
      });
      setSelectedSearchPR(0);
    } catch (err) {
      if (searchRun === searchRunRef.current) setSearchError(err instanceof Error ? err.message : String(err));
    } finally {
      if (searchRun === searchRunRef.current) setSearching(false);
    }
  };

  const submitSearch = (event: React.FormEvent) => {
    event.preventDefault();
    void findJiraTicket(searchQuery.trim());
  };
  const backgroundIssueKey = searchResult?.jira?.key ?? searchQuery.toUpperCase().match(/\b[A-Z][A-Z0-9]+-\d+\b/)?.[0] ?? '';
  const selectedSearched = savedSearches.find((search) => search.key === selectedSearchedKey) ?? null;
  const searchedReposWithPRs = selectedSearched?.repos.filter((repo) => selectedSearched.prs.some((pr) => pr.repoName === repo.name)) ?? [];
  const searchedReposWithoutPRs = selectedSearched?.repos.filter((repo) => !selectedSearched.prs.some((pr) => pr.repoName === repo.name)) ?? [];
  const visibleSearchedRepos = showAllSearchedRepos ? selectedSearched?.repos ?? [] : searchedReposWithPRs;
  const selectedTargetBranch = targetBranchFilter === 'release' ? releaseBranch : targetBranchFilter.startsWith('branch:') ? targetBranchFilter.slice(7) : '';
  const visibleSearchedPRs = selectedSearched?.prs.filter((pr) => targetBranchFilter === 'all' || (targetBranchFilter === 'release' && !releaseBranch) || (targetBranchFilter === 'missing' ? !pr.targetBranch?.trim() : Boolean(selectedTargetBranch) && pr.targetBranch?.trim().toLocaleLowerCase() === selectedTargetBranch.trim().toLocaleLowerCase())) ?? [];
  const targetBranchCounts = React.useMemo(() => {
    const counts = new Map<string, { branch: string; count: number; repositories: Set<string>; authors: Set<string> }>();
    for (const pr of selectedSearched?.prs ?? []) {
      const branch = pr.targetBranch?.trim();
      const key = branch ? branch.toLocaleLowerCase() : '__missing_target_branch__';
      const author = pr.author?.trim() || 'unknown';
      const current = counts.get(key);
      if (current) { current.count += 1; current.repositories.add(pr.repoName || 'unknown'); current.authors.add(author); }
      else counts.set(key, { branch: branch || 'No target branch', count: 1, repositories: new Set([pr.repoName || 'unknown']), authors: new Set([author]) });
    }
    return [...counts.entries()].map(([key, value]) => {
      const repoNames = [...value.repositories].sort((a, b) => a.localeCompare(b));
      const authors = [...value.authors].sort((a, b) => a.localeCompare(b));
      return { key, branch: value.branch, count: value.count, repoCount: repoNames.length, repoNames, authors, filterValue: key === '__missing_target_branch__' ? 'missing' : releaseBranch && key === releaseBranch.trim().toLocaleLowerCase() ? 'release' : `branch:${value.branch}` };
    }).sort((a, b) => a.branch.localeCompare(b.branch));
  }, [selectedSearched, releaseBranch]);
  const selectedSearchedReposDone = selectedSearched?.repos.filter((repo) => repo.status === 'completed').length ?? 0;
  const selectedSearchedReposFailed = selectedSearched?.repos.filter((repo) => repo.status === 'failed').length ?? 0;
  const resizeSearchedSidebar = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.buttons !== 1 || !searchedLayoutRef.current) return;
    const bounds = searchedLayoutRef.current.getBoundingClientRect();
    setSearchedSidebarWidth(Math.max(220, Math.min(bounds.width - 360, event.clientX - bounds.left)));
  };

  React.useEffect(() => {
    if (!autoSearchQuery || searchResult || searching || searchQuery.trim() !== autoSearchQuery.trim()) return;
    void submitSearch({ preventDefault: () => {} } as React.FormEvent);
  }, [autoSearchQuery]);

  return (
    <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column', position: 'relative' }}>
        <div className="pr-list-toolbar" style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
        <span style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>{listMode === 'prs' ? 'Pull Requests' : 'Searched'}</span>
        {listMode === 'prs' && (loading || showRefreshComplete) && <span className={`pr-refresh-status${loading ? ' is-loading' : ' is-complete'}`} role="status" aria-label={loading ? 'Refreshing pull requests' : 'Pull requests updated'} aria-live="polite" aria-atomic="true">
          {loading ? <span className="loading loading-spinner loading-xs" aria-hidden="true" /> : <><span className="pr-refresh-check" aria-hidden="true">✓</span>Updated</>}
        </span>}
        <div className="pr-list-toolbar-spacer" />
        <div className="pr-list-toolbar-actions">
        {listMode === 'prs' && <>
        <details ref={unifiedFilterRef} className="pr-unified-filter dropdown dropdown-end">
          <summary className="pr-unified-filter-trigger" aria-label="Pull request filters">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12M4 8h8m-6 5h4" /></svg>
            <span>Filters</span>
            <span className="pr-unified-filter-count">{Number(prFiltersTouched && filter !== 'all') + reviewFilters.size + jiraFilters.size}</span>
            <svg className="pr-repo-filter-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
          </summary>
          <div className="pr-unified-filter-menu dropdown-content" aria-label="Pull request filters">
            <fieldset className="pr-unified-filter-group">
              <legend>Pull request</legend>
              {(['open', 'closed', 'all'] as const).map((value) => <label key={value} className="pr-unified-filter-option"><input className="checkbox checkbox-sm" type="checkbox" checked={prFiltersTouched && filter === value} onChange={() => { const isSelected = prFiltersTouched && filter === value; setPrFiltersTouched(!isSelected); onFilterChange(isSelected ? 'open' : value); onSelect(0); }} /><span>{value === 'all' ? 'All' : value === 'open' ? 'Open' : 'Closed'}</span></label>)}
            </fieldset>
            <fieldset className="pr-unified-filter-group">
              <legend>Review</legend>
              {(['review', 'conflicts', 'approved'] as const).map((value) => <label key={value} className="pr-unified-filter-option"><input className="checkbox checkbox-sm" type="checkbox" checked={reviewFilters.has(value)} onChange={() => { const next = new Set(reviewFilters); if (next.has(value)) next.delete(value); else next.add(value); setReviewFilters(next); onStatusFilterChange(next.size === 1 ? Array.from(next)[0]! : 'all'); onSelect(0); }} /><span>{{ review: 'Needs review', conflicts: 'Conflicts', approved: 'Approved' }[value]}</span></label>)}
            </fieldset>
            <fieldset className="pr-unified-filter-group">
              <legend>Ticket</legend>
              {(['linked', 'unlinked'] as const).map((value) => <label key={value} className="pr-unified-filter-option"><input className="checkbox checkbox-sm" type="checkbox" checked={jiraFilters.has(value)} onChange={() => { setJiraFilters((previous) => { const next = new Set(previous); if (next.has(value)) next.delete(value); else next.add(value); return next; }); onSelect(0); }} /><span>{{ linked: 'Linked', unlinked: 'Not linked' }[value]}</span></label>)}
            </fieldset>
          </div>
        </details>
        <details ref={repoFilterRef} open={repoFilterOpen} className="pr-repo-filter dropdown dropdown-end">
          <summary aria-label="Filter by repository" className="pr-repo-filter-trigger" onClick={(event) => { event.preventDefault(); setRepoFilterOpen((open) => !open); }}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12M4 8h8m-6 5h4" /></svg>
            <span>{repoFilter.size === 0 ? 'All repositories' : `${repoFilter.size} selected`}</span>
            <svg className="pr-repo-filter-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
          </summary>
          <div className="pr-repo-filter-menu dropdown-content" role="group" aria-label="Repositories">
            <div className="pr-repo-filter-menu-title"><span>Repositories</span><span>{repoFilter.size === 0 ? 'All' : `${repoFilter.size} selected`}</span></div>
            <label className="pr-repo-search">
              <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></svg>
              <input className="input input-sm" value={repoSearch} onChange={(event) => setRepoSearch(event.target.value)} placeholder="Search repositories…" aria-label="Search repositories" />
              {repoSearch && <button type="button" aria-label="Clear repository search" onClick={() => setRepoSearch('')}>×</button>}
            </label>
            <div className="pr-repo-filter-actions">
              <button type="button" onClick={() => { setRepoFilter(new Set()); onSelect(0); }}>Clear selection · show all</button>
            </div>
            <div className="pr-repo-filter-options">
              {repoNames.filter((name) => name.toLocaleLowerCase().includes(repoSearch.trim().toLocaleLowerCase())).map((repoName) => {
                const checked = repoFilter.has(repoName);
                return <label className="pr-repo-filter-option" key={repoName} title={repoName}>
                  <input className="checkbox checkbox-sm" type="checkbox" checked={checked} onChange={() => { setRepoFilter((previous) => { const next = new Set(previous); if (next.has(repoName)) next.delete(repoName); else next.add(repoName); return next; }); onSelect(0); }} />
                  <span>{repoName}</span>
                </label>;
              })}
              {repoNames.filter((name) => name.toLocaleLowerCase().includes(repoSearch.trim().toLocaleLowerCase())).length === 0 && <div className="pr-repo-filter-empty">No repositories match this search.</div>}
            </div>
          </div>
        </details>
        <details ref={authorFilterRef} open={authorFilterOpen} className="pr-repo-filter pr-author-filter dropdown dropdown-end">
          <summary aria-label="Filter by author" className="pr-repo-filter-trigger" onClick={(event) => { event.preventDefault(); setAuthorFilterOpen((open) => !open); }}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="5" r="2.5" /><path d="M3 14c.5-2.5 2.2-3.8 5-3.8s4.5 1.3 5 3.8" /></svg>
            <span>{authorFilter.size === 0 ? 'All authors' : `${authorFilter.size} selected`}</span>
            <svg className="pr-repo-filter-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
          </summary>
          <div className="pr-repo-filter-menu dropdown-content" role="group" aria-label="Authors">
            <div className="pr-repo-filter-menu-title"><span>Authors</span><span>{authorFilter.size === 0 ? 'All' : `${authorFilter.size} selected`}</span></div>
            <label className="pr-repo-search">
              <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></svg>
              <input className="input input-sm" value={authorSearch} onChange={(event) => setAuthorSearch(event.target.value)} placeholder="Search authors…" aria-label="Search authors" />
              {authorSearch && <button type="button" aria-label="Clear author search" onClick={() => setAuthorSearch('')}>×</button>}
            </label>
            <div className="pr-repo-filter-actions">
              <button type="button" onClick={() => { setAuthorFilter(new Set()); onSelect(0); }}>Clear selection · show all</button>
            </div>
            <div className="pr-repo-filter-options">
              {authorNames.filter((name) => name.toLocaleLowerCase().includes(authorSearch.trim().toLocaleLowerCase())).map((author) => <label className="pr-repo-filter-option" key={author} title={author}>
                <input className="checkbox checkbox-sm" type="checkbox" checked={authorFilter.has(author)} onChange={() => { setAuthorFilter((previous) => { const next = new Set(previous); if (next.has(author)) next.delete(author); else next.add(author); return next; }); onSelect(0); }} />
                <span>{author}</span>
              </label>)}
              {authorNames.filter((name) => name.toLocaleLowerCase().includes(authorSearch.trim().toLocaleLowerCase())).length === 0 && <div className="pr-repo-filter-empty">No authors match this search.</div>}
            </div>
          </div>
        </details>
        <form onSubmit={submitSearch} style={{ display: 'flex', gap: 6, width: 310, marginLeft: 8 }}>
          <div className="pr-list-search-field">
            <input
              className="pr-list-search-input"
              value={searchQuery}
              onChange={(event) => {
                searchRunRef.current += 1;
                setSearching(false);
                setSearchError('');
                setSearchResult(null);
                setSearchQuery(event.target.value);
                onSelect(0);
              }}
              placeholder="Filter list by title, repo, Jira key, or author"
              aria-label="Filter PR list by title, repository, Jira key, or author"
            />
            {searchQuery && <button type="button" className="pr-list-search-clear" aria-label="Clear PR search" onClick={() => {
              searchRunRef.current += 1;
              setSearching(false);
              setSearchError('');
              setSearchResult(null);
              setSearchQuery('');
              onSelect(0);
            }}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8" /></svg></button>}
          </div>
          <button type="submit" disabled={loading || searching || !searchQuery.trim()} style={{ padding: '4px 10px', border: '1px solid var(--border-blue)', borderRadius: 6, background: 'var(--tint-blue)', color: 'var(--accent-blue)', cursor: loading || searching || !searchQuery.trim() ? 'default' : 'pointer', fontFamily: 'inherit', fontSize: 12, opacity: loading || searching || !searchQuery.trim() ? 0.55 : 1 }}>
            {searching ? 'Tracing…' : 'Trace'}
          </button>
        </form>
        </>}
        <details ref={viewModeRef} className="pr-view-mode dropdown dropdown-end">
          <summary className="pr-view-mode-trigger" aria-label="Pull request view"><span>{listMode === 'prs' ? 'PR' : 'Searched'}</span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg></summary>
          <div className="pr-view-mode-menu dropdown-content" role="menu" aria-label="Pull request view">
            <button type="button" role="menuitemradio" aria-checked={listMode === 'prs'} className={listMode === 'prs' ? 'is-selected' : ''} onClick={() => { setListMode('prs'); if (viewModeRef.current) viewModeRef.current.open = false; }}>PR list{listMode === 'prs' && <span aria-hidden="true">✓</span>}</button>
            <button type="button" role="menuitemradio" aria-checked={listMode === 'searched'} className={listMode === 'searched' ? 'is-selected' : ''} onClick={() => { setListMode('searched'); if (viewModeRef.current) viewModeRef.current.open = false; }}>Searched{listMode === 'searched' && <span aria-hidden="true">✓</span>}</button>
          </div>
        </details>
        {listMode === 'searched' && selectedSearched && <button type="button" className="searched-back-list" onClick={() => onSelectSearchedKey('')}>← All tickets</button>}
        {listMode === 'searched' && selectedSearched && <label className="searched-target-filter"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12M4 8h8m-6 5h4" /></svg><span>Target</span><select className="select select-sm" aria-label="Filter by target branch" value={!releaseBranch && targetBranchFilter === 'release' ? 'all' : targetBranchFilter} onChange={(event) => { setTargetBranchFilter(event.target.value as typeof targetBranchFilter); setSearchedPRIndex(0); }}><option value="release" disabled={!releaseBranch}>This release{releaseBranch ? ` · ${releaseBranch}` : ''}</option><option value="all">All branches</option>{targetBranchCounts.map(({ key, branch, filterValue }) => <option key={key} value={filterValue}>{branch}</option>)}</select></label>}
        <button className="back-btn" onClick={onBack}>←</button>
        </div>
      </div>
      {searchError && <div style={{ padding: '6px 16px', color: 'var(--accent-red)', fontSize: 12, borderBottom: '1px solid var(--border)' }}>{searchError}</div>}
      {backgroundError && <div role="alert" style={{ padding: '6px 16px', color: 'var(--accent-red)', fontSize: 12, borderBottom: '1px solid var(--border)' }}>{backgroundError}</div>}
      {searchResult && (
        <div className="pr-search-overlay" role="presentation" onClick={() => { searchRunRef.current += 1; setSearching(false); setSearchResult(null); setExistingSearchMatch(null); }}>
          <aside className="pr-search-drawer" role="dialog" aria-label={searchResult.jira ? 'Jira search results' : 'Pull request search results'} onClick={(e) => e.stopPropagation()}>
            <div className="pr-search-drawer-header">
              <div className="pr-search-key">{searchResult.jira?.key ?? searchQuery.trim()}</div>
              <div className="pr-search-header-actions">
                {searchResult.prs.length > 0 && <button className="pr-search-icon-button" onClick={() => searchResult.prs.forEach((pr) => { if (pr.url) window.api.openUrl(pr.url); })} aria-label="Open all pull requests" title="Open all pull requests">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M8 8h8v8" /><path d="M16 8 7 17" /><path d="M5 5h-1a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1" />
                  </svg>
                </button>}
                <button className="pr-search-close" onClick={() => { searchRunRef.current += 1; setSearching(false); setSearchResult(null); setExistingSearchMatch(null); }} aria-label="Close search results">×</button>
              </div>
            </div>
            <div className="pr-search-drawer-body">
              {existingSearchMatch && <div className="existing-search-notice">
                <div className="existing-search-notice-copy"><strong>Already searched</strong><span>{existingSearchMatch.status === 'running' ? 'This search is still running.' : `Found ${existingSearchMatch.prs.length} related pull request${existingSearchMatch.prs.length === 1 ? '' : 's'} in the saved search.`}</span></div>
                {existingSearchMatch.status === 'running' && <span className="loading loading-spinner loading-xs" aria-label="Search in progress" />}
              </div>}
              {searchResult.jira ? <>
                <div className="pr-search-summary">{searchResult.jira.summary}</div>
                <div className="pr-search-tags">
                  <span className="jira-chip dim">{searchResult.jira.status || 'Unknown status'}</span>
                  <span className="pr-search-issue-type">{searchResult.jira.issueType || 'Task'}</span>
                </div>
                <div className="pr-search-meta">
                  <span>Worked by</span>
                  <strong>{searchResult.jira.assignee || 'unassigned'}</strong>
                  <span>Updated</span>
                  <strong title={searchResult.jira.updatedAt ? new Date(searchResult.jira.updatedAt).toLocaleString() : undefined}>{relativeDate(searchResult.jira.updatedAt)}</strong>
                </div>
              </> : null}
              <div className="search-results-heading">
                <span>{searchResult.jira ? 'Related pull requests' : 'Search results'}</span>
                <span>{searchResult.prs.length} {searchResult.prs.length === 1 ? 'PR' : 'PRs'}</span>
              </div>
              {searchResult.jira && searchResult.phase !== 'ready' && (
                <div className="search-progress-message">
                  <span>Searching {searchResult.searchingRepo ? <strong>{searchResult.searchingRepo}</strong> : 'repositories'}<span className="loading-dots" aria-hidden="true" /></span>
                  {searchResult.totalRepos ? <span className="search-repo-progress">{searchResult.searchedRepos ?? 0}/{searchResult.totalRepos}</span> : null}
                </div>
              )}
              {searchResult.phase === 'ready' && searchResult.prs.length === 0 && <div className="pr-search-empty">{searchResult.jira ? 'No related pull request found for this ticket.' : 'No pull requests match this search.'}</div>}
              {searchResult.prs.map((pr, index) => (
                <div
                  key={`${pr.repoName}-${pr.number}`}
                  className={`pr-search-card ${selectedSearchPRs.has(`${pr.repoName}-${pr.number}`) ? 'is-selected' : ''} ${index === selectedSearchPR ? 'is-focused' : ''}`}
                  tabIndex={0}
                  onClick={(e) => {
                    setSelectedSearchPR(index);
                    e.currentTarget.focus();
                  }}
                  onKeyDown={(e) => {
                    if (e.key.toLowerCase() === 'o') {
                      e.preventDefault();
                      e.stopPropagation();
                      if (pr.url) window.api.openUrl(pr.url);
                    }
                  }}
                >
                  <div className="pr-search-card-main">
                    <input type="checkbox" checked={selectedSearchPRs.has(`${pr.repoName}-${pr.number}`)} onChange={(e) => { e.stopPropagation(); const key = `${pr.repoName}-${pr.number}`; setSelectedSearchPRs((previous) => { const next = new Set(previous); if (next.has(key)) next.delete(key); else next.add(key); return next; }); }} onClick={(e) => e.stopPropagation()} aria-label={`Select PR #${pr.number}`} style={{ marginTop: 2, accentColor: 'var(--accent-blue)' }} />
                    <div className="pr-search-card-title">{pr.title}</div>
                  </div>
                  <div className="pr-search-card-repo">
                    <span>#{pr.number} · {pr.repoName} ·</span>
                    <span className={`pr-state ${pr.state.toLowerCase()}`}>{pr.state}</span>
                  </div>
                  <div className="pr-search-card-meta">
                    <span>Raised by</span>
                    <strong>{pr.author || 'unknown'}</strong>
                    <span title={new Date(pr.createdAt).toLocaleString()}>Raised <strong>{relativeDate(pr.createdAt)}</strong></span>
                    {pr.mergedAt ? <>
                      <span className="jira-chip purple">Merged</span>
                      <span>by <strong>{pr.mergedBy || 'unknown'}</strong>, <strong title={new Date(pr.mergedAt).toLocaleString()}>{relativeDate(pr.mergedAt)}</strong></span>
                    </> : <span>Not merged</span>}
                  </div>
                </div>
              ))}
            </div>
            {backgroundIssueKey && <div className="pr-search-drawer-footer">
              {existingSearchMatch ? <>
                <button className="pr-search-background-button" onClick={() => { onSelectSearchedKey(existingSearchMatch.key); setListMode('searched'); setSearchResult(null); setExistingSearchMatch(null); }}>Go to Searched</button>
                <button className="existing-search-rerun" disabled={existingSearchMatch.status === 'running'} onClick={() => {
                  const key = existingSearchMatch.key;
                  setSearchResult(null);
                  setExistingSearchMatch(null);
                  setListMode('searched');
                  void onStartBackgroundSearch(key).catch((err) => setBackgroundError(err instanceof Error ? err.message : String(err)));
                }}>Rerun search</button>
              </> : <>
                <button className="pr-search-background-button" onClick={() => { searchRunRef.current += 1; setSearching(false); void onStartBackgroundSearch(backgroundIssueKey).then(() => { setSearchResult(null); setListMode('searched'); }).catch((err) => setBackgroundError(err instanceof Error ? err.message : String(err))); }}>
                  <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h9m-3-3 3 3-3 3" /></svg>
                  Run in background
                </button>
                {searchResult.prs.length > 0 && <button className="pr-search-review-button" disabled={selectedSearchPRs.size === 0} onClick={() => { const selected = searchResult.prs.filter((pr) => selectedSearchPRs.has(`${pr.repoName}-${pr.number}`)); if (selected.length) onReviewSearchResult(selected, searchResult.jira!).catch((err) => setSearchError(err instanceof Error ? err.message : String(err))); }}>Review {selectedSearchPRs.size} selected PR{selectedSearchPRs.size === 1 ? '' : 's'}</button>}
              </>}
            </div>}
          </aside>
        </div>
      )}
      {error && <div role="alert" className="alert" style={{ margin: '8px 16px', padding: '9px 12px', border: '1px solid var(--border-red)', borderRadius: 7, background: 'var(--tint-red)', color: 'var(--accent-red)', fontSize: 12 }}>{error}</div>}
      {listMode === 'searched' ? <div ref={searchedLayoutRef} className={`searched-master-detail ${selectedSearched ? 'has-selected-ticket' : ''}`}>
        <aside className="searched-ticket-sidebar" aria-label="Searched Jira tickets" style={selectedSearched ? { flexBasis: searchedSidebarWidth } : undefined}>
          <div className="searched-sidebar-heading"><strong>Searched tickets</strong><span>{savedSearches.length}</span></div>
          {savedSearches.length === 0 ? <div className="searched-sidebar-empty">No Jira searches yet.</div> : savedSearches.map((search) => {
            const done = search.repos.filter((repo) => repo.status === 'completed').length;
            const failed = search.repos.filter((repo) => repo.status === 'failed').length;
            const active = selectedSearched?.key === search.key;
            return <button type="button" key={search.key} className={`searched-ticket-row ${active ? 'selected' : ''}`} aria-current={active ? 'true' : undefined} onClick={() => { onSelectSearchedKey(search.key); setSearchedPRIndex(0); }}>
              <span className="searched-ticket-row-top"><strong>{search.key}</strong>{search.status === 'running' ? <span className="searched-running-label"><span className="loading loading-spinner loading-xs" aria-hidden="true" />Running</span> : <span className={`jira-chip ${search.status === 'completed' ? 'green' : search.status === 'partial' || search.status === 'interrupted' ? 'yellow' : 'dim'}`}>{search.status}</span>}</span>
              <span className="searched-ticket-row-summary">{search.jira.summary || 'No summary'}</span>
              <span className="searched-ticket-row-meta">{search.prs.length} PR{search.prs.length === 1 ? '' : 's'} · {done}/{search.repos.length} repos{failed ? ` · ${failed} failed` : ''}</span>
              {search.status === 'running' && <span className="searched-ticket-progress"><i style={{ width: `${search.repos.length ? Math.round(done / search.repos.length * 100) : 0}%` }} /></span>}
            </button>;
          })}
        </aside>
        {selectedSearched && <>
        <div className="searched-ticket-resizer" role="separator" aria-label="Resize ticket list" aria-orientation="vertical" aria-valuenow={searchedSidebarWidth} tabIndex={0} onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); }} onPointerMove={resizeSearchedSidebar} onPointerUp={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }} onKeyDown={(event) => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); setSearchedSidebarWidth((width) => Math.max(220, width + (event.key === 'ArrowLeft' ? -16 : 16))); } }} />
        <section className="searched-ticket-detail" aria-label={`Pull requests for ${selectedSearched.key}`} onKeyDown={(event) => {
          const key = event.key.toLowerCase();
          if (!selectedSearched || !['j', 'k', 'o', 'arrowdown', 'arrowup'].includes(key)) return;
          event.preventDefault(); event.stopPropagation();
          if (key === 'j') { if (selectedSearched.jira.url) void window.api.openUrl(selectedSearched.jira.url); }
          else if (key === 'arrowdown') setSearchedPRIndex((value) => Math.min(Math.max(0, visibleSearchedPRs.length - 1), value + 1));
          else if (key === 'k' || key === 'arrowup') setSearchedPRIndex((value) => Math.max(0, value - 1));
          else {
            const selectedPRs = selectedSearchedPRs.size > 0
              ? selectedSearched?.prs.filter((pr) => selectedSearchedPRs.has(`${pr.repoName}-${pr.number}`)) ?? []
              : [visibleSearchedPRs[searchedPRIndex]].filter((pr): pr is PR => Boolean(pr));
            selectedPRs.forEach((pr) => { if (pr.url) void window.api.openUrl(pr.url); });
          }
        }}>
            <header className="searched-detail-header">
              <div className="searched-detail-heading">
                <div className="searched-detail-summary">{selectedSearched.jira.summary || 'No summary'}</div>
                <div className="searched-detail-meta">
                  <a className="searched-ticket-key" href={selectedSearched.jira.url} onClick={(event) => { event.preventDefault(); void window.api.openUrl(selectedSearched.jira.url); }}>{selectedSearched.key}</a><span className={`jira-chip ${selectedSearched.status === 'completed' ? 'green' : selectedSearched.status === 'partial' || selectedSearched.status === 'interrupted' ? 'yellow' : 'dim'}`}>{selectedSearched.status}</span>
                  {selectedSearched.status === 'partial' || selectedSearched.status === 'interrupted' ? <button type="button" className="btn btn-outline btn-sm" onClick={() => void onStartBackgroundSearch(selectedSearched.key, true).catch((err) => setBackgroundError(err instanceof Error ? err.message : String(err)))}>Retry failed repos</button> : null}
                </div>
              </div>
              <div className="searched-detail-stats">
                <div><strong>{selectedSearched.prs.length}</strong><span>PRs found</span></div>
                <div><strong>{selectedSearchedReposDone}/{selectedSearched.repos.length}</strong><span>Repos scanned</span></div>
                {selectedSearchedReposFailed > 0 && <div className="failed"><strong>{selectedSearchedReposFailed}</strong><span>Repos failed</span></div>}
                {selectedSearched.status === 'running' && <div className="searched-header-running"><span className="loading loading-spinner loading-xs" aria-hidden="true" />Searching repositories…</div>}
              </div>
              <div className="searched-repo-summary"><span>{showAllSearchedRepos ? 'Repositories' : 'Repos with PRs'}</span><div>
                {visibleSearchedRepos.map((repo) => { const hasMatches = selectedSearched.prs.some((pr) => pr.repoName === repo.name); return <span key={repo.path} className={`searched-repo-pill ${repo.status} ${hasMatches ? 'has-matches' : ''}`} title={repo.error || `${repo.name}: ${hasMatches ? 'PRs found' : repo.status === 'completed' ? 'Scanned, no PRs found' : repo.status}`} >{repo.status === 'running' || repo.status === 'pending' ? <span className="loading loading-spinner loading-xs" aria-hidden="true" /> : null}{repo.name}</span>; })}
                {!showAllSearchedRepos && searchedReposWithoutPRs.length > 0 && <button type="button" className="searched-repo-more" aria-expanded="false" onClick={() => setShowAllSearchedRepos(true)}>+{searchedReposWithoutPRs.length} more</button>}
                {showAllSearchedRepos && searchedReposWithoutPRs.length > 0 && <button type="button" className="searched-repo-more" aria-expanded="true" onClick={() => setShowAllSearchedRepos(false)}>Show PR repos only</button>}
                {searchedReposWithPRs.length === 0 && !showAllSearchedRepos && <span className="searched-repos-none">No PR matches yet</span>}
              </div></div>
            </header>
            <div className="searched-pr-results" tabIndex={0}>
              {visibleSearchedPRs.length > 0 && <div className="searched-pr-table-header" role="row"><span><input className="checkbox checkbox-sm" type="checkbox" aria-label="Select all visible pull requests" checked={visibleSearchedPRs.length > 0 && visibleSearchedPRs.every((pr) => selectedSearchedPRs.has(`${pr.repoName}-${pr.number}`))} onChange={(event) => setSelectedSearchedPRs((previous) => { const next = new Set(previous); visibleSearchedPRs.forEach((pr) => { const key = `${pr.repoName}-${pr.number}`; if (event.target.checked) next.add(key); else next.delete(key); }); return next; })} /></span><span>#</span><span>Pull request</span><span>Repository</span><span>Target branch</span><span>Status</span><span>Author</span><span aria-hidden="true" /></div>}
              {visibleSearchedPRs.map((pr, index) => <div key={`${pr.repoName}-${pr.number}`} role="row" tabIndex={0} className={`searched-pr-row ${index === searchedPRIndex ? 'selected' : ''} ${selectedSearchedPRs.has(`${pr.repoName}-${pr.number}`) ? 'checked' : ''}`} onClick={() => { setSearchedPRIndex(index); if (pr.url) void window.api.openUrl(pr.url); }} onFocus={() => setSearchedPRIndex(index)} onKeyDown={(event) => { if (event.target !== event.currentTarget) return; if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); if (pr.url) void window.api.openUrl(pr.url); } }} title={`${pr.title} · ${pr.repoName}`}>
                <span className="searched-pr-select"><input className="checkbox checkbox-sm" type="checkbox" aria-label={`Select PR #${pr.number}`} checked={selectedSearchedPRs.has(`${pr.repoName}-${pr.number}`)} onClick={(event) => event.stopPropagation()} onChange={(event) => setSelectedSearchedPRs((previous) => { const next = new Set(previous); const key = `${pr.repoName}-${pr.number}`; if (event.target.checked) next.add(key); else next.delete(key); return next; })} /></span><span className="searched-pr-number">#{pr.number}</span><span className="searched-pr-title-cell"><strong className="searched-pr-title">{pr.title}</strong><small className="searched-pr-changes" title={`${pr.changedFiles ?? 0} ${pr.changedFiles === 1 ? 'file' : 'files'} changed`}><b>+{pr.additions ?? 0}</b><i>−{pr.deletions ?? 0}</i><span>{pr.changedFiles ?? 0} {pr.changedFiles === 1 ? 'file' : 'files'}</span></small></span><span className="searched-pr-repo">{pr.repoName}</span><span className="searched-pr-target" title={pr.targetBranch || 'Target branch unavailable'}>{pr.targetBranch || '—'}</span><span className={`searched-pr-state ${pr.state.toLowerCase()}`}><PRStatusIcon state={pr.state} />{pr.state}</span><span className="searched-pr-author">{pr.author || 'unknown'}</span><span className="searched-pr-action"><button type="button" className="searched-pr-detail-button" onClick={(event) => { event.stopPropagation(); onSelectPR(pr); }}>Details</button></span>
              </div>)}
              {visibleSearchedPRs.length === 0 && selectedSearched.prs.length > 0 && <div className="searched-branch-empty-state">
                <div className="searched-branch-empty-copy">No pull requests target <strong>{targetBranchFilter === 'missing' ? 'a named branch' : selectedTargetBranch || releaseBranch}</strong>. Pull requests by target branch:</div>
                <div className="searched-branch-table">
                  <div className="searched-branch-table-header"><span>Target branch</span><span>PRs</span><span>Repositories</span><span>Authors</span></div>
                  {targetBranchCounts.map(({ key, branch, count, repoCount, repoNames, authors, filterValue }) => <button type="button" key={key} className="searched-branch-count" onClick={() => { setTargetBranchFilter(filterValue as typeof targetBranchFilter); setSearchedPRIndex(0); }}><span className="searched-branch-name">{branch}</span><span className="searched-branch-pr-chip">{count} {count === 1 ? 'PR' : 'PRs'}</span><span className="searched-branch-repos-cell" title={repoNames.join(', ')}>{repoNames.slice(0, 2).map((name) => <span className="searched-branch-repo-chip name" key={name}>{name}</span>)}{repoCount > 2 && <span className="searched-branch-repo-chip more">+{repoCount - 2}</span>}</span><span className="searched-branch-authors-cell" title={authors.join(', ')}>{authors.slice(0, 2).map((author) => <span className="searched-branch-author-chip" key={author}>{author}</span>)}{authors.length > 2 && <span className="searched-branch-author-chip more">+{authors.length - 2}</span>}</span></button>)}
                </div>
                <button type="button" className="searched-branch-show-all" onClick={() => { setTargetBranchFilter('all'); setSearchedPRIndex(0); }}>Show all target branches</button>
              </div>}
              {selectedSearched.prs.length === 0 && selectedSearched.status === 'running' && <div className="searched-detail-empty"><span className="loading loading-spinner loading-sm" aria-hidden="true" />Searching repositories for related pull requests…</div>}
              {selectedSearched.prs.length === 0 && selectedSearched.status === 'completed' && <div className="searched-detail-empty">No pull requests found for this ticket.</div>}
              {selectedSearched.prs.length === 0 && (selectedSearched.status === 'partial' || selectedSearched.status === 'interrupted') && <div className="searched-detail-empty">No matches yet. Retry failed repositories to continue this search.</div>}
              {selectedSearchedReposFailed > 0 && <div className="searched-failed-repos">{selectedSearched.repos.filter((repo) => repo.status === 'failed').map((repo) => <div key={repo.path}><strong>{repo.name}</strong><span>{repo.error || 'Search failed.'}</span></div>)}</div>}
            </div>
        </section>
        </>}
      </div> : loading && prs.length === 0 ? (
        <div className="state-message" role="status" aria-label="Loading pull requests" aria-live="polite" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}><span className="loading loading-spinner loading-xs" aria-hidden="true" /></div>
      ) : error && prs.length === 0 ? (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, padding: 32 }}>
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>Could not load pull requests.</div>
          {(error.toLowerCase().includes('token') || error.toLowerCase().includes('config') || error.toLowerCase().includes('settings')) && <button onClick={onOpenConfig} style={{ padding: '10px 24px', borderRadius: 8, background: 'var(--bg-tertiary)', border: '1px solid var(--border)', color: 'var(--text-primary)', fontSize: 14, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>Open Settings</button>}
        </div>
      ) : visiblePRs.length === 0 ? (
        <div className="empty-state">
          <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="var(--text-dim)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 15h-6"/>
            <path d="M9 9H3"/>
            <path d="M21 9h-6"/>
            <path d="M15 15H3"/>
          </svg>
          <div className="text" style={{ marginTop: 8 }}>No {filterLabel.toLowerCase()} pull requests</div>
        </div>
      ) : (
        <div className="table-container pr-list-table-container">
          <div className="table-header pr-table-header">
            <div className="cell" style={{ width: 50, flexShrink: 0 }}>#</div>
            <div className="cell" style={{ flex: 3, minWidth: 0 }}>TITLE</div>
            <div className="cell" style={{ width: 130, flexShrink: 0 }}>REPOSITORY</div>
            <div className="cell" style={{ width: 88, flexShrink: 0 }}>JIRA</div>
            <div className="cell" style={{ width: 86, flexShrink: 0 }}>SEARCH</div>
            <div className="cell" style={{ width: 96, flexShrink: 0 }}>RELATED PRs</div>
            <div className="cell" style={{ width: 74, flexShrink: 0 }}>STATE</div>
            <div className="cell" style={{ width: 70, flexShrink: 0, textAlign: 'center' }}>APPROVED</div>
            <div className="cell" style={{ width: 66, flexShrink: 0, textAlign: 'right', paddingRight: 18 }}>AGE</div>
            <div className="cell" style={{ width: 120, flexShrink: 0 }}>AUTHOR</div>
          </div>
          {visiblePRs.map((pr, i) => (
            <div
              key={`${pr.repoName}-${pr.number}`}
              className={`table-row ${i === selected ? 'selected' : ''}${arrivingPRKeys.has(`${pr.repoName}-${pr.number}`) ? ' pr-row-arriving' : ''}`}
              onClick={() => { onSelect(i); onSelectPR(pr); }}
              onContextMenu={(event) => {
                const jiraKey = jiraKeyForPR(pr);
                if (!jiraKey) return;
                event.preventDefault();
                setContextMenu({
                  x: Math.max(8, Math.min(event.clientX, window.innerWidth - 270)),
                  y: Math.max(8, Math.min(event.clientY, window.innerHeight - 86)),
                  pr,
                  jiraKey,
                });
              }}
            >
              <div className="cell pr-number" style={{ width: 50, flexShrink: 0 }}>#{pr.number}</div>
              <div className="cell pr-title" style={{ flex: 3, minWidth: 0, fontWeight: i === selected ? 600 : 400 }}>
                {pr.title}
              </div>
              <div className="cell" title={pr.repoName || 'Repository unavailable'} style={{ width: 130, flexShrink: 0, color: 'var(--text-secondary)', fontSize: 12 }}>
                {pr.repoName || '—'}
              </div>
              <div className="cell" style={{ width: 88, flexShrink: 0 }}>
                {jiraKeyForPR(pr) ? <span className="pr-jira-badge">{jiraKeyForPR(pr)}</span> : <span className="pr-jira-unlinked">Not linked</span>}
              </div>
              <div className="cell" style={{ width: 86, flexShrink: 0 }}>
                {(() => { const search = savedSearchForPR(pr); return search ? <span className={`pr-search-status-chip ${search.status}`} title={`Jira ticket search ${search.status}`}>{search.status === 'running' && <span className="loading loading-spinner loading-xs" aria-hidden="true" />}{search.status}</span> : <span className="pr-search-unsearched">—</span>; })()}
              </div>
              <div className="cell" style={{ width: 96, flexShrink: 0 }}>
                {(() => { const search = savedSearchForPR(pr); return search ? <button type="button" className="pr-related-count-button" title={`Open ${search.key} in Searched`} onClick={(event) => { event.stopPropagation(); setListMode('searched'); onSelectSearchedKey(search.key); }} onKeyDown={(event) => event.stopPropagation()}>{search.prs.length} {search.prs.length === 1 ? 'PR' : 'PRs'}</button> : <span className="pr-search-unsearched">—</span>; })()}
              </div>
              <div className="cell" style={{ width: 74, flexShrink: 0 }}>
                <span className={`pr-state pr-table-state ${pr.state.toLowerCase()}`} title={pr.state} role="img" aria-label={`Status: ${pr.state}`}><PRStatusIcon state={pr.state} /></span>
              </div>
              <div className="cell" style={{ width: 70, flexShrink: 0, textAlign: 'center' }}>
                {pr.approved && <span className="pr-approved"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" role="img" aria-label="Approved"><circle cx="12" cy="12" r="9" fill="var(--tint-green)" stroke="currentColor" strokeWidth="1.7"/><path d="m8 12.2 2.6 2.6 5.5-5.7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg></span>}
              </div>
              <div className="cell pr-age" style={{ width: 66, flexShrink: 0, textAlign: 'right', paddingRight: 18 }}>
                {timeAgo(pr.createdAt)}
              </div>
              <div className="cell" style={{ width: 120, flexShrink: 0, color: 'var(--text-secondary)', fontSize: 12 }}>
                {pr.author}
              </div>
            </div>
          ))}
          {hasMore && <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12, borderTop: '1px solid var(--border)', flexShrink: 0 }}>
            <button disabled={loading} onClick={onLoadMore} style={{ padding: '7px 16px', border: '1px solid var(--border-blue)', borderRadius: 6, background: 'var(--tint-blue)', color: 'var(--accent-blue)', cursor: loading ? 'default' : 'pointer', fontFamily: 'inherit', fontSize: 12, fontWeight: 600, opacity: loading ? 0.6 : 1 }}>
              {loading ? 'Loading…' : 'Load more'}
            </button>
          </div>}
        </div>
      )}
      {contextMenu && createPortal(<>
        <button type="button" className="repo-context-backdrop pr-jira-context-backdrop" aria-label="Close pull request menu" onClick={() => setContextMenu(null)} onContextMenu={(event) => { event.preventDefault(); setContextMenu(null); }} />
        <div className="repo-context-menu pr-jira-context-menu" role="menu" style={{ left: contextMenu.x, top: contextMenu.y }} onContextMenu={(event) => event.stopPropagation()}>
          <div className="repo-context-heading">Ticket {contextMenu.jiraKey}</div>
          <button type="button" role="menuitem" onClick={() => {
            const ticketKey = contextMenu.jiraKey;
            setContextMenu(null);
            setSearchQuery(ticketKey);
            onSelect(0);
            void findJiraTicket(ticketKey);
          }}>
            <svg className="repo-context-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.5"/><path d="m10.5 10.5 3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>
            <span>Find related pull requests</span>
          </button>
        </div>
      </>, document.body)}
    </div>
  );
}
