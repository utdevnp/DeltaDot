import React, { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { addEdge, Background, ConnectionMode, Controls, MiniMap, ReactFlow, type Connection, type Edge, type Node } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type {
  InfraCompareMode, InfraCondition, InfraEdge, InfraGraph, InfraNode, InfraNodeKind, InfraProfile,
  InfraNodePolicy, InfraScenario, InfraScopeEntry, InfraScopeMap, InfraSimulationResult, InfraSimulationRun,
  InfraSimulatorSettings, InfraTokenProfile,
} from '../../core/types.js';
import { applyInfraPoliciesToTopology, createInfraNodePolicyTemplate, mergeInfraNodeRoutes, normalizeLegacyInfraNodePolicy, parseInfraNodePolicyJson } from '../../core/infra-policy.js';
import { copyInfraSelection, deleteInfraSelection, pasteInfraSelection, restoreInfraDeletion, type InfraCanvasClipboard } from '../../core/infra-canvas.js';
import { simulateInfraRequest } from '../../core/infra-simulator.js';
import { InfraPolicyForm } from './InfraPolicyForm.js';
import { kinds, kindLabel, conditionDescription, id, now, nodeKindInfo, InfraKindIcon, initialGraph, initialScenario, availableClientEndpoints, toFlowNodes, toFlowEdges, nodeTypes, emptySettings } from './infra/infra-view-utils.js';
import { useInfraWorkspaceData } from './infra/hooks/useInfraWorkspaceData.js';
import { useInfraCanvasController } from './infra/hooks/useInfraCanvasController.js';
import { useInfraSimulationController } from './infra/hooks/useInfraSimulationController.js';
import { InfraFlowPanel } from './infra/InfraFlowPanel.js';
import { InfraNodeInspector } from './infra/InfraNodeInspector.js';
import { InfraClientRequestForm } from './infra/InfraClientRequestForm.js';
import { InfraPolicyEditor } from './infra/InfraPolicyEditor.js';
import { InfraSimulationTrace } from './infra/InfraSimulationTrace.js';
import { InfraProfilesPanel } from './infra/InfraProfilesPanel.js';
import { InfraComparePanel } from './infra/InfraComparePanel.js';
import { InfraRunsPanel } from './infra/InfraRunsPanel.js';
const InfraJsonEditor = lazy(() => import('./InfraJsonEditor.js').then((module) => ({ default: module.InfraJsonEditor })));

interface Props { workspaceId: string }
interface InfraDeletionHistoryEntry { profileId: string; removed: InfraGraph }
interface InfraDeletionHistory { undo: InfraDeletionHistoryEntry[]; redo: InfraDeletionHistoryEntry[] }

export function InfrastructureSimulator({ workspaceId }: Props) {
  const workspace = useInfraWorkspaceData();
  const { profiles, setProfiles, scopeMaps, setScopeMaps, tokens, setTokens, baselineTokens, setBaselineTokens, scenarios, setScenarios, runs, setRuns, settings, setSettings, settingsRef } = workspace;
  const canvas = useInfraCanvasController();
  const { nodes, setNodes, onNodesChange, edges, setEdges, onEdgesChange, clipboard, setClipboard, pasteCount, setPasteCount, canvasRef } = canvas;
  const simulation = useInfraSimulationController();
  const [scenario, setScenario] = useState<InfraScenario | null>(null);
  const { result, setResult, comparisonPreviewGraph, setComparisonPreviewGraph, busy, setBusy, traceStep, setTraceStep, expandedTraceNodeId, setExpandedTraceNodeId } = simulation;
  const [panelWidths, setPanelWidths] = useState({ toolbox: 194, inspector: 380 });
  const [activeProfileId, setActiveProfileId] = useState('');
  const [tab, setTab] = useState<'flow' | 'profiles' | 'compare' | 'runs'>('flow');
  const [payloadError, setPayloadError] = useState('');
  const [headersDraft, setHeadersDraft] = useState('{}');
  const [headersError, setHeadersError] = useState('');
  const [deleteHistory, setDeleteHistory] = useState<InfraDeletionHistory>({ undo: [], redo: [] });
  const deleteHistoryRef = useRef(deleteHistory);
  const [selectedNodeId, setSelectedNodeId] = useState('');
  const [inspectorPanelOpen, setInspectorPanelOpen] = useState(false);
  const [nodeEditorOpen, setNodeEditorOpen] = useState(false);
  const [editingTokenId, setEditingTokenId] = useState('');
  const [claimsDraft, setClaimsDraft] = useState('');
  const [notice, setNotice] = useState('');
  const [scopeMapUrl, setScopeMapUrl] = useState('');
  const [policyDraft, setPolicyDraft] = useState('{}');
  const [policyView, setPolicyView] = useState<'json' | 'form'>('json');
  const [policyNotice, setPolicyNotice] = useState('');
  const [inspectorTab, setInspectorTab] = useState<'request' | 'policy' | 'basic' | 'info'>('policy');
  const profile = profiles.find((item) => item.id === activeProfileId) ?? profiles[0];
  const canUndoDelete = !comparisonPreviewGraph && deleteHistory.undo.at(-1)?.profileId === profile?.id;
  const canRedoDelete = !comparisonPreviewGraph && deleteHistory.redo.at(-1)?.profileId === profile?.id;
  const baseline = profiles.find((item) => item.id === settings.compareProfileId);
  const currentMap = scopeMaps.find((map) => map.id === profile?.scopeMapId) ?? null;
  const baselineMap = scopeMaps.find((map) => map.id === baseline?.scopeMapId) ?? null;
  const selectedNode = profile?.graph.nodes.find((node) => node.id === selectedNodeId);
  const clientEndpointOptions = selectedNode?.kind === 'client'
    ? availableClientEndpoints(profile?.graph, selectedNode.id)
    : [];
  const selectedNodeCount = nodes.reduce((count, node) => count + (node.selected ? 1 : 0), 0);
  const selectedEdgeCount = edges.reduce((count, edge) => count + (edge.selected ? 1 : 0), 0);
  const selectedEdges = edges.filter((edge) => edge.selected);
  const hasSelection = selectedNodeCount > 0 || selectedEdgeCount > 0;
  const editingToken = tokens.find((token) => token.id === editingTokenId);
  const policyResult: ReturnType<typeof parseInfraNodePolicyJson> = useMemo(() => selectedNode ? parseInfraNodePolicyJson(selectedNode.kind, policyDraft) : { policy: undefined, issues: [] }, [selectedNode?.id, selectedNode?.kind, policyDraft]);
  const policyDraftObject = useMemo<InfraNodePolicy | null>(() => {
    try {
      const value: unknown = JSON.parse(policyDraft);
      return value && typeof value === 'object' && !Array.isArray(value) ? value as InfraNodePolicy : null;
    } catch { return null; }
  }, [policyDraft]);
  const saveToken = async (updated: InfraTokenProfile) => {
    await window.api.infraSaveTokenProfile(updated);
    setTokens((previous) => previous.map((token) => token.id === updated.id ? updated : token));
  };

  const refresh = useCallback(async () => {
    if (!workspaceId) return;
    const [nextProfiles, nextMaps, nextScenarios, nextRuns, nextSettings] = await Promise.all([
      window.api.infraListProfiles(workspaceId), window.api.infraListScopeMaps(workspaceId),
      window.api.infraListScenarios(workspaceId), window.api.infraListRuns(workspaceId, 50), window.api.infraLoadSettings(workspaceId),
    ]);
    let preparedProfiles = nextProfiles;
    let preparedScenarios = nextScenarios;
    if (!preparedProfiles.length) {
      const starter: InfraProfile = { id: id(), workspaceId, name: 'Release 14', releaseLabel: 'Release 14', graph: initialGraph, createdAt: now(), updatedAt: now() };
      await window.api.infraSaveProfile(starter);
      const scenarioSeed = { ...initialScenario(), workspaceId };
      await window.api.infraSaveScenario(scenarioSeed);
      const tokenSeed: InfraTokenProfile = { id: id(), workspaceId, profileId: starter.id, name: 'Read-only app token', type: 'jwt', scopes: ['orders:read'], claims: { sub: 'service-account', role: 'reader' }, enabled: true, signatureValid: true };
      await window.api.infraSaveTokenProfile(tokenSeed);
      preparedProfiles = [starter]; preparedScenarios = [scenarioSeed];
    }
    const normalizedProfiles: InfraProfile[] = [];
    for (const savedProfile of preparedProfiles) {
      const legacyMap = nextMaps.find((map) => map.id === savedProfile.scopeMapId);
      const graph = { ...savedProfile.graph, nodes: savedProfile.graph.nodes.map((node) => ({
        ...node,
        config: normalizeLegacyInfraNodePolicy(node.kind, node.config as Record<string, unknown>, legacyMap?.entries ?? [], node.name),
      })) };
      const configChanged = JSON.stringify(graph) !== JSON.stringify(savedProfile.graph);
      const normalized = { ...savedProfile, graph, ...(legacyMap ? { scopeMapId: undefined } : {}) };
      if (configChanged || legacyMap) {
        normalized.updatedAt = now();
        await window.api.infraSaveProfile(normalized);
      }
      normalizedProfiles.push(normalized);
    }
    preparedProfiles = normalizedProfiles;
    setProfiles(preparedProfiles); setScopeMaps(nextMaps);
    setScenarios(preparedScenarios); setRuns(nextRuns);
    const restoredSettings = { ...emptySettings, ...nextSettings };
    setSettings(restoredSettings); settingsRef.current = restoredSettings;
    setPanelWidths({ toolbox: restoredSettings.toolboxWidth ?? 194, inspector: restoredSettings.inspectorWidth ?? 380 });
    const chosen = nextSettings?.selectedProfileId && preparedProfiles.some((item) => item.id === nextSettings.selectedProfileId)
      ? nextSettings.selectedProfileId : preparedProfiles[0]?.id ?? '';
    setActiveProfileId(chosen);
    const nextTokens = await window.api.infraListTokenProfiles(workspaceId, chosen);
    setTokens(nextTokens);
    setScenario(preparedScenarios[0] ?? { ...initialScenario(), workspaceId });
  }, [workspaceId]);

  useEffect(() => { void refresh().catch((error) => setNotice(error instanceof Error ? error.message : String(error))); }, [refresh]);
  useEffect(() => {
    const empty = { undo: [], redo: [] } as InfraDeletionHistory;
    deleteHistoryRef.current = empty;
    setDeleteHistory(empty);
  }, [workspaceId]);
  useEffect(() => {
    if (!baseline?.id) { setBaselineTokens([]); return; }
    void window.api.infraListTokenProfiles(workspaceId, baseline.id).then(setBaselineTokens).catch(() => setBaselineTokens([]));
  }, [baseline?.id, workspaceId]);
  useEffect(() => {
    const graph = comparisonPreviewGraph ?? profile?.graph;
    if (graph) {
      setNodes(toFlowNodes(graph, settings.displayMode, result ?? undefined));
      const animating = !!result && (busy || (result.trace.length > 0 && traceStep < result.trace.length));
      setEdges(toFlowEdges(graph, result?.reachedNodeIds ?? [], animating));
    }
  }, [profile?.id, profile?.graph, comparisonPreviewGraph, settings.displayMode]);
  useEffect(() => {
    setInspectorTab('policy');
    setPolicyView('json');
  }, [selectedNode?.id, selectedNode?.kind, profile?.id]);
  useEffect(() => {
    setHeadersDraft(JSON.stringify(scenario?.headers ?? {}, null, 2));
    setHeadersError('');
  }, [scenario?.id]);
  useEffect(() => {
    if (!selectedNode) { setPolicyDraft('{}'); setPolicyNotice(''); return; }
    setPolicyDraft(JSON.stringify(selectedNode.config, null, 2));
    setPolicyNotice('');
  }, [selectedNode?.id, selectedNode?.kind, selectedNode?.config, profile?.id]);
  useEffect(() => { if (result) { setTraceStep(-1); const timer = window.setInterval(() => setTraceStep((step) => step + 1), 380); return () => window.clearInterval(timer); } }, [result]);
  useEffect(() => { if (result && traceStep >= result.trace.length) setTraceStep(result.trace.length); }, [traceStep, result]);
  useEffect(() => {
    const graph = comparisonPreviewGraph ?? profile?.graph;
    if (!result || !graph) return;
    const animating = busy || (result.trace.length > 0 && traceStep < result.trace.length);
    setEdges(toFlowEdges(graph, result.reachedNodeIds, animating));
  }, [busy, traceStep, result, comparisonPreviewGraph, profile?.graph]);
  useEffect(() => { if (editingToken) setClaimsDraft(JSON.stringify(editingToken.claims, null, 2)); }, [editingTokenId]);
  useEffect(() => {
    if (!nodeEditorOpen) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      setNodeEditorOpen(false);
      requestAnimationFrame(() => canvasRef.current?.focus({ preventScroll: true }));
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [nodeEditorOpen]);

  const persistSettings = async (next: InfraSimulatorSettings) => { setSettings(next); settingsRef.current = next; await window.api.infraSaveSettings(workspaceId, next); };
  const selectNode = (nodeId: string) => {
    setSelectedNodeId(nodeId);
    if (settingsRef.current.inspectorCollapsed) void persistSettings({ ...settingsRef.current, inspectorCollapsed: false });
    canvasRef.current?.focus({ preventScroll: true });
  };
  const clearSelectedNode = () => {
    setNodeEditorOpen(false);
    setInspectorPanelOpen(false);
    setSelectedNodeId('');
    setNodes((current) => current.some((node) => node.selected) ? current.map((node) => node.selected ? { ...node, selected: false } : node) : current);
    setEdges((current) => current.some((edge) => edge.selected) ? current.map((edge) => edge.selected ? { ...edge, selected: false } : edge) : current);
  };
  const startPanelResize = (panel: 'toolbox' | 'inspector', event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = panelWidths[panel];
    const settingKey = panel === 'toolbox' ? 'toolboxWidth' : 'inspectorWidth';
    const minWidth = panel === 'toolbox' ? 160 : 300;
    const maxWidth = panel === 'toolbox' ? 360 : 620;
    const direction = panel === 'toolbox' ? 1 : -1;
    const clampWidth = (width: number) => Math.max(minWidth, Math.min(maxWidth, Math.min(width, Math.max(minWidth, window.innerWidth * 0.48))));
    const move = (pointerEvent: PointerEvent) => {
      const width = clampWidth(startWidth + (pointerEvent.clientX - startX) * direction);
      setPanelWidths((current) => ({ ...current, [panel]: width }));
    };
    const finish = (pointerEvent: PointerEvent) => {
      const width = clampWidth(startWidth + (pointerEvent.clientX - startX) * direction);
      setPanelWidths((current) => ({ ...current, [panel]: width }));
      void persistSettings({ ...settingsRef.current, [settingKey]: width });
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };
  const updateDeleteHistory = (next: InfraDeletionHistory) => { deleteHistoryRef.current = next; setDeleteHistory(next); };
  const resetDeleteHistory = () => updateDeleteHistory({ undo: [], redo: [] });
  const persistGraph = async (graph: InfraGraph, preserveRedo = false) => {
    if (!profile) return;
    if (!preserveRedo && deleteHistoryRef.current.redo.length) updateDeleteHistory({ ...deleteHistoryRef.current, redo: [] });
    const updated = { ...profile, graph, updatedAt: now() };
    setProfiles((previous) => previous.map((entry) => entry.id === updated.id ? updated : entry));
    await window.api.infraSaveProfile(updated);
  };
  const graphFromCanvas = (canvasNodes: Node[], canvasEdges: Edge[]): InfraGraph => ({
    nodes: canvasNodes.flatMap((node) => {
      const original = profile?.graph.nodes.find((entry) => entry.id === node.id);
      return original ? [{ ...original, position: node.position, size: node.width && node.height ? { width: node.width, height: node.height } : original.size }] : [];
    }),
    edges: canvasEdges.map((edge) => ({
      id: edge.id, source: edge.source, target: edge.target,
      sourceHandle: edge.sourceHandle ?? 'right', targetHandle: edge.targetHandle ?? 'left',
      type: (edge.type ?? 'default') as InfraEdge['type'],
      label: typeof edge.label === 'string' ? edge.label : undefined,
      conditions: (edge.data as { conditions?: InfraEdge['conditions'] } | undefined)?.conditions,
    })),
  });
  const deleteSelection = async () => {
    if (!profile || comparisonPreviewGraph || !hasSelection) return;
    const removedNodeIds = new Set(nodes.filter((node) => node.selected).map((node) => node.id));
    const removedEdgeIds = edges.filter((edge) => edge.selected).map((edge) => edge.id);
    const before = graphFromCanvas(nodes, edges);
    const removed = {
      nodes: before.nodes.filter((node) => removedNodeIds.has(node.id)),
      edges: before.edges.filter((edge) => removedEdgeIds.includes(edge.id) || removedNodeIds.has(edge.source) || removedNodeIds.has(edge.target)),
    };
    if (removed.nodes.length || removed.edges.length) {
      updateDeleteHistory({
        undo: [...deleteHistoryRef.current.undo, { profileId: profile.id, removed: structuredClone(removed) }].slice(-50),
        redo: [],
      });
    }
    const graph = deleteInfraSelection(before, [...removedNodeIds], removedEdgeIds);
    setNodes(toFlowNodes(graph, settings.displayMode));
    setEdges(toFlowEdges(graph));
    setSelectedNodeId('');
    await persistGraph(graph);
    canvasRef.current?.focus({ preventScroll: true });
  };
  const undoDelete = async () => {
    const history = deleteHistoryRef.current;
    const entry = history.undo.at(-1);
    if (!profile || comparisonPreviewGraph || !entry || entry.profileId !== profile.id) return;
    const graph = restoreInfraDeletion(profile.graph, entry.removed.nodes, entry.removed.edges);
    await persistGraph(graph, true);
    updateDeleteHistory({ undo: history.undo.slice(0, -1), redo: [...history.redo, entry] });
    setNodes(toFlowNodes(graph, settings.displayMode));
    setEdges(toFlowEdges(graph));
    setSelectedNodeId('');
    canvasRef.current?.focus({ preventScroll: true });
  };
  const redoDelete = async () => {
    const history = deleteHistoryRef.current;
    const entry = history.redo.at(-1);
    if (!profile || comparisonPreviewGraph || !entry || entry.profileId !== profile.id) return;
    const graph = deleteInfraSelection(profile.graph, entry.removed.nodes.map((node) => node.id), entry.removed.edges.map((edge) => edge.id));
    await persistGraph(graph, true);
    updateDeleteHistory({ undo: [...history.undo, entry], redo: history.redo.slice(0, -1) });
    setNodes(toFlowNodes(graph, settings.displayMode));
    setEdges(toFlowEdges(graph));
    setSelectedNodeId('');
    canvasRef.current?.focus({ preventScroll: true });
  };
  const copySelection = () => {
    if (!profile || comparisonPreviewGraph) return;
    const selectedIds = nodes.filter((node) => node.selected).map((node) => node.id);
    if (!selectedIds.length) return;
    setClipboard(copyInfraSelection(graphFromCanvas(nodes, edges), selectedIds));
    setPasteCount(0);
    canvasRef.current?.focus({ preventScroll: true });
  };
  const pasteClipboard = async () => {
    if (!profile || comparisonPreviewGraph || !clipboard?.nodes.length) return;
    const { graph, pastedNodeIds, pastedEdgeIds } = pasteInfraSelection(profile.graph, clipboard, id, 40 * (pasteCount + 1));
    if (!pastedNodeIds.length) return;
    setPasteCount((count) => count + 1);
    await persistGraph(graph);
    const selectedIds = new Set(pastedNodeIds);
    setNodes(toFlowNodes(graph, settings.displayMode).map((node) => ({ ...node, selected: selectedIds.has(node.id) })));
    const selectedEdges = new Set(pastedEdgeIds);
    setEdges(toFlowEdges(graph).map((edge) => ({ ...edge, selected: selectedEdges.has(edge.id) })));
    selectNode(pastedNodeIds[0]!);
    canvasRef.current?.focus({ preventScroll: true });
  };
  const handleCanvasKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea, select, [contenteditable="true"]'))) return;
    if (comparisonPreviewGraph) return;
    const key = event.key.toLowerCase();
    const command = event.metaKey || event.ctrlKey;
    if (command && key === 'z') { event.preventDefault(); if (event.shiftKey) void redoDelete(); else void undoDelete(); return; }
    if (command && key === 'y') { event.preventDefault(); void redoDelete(); return; }
    if (command && key === 'c') { event.preventDefault(); copySelection(); return; }
    if (command && key === 'v') { event.preventDefault(); void pasteClipboard(); return; }
    if (event.key === 'Delete' || event.key === 'Backspace') { if (hasSelection) { event.preventDefault(); void deleteSelection(); } }
  };
  const onConnect = useCallback((connection: Connection) => {
    if (comparisonPreviewGraph || !profile) return;
    if (deleteHistoryRef.current.redo.length) {
      const next = { ...deleteHistoryRef.current, redo: [] };
      deleteHistoryRef.current = next;
      setDeleteHistory(next);
    }
    const nextEdges = addEdge({ ...connection, id: id(), type: 'default', markerEnd: { type: MarkerType.ArrowClosed } }, edges);
    setEdges(nextEdges);
    void persistGraph(graphFromCanvas(nodes, nextEdges));
  }, [comparisonPreviewGraph, edges, nodes, persistGraph, profile, setEdges]);
  const updateSelectedEdgeStyle = (edgeType: NonNullable<InfraEdge['type']>) => {
    if (!profile || comparisonPreviewGraph) return;
    const selectedIds = new Set(selectedEdges.map((edge) => edge.id));
    if (!selectedIds.size) return;
    const nextEdges = edges.map((edge) => selectedIds.has(edge.id) ? { ...edge, type: edgeType } : edge);
    setEdges(nextEdges);
    void persistGraph(graphFromCanvas(nodes, nextEdges));
  };
  const saveCanvas = () => {
    if (comparisonPreviewGraph) { setNotice('Exit the comparison preview before saving layout changes.'); return; }
    if (!profile) return;
    void persistGraph(graphFromCanvas(nodes, edges));
  };
  const addNode = async (kind: InfraNodeKind) => {
    if (!profile) return;
    const entry: InfraNode = { id: id(), kind, name: `${kindLabel(kind)} service`, status: 'active', position: { x: 120 + Math.random() * 220, y: 80 + Math.random() * 260 }, config: createInfraNodePolicyTemplate(kind) };
    await persistGraph({ ...profile.graph, nodes: [...profile.graph.nodes, entry] }); selectNode(entry.id);
  };
  const updateNode = (patch: Partial<InfraNode>) => {
    if (!profile || !selectedNode) return;
    void persistGraph({ ...profile.graph, nodes: profile.graph.nodes.map((node) => node.id === selectedNode.id ? { ...node, ...patch } : node) });
  };
  const savePolicy = async () => {
    if (!selectedNode || !policyResult.policy) return;
    await persistGraph({ ...profile!.graph, nodes: profile!.graph.nodes.map((node) => node.id === selectedNode.id ? { ...node, config: policyResult.policy! } : node) });
    setPolicyDraft(JSON.stringify(policyResult.policy, null, 2));
    setPolicyNotice('Policy saved to this profile.');
  };
  const importRoutes = async (entries: InfraScopeEntry[], sourceName: string) => {
    if (!selectedNode || (selectedNode.kind !== 'api' && selectedNode.kind !== 'middleware')) {
      setPolicyNotice('Select an API or middleware node to import routes.');
      return;
    }
    if (!policyResult.policy) {
      setPolicyNotice('Fix the JSON policy errors before importing routes.');
      return;
    }
    const merged = mergeInfraNodeRoutes(policyResult.policy, selectedNode.kind, entries);
    setPolicyDraft(JSON.stringify(merged, null, 2));
    setPolicyNotice(`Merged ${entries.length} routes from ${sourceName}. Review the JSON, then save the policy.`);
  };
  const importRoutesFromFile = async () => {
    const imported = await window.api.infraImportScopeMapFile();
    if (imported) await importRoutes(imported.entries, imported.name);
  };
  const importRoutesFromUrl = async () => {
    const url = scopeMapUrl.trim();
    if (!url) return;
    const imported = await window.api.infraImportScopeMapUrl(url);
    await importRoutes(imported.entries, imported.name || url);
    setScopeMapUrl('');
  };
  const formatPolicy = () => {
    try { setPolicyDraft(JSON.stringify(JSON.parse(policyDraft), null, 2)); setPolicyNotice('JSON formatted.'); }
    catch (error) { setPolicyNotice(error instanceof Error ? error.message : 'JSON is invalid.'); }
  };
  const resetPolicyToDefaults = () => {
    if (!selectedNode) return;
    setPolicyDraft(JSON.stringify(createInfraNodePolicyTemplate(selectedNode.kind), null, 2));
    setPolicyNotice('Draft reset to this node type’s defaults. Save policy to apply it.');
  };
  const validateRequestPayload = () => {
    const body = scenario?.body?.trim();
    if (!body) { setPayloadError(''); return true; }
    try { JSON.parse(body); setPayloadError(''); return true; }
    catch (error) {
      setPayloadError(`Payload must be valid JSON${error instanceof Error ? `: ${error.message}` : '.'}`);
      return false;
    }
  };
  const validateRequestHeaders = () => {
    try {
      const value: unknown = JSON.parse(headersDraft.trim() || '{}');
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Headers must be a JSON object.');
      if (Object.values(value as Record<string, unknown>).some((headerValue) => typeof headerValue !== 'string')) throw new Error('Header values must be strings.');
      setHeadersError('');
      return true;
    } catch (error) {
      setHeadersError(error instanceof Error ? error.message : 'Headers must be valid JSON.');
      return false;
    }
  };
  const saveRequestScenario = async () => {
    if (!scenario || !validateRequestPayload() || !validateRequestHeaders()) return;
    const next = { ...scenario, workspaceId, updatedAt: now() };
    await window.api.infraSaveScenario(next);
    setScenarios((previous) => [next, ...previous.filter((item) => item.id !== next.id)]);
    setScenario(next);
    setNotice('Request scenario saved.');
  };
  const runSimulation = async () => {
    if (!profile || !scenario || !validateRequestPayload() || !validateRequestHeaders()) return;
    setComparisonPreviewGraph(null);
    setBusy(true); setNotice(''); setResult(null);
    const selectedToken = tokens.find((token) => token.id === scenario.tokenProfileId) ?? tokens[0] ?? null;
    const actual = simulateInfraRequest(profile.graph, currentMap ?? null, selectedToken, scenario);
    setResult(actual);
    setExpandedTraceNodeId(actual.trace.find((entry) => entry.status === 'blocked')?.nodeId ?? actual.trace[0]?.nodeId ?? '');
    setNodes(toFlowNodes(profile.graph, settings.displayMode, actual));
    setEdges(toFlowEdges(profile.graph, actual.reachedNodeIds, true));
    const run: InfraSimulationRun = { id: id(), workspaceId, profileId: profile.id, compareProfileId: settings.compareProfileId, mode: settings.compareMode, scenarioId: scenario.id, result: actual, createdAt: now() };
    try {
      await window.api.infraSaveRun(run);
      setRuns((previous) => [run, ...previous]);
    } catch (error) {
      setNotice(error instanceof Error ? `Simulation finished, but its run could not be saved: ${error.message}` : 'Simulation finished, but its run could not be saved.');
    } finally {
      setBusy(false);
    }
  };
  const addProfile = async (duplicate: boolean) => {
    if (!profile) return;
    const created: InfraProfile = { ...profile, id: id(), name: duplicate ? `${profile.name} copy` : `Release ${profiles.length + 1}`, releaseLabel: duplicate ? `${profile.releaseLabel} copy` : `Release ${profiles.length + 1}`, parentProfileId: duplicate ? profile.id : undefined, compareProfileId: duplicate ? profile.id : undefined, graph: structuredClone(profile.graph), createdAt: now(), updatedAt: now() };
    await window.api.infraSaveProfile(created);
    for (const token of tokens) await window.api.infraSaveTokenProfile({ ...token, id: id(), profileId: created.id });
    const next = { ...settings, selectedProfileId: created.id, compareProfileId: profile.id };
    resetDeleteHistory();
    await persistSettings(next); setProfiles((previous) => [created, ...previous]); setActiveProfileId(created.id); setTab('profiles');
    setTokens(await window.api.infraListTokenProfiles(workspaceId, created.id));
  };
  const chooseProfile = async (profileId: string) => {
    resetDeleteHistory();
    setActiveProfileId(profileId); setComparisonPreviewGraph(null); setSelectedNodeId(''); await persistSettings({ ...settings, selectedProfileId: profileId });
    setTokens(await window.api.infraListTokenProfiles(workspaceId, profileId)); setResult(null);
  };
  const removeProfile = async (target: InfraProfile) => {
    if (profiles.length <= 1) return;
    const remaining = profiles.filter((item) => item.id !== target.id);
    const nextSelectedId = target.id === profile?.id ? remaining[0].id : profile?.id ?? remaining[0].id;
    const nextCompareId = settings.compareProfileId === target.id
      ? remaining.find((item) => item.id !== nextSelectedId)?.id
      : settings.compareProfileId;
    if (!window.confirm(`Delete “${target.name}”? Its token profiles will also be deleted.`)) return;
    await window.api.infraDeleteProfile(workspaceId, target.id);
    resetDeleteHistory(); setProfiles(remaining); setActiveProfileId(nextSelectedId);
    setComparisonPreviewGraph(null); setSelectedNodeId(''); setResult(null); setEditingTokenId('');
    await persistSettings({ ...settings, selectedProfileId: nextSelectedId, compareProfileId: nextCompareId });
    setTokens(await window.api.infraListTokenProfiles(workspaceId, nextSelectedId));
  };
  const compareResult = useMemo(() => {
    if (!profile || !baseline || !scenario) return null;
    const activeToken = tokens.find((token) => token.id === scenario.tokenProfileId) ?? tokens[0] ?? null;
    const baselineToken = baselineTokens.find((token) => token.id === scenario.tokenProfileId) ?? baselineTokens[0] ?? null;
    const baselineResult = simulateInfraRequest(baseline.graph, baselineMap, baselineToken, scenario);
    const selectedResult = simulateInfraRequest(profile.graph, currentMap ?? null, activeToken, scenario);
    const crossGraph = settings.compareMode === 'old-flow-new-config'
      ? applyInfraPoliciesToTopology(baseline.graph, profile.graph)
      : applyInfraPoliciesToTopology(profile.graph, baseline.graph);
    const crossToken = settings.compareMode === 'old-flow-new-config' ? activeToken : baselineToken;
    const crossResult = simulateInfraRequest(crossGraph, null, crossToken, scenario);
    return { oldFlow: baselineResult, newFlow: selectedResult, crossResult, crossGraph, testedGraph: settings.compareMode === 'old-flow-new-config' ? baseline : profile, policyProfile: settings.compareMode === 'old-flow-new-config' ? profile : baseline, token: crossToken };
  }, [profile, baseline, scenario, tokens, baselineTokens, currentMap, baselineMap, settings.compareMode]);
  const selectedNodeTrace = result?.trace.find((entry) => entry.nodeId === selectedNode?.id);
  const selectedNodeIncoming = profile?.graph.edges.filter((edge) => edge.target === selectedNode?.id) ?? [];
  const selectedNodeOutgoing = profile?.graph.edges.filter((edge) => edge.source === selectedNode?.id) ?? [];
  const nodePolicySummary = (node: InfraNode) => {
    const config = node.config;
    const list = (value: unknown) => Array.isArray(value) && value.length ? value.map(String).join(', ') : '';
    const access = `Exposure: ${String(config.exposure ?? 'public')}. Address: ${config.address ? String(config.address) : 'not configured'}. Allowed sources: ${list(config.allowedSourceCidrs) || 'any'}.`;
    if (node.kind === 'network' || node.kind === 'gateway' || node.kind === 'external') {
      const protocols = list(config.allowedProtocols) || (config.protocol ? String(config.protocol) : 'any protocol');
      const ports = list(config.ports) || (config.port != null ? String(config.port) : 'any port');
      return `${access} ${node.kind === 'network' ? `Destination CIDR: ${config.cidr ? String(config.cidr) : 'not configured'}. ` : ''}Configured protocol check: ${protocols}. Configured port check: ${ports}. A mismatch stops the request.`;
    }
    if (node.kind === 'nat') return `Source translation: ${config.sourceTranslation ? String(config.sourceTranslation) : 'not configured'}. Destination translation: ${config.destinationTranslation ? String(config.destinationTranslation) : 'not configured'}. Configured translations update the simulated request before it continues.`;
    if (node.kind === 'firewall') return `${access} ${Array.isArray(config.rules) ? config.rules.length : 0} ordered rule(s); the first matching rule decides allow or deny. If none matches, the default action is ${config.defaultAction === 'allow' ? 'allow' : 'deny'}.`;
    if (node.kind === 'middleware') return `Mode: ${config.middlewareType ? String(config.middlewareType) : 'inferred from service name'}. Route policies: ${Array.isArray(config.routes) ? config.routes.length : 0}. It can validate a JWT, match a route, and require that route’s scopes.`;
    if (node.kind === 'api') return `${access} Protocol: ${config.protocol ? String(config.protocol) : 'any'}. Port: ${config.port != null ? String(config.port) : 'any'}. Configured endpoints: ${Array.isArray(config.endpoints) ? config.endpoints.map((entry) => `${String(entry.method ?? 'ANY')} ${String(entry.path ?? '/')}`).join(', ') || 'empty list blocks all requests' : 'not restricted by an endpoint list'}.`;
    if (node.kind === 'database') return `${access} Engine: ${config.engine ? String(config.engine) : 'not specified'}. Protocol: ${config.protocol ? String(config.protocol) : 'any'}. Port: ${config.port != null ? String(config.port) : 'any'}. Allowed operations: ${list(config.operations) || 'all operations'}. Required scopes: ${list(config.requiredScopes) || 'none configured'}.`;
    return 'This node has no kind-specific policy checks; it can still be stopped by its state or general conditions.';
  };
  const connectionUse = (edge: InfraEdge) => {
    if (!result) return 'Not checked yet';
    const reached = result.reachedNodeIds;
    const used = reached.some((nodeId, index) => nodeId === edge.source && reached[index + 1] === edge.target);
    return used ? 'Used in latest simulation' : 'Not used in latest simulation';
  };
  const connectedNodeName = (nodeId: string) => profile?.graph.nodes.find((node) => node.id === nodeId)?.name ?? 'Unknown service';
  const closeNodeEditor = () => {
    setNodeEditorOpen(false);
    requestAnimationFrame(() => canvasRef.current?.focus({ preventScroll: true }));
  };
  const updateRequestScenario = (patch: Partial<InfraScenario>) => {
    setScenario((current) => current ? { ...current, ...patch, updatedAt: now() } : current);
    if (patch.body !== undefined) setPayloadError('');
  };
  const requestParamField = (key: 'pathParams' | 'queryParams' | 'userParams', label: string, placeholder: string) => <label className="infra-field" key={key}>{label}<input className="input input-sm" placeholder={placeholder} value={Object.entries(scenario?.[key] ?? {}).map(([name, value]) => `${name}=${value}`).join(', ')} onChange={(event) => {
    const params = Object.fromEntries(event.target.value.split(',').map((pair) => pair.trim()).filter(Boolean).map((pair) => {
      const [name, ...parts] = pair.split('=');
      return [name!.trim(), parts.join('=').trim()];
    }));
    updateRequestScenario({ [key]: params });
  }} /></label>;
  const renderClientRequestForm = () => {
    const endpointSelection = clientEndpointOptions.find((option) => option.method === scenario?.method.toUpperCase() && option.path === scenario?.path)?.id ?? '';
    return <InfraClientRequestForm><section className="infra-client-request" aria-labelledby="infra-client-request-title">
      <div className="infra-client-request-heading"><div><strong id="infra-client-request-title">Send a request</strong><small>Compose input from this Client, then run it through the connected flow.</small></div></div>
      {scenario && <>
        <label className="infra-field">Saved request<select className="select select-sm" value={scenario.id} onChange={(event) => {
          const chosen = scenarios.find((item) => item.id === event.target.value);
          if (chosen) { setScenario(chosen); setPayloadError(''); }
          else { setScenario({ ...initialScenario(), workspaceId }); setPayloadError(''); }
        }}><option value={scenario.id}>Current request</option><option value="">New request</option>{scenarios.filter((item) => item.id !== scenario.id).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label className="infra-field">Request name<input className="input input-sm" value={scenario.name} onChange={(event) => updateRequestScenario({ name: event.target.value })} /></label>
        <label className="infra-field">Available endpoints<select className="select select-sm" value={endpointSelection} onChange={(event) => {
          const chosen = clientEndpointOptions.find((option) => option.id === event.target.value);
          if (chosen) updateRequestScenario({ method: chosen.method, path: chosen.path });
        }}><option value="">{clientEndpointOptions.length ? 'Choose a connected endpoint' : 'No configured endpoints found'}</option>{clientEndpointOptions.map((option) => <option key={option.id} value={option.id}>{option.method} {option.path} · {option.sourceName}</option>)}</select></label>
        {!clientEndpointOptions.length && <small className="infra-form-hint">Connect a Gateway with routes or an API service with endpoints. You can still enter a method and path below.</small>}
        <div className="infra-form-inline-fields"><label className="infra-field">Method<select className="select select-sm" value={scenario.method} onChange={(event) => updateRequestScenario({ method: event.target.value })}>{['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((method) => <option key={method}>{method}</option>)}</select></label><label className="infra-field">Path<input className="input input-sm" value={scenario.path} placeholder="/api/orders" onChange={(event) => updateRequestScenario({ path: event.target.value })} /></label></div>
        <label className="infra-field">Source IP or hostname<input className="input input-sm" value={scenario.source ?? ''} placeholder="198.51.100.20" onChange={(event) => updateRequestScenario({ source: event.target.value || undefined })} /></label>
        {requestParamField('pathParams', 'Path parameters', 'id=42')}
        {requestParamField('queryParams', 'Query parameters', 'page=1, limit=20')}
        {requestParamField('userParams', 'User parameters', 'role=reader')}
        <label className="infra-field">Token<select className="select select-sm" value={scenario.tokenProfileId ?? ''} onChange={(event) => updateRequestScenario({ tokenProfileId: event.target.value || undefined })}><option value="">No token</option>{tokens.map((token) => <option key={token.id} value={token.id}>{token.name} · {token.scopes.join(', ') || 'no scopes'}</option>)}</select></label>
        <div className="infra-request-advanced"><label className="infra-field">Protocol<select className="select select-sm" value={scenario.protocol} onChange={(event) => updateRequestScenario({ protocol: event.target.value })}><option>HTTPS</option><option>HTTP</option><option>TCP</option><option>UDP</option></select></label><label className="infra-field">Port<input className="input input-sm" type="number" min="1" max="65535" value={scenario.port ?? 443} onChange={(event) => updateRequestScenario({ port: event.target.value ? Number(event.target.value) : undefined })} /></label></div>
        <label className="infra-field">Request headers · JSON<textarea className="textarea textarea-sm infra-request-body" rows={5} value={headersDraft} placeholder={'{\n  "Authorization": "Bearer ...",\n  "Accept": "application/json"\n}'} onChange={(event) => {
          const draft = event.target.value;
          setHeadersDraft(draft);
          try {
            const value: unknown = JSON.parse(draft.trim() || '{}');
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Headers must be a JSON object.');
            const headers = value as Record<string, unknown>;
            if (Object.values(headers).some((headerValue) => typeof headerValue !== 'string')) throw new Error('Header values must be strings.');
            updateRequestScenario({ headers: headers as Record<string, string> }); setHeadersError('');
          } catch (error) { setHeadersError(error instanceof Error ? error.message : 'Headers must be valid JSON.'); }
        }} /></label>
        {headersError && <div className="infra-payload-error" role="alert">{headersError}</div>}
        <small className="infra-form-hint">The trace adds Accept and JSON Content-Type defaults, plus a placeholder Authorization header for the selected simulated token. No credentials or network request are sent.</small>
        <label className="infra-field">JSON payload<textarea className="textarea textarea-sm infra-request-body" rows={6} value={scenario.body ?? ''} placeholder={'{\n  "orderId": "123",\n  "quantity": 1\n}'} onChange={(event) => updateRequestScenario({ body: event.target.value })} /></label>
        {payloadError && <div className="infra-payload-error" role="alert">{payloadError}</div>}
        <small className="infra-form-hint">Payload is carried and shown in the simulation trace. This version does not check payload fields against policies.</small>
        <div className="infra-client-request-actions"><button type="button" className="btn btn-outline btn-sm" onClick={() => void saveRequestScenario()}>Save request</button><button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => { if (!validateRequestPayload()) return; setTab('flow'); closeNodeEditor(); void runSimulation(); }}>{busy ? 'Running…' : '▶ Send request'}</button></div>
      </>}
    </section></InfraClientRequestForm>;
  };

  const runCrossProfileSimulation = async () => {
    if (!profile || !scenario || !compareResult) return;
    setSelectedNodeId('');
    setComparisonPreviewGraph(compareResult.crossGraph);
    setNodes(toFlowNodes(compareResult.crossGraph, settings.displayMode, compareResult.crossResult));
    setEdges(toFlowEdges(compareResult.crossGraph, compareResult.crossResult.reachedNodeIds));
    setResult(compareResult.crossResult);
    setExpandedTraceNodeId(compareResult.crossResult.trace.find((entry) => entry.status === 'blocked')?.nodeId ?? compareResult.crossResult.trace[0]?.nodeId ?? '');
    setTab('flow');
    const run: InfraSimulationRun = { id: id(), workspaceId, profileId: profile.id, compareProfileId: baseline?.id, mode: settings.compareMode, scenarioId: scenario.id, result: compareResult.crossResult, createdAt: now() };
    await window.api.infraSaveRun(run);
    setRuns((previous) => [run, ...previous]);
  };

  const renderNodeDetails = (modal: boolean) => {
    if (!selectedNode) return null;
    const inspectorTabs: Array<['policy' | 'basic' | 'info' | 'request', string]> = [
      ['policy', 'Policy editor'],
      ['basic', 'Basic settings'],
      ['info', 'Info'],
      ...(selectedNode.kind === 'client' ? [['request', 'Send request'] as ['request', string]] : []),
    ];
    return <InfraNodeInspector>
<div className="infra-inspector-heading"><div><span>{kindLabel(selectedNode.kind)}</span><h3 id={modal ? "infra-node-modal-title" : undefined}>{selectedNode.name}</h3></div><button className="btn btn-ghost btn-xs" autoFocus={modal} aria-label={modal ? "Close editor" : "Close node details"} onClick={modal ? closeNodeEditor : clearSelectedNode}>×</button></div>
        <div className={`infra-inspector-tabs${selectedNode.kind === 'client' ? ' has-request' : ''}`} role="tablist" aria-label="Node details">
          {inspectorTabs.map(([key, label]) => <button key={key} className={`infra-inspector-tab ${key === 'policy' ? 'is-primary' : ''} ${inspectorTab === key ? 'active' : ''}`} role="tab" aria-selected={inspectorTab === key} onClick={() => setInspectorTab(key)}>{label}</button>)}
        </div>
        {inspectorTab === 'request' && selectedNode.kind === 'client' && renderClientRequestForm()}
        {inspectorTab === 'basic' && <>
          <label className="infra-field">Service name<input className="input input-sm" value={selectedNode.name} onChange={(event) => updateNode({ name: event.target.value })} /></label>
          <label className="infra-field">Category<select className="select select-sm" value={selectedNode.kind} onChange={(event) => updateNode({ kind: event.target.value as InfraNodeKind, config: createInfraNodePolicyTemplate(event.target.value as InfraNodeKind) })}>{kinds.map((item) => <option key={item.kind} value={item.kind}>{item.label}</option>)}</select></label>
          <label className="infra-field">Service state<select className="select select-sm" value={selectedNode.status} onChange={(event) => updateNode({ status: event.target.value as InfraNode['status'] })}><option value="active">Active</option><option value="paused">Paused</option><option value="down">Down</option></select></label>
          <button className="btn btn-outline btn-sm infra-remove-node" onClick={() => { if (profile) void persistGraph({ ...profile.graph, nodes: profile.graph.nodes.filter((node) => node.id !== selectedNode.id), edges: profile.graph.edges.filter((edge) => edge.source !== selectedNode.id && edge.target !== selectedNode.id) }); clearSelectedNode(); }}>Remove node</button>
        </>}
        {inspectorTab === 'policy' && <InfraPolicyEditor><div className="infra-policy-title"><div><strong>Policy editor</strong><small>{selectedNode.kind} policy · JSON is the canonical policy</small></div></div>
          <div className="tabs tabs-box infra-policy-view-tabs" role="tablist" aria-label="Policy editor view">
            <button type="button" role="tab" className={`tab ${policyView === 'json' ? 'tab-active' : ''}`} aria-selected={policyView === 'json'} onClick={() => setPolicyView('json')}>JSON</button>
            <button type="button" role="tab" className={`tab ${policyView === 'form' ? 'tab-active' : ''}`} aria-selected={policyView === 'form'} aria-disabled={!policyDraftObject} disabled={!policyDraftObject} title={!policyDraftObject ? 'Enter a valid JSON policy object to use Form view.' : 'Edit policy fields'} onClick={() => setPolicyView('form')}>Form</button>
            {policyView === 'json' && <button type="button" className="btn btn-outline btn-xs" onClick={formatPolicy}>Format JSON</button>}
          </div>
          {policyView === 'json'
            ? <Suspense fallback={<div className="infra-json-loading">Loading JSON editor…</div>}><InfraJsonEditor kind={selectedNode.kind} ariaLabel={`${selectedNode.kind} policy JSON`} value={policyDraft} onChange={(value) => { setPolicyDraft(value); setPolicyNotice(''); }} /></Suspense>
            : policyDraftObject && <div className="infra-policy-form-scroll"><InfraPolicyForm kind={selectedNode.kind} policy={policyDraftObject} onChange={(policy) => { setPolicyDraft(JSON.stringify(policy, null, 2)); setPolicyNotice(''); }} /></div>}
          {policyResult.issues.length > 0 && <ul className="infra-policy-errors">{policyResult.issues.map((issue, index) => <li key={`${issue.path}-${index}`}><code>{issue.path}</code> {issue.message}</li>)}</ul>}
          {(selectedNode.kind === 'api' || selectedNode.kind === 'middleware') && <div className="infra-route-import"><strong>Import endpoint scopes</strong><button className="btn btn-outline btn-xs" onClick={() => void importRoutesFromFile().catch((error) => setPolicyNotice(error instanceof Error ? error.message : String(error)))}>Import JSON file</button><label className="infra-field">HTTPS JSON link<input className="input input-sm" type="url" placeholder="https://example.com/routes.json" value={scopeMapUrl} onChange={(event) => setScopeMapUrl(event.target.value)} /></label><button className="btn btn-outline btn-xs" disabled={!scopeMapUrl.trim()} onClick={() => void importRoutesFromUrl().catch((error) => setPolicyNotice(error instanceof Error ? error.message : String(error)))}>Merge link routes</button></div>}
          {policyNotice && <div className="infra-policy-notice">{policyNotice}</div>}
          <div className="infra-policy-actions"><button className="btn btn-primary btn-sm" disabled={!policyResult.policy} onClick={() => void savePolicy()}>Save policy</button><button className="btn btn-outline btn-sm" onClick={resetPolicyToDefaults}>Reset to defaults</button><button className="btn btn-outline btn-sm" onClick={() => { setPolicyDraft(JSON.stringify(selectedNode.config, null, 2)); setPolicyNotice('Discarded unsaved edits.'); }}>Reset edits</button></div>
          </InfraPolicyEditor>}
        {inspectorTab === 'info' && <div className="infra-node-info-panel" role="tabpanel">
          <div className="infra-node-about-title"><span className={`infra-node-about-icon infra-kind-${selectedNode.kind}`}><InfraKindIcon kind={selectedNode.kind} /></span><div><span>INFRASTRUCTURE COMPONENT</span><h4>{kindLabel(selectedNode.kind)}</h4></div></div>
          <section className="infra-node-info-section"><span className="infra-node-info-label">PURPOSE</span><p>{nodeKindInfo[selectedNode.kind].purpose}</p></section>
          <section className="infra-node-info-section"><span className="infra-node-info-label">COMMON FEATURES</span><p>{nodeKindInfo[selectedNode.kind].features}</p></section>
          <section className="infra-node-info-section"><span className="infra-node-info-label">WHAT THE SIMULATOR CHECKS</span><p>{nodeKindInfo[selectedNode.kind].simulation}</p></section>
          <p className="infra-node-info-note">This is a local simulation model. It does not configure or send traffic to physical infrastructure.</p>
          <section className="infra-node-info-section"><span className="infra-node-info-label">HOW REQUESTS MOVE</span><p>{selectedNodeIncoming.length ? `The graph connects ${selectedNodeIncoming.map((edge) => connectedNodeName(edge.source)).join(', ')} into ${selectedNode.name}. ` : `${selectedNode.name} has no incoming connection, so the simulator can only start here if it is the graph’s selected entry node. `}{selectedNodeOutgoing.length ? `After this node passes its checks, the simulator considers outgoing connections in graph order and follows the first connection whose conditions all match. It follows one path at a time; it does not fan a request out to every connected service.` : 'This node has no outgoing connection, so a request that passes here ends at this node.'} A paused or down node stops the request. A failed check, or no matching outgoing route, also stops the path.</p></section>
          <section className="infra-node-info-section"><span className="infra-node-info-label">WHAT THIS NODE DOES</span><p>{nodeKindInfo[selectedNode.kind].purpose} {nodeKindInfo[selectedNode.kind].simulation}</p><p>{nodePolicySummary(selectedNode)}</p><p>{selectedNode.status === 'active' ? 'Current state: Active, so its configured checks can run.' : `Current state: ${selectedNode.status === 'paused' ? 'Paused' : 'Down'}, so the simulator stops the request here with an unavailable result.`}</p></section>
          <section className="infra-node-info-section"><span className="infra-node-info-label">CONNECTED SERVICES</span>
            <p>Connections describe possible paths between nodes. Conditions on a connection are combined with AND: every listed condition must match for that path to be eligible.</p>
            <strong>Incoming</strong>{selectedNodeIncoming.length ? selectedNodeIncoming.map((edge) => <div className="infra-connection-row" key={edge.id}><span>←</span><b>{connectedNodeName(edge.source)}</b><small>{edge.label ? `${edge.label} · ` : ''}{edge.conditions?.length ? edge.conditions.map(conditionDescription).join(' AND ') : 'No conditions; always eligible'} · {connectionUse(edge)}</small></div>) : <p className="infra-node-info-muted">No incoming connections</p>}
            <strong>Outgoing</strong>{selectedNodeOutgoing.length ? selectedNodeOutgoing.map((edge) => <div className="infra-connection-row" key={edge.id}><span>→</span><b>{connectedNodeName(edge.target)}</b><small>{edge.label ? `${edge.label} · ` : ''}{edge.conditions?.length ? edge.conditions.map(conditionDescription).join(' AND ') : 'No conditions; always eligible'} · {connectionUse(edge)}</small></div>) : <p className="infra-node-info-muted">No outgoing connections</p>}
          </section>
          <section className="infra-node-info-section"><span className="infra-node-info-label">LATEST SIMULATION</span>{selectedNodeTrace ? <div className={`infra-node-trace ${selectedNodeTrace.status}`}><b>{selectedNodeTrace.status === 'passed' ? 'Reached · passed' : selectedNodeTrace.status === 'blocked' ? 'Reached · stopped here' : 'Connected · not reached'}</b><p>{selectedNodeTrace.detail}</p><small>{selectedNodeTrace.elapsedMs.toFixed(2)} ms · {result?.outcome === 'allowed' ? 'request completed' : result?.outcome === 'unrouted' ? 'request had no matching route' : 'request was denied'}</small></div> : <p className="infra-node-info-muted">No simulation has checked this node yet. Run a request to see whether the path reaches it and how its checks evaluate.</p>}</section>
        </div>}
        </InfraNodeInspector>;
  };

  return <section className="infra-simulator">
    <header className="infra-header">
      <div><div className="infra-eyebrow">WORKSPACE INFRASTRUCTURE</div><h1>Infrastructure Simulator</h1><p>Model the route, apply auth and network rules, then trace a request end to end.</p></div>
      <div className="infra-header-actions">
        <label className="infra-profile-select"><span>PROFILE</span><select className="select select-sm" value={profile?.id ?? ''} onChange={(event) => void chooseProfile(event.target.value)}>{profiles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <button className="btn btn-sm btn-outline" onClick={() => void addProfile(true)}>Duplicate profile</button>
        <button className="btn btn-sm btn-primary" onClick={() => { setTab('flow'); void runSimulation(); }} disabled={busy || !profile}>▶ Run request</button>
      </div>
    </header>
    <div className="infra-tabs" role="tablist">
      {([['flow', 'Flow'], ['profiles', 'Profiles'], ['compare', 'Compare'], ['runs', 'Runs']] as const).map(([key, label]) => <button key={key} className={`infra-tab ${tab === key ? 'active' : ''}`} onClick={() => setTab(key)}>{label}{key === 'runs' && <span>{runs.length}</span>}</button>)}
      <div className="infra-tabs-spacer" />
      <select className="select select-xs infra-display-select" value={settings.displayMode} onChange={(event) => void persistSettings({ ...settings, displayMode: event.target.value as InfraSimulatorSettings['displayMode'] })}><option value="details">Node details</option><option value="name">Name only</option><option value="icon">Icon only</option></select>
    </div>
    {notice && <div className="alert infra-notice">{notice}<button className="btn btn-ghost btn-xs" onClick={() => setNotice('')}>Dismiss</button></div>}
    <InfraFlowPanel>{tab === 'flow' && <div className={`infra-workbench ${settings.toolboxCollapsed ? 'toolbox-collapsed' : ''}`} style={{ '--infra-toolbox-width': `${panelWidths.toolbox}px`, '--infra-inspector-width': `${panelWidths.inspector}px` } as React.CSSProperties}>
      {!settings.toolboxCollapsed && <aside className="infra-toolbox"><div className="infra-section-label">ADD TO FLOW</div>{kinds.map((item) => <button key={item.kind} className="infra-tool-item" onClick={() => void addNode(item.kind)}><span><InfraKindIcon kind={item.kind} /></span>{item.label}<b>+</b></button>)}
        <div className="infra-divider" /><div className="infra-section-label">REQUEST</div>
        {profile?.graph.nodes.some((node) => node.kind === 'client')
          ? <><p className="infra-request-hint">Request details and JSON payload are configured on a Client node.</p><button className="btn btn-outline btn-sm infra-run-button" onClick={() => {
            const client = profile?.graph.nodes.find((node) => node.id === selectedNodeId && node.kind === 'client') ?? profile?.graph.nodes.find((node) => node.kind === 'client');
            if (client) { setSelectedNodeId(client.id); setInspectorPanelOpen(true); setNodeEditorOpen(true); }
          }}>Open Client request form</button></>
          : <p className="infra-request-hint">Add a Client node to compose a request.</p>}
        <button className="btn btn-primary btn-sm infra-run-button" disabled={busy} onClick={() => void runSimulation()}>{busy ? 'Running…' : '▶ Simulate request'}</button>
      </aside>}
      {!settings.toolboxCollapsed && <div className="infra-panel-resize infra-toolbox-resize" role="separator" aria-orientation="vertical" aria-label="Resize node toolbox" onPointerDown={(event) => startPanelResize('toolbox', event)} />}
      <div className="infra-canvas-area">
        <div className="infra-canvas-toolbar"><div><strong>{comparisonPreviewGraph ? 'Cross-profile simulation' : profile?.name}</strong><span>{comparisonPreviewGraph ? `${compareResult?.testedGraph.name} topology · ${compareResult?.policyProfile.name} policies` : `${profile?.graph.nodes.length ?? 0} nodes · ${profile?.graph.edges.length ?? 0} connections`}</span></div><div className="infra-status-legend"><button className="btn btn-ghost btn-xs infra-panel-toggle" aria-label={settings.toolboxCollapsed ? 'Show node toolbox' : 'Hide node toolbox'} title={settings.toolboxCollapsed ? 'Show node toolbox' : 'Hide node toolbox'} onClick={() => void persistSettings({ ...settings, toolboxCollapsed: !settings.toolboxCollapsed })}>{settings.toolboxCollapsed ? 'Show nodes' : 'Hide nodes'}</button>{selectedNode && <button className="btn btn-ghost btn-xs infra-panel-toggle" aria-label={settings.inspectorCollapsed ? 'Show node details' : 'Hide node details'} title={settings.inspectorCollapsed ? 'Show node details' : 'Hide node details'} onClick={() => { const shouldOpen = !inspectorPanelOpen || settings.inspectorCollapsed; setInspectorPanelOpen(shouldOpen); void persistSettings({ ...settings, inspectorCollapsed: !shouldOpen }); }}>{inspectorPanelOpen && !settings.inspectorCollapsed ? 'Hide details' : 'Show details'}</button>}{hasSelection && <><button className="btn btn-ghost btn-xs" disabled={!!comparisonPreviewGraph} title="Delete or Backspace" onClick={() => void deleteSelection()}>Delete {selectedNodeCount + selectedEdgeCount > 1 ? `(${selectedNodeCount + selectedEdgeCount})` : 'selection'}</button><button className="btn btn-ghost btn-xs" disabled={!!comparisonPreviewGraph || selectedNodeCount === 0} title="Copy · Cmd/Ctrl+C" onClick={copySelection}>Copy</button></>}<button className="btn btn-ghost btn-xs" disabled={!!comparisonPreviewGraph || !clipboard?.nodes.length} title="Paste · Cmd/Ctrl+V" onClick={() => void pasteClipboard()}>Paste</button>{comparisonPreviewGraph && <button className="btn btn-outline btn-xs" onClick={() => { setComparisonPreviewGraph(null); setResult(null); if (profile) { setNodes(toFlowNodes(profile.graph, settings.displayMode)); setEdges(toFlowEdges(profile.graph)); } }}>Exit compare</button>}{selectedEdgeCount > 0 && <label className="infra-edge-style-control">Edge style<select className="select select-xs" value={new Set(selectedEdges.map((edge) => edge.type ?? 'default')).size === 1 ? selectedEdges[0]?.type ?? 'default' : 'mixed'} onChange={(event) => { if (event.target.value !== 'mixed') updateSelectedEdgeStyle(event.target.value as NonNullable<InfraEdge['type']>); }}><option value="mixed" disabled>Mixed styles</option><option value="default">Curved</option><option value="straight">Straight</option><option value="step">Stepped</option><option value="smoothstep">Smooth stepped</option></select></label>}<span><i className="active" />Active</span><span><i className="paused" />Paused</span><span><i className="down" />Down</span><button className="btn btn-ghost btn-xs" disabled={!canUndoDelete} title="Undo delete · Cmd/Ctrl+Z" onClick={() => void undoDelete()}>Undo</button><button className="btn btn-ghost btn-xs" disabled={!canRedoDelete} title="Redo delete · Shift+Cmd/Ctrl+Z or Ctrl+Y" onClick={() => void redoDelete()}>Redo</button><button className="btn btn-ghost btn-xs" disabled={!!comparisonPreviewGraph} onClick={saveCanvas}>Save layout</button></div></div>
        <div className="infra-canvas" ref={canvasRef} tabIndex={0} onKeyDown={handleCanvasKeyDown}><ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} connectionMode={ConnectionMode.Loose} deleteKeyCode={null} selectionKeyCode="Shift" onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect} onNodeClick={(_, node) => { setInspectorPanelOpen(false); setSelectedNodeId(node.id); canvasRef.current?.focus({ preventScroll: true }); }} onNodeDoubleClick={(_, node) => { selectNode(node.id); setInspectorTab('policy'); setNodeEditorOpen(false); setInspectorPanelOpen(true); }} onEdgeClick={() => { setInspectorPanelOpen(false); canvasRef.current?.focus({ preventScroll: true }); }} onSelectionChange={({ nodes: selected, edges: selectedEdges }) => { if (selected.length) setSelectedNodeId(selected[selected.length - 1]!.id); else if (selectedEdges.length) setSelectedNodeId(''); else clearSelectedNode(); }} onPaneClick={() => { setInspectorPanelOpen(false); clearSelectedNode(); canvasRef.current?.focus({ preventScroll: true }); }} onNodeDragStop={saveCanvas} fitView fitViewOptions={{ padding: 0.25 }} minZoom={0.2} maxZoom={1.8} snapToGrid snapGrid={[16, 16]}><Background gap={18} size={1} /><Controls /><MiniMap pannable zoomable /></ReactFlow></div>
      </div>
      {result && <InfraSimulationTrace><aside className={`infra-result infra-trace-panel infra-result-${result.outcome}`} aria-label="Detailed simulation trace">
        <div className="infra-result-summary"><span className="infra-result-icon">{result.outcome === 'allowed' ? '✓' : '×'}</span><div><strong>{busy || (result.trace.length > 0 && traceStep < result.trace.length) ? 'Request running' : result.outcome === 'allowed' ? 'Request allowed' : result.outcome === 'unrouted' ? 'Request has no route' : 'Request blocked'}</strong><small>{result.statusCode} · {result.message}</small></div><button className="btn btn-ghost btn-xs" onClick={() => setResult(null)}>Hide trace</button></div>
        <div className="infra-lifecycle-heading"><strong>Request path and response return</strong><small>Each node appears once</small></div>
        <div className="infra-trace-row">{result.trace.map((entry, index) => {
          const isExpanded = expandedTraceNodeId === entry.nodeId;
          const responseEvent = result.lifecycle?.find((event) => event.phase === 'response' && event.nodeId === entry.nodeId);
          return <div key={`${entry.nodeId}-${index}`} className={`infra-trace-step ${entry.status} ${index <= traceStep ? 'revealed' : ''}`}>
            <button type="button" className="infra-trace-step-toggle" aria-expanded={isExpanded} onClick={() => setExpandedTraceNodeId(isExpanded ? '' : entry.nodeId)}><span>{entry.status === 'passed' ? '✓' : entry.status === 'blocked' ? '×' : '·'}</span><div><b>{entry.nodeName}</b><small>{entry.detail}</small></div><span className="infra-trace-expand-mark">{isExpanded ? '−' : '+'}</span></button>
            {isExpanded && <div className="infra-trace-detail">
              {entry.request && <section className="infra-trace-detail-section"><strong>Request · {entry.request.method} {entry.request.path}</strong><details className="infra-json-expander"><summary>Request details (JSON)</summary><pre>{JSON.stringify({ ...entry.request, url: entry.requestUrl ?? entry.request.url, forwarded: entry.forwardedRequest }, null, 2)}</pre></details></section>}
              {responseEvent && <section className="infra-trace-detail-section infra-trace-response-return"><strong>Response · HTTP {responseEvent.statusCode ?? result.response?.statusCode ?? result.statusCode}</strong><details className="infra-json-expander"><summary>Response details (JSON)</summary><pre>{JSON.stringify({ ...responseEvent, responseBody: result.response?.body, responseOrigin: result.response?.originNodeName }, null, 2)}</pre></details></section>}
            </div>}
            {index < result.trace.length - 1 && <i className={traceStep > index ? 'trace-lit' : ''} />}
          </div>;
        })}</div>
      </aside></InfraSimulationTrace>}
      {selectedNode && inspectorPanelOpen && !settings.inspectorCollapsed && !nodeEditorOpen && !result && <aside className="infra-inspector"><div className="infra-panel-resize infra-inspector-resize" role="separator" aria-orientation="vertical" aria-label="Resize node details panel" onPointerDown={(event) => startPanelResize('inspector', event)} />{renderNodeDetails(false)}</aside>}
      {selectedNode && nodeEditorOpen && <div className="infra-node-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) { setNodeEditorOpen(false); requestAnimationFrame(() => canvasRef.current?.focus({ preventScroll: true })); } }}><aside className="infra-inspector infra-node-editor-modal" role="dialog" aria-modal="true" aria-labelledby="infra-node-modal-title">{renderNodeDetails(true)}</aside></div>}
    </div>}
    </InfraFlowPanel>
    <InfraProfilesPanel>{tab === 'profiles' && <div className="infra-panel"><div className="infra-panel-title"><div><h2>Saved profiles</h2><p>Keep release topologies and token setups versioned inside this workspace.</p></div><button className="btn btn-primary btn-sm" onClick={() => void addProfile(false)}>＋ New profile</button></div><div className="infra-profile-grid">{profiles.map((item) => <article className={`infra-profile-card ${item.id === profile?.id ? 'selected' : ''}`} key={item.id} onClick={() => void chooseProfile(item.id)}><span className="infra-profile-badge">{item.releaseLabel}</span><h3>{item.name}</h3><p>{item.graph.nodes.length} services · {item.graph.edges.length} connections</p><small>Updated {new Date(item.updatedAt).toLocaleDateString()}</small><div className="infra-profile-actions"><button className="btn btn-ghost btn-xs" onClick={(event) => { event.stopPropagation(); setSettings((value) => ({ ...value, compareProfileId: item.id })); void persistSettings({ ...settings, compareProfileId: item.id }); }}>Use as compare profile</button><button className="btn btn-ghost btn-xs infra-profile-delete" disabled={profiles.length <= 1} title={profiles.length <= 1 ? 'Keep at least one profile' : `Delete ${item.name}`} onClick={(event) => { event.stopPropagation(); void removeProfile(item); }}>Delete</button></div></article>)}</div>
      <div className="infra-token-section"><div><h3>Token profiles</h3><p>Configure simulated credentials, scopes and claims for request validation.</p><small>Simulator profiles do not issue live credentials.</small></div><button className="btn btn-outline btn-sm" onClick={async () => { if (!profile) return; const token: InfraTokenProfile = { id: id(), workspaceId, profileId: profile.id, name: `Token ${tokens.length + 1}`, type: 'jwt', scopes: ['orders:read'], claims: { sub: 'new-client' }, enabled: true, signatureValid: true }; await window.api.infraSaveTokenProfile(token); setTokens((previous) => [token, ...previous]); setEditingTokenId(token.id); }}>＋ Add token</button></div>
      <div className="infra-token-list">{tokens.map((token) => <div className={`infra-token-row ${editingTokenId === token.id ? 'editing' : ''}`} key={token.id}><span className="infra-token-lock">◈</span><div><b>{token.name}</b><small>{token.type.toUpperCase()} · {token.scopes.join(', ') || 'no scopes'}</small></div><span className={`infra-token-state ${token.enabled ? 'enabled' : ''}`}>{token.enabled ? 'Enabled' : 'Disabled'}</span><button className="btn btn-outline btn-xs" onClick={() => setEditingTokenId(editingTokenId === token.id ? '' : token.id)}>{editingTokenId === token.id ? 'Close' : 'Details'}</button></div>)}</div>
      {editingToken && <div className="infra-token-editor"><div className="infra-token-editor-heading"><div><b>Credential details</b><small>Validation settings used by this simulator profile.</small></div></div><div className="infra-token-edit-grid"><label className="infra-field">Token name<input className="input input-sm" value={editingToken.name} onChange={(event) => setTokens((previous) => previous.map((token) => token.id === editingToken.id ? { ...token, name: event.target.value } : token))} /></label><label className="infra-field">Credential type<select className="select select-sm" value={editingToken.type} onChange={(event) => setTokens((previous) => previous.map((token) => token.id === editingToken.id ? { ...token, type: event.target.value as InfraTokenProfile['type'] } : token))}><option value="jwt">JWT</option><option value="api-key">API key</option><option value="opaque-bearer">Opaque bearer</option></select></label><label className="infra-field infra-token-wide">Scopes<input className="input input-sm" value={editingToken.scopes.join(', ')} placeholder="orders:read, profile:read" onChange={(event) => setTokens((previous) => previous.map((token) => token.id === editingToken.id ? { ...token, scopes: event.target.value.split(',').map((scope) => scope.trim()).filter(Boolean) } : token))} /></label><label className="infra-field infra-token-wide">JWT claims<textarea className="textarea textarea-sm" value={claimsDraft} onChange={(event) => { const draft = event.target.value; setClaimsDraft(draft); try { const claims = JSON.parse(draft) as Record<string, unknown>; setTokens((previous) => previous.map((token) => token.id === editingToken.id ? { ...token, claims } : token)); } catch { /* Keep partial JSON in the draft until it parses. */ } }} /></label><label className="infra-field">Expires at<input className="input input-sm" type="datetime-local" value={editingToken.expiresAt ? editingToken.expiresAt.slice(0, 16) : ''} onChange={(event) => setTokens((previous) => previous.map((token) => token.id === editingToken.id ? { ...token, expiresAt: event.target.value ? new Date(event.target.value).toISOString() : undefined } : token))} /></label><label className="infra-toggle-field"><input className="toggle toggle-sm" type="checkbox" checked={editingToken.enabled} onChange={(event) => setTokens((previous) => previous.map((token) => token.id === editingToken.id ? { ...token, enabled: event.target.checked } : token))} /> Credential enabled</label><label className="infra-toggle-field"><input className="toggle toggle-sm" type="checkbox" checked={editingToken.signatureValid} onChange={(event) => setTokens((previous) => previous.map((token) => token.id === editingToken.id ? { ...token, signatureValid: event.target.checked } : token))} /> Signature valid</label></div><div className="infra-token-editor-actions"><button className="btn btn-primary btn-sm" onClick={() => { if (editingToken) { try { JSON.parse(claimsDraft); void saveToken(editingToken); setEditingTokenId(''); } catch { setNotice('Fix the JSON claims before saving.'); } } }}>Save credential profile</button><button className="btn btn-ghost btn-sm" onClick={async () => { await window.api.infraDeleteTokenProfile(workspaceId, editingToken.id); setTokens((previous) => previous.filter((token) => token.id !== editingToken.id)); setEditingTokenId(''); }}>Remove</button></div></div>}
    </div>}
    </InfraProfilesPanel>
    <InfraComparePanel>{tab === 'compare' && <div className="infra-panel"><div className="infra-panel-title"><div><h2>Profile comparison</h2><p>Compare one saved baseline against the selected release using a single flow view.</p></div></div><div className="infra-compare-settings"><label className="infra-field">Compare selected profile with<select className="select select-sm" value={settings.compareProfileId ?? ''} onChange={(event) => void persistSettings({ ...settings, compareProfileId: event.target.value })}><option value="">Choose baseline</option>{profiles.filter((item) => item.id !== profile?.id).map((item) => <option key={item.id} value={item.id}>{item.name} · {item.releaseLabel}</option>)}</select></label><label className="infra-field">Flow view<select className="select select-sm" value={settings.compareMode} onChange={(event) => void persistSettings({ ...settings, compareMode: event.target.value as InfraCompareMode })}><option value="old-flow-new-config">Old flow + new configuration</option><option value="new-flow-old-config">New flow + old configuration</option></select></label></div>{baseline && compareResult ? <div className="infra-compare-result"><div className="infra-compare-flow"><span>{settings.compareMode === 'old-flow-new-config' ? baseline.name : profile?.name}</span><b>Single flow being tested: {compareResult.testedGraph.name}</b><small>{settings.compareMode === 'old-flow-new-config' ? `Apply ${profile?.name} node policies and token profile to the baseline topology.` : `Apply ${baseline.name} node policies and token profile to the selected topology.`}</small></div><div className="infra-diff-summary"><div><span className={compareResult.oldFlow.outcome === 'allowed' ? 'diff-good' : 'diff-bad'}>{compareResult.oldFlow.statusCode} · {compareResult.oldFlow.outcome}</span><small>Baseline profile</small></div><i>→</i><div><span className={compareResult.newFlow.outcome === 'allowed' ? 'diff-good' : 'diff-bad'}>{compareResult.newFlow.statusCode} · {compareResult.newFlow.outcome}</span><small>Selected profile</small></div></div><div className="infra-cross-result"><b>Cross-profile simulation</b><span className={compareResult.crossResult.outcome === 'allowed' ? 'diff-good' : 'diff-bad'}>{compareResult.crossResult.statusCode} · {compareResult.crossResult.outcome}</span><small>{compareResult.crossResult.message}</small></div><div className="infra-diff-items"><strong>What changed</strong><p>{compareResult.oldFlow.outcome === compareResult.newFlow.outcome && compareResult.oldFlow.statusCode === compareResult.newFlow.statusCode ? 'No behavior change for this request.' : `Request behavior changed from ${compareResult.oldFlow.outcome} to ${compareResult.newFlow.outcome}.`}</p>{compareResult.crossResult.missingScopes.map((scope) => <span key={scope} className="infra-diff-chip">Missing scope · {scope}</span>)}{compareResult.crossResult.trace.filter((trace) => trace.status === 'unreached').map((trace) => <span key={trace.nodeId} className="infra-diff-chip">Unreached · {trace.nodeName}</span>)}</div><button className="btn btn-primary btn-sm" onClick={() => void runCrossProfileSimulation()}>Play cross-profile simulation</button></div> : <div className="infra-empty-state">Choose a baseline profile to see the request diff.</div>}</div>}
    </InfraComparePanel>
    <InfraRunsPanel>{tab === 'runs' && <div className="infra-panel"><div className="infra-panel-title"><div><h2>Simulation runs</h2><p>Recent request traces and their outcome.</p></div><button className="btn btn-outline btn-sm" onClick={() => void refresh()}>Refresh</button></div><div className="infra-runs-list">{runs.map((run) => <button key={run.id} className="infra-run-row" onClick={async () => { const found = profiles.find((item) => item.id === run.profileId); if (found) { await chooseProfile(found.id); setNodes(toFlowNodes(found.graph, settings.displayMode, run.result)); setEdges(toFlowEdges(found.graph, run.result.reachedNodeIds)); } setComparisonPreviewGraph(null); setResult(run.result); setExpandedTraceNodeId(run.result.trace.find((entry) => entry.status === 'blocked')?.nodeId ?? run.result.trace[0]?.nodeId ?? ''); setTab('flow'); }}><span className={`infra-run-outcome ${run.result.outcome}`}>{run.result.outcome === 'allowed' ? '✓' : '×'}</span><span><b>{profiles.find((item) => item.id === run.profileId)?.name ?? 'Profile'}</b><small>{run.result.message}</small></span><strong>{run.result.statusCode}</strong><time>{new Date(run.createdAt).toLocaleString()}</time></button>)}{runs.length === 0 && <div className="infra-empty-state">No simulations yet. Run a request to see its trace here.</div>}</div></div>}
    </InfraRunsPanel>
  </section>;
}
