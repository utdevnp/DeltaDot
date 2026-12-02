import type { InfraCondition, InfraNodeKind, InfraNodePolicy } from '../../core/types.js';

interface Props {
  kind: InfraNodeKind;
  policy: InfraNodePolicy;
  onChange: (policy: InfraNodePolicy) => void;
}

const conditionFields: InfraCondition['field'][] = ['tokenType', 'scope', 'claim', 'method', 'path', 'protocol', 'port', 'query', 'pathParam', 'userParam', 'source', 'destination'];
const conditionOperators: InfraCondition['operator'][] = ['equals', 'contains', 'startsWith', 'exists'];
type Dict = Record<string, unknown>;

const asDict = (value: unknown): Dict => value && typeof value === 'object' && !Array.isArray(value) ? value as Dict : {};
const asList = (value: unknown): Dict[] => Array.isArray(value) ? value.map(asDict) : [];
const toCsv = (value: unknown): string => Array.isArray(value) ? value.map(String).join(', ') : '';
const listFromCsv = (value: string): string[] => value.split(',').map((part) => part.trim()).filter(Boolean);
const newId = () => globalThis.crypto?.randomUUID?.() ?? `condition-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

export function InfraPolicyForm({ kind, policy, onChange }: Props) {
  const update = (key: string, value: unknown, removeWhenEmpty = false) => {
    const next: Dict = { ...policy };
    if (removeWhenEmpty && (value === '' || value === undefined || (Array.isArray(value) && value.length === 0))) delete next[key];
    else next[key] = value;
    onChange(next as InfraNodePolicy);
  };
  const updateList = (key: string, csv: string) => update(key, listFromCsv(csv), true);
  const numericInput = (key: string, label: string) => <label className="infra-field" key={key}>{label}<input className="input input-sm" type="number" min="1" max="65535" value={policy[key] == null ? '' : String(policy[key])} placeholder="Any" onChange={(event) => update(key, event.target.value === '' ? undefined : /^\d+$/.test(event.target.value) ? Number(event.target.value) : event.target.value, true)} /></label>;
  const textInput = (key: string, label: string, placeholder = '') => <label className="infra-field" key={key}>{label}<input className="input input-sm" value={policy[key] == null ? '' : String(policy[key])} placeholder={placeholder} onChange={(event) => update(key, event.target.value, true)} /></label>;
  const csvInput = (key: string, label: string, placeholder = '') => <label className="infra-field" key={key}>{label}<input className="input input-sm" value={toCsv(policy[key])} placeholder={placeholder} onChange={(event) => updateList(key, event.target.value)} /></label>;
  const selectInput = (key: string, label: string, options: Array<[string, string]>) => <label className="infra-field" key={key}>{label}<select className="select select-sm" value={String(policy[key] ?? '')} onChange={(event) => update(key, event.target.value || undefined, true)}><option value="">Not configured</option>{options.map(([value, title]) => <option key={value} value={value}>{title}</option>)}</select></label>;
  const accessFields = () => <>
    {textInput('address', 'Address (IPv4 or hostname)', '10.0.0.10 or service.internal')}
    {selectInput('exposure', 'Exposure', [['public', 'Public'], ['private', 'Private · RFC1918 sources'], ['restricted', 'Restricted · source CIDRs']])}
    {csvInput('allowedSourceCidrs', 'Allowed source CIDRs', '203.0.113.0/24, 10.0.0.0/8')}
  </>;
  const updateConditions = (key: string, index: number, patch: Dict | null) => {
    const conditions = asList(policy[key]);
    const next = patch === null ? conditions.filter((_, entryIndex) => entryIndex !== index)
      : conditions.map((condition, entryIndex) => entryIndex === index ? { ...condition, ...patch } : condition);
    update(key, next, true);
  };
  const appendCondition = (key: string) => update(key, [...asList(policy[key]), { id: newId(), field: 'method', operator: 'equals', value: 'GET' }]);
  const renderConditions = (key: string, title: string) => {
    const conditions = asList(policy[key]);
    return <section className="infra-form-section" key={key}><div className="infra-form-section-heading"><strong>{title}</strong><button type="button" className="btn btn-outline btn-xs" onClick={() => appendCondition(key)}>＋ Add condition</button></div>
      {conditions.map((condition, index) => <div className="infra-condition-editor" key={String(condition.id ?? index)}>
        <select className="select select-sm" aria-label={`${title} field`} value={String(condition.field ?? 'method')} onChange={(event) => updateConditions(key, index, { field: event.target.value })}>{conditionFields.map((field) => <option key={field} value={field}>{field}</option>)}</select>
        <select className="select select-sm" aria-label={`${title} operator`} value={String(condition.operator ?? 'equals')} onChange={(event) => updateConditions(key, index, { operator: event.target.value })}>{conditionOperators.map((operator) => <option key={operator} value={operator}>{operator}</option>)}</select>
        {condition.operator === 'exists' ? <span className="infra-form-exists">Must be present</span> : <input className="input input-sm" aria-label={`${title} value`} value={String(condition.value ?? '')} onChange={(event) => updateConditions(key, index, { value: event.target.value })} />}
        <button type="button" className="btn btn-ghost btn-xs infra-form-remove" aria-label={`Remove ${title.toLowerCase()}`} onClick={() => updateConditions(key, index, null)}>×</button>
      </div>)}
      {!conditions.length && <small className="infra-form-hint">No conditions; this node accepts any request that passes its other checks.</small>}
    </section>;
  };
  const updateNestedConditions = (listKey: string, itemIndex: number, conditions: Dict[]) => {
    const entries = asList(policy[listKey]);
    update(listKey, entries.map((entry, index) => index === itemIndex ? { ...entry, conditions } : entry));
  };
  const renderRoutes = (key: 'endpoints' | 'routes', title: string) => {
    const entries = asList(policy[key]);
    const changeEntry = (index: number, patch: Dict | null) => {
      const next = patch === null ? entries.filter((_, entryIndex) => entryIndex !== index)
        : entries.map((entry, entryIndex) => entryIndex === index ? { ...entry, ...patch } : entry);
      update(key, next, true);
    };
    return <section className="infra-form-section" key={key}><div className="infra-form-section-heading"><strong>{title}</strong><button type="button" className="btn btn-outline btn-xs" onClick={() => update(key, [...entries, { method: 'GET', path: '/' }])}>＋ Add {title.toLowerCase().replace(/s$/, '')}</button></div>
      {entries.map((entry, index) => <article className="infra-form-card" key={`${String(entry.method)}-${String(entry.path)}-${index}`}>
        <div className="infra-form-card-heading"><strong>{String(entry.method ?? 'GET')} {String(entry.path ?? '/')}</strong><button type="button" className="btn btn-ghost btn-xs infra-form-remove" aria-label={`Remove ${title.toLowerCase().replace(/s$/, '')}`} onClick={() => changeEntry(index, null)}>×</button></div>
        <div className="infra-form-inline-fields"><label className="infra-field">Method<input className="input input-sm" value={String(entry.method ?? '')} placeholder="GET" onChange={(event) => changeEntry(index, { method: event.target.value.toUpperCase() })} /></label><label className="infra-field">Path<input className="input input-sm" value={String(entry.path ?? '')} placeholder="/orders" onChange={(event) => changeEntry(index, { path: event.target.value })} /></label></div>
        <label className="infra-field">Required scopes<input className="input input-sm" value={toCsv(entry.requiredScopes)} placeholder="orders:read" onChange={(event) => { const scopes = listFromCsv(event.target.value); changeEntry(index, { requiredScopes: scopes.length ? scopes : undefined }); }} /></label>
        <div className="infra-form-nested-conditions">{renderConditionsForEntry(key, index, entry, updateNestedConditions)}</div>
      </article>)}
      {!entries.length && (key === 'endpoints' && Array.isArray(policy[key])
        ? <div className="infra-form-empty-action"><small className="infra-form-hint">The endpoint list is empty, so all requests are blocked.</small><button type="button" className="btn btn-ghost btn-xs" onClick={() => update(key, undefined, true)}>Remove endpoint restriction</button></div>
        : <small className="infra-form-hint">No {title.toLowerCase()} configured. Requests are not restricted by a {title.toLowerCase().replace(/s$/, '')} list.</small>)}
    </section>;
  };
  const renderFirewallRules = () => {
    const rules = asList(policy.rules);
    return <section className="infra-form-section"><div className="infra-form-section-heading"><strong>Firewall rules · first match wins</strong><button type="button" className="btn btn-outline btn-xs" onClick={() => update('rules', [...rules, { action: 'allow', conditions: [{ id: newId(), field: 'source', operator: 'equals', value: '10.0.0.1' }] }])}>＋ Add rule</button></div>
      {rules.map((rule, index) => <article className="infra-form-card" key={`firewall-rule-${index}`}><div className="infra-form-card-heading"><strong>Rule {index + 1}</strong><button type="button" className="btn btn-ghost btn-xs infra-form-remove" aria-label={`Remove firewall rule ${index + 1}`} onClick={() => update('rules', rules.filter((_, ruleIndex) => ruleIndex !== index), true)}>×</button></div>
        <label className="infra-field">Action<select className="select select-sm" value={String(rule.action ?? 'deny')} onChange={(event) => update('rules', rules.map((entry, ruleIndex) => ruleIndex === index ? { ...entry, action: event.target.value } : entry))}><option value="allow">Allow</option><option value="deny">Deny</option></select></label>
        {renderConditionsForEntry('rules', index, rule, updateNestedConditions)}
      </article>)}
      {!rules.length && <small className="infra-form-hint">No rules configured. The default action decides whether requests pass.</small>}
    </section>;
  };

  return <div className="infra-policy-form">
    {kind === 'client' && <>{textInput('address', 'Client source IPv4 address', '198.51.100.20')}{renderConditions('conditions', 'Request conditions')}</>}
    {kind === 'network' && <>{textInput('address', 'Network address / gateway', '10.0.0.1')}{textInput('cidr', 'Network CIDR', '10.0.0.0/8')}{selectInput('exposure', 'Exposure', [['public', 'Public'], ['private', 'Private · RFC1918 sources'], ['restricted', 'Restricted · source CIDRs']])}{csvInput('allowedSourceCidrs', 'Allowed source CIDRs', '10.10.0.0/16')}{textInput('protocol', 'Required protocol', 'HTTPS')}{numericInput('port', 'Required port')}{csvInput('allowedProtocols', 'Allowed protocols', 'HTTPS, TCP')}{csvInput('ports', 'Allowed ports', '443, 8443')}{renderConditions('conditions', 'Request conditions')}</>}
    {kind === 'nat' && <>{textInput('sourceTranslation', 'Translate source address', '10.0.0.10')}{textInput('destinationTranslation', 'Translate destination address', '10.0.1.20')}{renderConditions('conditions', 'Request conditions')}</>}
    {kind === 'firewall' && <>{selectInput('exposure', 'Exposure', [['public', 'Public'], ['private', 'Private · RFC1918 sources'], ['restricted', 'Restricted · source CIDRs']])}{csvInput('allowedSourceCidrs', 'Allowed source CIDRs', '203.0.113.0/24')}{selectInput('defaultAction', 'Default action', [['allow', 'Allow'], ['deny', 'Deny']])}{renderFirewallRules()}{renderConditions('conditions', 'Node conditions')}</>}
    {kind === 'gateway' && <>{accessFields()}{textInput('protocol', 'Required protocol', 'HTTPS')}{numericInput('port', 'Required port')}{csvInput('allowedProtocols', 'Allowed protocols', 'HTTPS, TCP')}{csvInput('ports', 'Allowed ports', '443, 8443')}{renderRoutes('routes', 'Routes')}{renderConditions('conditions', 'Request conditions')}</>}
    {kind === 'middleware' && <>{selectInput('middlewareType', 'Middleware mode', [['none', 'None'], ['jwt', 'JWT validation'], ['scope', 'Scope validation'], ['jwt-scope', 'JWT + scopes']])}{csvInput('requiredScopes', 'Required scopes', 'orders:read')}{renderRoutes('routes', 'Routes')}{renderConditions('conditions', 'Request conditions')}</>}
    {kind === 'api' && <>{accessFields()}{textInput('protocol', 'Required protocol', 'HTTPS')}{numericInput('port', 'Listening port')}{csvInput('allowedProtocols', 'Allowed protocols', 'HTTPS, TCP')}{csvInput('ports', 'Allowed ports', '443, 8443')}{renderRoutes('endpoints', 'Endpoints')}{renderConditions('conditions', 'Request conditions')}</>}
    {kind === 'database' && <>{accessFields()}{textInput('engine', 'Database engine', 'PostgreSQL')}{textInput('protocol', 'Required protocol', 'TCP')}{numericInput('port', 'Listening port')}{csvInput('allowedProtocols', 'Allowed protocols', 'TCP')}{csvInput('ports', 'Allowed ports', '5432')}{csvInput('operations', 'Allowed operations', 'read, write')}{csvInput('requiredScopes', 'Required scopes', 'orders:read')}{renderConditions('conditions', 'Request conditions')}</>}
    {kind === 'external' && <>{accessFields()}{textInput('protocol', 'Required protocol', 'HTTPS')}{numericInput('port', 'Required port')}{renderConditions('conditions', 'Request conditions')}</>}
  </div>;
}

function renderConditionsForEntry(
  listKey: string,
  itemIndex: number,
  entry: Dict,
  updateNestedConditions: (listKey: string, itemIndex: number, conditions: Dict[]) => void,
) {
  const conditions = asList(entry.conditions);
  const patchCondition = (conditionIndex: number, patch: Dict | null) => updateNestedConditions(listKey, itemIndex,
    patch === null ? conditions.filter((_, index) => index !== conditionIndex)
      : conditions.map((condition, index) => index === conditionIndex ? { ...condition, ...patch } : condition));
  return <div className="infra-nested-condition-editor"><div className="infra-form-section-heading"><strong>Conditions</strong><button type="button" className="btn btn-outline btn-xs" onClick={() => updateNestedConditions(listKey, itemIndex, [...conditions, { id: newId(), field: 'method', operator: 'equals', value: 'GET' }])}>＋ Add</button></div>
    {conditions.map((condition, index) => <div className="infra-condition-editor" key={String(condition.id ?? index)}><select className="select select-sm" aria-label="Condition field" value={String(condition.field ?? 'method')} onChange={(event) => patchCondition(index, { field: event.target.value })}>{conditionFields.map((field) => <option key={field} value={field}>{field}</option>)}</select><select className="select select-sm" aria-label="Condition operator" value={String(condition.operator ?? 'equals')} onChange={(event) => patchCondition(index, { operator: event.target.value })}>{conditionOperators.map((operator) => <option key={operator} value={operator}>{operator}</option>)}</select>{condition.operator === 'exists' ? <span className="infra-form-exists">Must be present</span> : <input className="input input-sm" aria-label="Condition value" value={String(condition.value ?? '')} onChange={(event) => patchCondition(index, { value: event.target.value })} />}<button type="button" className="btn btn-ghost btn-xs infra-form-remove" aria-label="Remove condition" onClick={() => patchCondition(index, null)}>×</button></div>)}
    {!conditions.length && <small className="infra-form-hint">No conditions; always eligible.</small>}
  </div>;
}
