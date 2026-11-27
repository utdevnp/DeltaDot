import { useState } from 'react';
import type { InfraGraph, InfraSimulationResult } from '../../../../core/types.js';

export function useInfraSimulationController() {
  const [result, setResult] = useState<InfraSimulationResult | null>(null);
  const [comparisonPreviewGraph, setComparisonPreviewGraph] = useState<InfraGraph | null>(null);
  const [busy, setBusy] = useState(false);
  const [traceStep, setTraceStep] = useState(-1);
  const [expandedTraceNodeId, setExpandedTraceNodeId] = useState('');
  return { result, setResult, comparisonPreviewGraph, setComparisonPreviewGraph, busy, setBusy, traceStep, setTraceStep, expandedTraceNodeId, setExpandedTraceNodeId };
}
