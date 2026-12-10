import { githubHeaders, type Fetcher } from './pr/shared.js';

export interface GitHubSecurityAlert {
  id: string;
  kind: 'Dependabot' | 'Code scanning' | 'Secret scanning';
  title: string;
  severity: 'critical' | 'high' | 'medium' | 'low' | 'unknown';
  state: string;
  url: string;
  description: string;
  createdAt: string;
}

export async function fetchGitHubSecurityAlerts(owner: string, repo: string, token: string, fetcher: Fetcher = fetch): Promise<GitHubSecurityAlert[]> {
  const headers = githubHeaders(token);
  const endpoints = [
    { kind: 'Dependabot' as const, path: 'dependabot/alerts?state=open&per_page=100' },
    { kind: 'Code scanning' as const, path: 'code-scanning/alerts?state=open&per_page=100' },
    { kind: 'Secret scanning' as const, path: 'secret-scanning/alerts?state=open&per_page=100' },
  ];
  const results = await Promise.all(endpoints.map(async ({ kind, path }) => {
    const [endpoint, query] = path.split('?');
    const params = new URLSearchParams(query);
    const data: any[] = [];
    for (let page = 1; ; page++) {
      params.set('page', String(page));
      const response = await fetcher(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${endpoint}?${params}`, { headers });
      if (!response.ok) {
        const message = await response.text();
        return { kind, alerts: [], error: `${response.status}: ${message}` };
      }
      const pageData = await response.json() as any;
      if (!Array.isArray(pageData)) return { kind, alerts: [], error: 'Unexpected response from GitHub.' };
      data.push(...pageData);
      if (pageData.length < 100) break;
    }
    const alerts: GitHubSecurityAlert[] = data.map((alert: any) => {
      const rawSeverity = kind === 'Dependabot'
        ? alert.security_advisory?.severity ?? alert.security_vulnerability?.severity
        : kind === 'Code scanning'
          ? alert.rule?.security_severity_level ?? alert.rule?.severity
          : undefined;
      const severity = kind === 'Code scanning'
        ? ({ error: 'high', warning: 'medium', note: 'low' } as Record<string, string>)[String(rawSeverity).toLowerCase()] ?? rawSeverity
        : rawSeverity;
      const title = kind === 'Dependabot'
        ? alert.security_advisory?.summary ?? `${alert.dependency?.package?.name ?? 'Dependency'} vulnerability`
        : kind === 'Code scanning'
          ? alert.rule?.description ?? alert.rule?.name ?? 'Code scanning alert'
          : alert.secret_type_display_name ?? alert.secret_type ?? 'Secret detected';
      return {
        id: `${kind.toLowerCase().replaceAll(' ', '-')}-${alert.number ?? alert.id}`,
        kind,
        title,
        severity: ['critical', 'high', 'medium', 'low'].includes(String(severity).toLowerCase()) ? String(severity).toLowerCase() as GitHubSecurityAlert['severity'] : 'unknown',
        state: alert.state ?? 'open',
        url: alert.html_url ?? `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/security/overview`,
        description: kind === 'Dependabot'
          ? `${alert.dependency?.package?.name ?? 'Dependency'}${alert.security_vulnerability?.first_patched_version?.identifier ? ` · Fix: ${alert.security_vulnerability.first_patched_version.identifier}` : ''}`
          : kind === 'Code scanning'
            ? `${alert.most_recent_instance?.location?.path ?? alert.rule?.id ?? ''}${alert.most_recent_instance?.location?.start_line ? `:${alert.most_recent_instance.location.start_line}` : ''}`
            : alert.secret_type ?? '',
        createdAt: alert.created_at ?? alert.updated_at ?? '',
      };
    });
    return { kind, alerts, error: '' };
  }));
  const successful = results.filter((result) => !result.error);
  if (!successful.length) throw new Error(`GitHub security alerts are unavailable: ${results.map(({ kind, error }) => `${kind}: ${error}`).join(' · ')}`);
  return successful.flatMap((result) => result.alerts).sort((a, b) => {
    const rank = { critical: 0, high: 1, medium: 2, low: 3, unknown: 4 };
    return rank[a.severity] - rank[b.severity] || b.createdAt.localeCompare(a.createdAt);
  });
}
