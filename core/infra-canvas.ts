import type { InfraEdge, InfraGraph, InfraNode } from './types.js';

export interface InfraCanvasClipboard {
  nodes: InfraNode[];
  edges: InfraEdge[];
}

export function copyInfraSelection(graph: InfraGraph, selectedNodeIds: string[]): InfraCanvasClipboard {
  const selected = new Set(selectedNodeIds);
  const nodes = graph.nodes.filter((node) => selected.has(node.id)).map((node) => structuredClone(node));
  const edges = graph.edges.filter((edge) => selected.has(edge.source) && selected.has(edge.target)).map((edge) => structuredClone(edge));
  return { nodes, edges };
}

export function deleteInfraSelection(graph: InfraGraph, selectedNodeIds: string[], selectedEdgeIds: string[] = []): InfraGraph {
  const removedNodes = new Set(selectedNodeIds);
  const removedEdges = new Set(selectedEdgeIds);
  return {
    nodes: graph.nodes.filter((node) => !removedNodes.has(node.id)),
    edges: graph.edges.filter((edge) => !removedEdges.has(edge.id) && !removedNodes.has(edge.source) && !removedNodes.has(edge.target)),
  };
}

export function restoreInfraDeletion(graph: InfraGraph, nodesToRestore: InfraNode[], edgesToRestore: InfraEdge[]): InfraGraph {
  const nodeIds = new Set(graph.nodes.map((node) => node.id));
  const nodes = nodesToRestore.filter((node) => !nodeIds.has(node.id));
  const allNodeIds = new Set([...nodeIds, ...nodes.map((node) => node.id)]);
  const edgeIds = new Set(graph.edges.map((edge) => edge.id));
  const edges = edgesToRestore.filter((edge) => !edgeIds.has(edge.id) && allNodeIds.has(edge.source) && allNodeIds.has(edge.target));
  return { nodes: [...graph.nodes, ...structuredClone(nodes)], edges: [...graph.edges, ...structuredClone(edges)] };
}

export function pasteInfraSelection(graph: InfraGraph, clipboard: InfraCanvasClipboard, makeId: () => string, offset = 40): { graph: InfraGraph; pastedNodeIds: string[]; pastedEdgeIds: string[] } {
  if (!clipboard.nodes.length) return { graph, pastedNodeIds: [], pastedEdgeIds: [] };
  const ids = new Map<string, string>();
  const usedNames = new Set(graph.nodes.map((node) => node.name));
  const nodes = clipboard.nodes.map((source) => {
    const newId = makeId();
    ids.set(source.id, newId);
    const baseName = `${source.name} copy`;
    let name = baseName;
    let suffix = 2;
    while (usedNames.has(name)) name = `${baseName} ${suffix++}`;
    usedNames.add(name);
    return { ...structuredClone(source), id: newId, name, position: { x: source.position.x + offset, y: source.position.y + offset } };
  });
  const edges = clipboard.edges.flatMap((edge) => {
    const source = ids.get(edge.source);
    const target = ids.get(edge.target);
    return source && target ? [{ ...structuredClone(edge), id: makeId(), source, target }] : [];
  });
  return {
    graph: { nodes: [...graph.nodes, ...nodes], edges: [...graph.edges, ...edges] },
    pastedNodeIds: nodes.map((node) => node.id),
    pastedEdgeIds: edges.map((edge) => edge.id),
  };
}
