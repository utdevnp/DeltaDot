import React, { memo } from 'react';
import { Handle, MarkerType, NodeResizer, Position, type Edge, type Node, type NodeProps } from '@xyflow/react';
import type { InfraCondition, InfraGraph, InfraNode, InfraNodeKind, InfraScenario, InfraSimulationResult, InfraSimulatorSettings } from '../../../core/types.js';
import { createInfraNodePolicyTemplate } from '../../../core/infra-policy.js';

export const kinds: Array<{ kind: InfraNodeKind; label: string }> = [
  { kind: 'client', label: 'Client' }, { kind: 'network', label: 'Network' }, { kind: 'nat', label: 'NAT' },
  { kind: 'firewall', label: 'Firewall' }, { kind: 'gateway', label: 'Gateway' }, { kind: 'middleware', label: 'Middleware' },
  { kind: 'api', label: 'API service' }, { kind: 'database', label: 'Database' }, { kind: 'external', label: 'External' },
];

export const kindLabel = (kind: InfraNodeKind) => kinds.find((item) => item.kind === kind)?.label ?? kind;
export const conditionDescription = (condition: InfraCondition) => condition.operator === 'exists'
  ? `${condition.field} is present`
  : `${condition.field} ${condition.operator === 'equals' ? 'equals' : condition.operator === 'contains' ? 'contains' : 'starts with'} “${condition.value}”`;
export const id = () => crypto.randomUUID();
export const now = () => new Date().toISOString();

export const nodeKindInfo: Record<InfraNodeKind, { purpose: string; features: string; simulation: string }> = {
  client: { purpose: 'The person, browser, mobile app, or other program that starts a request into the system.', features: 'Acts as the entry point for a request and can provide the source IPv4 address used by access rules.', simulation: 'Starts the flow when it has no incoming connection. Its configured address supplies the request source when the scenario does not provide an IPv4 address.' },
  network: { purpose: 'A network segment groups services that communicate within a defined part of a network, such as a subnet.', features: 'Can define an IPv4 CIDR range, public or private exposure, allowed source ranges, protocols, and ports.', simulation: 'Checks that the request destination is inside a configured CIDR range and that exposure, source, protocol, and port rules allow it.' },
  nat: { purpose: 'Network Address Translation (NAT) changes the source or destination address on traffic moving between networks.', features: 'Can translate a request source address, destination address, or both.', simulation: 'Rewrites the simulated request addresses before it continues to the next connected node. It does not create real network routes.' },
  firewall: { purpose: 'A firewall filters network traffic and decides which requests can pass.', features: 'Uses ordered allow or deny rules, source restrictions, exposure settings, and a default action for requests that match no rule.', simulation: 'Evaluates rules in order; the first matching rule decides. If no rule matches, it applies the configured default action.' },
  gateway: { purpose: 'A gateway is a network entry point that accepts traffic and directs it toward connected services. A load balancer is one common kind of gateway.', features: 'Typically has a listener protocol and port, exposure and source access rules, and connections to backend services.', simulation: 'Checks exposure, source restrictions, protocol, and port, then follows the first eligible connected path. It does not balance traffic or check backend health.' },
  middleware: { purpose: 'Middleware is a step in an application’s request pipeline that can inspect or change a request before it reaches the application handler.', features: 'Common uses include authentication, authorization, request validation, and logging. This simulator offers JWT and scope policy settings.', simulation: 'Can validate a JWT, match a configured route, check required scopes, and evaluate request conditions. A failed check stops the request.' },
  api: { purpose: 'An API service is the backend application that implements operations and returns data to clients.', features: 'Defines endpoints by HTTP method and path, and can specify a listening address, protocol, port, access rules, and required scopes.', simulation: 'Checks access, protocol, and port, then matches the request method and path and evaluates endpoint conditions and scopes. It does not execute application code.' },
  database: { purpose: 'A database stores application data for services to read or change.', features: 'Usually has an engine, endpoint, port, and network access rules. Policies can limit read, write, or delete operations and require scopes.', simulation: 'Checks access, protocol, and port, maps the request method to an operation, and checks configured operations and scopes. It does not connect to a database or run SQL.' },
  external: { purpose: 'An external dependency is a service outside the modeled system that an application may rely on, such as payment, identity, or email.', features: 'Can be described with an address, protocol, port, exposure, and source restrictions.', simulation: 'Checks configured access, protocol, and port rules before continuing the flow. It does not call the outside service or check its availability.' },
};

export function InfraKindIcon({ kind }: { kind: InfraNodeKind }) {
  return <svg className="infra-kind-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === 'client' && <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8M12 17v4" /></>}
    {kind === 'network' && <><circle cx="12" cy="5" r="2.4" /><circle cx="5" cy="18" r="2.4" /><circle cx="19" cy="18" r="2.4" /><path d="M10.7 7 6.4 16M13.3 7l4.3 9M7.5 18h9" /></>}
    {kind === 'nat' && <><path d="M4 8h15l-3-3M20 16H5l3 3" /><path d="M19 8l-3 3M5 16l3-3" /></>}
    {kind === 'firewall' && <><path d="M12 2.8 20 6v5.6c0 4.5-3.2 7.7-8 9.6-4.8-1.9-8-5.1-8-9.6V6l8-3.2Z" /><path d="M7.5 9h3m3 0h3m-9 3.5h3m3 0h3m-9 3.5h3m3 0h3" /></>}
    {kind === 'gateway' && <><path d="M5 9V5m14 4V5M3 9h18v11H3z" /><path d="M7 13h.01M11 13h.01M15 13h.01M7 17h10" /></>}
    {kind === 'middleware' && <><rect x="3" y="4" width="7" height="6" rx="1.4" /><rect x="14" y="14" width="7" height="6" rx="1.4" /><path d="M10 7h3a2 2 0 0 1 2 2v5M14 17h-3a2 2 0 0 1-2-2v-5" /></>}
    {kind === 'api' && <><path d="m8 5-5 7 5 7M16 5l5 7-5 7M14 4l-4 16" /></>}
    {kind === 'database' && <><ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" /></>}
    {kind === 'external' && <><path d="M14 4h6v6M20 4l-9 9" /><path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5" /></>}
  </svg>;
}

export const initialGraph: InfraGraph = {
  nodes: [
    { id: 'client', kind: 'client', name: 'Web client', status: 'active', position: { x: 40, y: 190 }, config: createInfraNodePolicyTemplate('client') },
    { id: 'edge', kind: 'network', name: 'Public network', status: 'active', position: { x: 255, y: 190 }, config: createInfraNodePolicyTemplate('network') },
    { id: 'fw', kind: 'firewall', name: 'Edge firewall', status: 'active', position: { x: 470, y: 190 }, config: { ...createInfraNodePolicyTemplate('firewall'), defaultAction: 'allow' } },
    { id: 'auth', kind: 'middleware', name: 'JWT + scopes', status: 'active', position: { x: 685, y: 190 }, config: { ...createInfraNodePolicyTemplate('middleware'), middlewareType: 'jwt-scope', routes: [{ method: 'GET', path: '/api/orders', requiredScopes: ['orders:read'] }, { method: 'POST', path: '/api/orders', requiredScopes: ['orders:write'] }] } },
    { id: 'api', kind: 'api', name: 'Orders API', status: 'active', position: { x: 900, y: 190 }, config: { ...createInfraNodePolicyTemplate('api'), endpoints: [{ method: 'GET', path: '/api/orders', requiredScopes: ['orders:read'] }, { method: 'POST', path: '/api/orders', requiredScopes: ['orders:write'] }] } },
    { id: 'db', kind: 'database', name: 'Orders DB', status: 'active', position: { x: 1115, y: 190 }, config: createInfraNodePolicyTemplate('database') },
  ],
  edges: [{ id: 'e1', source: 'client', target: 'edge' }, { id: 'e2', source: 'edge', target: 'fw' }, { id: 'e3', source: 'fw', target: 'auth' }, { id: 'e4', source: 'auth', target: 'api' }, { id: 'e5', source: 'api', target: 'db' }],
};

export const initialScenario = (): InfraScenario => ({
  id: id(), workspaceId: '', name: 'Read orders', method: 'GET', path: '/api/orders', protocol: 'HTTPS', port: 443,
  source: 'web-client', destination: 'orders-api', headers: { Accept: 'application/json' }, queryParams: {}, pathParams: {}, userParams: {}, body: '', createdAt: now(), updatedAt: now(),
});

export interface InfraRequestEndpointOption { id: string; method: string; path: string; sourceName: string }
export function availableClientEndpoints(graph: InfraGraph | undefined, clientId: string): InfraRequestEndpointOption[] {
  if (!graph) return [];
  const reachable = new Set<string>(); const pending = [clientId];
  while (pending.length) {
    const current = pending.shift()!;
    for (const edge of graph.edges) if (edge.source === current && !reachable.has(edge.target)) { reachable.add(edge.target); pending.push(edge.target); }
  }
  const reachableNodes = graph.nodes.filter((node) => reachable.has(node.id));
  const gateways = reachableNodes.filter((node) => node.kind === 'gateway');
  const sources = gateways.length ? gateways : reachableNodes.filter((node) => node.kind === 'api');
  const options: InfraRequestEndpointOption[] = [];
  for (const source of sources) {
    const entries = source.kind === 'gateway' ? (Array.isArray(source.config.routes) && source.config.routes.length ? source.config.routes : source.config.endpoints ?? source.config.routes) : source.config.endpoints;
    if (Array.isArray(entries)) entries.forEach((entry, index) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
      const value = entry as Record<string, unknown>;
      if (typeof value.path === 'string' && value.path.trim()) options.push({ id: `${source.id}:${index}`, method: String(value.method ?? 'GET').toUpperCase(), path: value.path, sourceName: source.name });
    });
    else if (source.kind === 'api' && typeof source.config.path === 'string' && source.config.path.trim()) options.push({ id: `${source.id}:legacy`, method: String(source.config.method ?? 'GET').toUpperCase(), path: source.config.path, sourceName: source.name });
  }
  return options;
}

export const toFlowNodes = (graph: InfraGraph, display: InfraSimulatorSettings['displayMode'], simulation?: InfraSimulationResult): Node[] => graph.nodes.map((item) => ({
  id: item.id, type: 'infra', position: item.position, width: item.size?.width, height: item.size?.height,
  data: { infra: item, display, simulationStatus: simulation?.trace.find((entry) => entry.nodeId === item.id)?.status },
}));
export const toFlowEdges = (graph: InfraGraph, hot: string[] = [], running = false): Edge[] => graph.edges.map((edge) => {
  const used = hot.some((nodeId, index) => nodeId === edge.source && hot[index + 1] === edge.target);
  return { id: edge.id, source: edge.source, target: edge.target, sourceHandle: edge.sourceHandle ?? 'right', targetHandle: edge.targetHandle ?? 'left', type: edge.type ?? 'default', label: edge.label, data: { conditions: edge.conditions }, animated: used && running, className: used ? (running ? 'infra-edge-running' : 'infra-edge-complete') : '', markerEnd: { type: MarkerType.ArrowClosed } };
});

export const InfraFlowNode = memo(function InfraFlowNode({ data, selected }: NodeProps) {
  const { infra, display, simulationStatus } = data as { infra: InfraNode; display: InfraSimulatorSettings['displayMode']; simulationStatus?: string };
  return <div className={`infra-node infra-node-${infra.kind} infra-status-${infra.status} ${simulationStatus === 'blocked' ? 'infra-node-run-failed' : ''} ${selected ? 'is-selected' : ''} ${display === 'icon' ? 'infra-node-icon-only' : ''} ${display === 'details' ? 'infra-node-compact' : ''}`} data-node-name={infra.name} aria-label={`${kindLabel(infra.kind)}: ${infra.name}${simulationStatus === 'blocked' ? ', request failed here' : ''}`}>
    <NodeResizer isVisible={selected} minWidth={120} minHeight={64} lineClassName="infra-resize-line" handleClassName="infra-resize-handle" />
    {([['top', Position.Top], ['right', Position.Right], ['bottom', Position.Bottom], ['left', Position.Left]] as const).map(([side, position]) => <Handle key={side} id={side} type="source" position={position} isConnectableStart isConnectableEnd />)}
    {simulationStatus === 'blocked' && <span className="infra-node-fail-mark" title="Request failed here" aria-label="Request failed here">×</span>}
    <span className="infra-node-glyph"><InfraKindIcon kind={infra.kind} /></span>
    {display === 'details' ? <span className="infra-node-content"><span className="infra-node-name">{infra.name}</span><small>{kindLabel(infra.kind)} · {infra.status}</small></span> : display === 'name' && <span className="infra-node-name">{infra.name}</span>}
  </div>;
});

export const nodeTypes = { infra: InfraFlowNode };
export const emptySettings: InfraSimulatorSettings = { compareMode: 'old-flow-new-config', displayMode: 'name', toolboxCollapsed: false, inspectorCollapsed: false, toolboxWidth: 194, inspectorWidth: 380 };
