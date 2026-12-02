import type {
  InfraCondition, InfraEdge, InfraGraph, InfraNode, InfraScenario, InfraScopeMap, InfraSimulationResult, InfraTokenProfile,
} from './types.js';
import { ipv4MatchesCidr, ipv4ToNumber, isPrivateIpv4 } from './infra-network.js';

type RequestContext = {
  method: string;
  path: string;
  protocol: string;
  port?: number;
  source?: string;
  destination?: string;
  headers: Record<string, string>;
  queryParams: Record<string, string>;
  pathParams: Record<string, string>;
  userParams: Record<string, string>;
  body?: string;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function stringValue(value: unknown): string {
  return value == null ? '' : String(value);
}

function conditionsFrom(value: unknown): InfraCondition[] {
  return Array.isArray(value) ? value.filter((item): item is InfraCondition =>
    !!item && typeof item === 'object' && typeof (item as InfraCondition).field === 'string'
      && typeof (item as InfraCondition).operator === 'string' && typeof (item as InfraCondition).value === 'string') : [];
}

function conditionValue(condition: InfraCondition, request: RequestContext, token: InfraTokenProfile | null): string | undefined {
  switch (condition.field) {
    case 'tokenType': return token?.type;
    case 'scope': return token?.scopes.includes(condition.value) ? condition.value : undefined;
    case 'claim': {
      const [key, ...expectedParts] = condition.value.split('=');
      const claim = token?.claims[key ?? ''];
      return claim !== undefined && (expectedParts.length === 0 || stringValue(claim) === expectedParts.join('=')) ? stringValue(claim) : undefined;
    }
    case 'method': return request.method;
    case 'path': return request.path;
    case 'protocol': return request.protocol;
    case 'port': return request.port == null ? undefined : String(request.port);
    case 'source': return request.source;
    case 'destination': return request.destination;
    case 'query': return request.queryParams[condition.value.split('=')[0] ?? ''];
    case 'pathParam': return request.pathParams[condition.value.split('=')[0] ?? ''];
    case 'userParam': return request.userParams[condition.value.split('=')[0] ?? ''];
  }
}

function matchesCondition(condition: InfraCondition, request: RequestContext, token: InfraTokenProfile | null): boolean {
  const actual = conditionValue(condition, request, token);
  if (condition.operator === 'exists') return actual !== undefined;
  if (actual === undefined) return false;
  const expected = condition.field === 'query' || condition.field === 'pathParam' || condition.field === 'userParam'
    ? condition.value.split('=').slice(1).join('=') : condition.value;
  if (condition.operator === 'equals') return actual.toLowerCase() === expected.toLowerCase();
  if (condition.operator === 'contains') return actual.toLowerCase().includes(expected.toLowerCase());
  if (condition.operator === 'startsWith') return actual.toLowerCase().startsWith(expected.toLowerCase());
  return false;
}

function matchesPath(pattern: string, path: string): boolean {
  const expected = pattern.split('/').filter(Boolean);
  const actual = path.split('/').filter(Boolean);
  if (expected.length !== actual.length) return false;
  return expected.every((part, index) => /^\{[^/]+\}$/.test(part) || part === actual[index]);
}

function scopeEntryFor(map: InfraScopeMap | null, request: RequestContext) {
  return map?.entries.find((entry) => entry.method.toUpperCase() === request.method.toUpperCase() && matchesPath(entry.path, request.path));
}

function findMissingScopes(required: string[], token: InfraTokenProfile | null): string[] {
  const granted = new Set(token?.scopes ?? []);
  return required.filter((scope) => !granted.has(scope));
}

function ruleDecision(node: InfraNode, request: RequestContext, token: InfraTokenProfile | null): 'allow' | 'deny' {
  const config = node.config;
  const rules = Array.isArray(config.rules) ? config.rules as unknown as Array<Record<string, unknown>> : [];
  for (const rule of rules) {
    const conditions = conditionsFrom(rule.conditions);
    if (conditions.every((condition) => matchesCondition(condition, request, token))) {
      return rule.action === 'allow' ? 'allow' : 'deny';
    }
  }
  return config.defaultAction === 'allow' ? 'allow' : 'deny';
}

function routeEntryFor(entries: unknown, request: RequestContext): Record<string, unknown> | undefined {
  if (!Array.isArray(entries)) return undefined;
  return entries.find((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object'
    && !Array.isArray(entry) && String((entry as Record<string, unknown>).method ?? '').toUpperCase() === request.method
    && typeof (entry as Record<string, unknown>).path === 'string'
    && matchesPath(String((entry as Record<string, unknown>).path), request.path));
}

function routeConditionFailure(entry: Record<string, unknown> | undefined, request: RequestContext, token: InfraTokenProfile | null): InfraCondition | undefined {
  return conditionsFrom(entry?.conditions).find((condition) => !matchesCondition(condition, request, token));
}

function traceRequest(request: RequestContext, url?: string): NonNullable<InfraSimulationResult['trace'][number]['request']> {
  return { method: request.method, path: request.path, protocol: request.protocol, port: request.port, source: request.source, destination: request.destination, url, headers: { ...request.headers }, queryParams: { ...request.queryParams }, pathParams: { ...request.pathParams }, userParams: { ...request.userParams } };
}

function effectiveHeaders(headers: Record<string, string> | undefined, body: string | undefined, token: InfraTokenProfile | null): Record<string, string> {
  const result = { ...(headers ?? {}) };
  const has = (name: string) => Object.keys(result).some((header) => header.toLowerCase() === name.toLowerCase());
  if (!has('accept')) result.Accept = 'application/json';
  if (body?.trim() && !has('content-type')) result['Content-Type'] = 'application/json';
  if (token && !has('authorization')) result.Authorization = `Bearer <simulated token profile: ${token.name}>`;
  return result;
}

function requestUrlForNode(node: InfraNode, request: RequestContext): string | undefined {
  if (node.kind !== 'gateway' && node.kind !== 'api' && node.kind !== 'external') return undefined;
  const host = stringValue(node.config.address) || stringValue(request.destination);
  if (!host) return undefined;
  const protocol = request.protocol.toLowerCase();
  const port = node.config.port == null ? request.port : Number(node.config.port);
  const defaultPort = protocol === 'https' ? 443 : protocol === 'http' ? 80 : undefined;
  const portSuffix = port != null && port !== defaultPort ? `:${port}` : '';
  return `${protocol}://${host}${portSuffix}${request.path.startsWith('/') ? request.path : `/${request.path}`}`;
}

function simulatedResponse(statusCode: number, outcome: InfraSimulationResult['outcome'], message: string, originNodeId?: string, originNodeName = 'Simulator'): NonNullable<InfraSimulationResult['response']> {
  const statusText = ({ 200: 'OK', 403: 'Forbidden', 404: 'Not Found', 503: 'Service Unavailable' } as Record<number, string>)[statusCode] ?? 'Simulation Result';
  const body = JSON.stringify({ status: outcome === 'allowed' ? 'success' : 'error', statusCode, message }, null, 2);
  return { statusCode, statusText, headers: { 'Content-Type': 'application/json', 'X-Infra-Simulation': 'true' }, body, originNodeId, originNodeName };
}

function describeCondition(condition: InfraCondition): string {
  return condition.operator === 'exists' ? `${condition.field} must be present` : `${condition.field} ${condition.operator} ${condition.value}`;
}

function nodeRequirements(node: InfraNode, graph: InfraGraph, scopeMap: InfraScopeMap | null, request: RequestContext): string[] {
  const config = node.config;
  const requirements = [`Node state must be active (currently ${node.status}).`];
  const conditions = conditionsFrom(config.conditions);
  if (conditions.length) requirements.push(`All node conditions must match: ${conditions.map(describeCondition).join('; ')}.`);
  const exposure = stringValue(config.exposure);
  requirements.push(exposure === 'private' ? 'Source must be a private IPv4 address.'
    : exposure === 'restricted' ? `Source must match one of: ${(Array.isArray(config.allowedSourceCidrs) ? config.allowedSourceCidrs : []).map(String).join(', ') || 'no CIDRs configured'}.`
      : 'Exposure is public; no exposure-based source restriction.');
  const allowedSourceCidrs = Array.isArray(config.allowedSourceCidrs) ? config.allowedSourceCidrs.map(String) : [];
  if (allowedSourceCidrs.length && exposure !== 'restricted') requirements.push(`Source must match one of: ${allowedSourceCidrs.join(', ')}.`);
  if (node.kind !== 'client' && ipv4ToNumber(stringValue(config.address)) !== null) requirements.push(`If both addresses are IPv4, destination must equal ${String(config.address)}.`);

  if (node.kind === 'network' || node.kind === 'gateway' || node.kind === 'external' || node.kind === 'api' || node.kind === 'database') {
    if (config.protocol) requirements.push(`Protocol must be ${String(config.protocol)}.`);
    const protocols = Array.isArray(config.allowedProtocols) ? config.allowedProtocols.map(String) : [];
    if (protocols.length) requirements.push(`Allowed protocols: ${protocols.join(', ')}.`);
    if (config.port != null) requirements.push(`Port must be ${String(config.port)}.`);
    const ports = Array.isArray(config.ports) ? config.ports.map(String) : [];
    if (ports.length) requirements.push(`Allowed ports: ${ports.join(', ')}.`);
    if (!config.protocol && !protocols.length) requirements.push('No protocol restriction configured.');
    if (config.port == null && !ports.length) requirements.push('No port restriction configured.');
  }
  if (node.kind === 'client' && config.address) requirements.push(`Uses configured client address ${String(config.address)} when the request source is not an IPv4 address.`);
  if (node.kind === 'network' && config.cidr) requirements.push(`Destination must be inside ${String(config.cidr)}.`);
  if (node.kind === 'nat') {
    requirements.push(config.sourceTranslation ? `Rewrites source to ${String(config.sourceTranslation)}.` : 'Source address is unchanged.');
    requirements.push(config.destinationTranslation ? `Rewrites destination to ${String(config.destinationTranslation)}.` : 'Destination address is unchanged.');
  }
  if (node.kind === 'firewall') {
    const rules = Array.isArray(config.rules) ? config.rules as unknown as Array<Record<string, unknown>> : [];
    requirements.push(`${rules.length} ordered firewall rule(s); first match wins. If none match, default action is ${config.defaultAction === 'allow' ? 'allow' : 'deny'}.`);
    rules.forEach((rule, index) => requirements.push(`Rule ${index + 1}: ${String(rule.action ?? 'deny')} when ${conditionsFrom(rule.conditions).map(describeCondition).join(' AND ') || 'all conditions match (no conditions configured)'}.`));
  }
  if (node.kind === 'gateway') {
    const outgoingCount = graph.edges.filter((edge) => edge.source === node.id).length;
    requirements.push(outgoingCount ? `Needs a matching outgoing connection to continue (${outgoingCount} connected path(s)).` : 'Needs at least one connected backend path; none is connected.');
  }
  if (node.kind === 'middleware') {
    const middlewareType = stringValue(config.middlewareType).toLowerCase();
    const checksJwt = middlewareType ? middlewareType === 'jwt' || middlewareType === 'jwt-scope' : /jwt|auth/i.test(node.name);
    const checksScopes = middlewareType ? middlewareType === 'scope' || middlewareType === 'jwt-scope' : /scope/i.test(node.name);
    requirements.push(`Middleware mode: ${middlewareType || 'inferred from node name'}.`);
    if (checksJwt) requirements.push('Requires an enabled, valid, unexpired JWT.');
    if (checksScopes) {
      const routes = Array.isArray(config.routes) ? config.routes : [];
      const matchedRoute = routeEntryFor(routes, request);
      requirements.push(routes.length ? `Request must match a configured route: ${routes.map((route) => `${String(route.method ?? 'ANY')} ${String(route.path ?? '/')}`).join(', ')}.` : 'No route list configured; scope requirements come from node settings or the scope map.');
      const requiredScopes = Array.isArray(matchedRoute?.requiredScopes) ? matchedRoute.requiredScopes.map(String)
        : Array.isArray(config.requiredScopes) ? config.requiredScopes.map(String) : scopeEntryFor(scopeMap, request)?.requiredScopes ?? [];
      if (requiredScopes.length) requirements.push(`Required scopes for this request: ${requiredScopes.join(', ')}.`);
    }
  }
  if (node.kind === 'api') {
    const endpoints = Array.isArray(config.endpoints) ? config.endpoints : undefined;
    requirements.push(endpoints ? (endpoints.length
      ? `Request must match an endpoint: ${endpoints.map((endpoint) => `${String(endpoint.method ?? 'ANY')} ${String(endpoint.path ?? '/')}`).join(', ')}.`
      : 'No API endpoints are configured; every request is rejected.')
      : 'No endpoint list is configured; legacy API behavior does not restrict the path.');
    const matchedEndpoint = routeEntryFor(endpoints, request);
    const requiredScopes = Array.isArray(matchedEndpoint?.requiredScopes) ? matchedEndpoint.requiredScopes.map(String)
      : Array.isArray(config.requiredScopes) ? config.requiredScopes.map(String)
        : !endpoints ? scopeEntryFor(scopeMap, request)?.requiredScopes ?? [] : [];
    if (requiredScopes.length) requirements.push(`Required scopes for this request: ${requiredScopes.join(', ')}.`);
  }
  if (node.kind === 'database') {
    const operations = Array.isArray(config.operations) ? config.operations.map(String) : [];
    requirements.push(operations.length ? `Allowed operations: ${operations.join(', ')}.` : 'No database operation restriction configured.');
    if (Array.isArray(config.requiredScopes) && config.requiredScopes.length) requirements.push(`Required scopes: ${config.requiredScopes.map(String).join(', ')}.`);
  }
  return requirements;
}

function passedNodeDetail(node: InfraNode, before: RequestContext, after: RequestContext, token: InfraTokenProfile | null): string {
  if (node.kind === 'client') return `Started ${before.method} ${before.path} from ${before.source ?? 'an unspecified source'}.`;
  if (node.kind === 'nat') {
    const changes: string[] = [];
    if (before.source !== after.source) changes.push(`source ${before.source ?? 'unspecified'} → ${after.source ?? 'unspecified'}`);
    if (before.destination !== after.destination) changes.push(`destination ${before.destination ?? 'unspecified'} → ${after.destination ?? 'unspecified'}`);
    return changes.length ? `Translated ${changes.join('; ')}.` : 'No address translation was configured; request continued unchanged.';
  }
  if (node.kind === 'firewall') {
    const rules = Array.isArray(node.config.rules) ? node.config.rules as unknown as Array<Record<string, unknown>> : [];
    const matchedIndex = rules.findIndex((rule) => conditionsFrom(rule.conditions).every((condition) => matchesCondition(condition, after, token)));
    return matchedIndex >= 0 ? `Allowed by firewall rule ${matchedIndex + 1}.` : `No firewall rule matched; default action allowed the request.`;
  }
  if (node.kind === 'api') {
    const endpoint = routeEntryFor(node.config.endpoints, after);
    return endpoint ? `Matched API endpoint ${String(endpoint.method)} ${String(endpoint.path)}; required scope checks passed.` : 'No endpoint restriction blocked this request; API checks passed.';
  }
  if (node.kind === 'middleware') return `Middleware checks passed (${String(node.config.middlewareType ?? 'configured mode')}); request continued.`;
  if (node.kind === 'database') {
    const operation = ({ GET: 'read', POST: 'write', PUT: 'write', PATCH: 'write', DELETE: 'delete' } as Record<string, string>)[after.method] ?? after.method.toLowerCase();
    return `Database allowed the ${operation} operation; configured scope checks passed.`;
  }
  if (node.kind === 'gateway') return `Listener accepted ${after.protocol} traffic on port ${after.port ?? 'unspecified'}; forwarding along a connected path.`;
  if (node.kind === 'network' && node.config.cidr) return `Destination ${after.destination ?? 'unspecified'} is within ${String(node.config.cidr)}; network checks passed.`;
  return `${node.name} passed its configured access and request checks.`;
}

function nodeFailure(node: InfraNode, request: RequestContext, token: InfraTokenProfile | null, scopeMap: InfraScopeMap | null): { detail: string; missingScopes?: string[]; statusCode?: number } | null {
  if (node.status === 'paused') return { detail: `${node.name} is paused; request stopped.`, statusCode: 503 };
  if (node.status === 'down') return { detail: `${node.name} is down; request stopped.`, statusCode: 503 };

  const config = node.config;
  const conditions = conditionsFrom(config.conditions);
  const failedCondition = conditions.find((condition) => !matchesCondition(condition, request, token));
  if (failedCondition) return { detail: `${node.name} condition did not match: ${failedCondition.field} ${failedCondition.operator} ${failedCondition.value}.` };

  const address = stringValue(config.address);
  const exposure = stringValue(config.exposure);
  const allowedSourceCidrs = Array.isArray(config.allowedSourceCidrs) ? config.allowedSourceCidrs.map(String) : [];
  if (exposure === 'private' && !isPrivateIpv4(request.source)) {
    return { detail: `${node.name} is private and requires a private IPv4 source address.` };
  }
  if (exposure === 'restricted' && !allowedSourceCidrs.some((cidr) => ipv4MatchesCidr(request.source, cidr))) {
    return { detail: `${node.name} rejected source ${request.source ?? 'with no IP address'}; it is outside the allowed CIDR ranges.` };
  }
  if (allowedSourceCidrs.length && !allowedSourceCidrs.some((cidr) => ipv4MatchesCidr(request.source, cidr))) {
    return { detail: `${node.name} rejected source ${request.source ?? 'with no IP address'}; it is outside the allowed CIDR ranges.` };
  }
  if (node.kind !== 'client' && ipv4ToNumber(address) !== null && ipv4ToNumber(request.destination ?? '') !== null
    && address !== request.destination) {
    return { detail: `${node.name} is addressed at ${address}, but the request targets ${request.destination}.` };
  }

  if (node.kind === 'firewall' && ruleDecision(node, request, token) === 'deny') {
    return { detail: `${node.name} denied this request. Add a matching allow rule or update the default action.` };
  }

  if (node.kind === 'nat') {
    const sourceTranslation = stringValue(config.sourceTranslation);
    const destinationTranslation = stringValue(config.destinationTranslation);
    if (sourceTranslation) request.source = sourceTranslation;
    if (destinationTranslation) request.destination = destinationTranslation;
  }

  if (node.kind === 'network' && config.cidr) {
    if (!ipv4MatchesCidr(request.destination, String(config.cidr))) {
      return { detail: `${node.name} destination ${request.destination ?? 'is unspecified'} is outside ${String(config.cidr)}.` };
    }
  }

  if (node.kind === 'network' || node.kind === 'gateway' || node.kind === 'external' || node.kind === 'api' || node.kind === 'database') {
    const allowedProtocols = Array.isArray(config.allowedProtocols) ? config.allowedProtocols.map(String).map((value) => value.toLowerCase()) : [];
    if (allowedProtocols.length && !allowedProtocols.includes(request.protocol.toLowerCase())) return { detail: `${node.name} does not allow ${request.protocol}.` };
    if (config.protocol && String(config.protocol).toLowerCase() !== request.protocol.toLowerCase()) return { detail: `${node.name} expects ${String(config.protocol)} traffic.` };
    const ports = Array.isArray(config.ports) ? config.ports.map(Number) : [];
    if (config.port != null && Number(config.port) !== (request.port ?? -1)) return { detail: `${node.name} expects port ${String(config.port)}.` };
    if (ports.length && !ports.includes(request.port ?? -1)) return { detail: `${node.name} does not allow port ${request.port ?? 'unspecified'}.` };
  }

  if (node.kind === 'middleware') {
    const middlewareType = stringValue(config.middlewareType).toLowerCase();
    const checksJwt = middlewareType ? middlewareType === 'jwt' || middlewareType === 'jwt-scope' : /jwt|auth/i.test(node.name);
    const checksScopes = middlewareType ? middlewareType === 'scope' || middlewareType === 'jwt-scope' : /scope/i.test(node.name);
    if (checksJwt) {
      if (!token || !token.enabled || token.type !== 'jwt' || !token.signatureValid) {
        return { detail: 'JWT validation failed: token missing, disabled, invalid, or not a JWT.' };
      }
      if (token.expiresAt && Date.parse(token.expiresAt) <= Date.now()) return { detail: 'JWT validation failed: token has expired.' };
    }
    if (checksScopes) {
      const routes = Array.isArray(config.routes) ? config.routes : undefined;
      const route = routes?.length ? routeEntryFor(routes, request) : undefined;
      if (routes?.length && !route) return { detail: `${node.name} has no route for ${request.method} ${request.path}.`, statusCode: 404 };
      const failedRouteCondition = routeConditionFailure(route, request, token);
      if (failedRouteCondition) return { detail: `${node.name} route condition did not match: ${failedRouteCondition.field} ${failedRouteCondition.operator} ${failedRouteCondition.value}.` };
      const legacyScopes = scopeEntryFor(scopeMap, request)?.requiredScopes;
      const routeScopes = Array.isArray(route?.requiredScopes) ? route.requiredScopes.map(String) : undefined;
      const requiredScopes = routeScopes ?? (Array.isArray(config.requiredScopes) ? config.requiredScopes.map(String) : legacyScopes);
      if (!requiredScopes && middlewareType !== 'jwt') return { detail: `No scope policy found for ${request.method} ${request.path}.` };
      const missingScopes = findMissingScopes(requiredScopes ?? [], token);
      if (missingScopes.length) return { detail: `Missing required scope${missingScopes.length === 1 ? '' : 's'}: ${missingScopes.join(', ')}.`, missingScopes };
    }
  }

  if (node.kind === 'api') {
    const configuredEndpoints = Array.isArray(config.endpoints) ? config.endpoints : undefined;
    const endpoint = configuredEndpoints ? routeEntryFor(configuredEndpoints, request) : undefined;
    if (configuredEndpoints && !endpoint) return { detail: `${node.name} has no endpoint for ${request.method} ${request.path}.`, statusCode: 404 };
    const failedRouteCondition = routeConditionFailure(endpoint, request, token);
    if (failedRouteCondition) return { detail: `${node.name} endpoint condition did not match: ${failedRouteCondition.field} ${failedRouteCondition.operator} ${failedRouteCondition.value}.` };
    const legacyMethod = stringValue(config.method);
    const legacyPath = stringValue(config.path);
    if (!configuredEndpoints && legacyMethod && legacyMethod.toUpperCase() !== request.method.toUpperCase()) return { detail: `${node.name} does not handle ${request.method}.`, statusCode: 404 };
    if (!configuredEndpoints && legacyPath && !matchesPath(legacyPath, request.path)) return { detail: `${node.name} does not handle ${request.path}.`, statusCode: 404 };
    const legacyEntry = scopeEntryFor(scopeMap, request);
    if (!configuredEndpoints && scopeMap && !legacyEntry) return { detail: `No scope policy found for ${request.method} ${request.path}.`, statusCode: 404 };
    const endpointScopes = Array.isArray(endpoint?.requiredScopes) ? endpoint.requiredScopes.map(String) : undefined;
    const missingScopes = findMissingScopes(endpointScopes ?? (Array.isArray(config.requiredScopes) ? config.requiredScopes.map(String) : legacyEntry?.requiredScopes ?? []), token);
    if (missingScopes.length) return { detail: `Missing required scope${missingScopes.length === 1 ? '' : 's'}: ${missingScopes.join(', ')}.`, missingScopes };
  }
  if (node.kind === 'database') {
    const operationByMethod: Record<string, string> = { GET: 'read', POST: 'write', PUT: 'write', PATCH: 'write', DELETE: 'delete' };
    const operations = Array.isArray(config.operations) ? config.operations.map((operation) => String(operation).toLowerCase()) : [];
    const operation = operationByMethod[request.method] ?? request.method.toLowerCase();
    if (operations.length && !operations.includes(operation) && !operations.includes(request.method.toLowerCase())) {
      return { detail: `${node.name} does not allow the ${operation} operation.` };
    }
    if (Array.isArray(config.requiredScopes)) {
      const missingScopes = findMissingScopes(config.requiredScopes.map(String), token);
      if (missingScopes.length) return { detail: `${node.name} requires scope${missingScopes.length === 1 ? '' : 's'}: ${missingScopes.join(', ')}.`, missingScopes };
    }
  }
  return null;
}

function nextEdge(edges: InfraEdge[], request: RequestContext, token: InfraTokenProfile | null): InfraEdge | undefined {
  const outgoing = edges.filter((edge) => !edge.conditions?.length || edge.conditions.every((condition) => matchesCondition(condition, request, token)));
  return outgoing[0];
}

function downstreamIds(startId: string, graph: InfraGraph): Set<string> {
  const result = new Set<string>();
  const pending = [startId];
  while (pending.length) {
    const current = pending.pop()!;
    for (const edge of graph.edges) if (edge.source === current && !result.has(edge.target)) {
      result.add(edge.target);
      pending.push(edge.target);
    }
  }
  return result;
}

export function simulateInfraRequest(graph: InfraGraph, scopeMap: InfraScopeMap | null, token: InfraTokenProfile | null, scenario: InfraScenario): InfraSimulationResult {
  const request: RequestContext = {
    method: scenario.method.toUpperCase(), path: scenario.path || '/', protocol: scenario.protocol || 'https', port: scenario.port,
    source: scenario.source, destination: scenario.destination, queryParams: scenario.queryParams ?? {},
    pathParams: scenario.pathParams ?? {}, userParams: scenario.userParams ?? {}, headers: effectiveHeaders(scenario.headers, scenario.body, token), body: scenario.body,
  };
  const inbound = new Set(graph.edges.map((edge) => edge.target));
  const first = graph.nodes.find((node) => node.kind === 'client' && !inbound.has(node.id))
    ?? graph.nodes.find((node) => !inbound.has(node.id))
    ?? graph.nodes[0];
  if (!first) {
    const message = 'This flow has no nodes.';
    const response = simulatedResponse(404, 'unrouted', message);
    return { outcome: 'unrouted', statusCode: 404, message, trace: [], reachedNodeIds: [], missingScopes: [], request: { ...traceRequest(request), body: request.body }, response, lifecycle: [{ phase: 'response', nodeName: 'Simulator', detail: 'Generated a simulated 404 response because the flow has no nodes.', statusCode: response.statusCode, headers: response.headers }] };
  }
  if (first.kind === 'client' && first.config.address && ipv4ToNumber(request.source ?? '') === null) {
    request.source = String(first.config.address);
  }
  const requestSnapshot = { ...request };

  const trace: InfraSimulationResult['trace'] = [];
  const reachedNodeIds: string[] = [];
  const allMissing = new Set<string>();
  const visited = new Set<string>();
  let current: InfraNode | undefined = first;
  let outcome: InfraSimulationResult['outcome'] = 'allowed';
  let statusCode = 200;
  let message = 'Request completed successfully.';
  let elapsedMs = 0;
  let stopAt: string | undefined;

  while (current && !visited.has(current.id) && visited.size <= graph.nodes.length) {
    visited.add(current.id);
    reachedNodeIds.push(current.id);
    const incomingRequest = { ...request };
    const requirements = nodeRequirements(current, graph, scopeMap, request);
    const requestUrl = requestUrlForNode(current, request);
    const failure = nodeFailure(current, request, token, scopeMap);
    const outgoingRequest = { ...request };
    elapsedMs += 3;
    if (failure) {
      const missingScopes = failure.missingScopes ?? [];
      missingScopes.forEach((scope) => allMissing.add(scope));
      trace.push({ nodeId: current.id, nodeName: current.name, nodeKind: current.kind, status: 'blocked', detail: failure.detail, elapsedMs, request: traceRequest(incomingRequest, requestUrl), forwardedRequest: traceRequest(outgoingRequest, requestUrl), requestUrl, requirements });
      outcome = failure.statusCode === 404 ? 'unrouted' : 'denied';
      statusCode = failure.statusCode ?? 403;
      message = failure.detail;
      stopAt = current.id;
      break;
    }
    trace.push({ nodeId: current.id, nodeName: current.name, nodeKind: current.kind, status: 'passed', detail: passedNodeDetail(current, incomingRequest, outgoingRequest, token), elapsedMs, request: traceRequest(incomingRequest, requestUrl), forwardedRequest: traceRequest(outgoingRequest, requestUrl), requestUrl, requirements });
    const outgoing = graph.edges.filter((edge) => edge.source === current!.id);
    if (!outgoing.length) {
      if (current.kind === 'gateway') {
        outcome = 'unrouted';
        statusCode = 404;
        message = `No backend route is connected to ${current.name}.`;
        stopAt = current.id;
        trace[trace.length - 1] = { ...trace[trace.length - 1]!, status: 'blocked', detail: message };
      }
      break;
    }
    const edge = nextEdge(outgoing, request, token);
    if (!edge) {
      outcome = 'unrouted';
      statusCode = 404;
      message = `No route from ${current.name} matches this request.`;
      stopAt = current.id;
      trace[trace.length - 1] = { ...trace[trace.length - 1]!, status: 'blocked', detail: message };
      break;
    }
    current = graph.nodes.find((node) => node.id === edge.target);
  }

  if (stopAt) {
    const unreached = downstreamIds(stopAt, graph);
    for (const node of graph.nodes) if (unreached.has(node.id) && !visited.has(node.id)) {
      const requestUrl = requestUrlForNode(node, request);
      trace.push({ nodeId: node.id, nodeName: node.name, nodeKind: node.kind, status: 'unreached', detail: `Not evaluated because the request stopped at ${graph.nodes.find((item) => item.id === stopAt)?.name ?? 'an earlier node'}.`, elapsedMs, request: traceRequest(request, requestUrl), forwardedRequest: traceRequest(request, requestUrl), requestUrl, requirements: nodeRequirements(node, graph, scopeMap, request) });
    }
  }
  const visitedTrace = trace.filter((entry) => entry.status !== 'unreached');
  const origin = visitedTrace[visitedTrace.length - 1];
  const response = simulatedResponse(statusCode, outcome, message, origin?.nodeId, origin?.nodeName ?? 'Simulator');
  const requestEvents = visitedTrace.map((entry) => ({
    phase: 'request' as const, nodeId: entry.nodeId, nodeName: entry.nodeName,
    detail: entry.detail, url: entry.requestUrl, headers: { ...request.headers },
  }));
  const responseEvents = origin ? [
    { phase: 'response' as const, nodeId: origin.nodeId, nodeName: origin.nodeName, detail: `Generated simulated HTTP ${response.statusCode} ${response.statusText} response here.`, statusCode: response.statusCode, headers: response.headers },
    ...visitedTrace.slice(0, -1).reverse().map((entry) => ({ phase: 'response' as const, nodeId: entry.nodeId, nodeName: entry.nodeName, detail: `Returned HTTP ${response.statusCode} ${response.statusText} toward the Client.`, statusCode: response.statusCode, headers: response.headers })),
  ] : [{ phase: 'response' as const, nodeName: 'Simulator', detail: `Generated simulated HTTP ${response.statusCode} ${response.statusText}.`, statusCode: response.statusCode, headers: response.headers }];
  const requestUrl = visitedTrace.find((entry) => entry.requestUrl)?.requestUrl;
  return {
    outcome, statusCode, message, trace, reachedNodeIds, missingScopes: [...allMissing],
    request: { ...traceRequest(requestSnapshot, requestUrl), body: requestSnapshot.body }, response, lifecycle: [...requestEvents, ...responseEvents],
  };
}
