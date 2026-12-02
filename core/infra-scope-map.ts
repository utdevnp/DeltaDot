import type { InfraScopeEntry } from './types.js';

export function parseInfraScopeMapJson(source: string): InfraScopeEntry[] {
  let decoded: unknown;
  try { decoded = JSON.parse(source); }
  catch { throw new Error('Scope map must be valid JSON.'); }
  const root = decoded && typeof decoded === 'object' && !Array.isArray(decoded) ? decoded as Record<string, unknown> : null;
  const rawEntries = Array.isArray(decoded) ? decoded : root?.entries ?? root?.endpoints ?? root?.routes;
  if (!Array.isArray(rawEntries)) throw new Error('Route JSON must be an array or an object with an "entries", "endpoints", or "routes" array.');
  if (!rawEntries.length) throw new Error('Scope map must contain at least one endpoint entry.');

  const seen = new Set<string>();
  const entries = rawEntries.map((row, index): InfraScopeEntry => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`Entry ${index + 1} must be an object.`);
    const item = row as Record<string, unknown>;
    const method = typeof item.method === 'string' ? item.method.trim().toUpperCase() : '';
    const path = typeof item.path === 'string' ? item.path.trim() : '';
    const scopesRaw = item.requiredScopes ?? item.scopes;
    const requiredScopes = Array.isArray(scopesRaw) ? scopesRaw.map((value) => String(value).trim()).filter(Boolean) : [];
    if (!/^[A-Z]{3,12}$/.test(method)) throw new Error(`Entry ${index + 1} needs a valid HTTP method.`);
    if (!path.startsWith('/')) throw new Error(`Entry ${index + 1} path must start with /.`);
    if (scopesRaw !== undefined && !Array.isArray(scopesRaw)) throw new Error(`Entry ${index + 1} scopes must be an array.`);
    const key = `${method} ${path}`;
    if (seen.has(key)) throw new Error(`Duplicate scope map entry: ${key}.`);
    seen.add(key);
    return { method, path, requiredScopes: [...new Set(requiredScopes)] };
  });
  return entries;
}
