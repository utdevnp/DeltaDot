import type {
  InfraCondition, InfraEndpointPolicy, InfraGraph, InfraNodeKind, InfraNodePolicy, InfraScopeEntry,
} from './types.js';
import { isValidIpv4Cidr, ipv4ToNumber } from './infra-network.js';

export interface InfraPolicyIssue { path: string; message: string }

const conditionFields = new Set<InfraCondition['field']>([
  'tokenType', 'scope', 'claim', 'method', 'path', 'protocol', 'port', 'query', 'pathParam', 'userParam', 'source', 'destination',
]);
const conditionOperators = new Set<InfraCondition['operator']>(['equals', 'contains', 'startsWith', 'exists']);

export function createInfraNodePolicyTemplate(kind: InfraNodeKind): InfraNodePolicy {
  switch (kind) {
    case 'client': return { address: '198.51.100.20' };
    case 'network': return { address: '10.0.0.1', exposure: 'public', protocol: 'HTTPS', port: 443 };
    case 'gateway': return { address: 'gateway.example.test', exposure: 'public', protocol: 'HTTPS', port: 443 };
    case 'api': return { address: 'api.example.test', exposure: 'public', protocol: 'HTTPS', port: 443, endpoints: [] };
    case 'database': return { address: 'database.example.test', engine: 'PostgreSQL', exposure: 'public', operations: ['read', 'write'] };
    case 'external': return { address: 'service.example.test', exposure: 'public', protocol: 'HTTPS', port: 443 };
    case 'middleware': return { middlewareType: 'none', routes: [] };
    case 'firewall': return { exposure: 'public', defaultAction: 'deny', rules: [] };
    case 'nat': return {};
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validateConditions(value: unknown, path: string, issues: InfraPolicyIssue[]): void {
  if (!Array.isArray(value)) { issues.push({ path, message: 'Expected an array of conditions.' }); return; }
  value.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isObject(item)) { issues.push({ path: itemPath, message: 'Expected a condition object.' }); return; }
    if (typeof item.field !== 'string' || !conditionFields.has(item.field as InfraCondition['field'])) issues.push({ path: `${itemPath}.field`, message: 'Choose a supported condition field.' });
    if (typeof item.operator !== 'string' || !conditionOperators.has(item.operator as InfraCondition['operator'])) issues.push({ path: `${itemPath}.operator`, message: 'Choose a supported operator.' });
    if (item.operator !== 'exists' && (typeof item.value !== 'string' || !item.value.trim())) issues.push({ path: `${itemPath}.value`, message: 'Enter a value for this condition.' });
  });
}

function validateScopes(value: unknown, path: string, issues: InfraPolicyIssue[]): void {
  if (!Array.isArray(value) || value.some((scope) => typeof scope !== 'string' || !scope.trim())) {
    issues.push({ path, message: 'Expected an array of non-empty scope strings.' });
  }
}

function validateRoutes(value: unknown, path: string, issues: InfraPolicyIssue[]): void {
  if (!Array.isArray(value)) { issues.push({ path, message: 'Expected an array of endpoints.' }); return; }
  const seen = new Set<string>();
  value.forEach((entry, index) => {
    const entryPath = `${path}[${index}]`;
    if (!isObject(entry)) { issues.push({ path: entryPath, message: 'Expected an endpoint object.' }); return; }
    const method = typeof entry.method === 'string' ? entry.method.trim().toUpperCase() : '';
    const endpointPath = typeof entry.path === 'string' ? entry.path.trim() : '';
    if (!/^[A-Z]{3,12}$/.test(method)) issues.push({ path: `${entryPath}.method`, message: 'Enter a valid HTTP method.' });
    if (!endpointPath.startsWith('/')) issues.push({ path: `${entryPath}.path`, message: 'Path must start with /.' });
    const key = `${method} ${endpointPath}`;
    if (seen.has(key)) issues.push({ path: entryPath, message: `Duplicate endpoint: ${key}.` });
    seen.add(key);
    if (entry.requiredScopes !== undefined) validateScopes(entry.requiredScopes, `${entryPath}.requiredScopes`, issues);
    if (entry.conditions !== undefined) validateConditions(entry.conditions, `${entryPath}.conditions`, issues);
  });
}

function validateNumberArray(value: unknown, path: string, issues: InfraPolicyIssue[]): void {
  if (!Array.isArray(value) || value.some((entry) => !Number.isInteger(entry) || Number(entry) < 1 || Number(entry) > 65535)) {
    issues.push({ path, message: 'Expected an array of port numbers from 1 to 65535.' });
  }
}

export function validateInfraNodePolicy(kind: InfraNodeKind, policy: unknown): InfraPolicyIssue[] {
  const issues: InfraPolicyIssue[] = [];
  if (!isObject(policy)) return [{ path: '$', message: 'Policy must be a JSON object.' }];
  if (policy.conditions !== undefined) validateConditions(policy.conditions, '$.conditions', issues);
  if (policy.address !== undefined && (typeof policy.address !== 'string' || policy.address.trim().length > 253
    || (policy.address.trim() !== '' && ipv4ToNumber(policy.address) === null && !policy.address.trim().split('.').every((label) => /^(?=.{1,63}$)[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label))))) {
    issues.push({ path: '$.address', message: 'Address must be a hostname or IPv4 address.' });
  }
  if (policy.cidr !== undefined && (typeof policy.cidr !== 'string' || !isValidIpv4Cidr(policy.cidr))) issues.push({ path: '$.cidr', message: 'Enter a valid IPv4 CIDR range, such as 10.0.0.0/8.' });
  if (policy.exposure !== undefined && !['public', 'private', 'restricted'].includes(String(policy.exposure))) issues.push({ path: '$.exposure', message: 'Choose public, private, or restricted exposure.' });
  if (policy.allowedSourceCidrs !== undefined && (!Array.isArray(policy.allowedSourceCidrs)
    || policy.allowedSourceCidrs.some((cidr) => typeof cidr !== 'string' || !isValidIpv4Cidr(cidr)))) {
    issues.push({ path: '$.allowedSourceCidrs', message: 'Enter valid IPv4 CIDR ranges.' });
  }
  if (policy.exposure === 'restricted' && (!Array.isArray(policy.allowedSourceCidrs) || !policy.allowedSourceCidrs.length)) {
    issues.push({ path: '$.allowedSourceCidrs', message: 'Restricted exposure needs at least one allowed source CIDR.' });
  }
  if (policy.engine !== undefined && typeof policy.engine !== 'string') issues.push({ path: '$.engine', message: 'Expected a database engine name.' });
  if (policy.requiredScopes !== undefined) validateScopes(policy.requiredScopes, '$.requiredScopes', issues);
  if (kind === 'api' && policy.endpoints !== undefined) validateRoutes(policy.endpoints, '$.endpoints', issues);
  if (kind === 'gateway') {
    if (policy.routes !== undefined) validateRoutes(policy.routes, '$.routes', issues);
    if (policy.endpoints !== undefined) validateRoutes(policy.endpoints, '$.endpoints', issues);
  }
  if (kind === 'middleware') {
    if (policy.middlewareType !== undefined && !['jwt', 'scope', 'jwt-scope', 'none'].includes(String(policy.middlewareType))) {
      issues.push({ path: '$.middlewareType', message: 'Choose jwt, scope, jwt-scope, or none.' });
    }
    if (policy.routes !== undefined) validateRoutes(policy.routes, '$.routes', issues);
  }
  if (kind === 'firewall') {
    if (policy.defaultAction !== undefined && !['allow', 'deny'].includes(String(policy.defaultAction))) issues.push({ path: '$.defaultAction', message: 'Choose allow or deny.' });
    if (policy.rules !== undefined) {
      if (!Array.isArray(policy.rules)) issues.push({ path: '$.rules', message: 'Expected an array of firewall rules.' });
      else policy.rules.forEach((rule, index) => {
        const path = `$.rules[${index}]`;
        if (!isObject(rule)) { issues.push({ path, message: 'Expected a firewall rule object.' }); return; }
        if (!['allow', 'deny'].includes(String(rule.action))) issues.push({ path: `${path}.action`, message: 'Choose allow or deny.' });
        if (rule.conditions !== undefined) validateConditions(rule.conditions, `${path}.conditions`, issues);
      });
    }
  }
  if (kind === 'nat') for (const key of ['sourceTranslation', 'destinationTranslation']) if (policy[key] !== undefined && typeof policy[key] !== 'string') issues.push({ path: `$.${key}`, message: 'Expected a string.' });
  if (kind === 'network' || kind === 'gateway' || kind === 'external' || kind === 'api' || kind === 'database') {
    if (policy.protocol !== undefined && typeof policy.protocol !== 'string') issues.push({ path: '$.protocol', message: 'Expected a string.' });
    if (policy.port !== undefined && (!Number.isInteger(policy.port) || Number(policy.port) < 1 || Number(policy.port) > 65535)) issues.push({ path: '$.port', message: 'Port must be from 1 to 65535.' });
    if (policy.ports !== undefined) validateNumberArray(policy.ports, '$.ports', issues);
    if (policy.allowedProtocols !== undefined && (!Array.isArray(policy.allowedProtocols) || policy.allowedProtocols.some((value) => typeof value !== 'string' || !value.trim()))) issues.push({ path: '$.allowedProtocols', message: 'Expected an array of protocol names.' });
  }
  if (kind === 'database' && policy.operations !== undefined && (!Array.isArray(policy.operations) || policy.operations.some((value) => typeof value !== 'string'))) issues.push({ path: '$.operations', message: 'Expected an array of operation names.' });
  return issues;
}

export function parseInfraNodePolicyJson(kind: InfraNodeKind, source: string): { policy?: InfraNodePolicy; issues: InfraPolicyIssue[] } {
  let decoded: unknown;
  try { decoded = JSON.parse(source); }
  catch (error) {
    const message = error instanceof Error ? error.message.replace(/^JSON\.parse: /, '') : 'Invalid JSON.';
    return { issues: [{ path: '$', message }] };
  }
  const issues = validateInfraNodePolicy(kind, decoded);
  return issues.length ? { issues } : { policy: decoded as InfraNodePolicy, issues: [] };
}

export function mergeInfraNodeRoutes(policy: InfraNodePolicy, kind: InfraNodeKind, imported: InfraScopeEntry[]): InfraNodePolicy {
  if (kind !== 'api' && kind !== 'middleware') throw new Error('Route and scope imports are supported for API and middleware nodes.');
  const property = kind === 'api' ? 'endpoints' : 'routes';
  const existing = Array.isArray(policy[property]) ? policy[property] as InfraEndpointPolicy[] : [];
  const merged = [...existing];
  for (const route of imported) {
    const index = merged.findIndex((entry) => entry.method.toUpperCase() === route.method.toUpperCase() && entry.path === route.path);
    const next: InfraEndpointPolicy = { ...(index >= 0 ? merged[index] : {}), ...route };
    if (index >= 0) merged[index] = next;
    else merged.push(next);
  }
  return { ...policy, [property]: merged };
}

export function normalizeLegacyInfraNodePolicy(kind: InfraNodeKind, raw: Record<string, unknown>, legacyRoutes: InfraScopeEntry[] = [], nodeName = ''): InfraNodePolicy {
  const policy: Record<string, unknown> = { ...raw };
  if (kind === 'api') {
    const existing = Array.isArray(policy.endpoints) ? policy.endpoints as InfraEndpointPolicy[] : [];
    delete policy.method; delete policy.path; delete policy.endpoint; delete policy.requiredScopes;
    let routes = existing;
    const legacyPath = typeof raw.path === 'string' ? raw.path : typeof raw.endpoint === 'string' ? raw.endpoint : '';
    if (!existing.length && legacyPath) routes = [{
      method: typeof raw.method === 'string' ? raw.method : 'GET', path: legacyPath,
      ...(Array.isArray(raw.requiredScopes) ? { requiredScopes: raw.requiredScopes.map(String) } : {}),
    }];
    policy.endpoints = mergeInfraNodeRoutes({ endpoints: routes }, kind, legacyRoutes).endpoints ?? [];
  } else if (kind === 'middleware') {
    const existing = Array.isArray(policy.routes) ? policy.routes as InfraEndpointPolicy[] : [];
    policy.routes = mergeInfraNodeRoutes({ routes: existing }, kind, legacyRoutes).routes ?? [];
    if (policy.middlewareType === undefined && raw.validateJwt === true) policy.middlewareType = Array.isArray(raw.requiredScopes) ? 'jwt-scope' : 'jwt';
    delete policy.validateJwt;
    if (!policy.middlewareType && raw.middlewareType === undefined) {
      const jwt = /jwt|auth/i.test(nodeName);
      const scope = /scope/i.test(nodeName) || Array.isArray(raw.requiredScopes) || legacyRoutes.length > 0;
      policy.middlewareType = jwt && scope ? 'jwt-scope' : jwt ? 'jwt' : scope ? 'scope' : 'none';
    }
  }
  return policy as InfraNodePolicy;
}

export function applyInfraPoliciesToTopology(topology: InfraGraph, policyGraph: InfraGraph): InfraGraph {
  return {
    ...topology,
    nodes: topology.nodes.map((node) => {
      const matchingPolicy = policyGraph.nodes.find((candidate) => candidate.id === node.id && candidate.kind === node.kind)
        ?? policyGraph.nodes.find((candidate) => candidate.kind === node.kind && candidate.name === node.name);
      return matchingPolicy ? { ...node, config: matchingPolicy.config } : node;
    }),
  };
}
