import { useRef, useState } from 'react';
import type { InfraProfile, InfraScenario, InfraScopeMap, InfraSimulatorSettings, InfraSimulationRun, InfraTokenProfile } from '../../../../core/types.js';
import { emptySettings } from '../infra-view-utils.js';

export function useInfraWorkspaceData() {
  const [profiles, setProfiles] = useState<InfraProfile[]>([]);
  const [scopeMaps, setScopeMaps] = useState<InfraScopeMap[]>([]);
  const [tokens, setTokens] = useState<InfraTokenProfile[]>([]);
  const [baselineTokens, setBaselineTokens] = useState<InfraTokenProfile[]>([]);
  const [scenarios, setScenarios] = useState<InfraScenario[]>([]);
  const [runs, setRuns] = useState<InfraSimulationRun[]>([]);
  const [settings, setSettings] = useState<InfraSimulatorSettings>(emptySettings);
  const settingsRef = useRef(settings);
  return { profiles, setProfiles, scopeMaps, setScopeMaps, tokens, setTokens, baselineTokens, setBaselineTokens, scenarios, setScenarios, runs, setRuns, settings, setSettings, settingsRef };
}
