import { useRef, useState } from 'react';
import { useEdgesState, useNodesState, type Edge, type Node } from '@xyflow/react';
import type { InfraCanvasClipboard } from '../../../../core/infra-canvas.js';

export function useInfraCanvasController() {
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [clipboard, setClipboard] = useState<InfraCanvasClipboard | null>(null);
  const [pasteCount, setPasteCount] = useState(0);
  const canvasRef = useRef<HTMLDivElement>(null);
  return { nodes, setNodes, onNodesChange, edges, setEdges, onEdgesChange, clipboard, setClipboard, pasteCount, setPasteCount, canvasRef };
}
