import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DeltaDotDatabase } from '../dist-electron/core/sqlite-storage.js';
import { copyInfraSelection, deleteInfraSelection, pasteInfraSelection } from '../dist-electron/core/infra-canvas.js';
import {
  applyInfraPoliciesToTopology, createInfraNodePolicyTemplate, mergeInfraNodeRoutes,
  normalizeLegacyInfraNodePolicy, parseInfraNodePolicyJson, validateInfraNodePolicy,
} from '../dist-electron/core/infra-policy.js';
import { parseInfraScopeMapJson } from '../dist-electron/core/infra-scope-map.js';
import { simulateInfraRequest } from '../dist-electron/core/infra-simulator.js';

const scenario = (overrides = {}) => ({
  id: 'scenario', workspaceId: 'workspace', name: 'Request', method: 'GET', path: '/orders', protocol: 'HTTPS', port: 443,
  source: 'client', destination: 'orders-api', queryParams: {}, pathParams: {}, userParams: {}, createdAt: 'now', updatedAt: 'now', ...overrides,
});
const token = (scopes = ['orders:read'], overrides = {}) => ({
  id: 'token', workspaceId: 'workspace', profileId: 'profile', name: 'Test token', type: 'jwt', scopes,
  claims: { sub: 'user-1' }, enabled: true, signatureValid: true, ...overrides,
});
const graphWithApi = (config) => ({
  nodes: [
    { id: 'client', kind: 'client', name: 'Client', status: 'active', position: { x: 0, y: 0 }, config: {} },
    { id: 'api', kind: 'api', name: 'Orders API', status: 'active', position: { x: 1, y: 0 }, config },
  ],
  edges: [{ id: 'edge', source: 'client', target: 'api' }],
});

test('creates a valid type-specific policy template for every node kind', () => {
  for (const kind of ['client', 'network', 'nat', 'firewall', 'gateway', 'middleware', 'api', 'database', 'external']) {
    assert.deepEqual(validateInfraNodePolicy(kind, createInfraNodePolicyTemplate(kind)), [], `${kind} template`);
  }
  assert.deepEqual(createInfraNodePolicyTemplate('firewall'), { exposure: 'public', defaultAction: 'deny', rules: [] });
  assert.deepEqual(createInfraNodePolicyTemplate('api'), { address: 'api.example.test', exposure: 'public', protocol: 'HTTPS', port: 443, endpoints: [] });
  assert.deepEqual(createInfraNodePolicyTemplate('middleware'), { middlewareType: 'none', routes: [] });
});

test('validates supported policy fields while preserving custom JSON properties', () => {
  const valid = parseInfraNodePolicyJson('api', JSON.stringify({ endpoints: [
    { method: 'GET', path: '/orders', requiredScopes: ['orders:read'] },
    { method: 'POST', path: '/orders', requiredScopes: ['orders:write'] },
  ] }));
  assert.equal(valid.issues.length, 0);
  assert.equal(valid.policy.endpoints.length, 2);
  const invalid = validateInfraNodePolicy('api', { path: '/orders', endpoints: [{ method: 'GET', path: 'orders' }, { method: 'get', path: 'orders' }] });
  assert.ok(invalid.some((issue) => issue.path === '$.endpoints[0].path'));
  assert.ok(invalid.some((issue) => issue.message.includes('Duplicate endpoint')));
  const custom = parseInfraNodePolicyJson('api', JSON.stringify({ address: 'orders.internal', customMetadata: { team: 'payments' }, endpoints: [{ method: 'GET', path: '/orders', customFlag: true }] }));
  assert.equal(custom.issues.length, 0);
  assert.deepEqual(custom.policy.customMetadata, { team: 'payments' });
  assert.equal(custom.policy.endpoints[0].customFlag, true);
  assert.ok(validateInfraNodePolicy('middleware', { middlewareType: 'bad', routes: [] }).some((issue) => issue.path === '$.middlewareType'));
  assert.ok(validateInfraNodePolicy('api', { exposure: 'restricted', allowedSourceCidrs: [] }).some((issue) => issue.path === '$.allowedSourceCidrs'));
  assert.ok(validateInfraNodePolicy('network', { cidr: '10.0.0.1/44' }).some((issue) => issue.path === '$.cidr'));
  assert.ok(validateInfraNodePolicy('api', { address: 'not a hostname' }).some((issue) => issue.path === '$.address'));
  assert.ok(parseInfraNodePolicyJson('nat', '{').issues[0].message.length > 0);
});

test('imports endpoint JSON and merges matching method/path entries', () => {
  const imported = parseInfraScopeMapJson(JSON.stringify({ endpoints: [
    { method: 'GET', path: '/orders', requiredScopes: ['orders:write'] },
    { method: 'DELETE', path: '/orders/{id}', scopes: ['orders:delete'] },
  ] }));
  const merged = mergeInfraNodeRoutes({ endpoints: [{ method: 'GET', path: '/orders', requiredScopes: ['orders:read'] }] }, 'api', imported);
  assert.deepEqual(merged.endpoints, [
    { method: 'GET', path: '/orders', requiredScopes: ['orders:write'] },
    { method: 'DELETE', path: '/orders/{id}', requiredScopes: ['orders:delete'] },
  ]);
  assert.throws(() => parseInfraScopeMapJson(JSON.stringify({ routes: [
    { method: 'GET', path: '/same' }, { method: 'get', path: '/same' },
  ] })), /Duplicate scope map entry/);
});

test('normalizes legacy single endpoint and scope map into API and middleware policies', () => {
  const legacyRoutes = [{ method: 'GET', path: '/orders', requiredScopes: ['orders:read'] }, { method: 'POST', path: '/orders', requiredScopes: ['orders:write'] }];
  const api = normalizeLegacyInfraNodePolicy('api', { method: 'GET', endpoint: '/orders', requiredScopes: ['old:scope'] }, legacyRoutes, 'Orders API');
  assert.deepEqual(api.endpoints, legacyRoutes);
  assert.equal('endpoint' in api, false);
  const middleware = normalizeLegacyInfraNodePolicy('middleware', { validateJwt: true, requiredScopes: ['orders:read'] }, legacyRoutes, 'JWT scope middleware');
  assert.equal(middleware.middlewareType, 'jwt-scope');
  assert.deepEqual(middleware.routes, legacyRoutes);
});

test('simulates multiple API paths, scopes, denied scopes, and unmatched endpoints', () => {
  const graph = graphWithApi({ endpoints: [
    { method: 'GET', path: '/orders', requiredScopes: ['orders:read'] },
    { method: 'POST', path: '/orders', requiredScopes: ['orders:write'] },
    { method: 'GET', path: '/orders/{id}', requiredScopes: ['orders:read'] },
  ] });
  assert.equal(simulateInfraRequest(graph, null, token(), scenario()).outcome, 'allowed');
  const denied = simulateInfraRequest(graph, null, token(), scenario({ method: 'POST' }));
  assert.equal(denied.outcome, 'denied');
  assert.deepEqual(denied.missingScopes, ['orders:write']);
  assert.equal(simulateInfraRequest(graph, null, token(), scenario({ path: '/orders/42' })).outcome, 'allowed');
  const unmatched = simulateInfraRequest(graph, null, token(), scenario({ path: '/invoices' }));
  assert.equal(unmatched.outcome, 'unrouted');
  assert.equal(unmatched.statusCode, 404);
});

test('simulates source exposure, CIDR restrictions, network ranges, and API port checks', () => {
  const graph = graphWithApi({ exposure: 'private', protocol: 'HTTPS', port: 443 });
  graph.nodes[0].config.address = '10.20.1.4';
  assert.equal(simulateInfraRequest(graph, null, token(), scenario({ destination: 'orders-api' })).outcome, 'allowed');
  assert.equal(simulateInfraRequest(graph, null, token(), scenario({ source: '8.8.8.8' })).outcome, 'denied');

  graph.nodes[1].config = { exposure: 'restricted', allowedSourceCidrs: ['203.0.113.0/24'], protocol: 'HTTPS', port: 443 };
  assert.equal(simulateInfraRequest(graph, null, token(), scenario({ source: '203.0.113.24' })).outcome, 'allowed');
  assert.equal(simulateInfraRequest(graph, null, token(), scenario({ source: '203.0.114.24' })).outcome, 'denied');
  assert.equal(simulateInfraRequest(graph, null, token(), scenario({ source: '203.0.113.24', port: 80 })).outcome, 'denied');

  const networkGraph = { nodes: [
    { id: 'client', kind: 'client', name: 'Client', status: 'active', position: { x: 0, y: 0 }, config: {} },
    { id: 'network', kind: 'network', name: 'Private subnet', status: 'active', position: { x: 1, y: 0 }, config: { cidr: '10.0.0.0/8' } },
  ], edges: [{ id: 'edge', source: 'client', target: 'network' }] };
  assert.equal(simulateInfraRequest(networkGraph, null, token(), scenario({ destination: '10.4.2.1' })).outcome, 'allowed');
  assert.equal(simulateInfraRequest(networkGraph, null, token(), scenario({ destination: '192.168.1.1' })).outcome, 'denied');
});

test('keeps simulation direction independent of connection handle sides and line style', () => {
  const graph = graphWithApi({ endpoints: [{ method: 'GET', path: '/orders', requiredScopes: ['orders:read'] }] });
  graph.edges = [{ id: 'edge', source: 'api', target: 'client', sourceHandle: 'left', targetHandle: 'bottom', type: 'straight' }];
  const result = simulateInfraRequest(graph, null, token(), scenario());
  assert.equal(result.outcome, 'allowed');
  assert.deepEqual(result.trace.map((entry) => entry.nodeId), ['api', 'client']);
});

test('simulates middleware, firewall, network, NAT, and database policies', () => {
  const middlewareGraph = { nodes: [
    { id: 'client', kind: 'client', name: 'Client', status: 'active', position: { x: 0, y: 0 }, config: {} },
    { id: 'auth', kind: 'middleware', name: 'Auth', status: 'active', position: { x: 1, y: 0 }, config: { middlewareType: 'jwt-scope', routes: [{ method: 'GET', path: '/orders', requiredScopes: ['orders:read'] }] } },
  ], edges: [{ id: 'edge', source: 'client', target: 'auth' }] };
  assert.equal(simulateInfraRequest(middlewareGraph, null, token(), scenario()).outcome, 'allowed');
  assert.equal(simulateInfraRequest(middlewareGraph, null, token([], { signatureValid: false }), scenario()).outcome, 'denied');

  const firewallGraph = { nodes: [
    { id: 'client', kind: 'client', name: 'Client', status: 'active', position: { x: 0, y: 0 }, config: {} },
    { id: 'fw', kind: 'firewall', name: 'Firewall', status: 'active', position: { x: 1, y: 0 }, config: { defaultAction: 'deny', rules: [{ action: 'allow', conditions: [{ field: 'method', operator: 'equals', value: 'GET' }] }] } },
  ], edges: [{ id: 'edge', source: 'client', target: 'fw' }] };
  assert.equal(simulateInfraRequest(firewallGraph, null, token(), scenario()).outcome, 'allowed');
  assert.equal(simulateInfraRequest(firewallGraph, null, token(), scenario({ method: 'POST' })).outcome, 'denied');

  const natGraph = { nodes: [
    { id: 'client', kind: 'client', name: 'Client', status: 'active', position: { x: 0, y: 0 }, config: {} },
    { id: 'nat', kind: 'nat', name: 'NAT', status: 'active', position: { x: 1, y: 0 }, config: { sourceTranslation: 'internal-client' } },
    { id: 'gateway', kind: 'gateway', name: 'Gateway', status: 'active', position: { x: 2, y: 0 }, config: { conditions: [{ field: 'source', operator: 'equals', value: 'internal-client' }] } },
  ], edges: [{ id: 'a', source: 'client', target: 'nat' }, { id: 'b', source: 'nat', target: 'gateway' }] };
  assert.equal(simulateInfraRequest(natGraph, null, token(), scenario({ source: 'public-client' })).outcome, 'allowed');

  const dbGraph = { nodes: [
    { id: 'db', kind: 'database', name: 'Orders DB', status: 'active', position: { x: 0, y: 0 }, config: { operations: ['read'] } },
  ], edges: [] };
  assert.equal(simulateInfraRequest(dbGraph, null, token(), scenario()).outcome, 'allowed');
  assert.equal(simulateInfraRequest(dbGraph, null, token(), scenario({ method: 'DELETE' })).outcome, 'denied');
});

test('applies another profile policy to the selected topology for comparisons', () => {
  const topology = graphWithApi({ endpoints: [{ method: 'GET', path: '/orders', requiredScopes: ['old:scope'] }] });
  topology.edges[0].sourceHandle = 'top';
  topology.edges[0].targetHandle = 'bottom';
  topology.edges[0].type = 'smoothstep';
  const policyGraph = graphWithApi({ endpoints: [{ method: 'GET', path: '/orders', requiredScopes: ['orders:read'] }] });
  const cross = applyInfraPoliciesToTopology(topology, policyGraph);
  assert.deepEqual(cross.edges, topology.edges);
  assert.deepEqual(cross.nodes.find((node) => node.kind === 'api').config.endpoints[0].requiredScopes, ['orders:read']);
});

test('copies and pastes selected nodes with internal edges and offset positions', () => {
  const graph = {
    nodes: [
      { id: 'client', kind: 'client', name: 'Client', status: 'active', position: { x: 10, y: 20 }, config: {} },
      { id: 'api', kind: 'api', name: 'Orders API', status: 'paused', position: { x: 100, y: 20 }, config: { endpoints: [{ method: 'GET', path: '/orders', requiredScopes: ['orders:read'] }] } },
      { id: 'other', kind: 'database', name: 'Database', status: 'active', position: { x: 200, y: 20 }, config: {} },
    ],
    edges: [
      { id: 'inside', source: 'client', target: 'api', sourceHandle: 'top', targetHandle: 'bottom', type: 'straight', label: 'request' },
      { id: 'outside', source: 'api', target: 'other' },
    ],
  };
  const clipboard = copyInfraSelection(graph, ['client', 'api']);
  assert.equal(clipboard.nodes.length, 2);
  assert.deepEqual(clipboard.edges.map((edge) => edge.id), ['inside']);

  let nextId = 0;
  const pasted = pasteInfraSelection(graph, clipboard, () => `paste-${++nextId}`);
  assert.deepEqual(pasted.pastedNodeIds, ['paste-1', 'paste-2']);
  assert.deepEqual(pasted.graph.nodes.slice(-2).map((node) => node.position), [{ x: 50, y: 60 }, { x: 140, y: 60 }]);
  assert.deepEqual(pasted.graph.nodes[4].config.endpoints[0].requiredScopes, ['orders:read']);
  assert.deepEqual(pasted.graph.edges.at(-1), { id: 'paste-3', source: 'paste-1', target: 'paste-2', sourceHandle: 'top', targetHandle: 'bottom', type: 'straight', label: 'request' });
  assert.deepEqual(pasted.graph.nodes.slice(-2).map((node) => node.name), ['Client copy', 'Orders API copy']);
});

test('deletes selected nodes and edges while removing connected links', () => {
  const graph = {
    nodes: [
      { id: 'client', kind: 'client', name: 'Client', status: 'active', position: { x: 0, y: 0 }, config: {} },
      { id: 'api', kind: 'api', name: 'API', status: 'active', position: { x: 1, y: 0 }, config: {} },
      { id: 'db', kind: 'database', name: 'DB', status: 'active', position: { x: 2, y: 0 }, config: {} },
    ],
    edges: [{ id: 'client-api', source: 'client', target: 'api' }, { id: 'api-db', source: 'api', target: 'db' }],
  };
  const afterNodeDelete = deleteInfraSelection(graph, ['api']);
  assert.deepEqual(afterNodeDelete.nodes.map((node) => node.id), ['client', 'db']);
  assert.equal(afterNodeDelete.edges.length, 0);
  const afterEdgeDelete = deleteInfraSelection(graph, [], ['client-api']);
  assert.deepEqual(afterEdgeDelete.edges.map((edge) => edge.id), ['api-db']);
});

test('persists simulator panel preferences and settings per workspace', () => {
  const root = mkdtempSync(join(tmpdir(), 'deltadot-infra-test-'));
  const store = new DeltaDotDatabase(join(root, 'deltadot.sqlite'), join(root, 'legacy'));
  try {
    store.saveWorkspaces([{ id: 'workspace', name: 'Workspace', path: root, color: 'blue', config: {} }]);
    const profile = { id: 'profile', workspaceId: 'workspace', name: 'Profile', releaseLabel: 'R1', graph: { nodes: [], edges: [{ id: 'edge', source: 'from', target: 'to', sourceHandle: 'right', targetHandle: 'left', type: 'step' }] }, createdAt: 'now', updatedAt: 'now' };
    store.saveInfraProfile(profile);
    assert.deepEqual(store.listInfraProfiles('workspace'), [profile]);
    const settings = { compareMode: 'new-flow-old-config', displayMode: 'icon', toolboxCollapsed: true, inspectorCollapsed: false, toolboxWidth: 248, inspectorWidth: 456 };
    store.saveInfraSimulatorSettings('workspace', settings);
    assert.deepEqual(store.loadInfraSimulatorSettings('workspace'), settings);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
