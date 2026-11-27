import React, { useEffect, useRef } from 'react';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, startCompletion, type CompletionContext } from '@codemirror/autocomplete';
import { defaultKeymap, history, indentWithTab, redo, undo } from '@codemirror/commands';
import { json, jsonParseLinter } from '@codemirror/lang-json';
import { bracketMatching, foldGutter, indentOnInput, indentUnit, syntaxHighlighting, HighlightStyle } from '@codemirror/language';
import { linter } from '@codemirror/lint';
import { EditorState } from '@codemirror/state';
import { tags } from '@lezer/highlight';
import { EditorView, drawSelection, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view';
import type { InfraNodeKind } from '../../core/types.js';

interface CompletionItem { key: string; value: string; detail: string }
interface CompletionContextRange { from: number; to: number; options: CompletionItem[] }
interface Props { kind: InfraNodeKind; value: string; ariaLabel: string; onChange: (value: string) => void }

const conditionFields: CompletionItem[] = [
  { key: 'id', value: '"condition-1"', detail: 'Condition identifier' },
  { key: 'field', value: '"scope"', detail: 'scope, claim, method, path, protocol…' },
  { key: 'operator', value: '"contains"', detail: 'equals, contains, startsWith, exists' },
  { key: 'value', value: '"value"', detail: 'Value to match' },
];
const endpointFields: CompletionItem[] = [
  { key: 'method', value: '"GET"', detail: 'HTTP method' },
  { key: 'path', value: '"/resource"', detail: 'Endpoint path' },
  { key: 'requiredScopes', value: '["resource:read"]', detail: 'Required token scopes' },
  { key: 'conditions', value: '[{ "id": "condition-1", "field": "scope", "operator": "contains", "value": "resource:read" }]', detail: 'Route conditions' },
];
const firewallRuleFields: CompletionItem[] = [
  { key: 'action', value: '"deny"', detail: 'allow or deny' },
  { key: 'conditions', value: '[]', detail: 'Conditions for this rule' },
];
const sharedConditions: CompletionItem = {
  key: 'conditions', value: '[{ "id": "condition-1", "field": "protocol", "operator": "equals", "value": "HTTPS" }]', detail: 'Conditional rules for this node',
};
const accessPolicyFields: CompletionItem[] = [
  { key: 'address', value: '"10.0.0.10"', detail: 'IPv4 address or hostname' },
  { key: 'exposure', value: '"public"', detail: 'public, private, or restricted' },
  { key: 'allowedSourceCidrs', value: '["10.0.0.0/8"]', detail: 'IPv4 CIDR source allowlist' },
];
const rootFields: Record<InfraNodeKind, CompletionItem[]> = {
  client: [sharedConditions, accessPolicyFields[0]!],
  network: [sharedConditions, ...accessPolicyFields, { key: 'cidr', value: '"10.0.0.0/8"', detail: 'Network destination CIDR' }, { key: 'protocol', value: '"HTTPS"', detail: 'Default protocol' }, { key: 'port', value: '443', detail: 'Default port' }, { key: 'allowedProtocols', value: '["HTTPS", "TCP"]', detail: 'Allowed protocols' }, { key: 'ports', value: '[443]', detail: 'Allowed ports' }],
  nat: [sharedConditions, { key: 'sourceTranslation', value: '"10.0.0.1"', detail: 'Translated source address' }, { key: 'destinationTranslation', value: '"10.0.0.2"', detail: 'Translated destination address' }],
  firewall: [sharedConditions, ...accessPolicyFields, { key: 'defaultAction', value: '"deny"', detail: 'Fallback action: allow or deny' }, { key: 'rules', value: '[{ "action": "deny", "conditions": [] }]', detail: 'Ordered allow/deny rules' }],
  gateway: [sharedConditions, ...accessPolicyFields, { key: 'protocol', value: '"HTTPS"', detail: 'Default protocol' }, { key: 'port', value: '443', detail: 'Default port' }, { key: 'allowedProtocols', value: '["HTTPS", "TCP"]', detail: 'Allowed protocols' }, { key: 'ports', value: '[443]', detail: 'Allowed ports' }],
  middleware: [sharedConditions, { key: 'middlewareType', value: '"jwt-scope"', detail: 'jwt, scope, jwt-scope, or none' }, { key: 'requiredScopes', value: '["resource:read"]', detail: 'Required token scopes' }, { key: 'routes', value: '[{ "method": "GET", "path": "/resource", "requiredScopes": ["resource:read"] }]', detail: 'Route-specific scope rules' }],
  api: [sharedConditions, ...accessPolicyFields, { key: 'protocol', value: '"HTTPS"', detail: 'Required protocol' }, { key: 'port', value: '443', detail: 'Listening port' }, { key: 'endpoints', value: '[{ "method": "GET", "path": "/resource", "requiredScopes": ["resource:read"] }]', detail: 'Endpoint methods, paths, scopes, and conditions' }],
  database: [sharedConditions, ...accessPolicyFields, { key: 'engine', value: '"PostgreSQL"', detail: 'Database engine' }, { key: 'protocol', value: '"TCP"', detail: 'Required protocol' }, { key: 'port', value: '5432', detail: 'Listening port' }, { key: 'requiredScopes', value: '["resource:read"]', detail: 'Required token scopes' }, { key: 'operations', value: '["read", "write", "delete"]', detail: 'Allowed operations' }],
  external: [sharedConditions, ...accessPolicyFields, { key: 'protocol', value: '"HTTPS"', detail: 'Default protocol' }, { key: 'port', value: '443', detail: 'Default port' }],
};

function objectDepth(source: string, end: number): number {
  let depth = 0; let quoted = false; let escaped = false;
  for (let index = 0; index < end; index += 1) {
    const char = source[index];
    if (quoted) { if (escaped) escaped = false; else if (char === '\\') escaped = true; else if (char === '"') quoted = false; continue; }
    if (char === '"') quoted = true;
    else if (char === '{') depth += 1;
    else if (char === '}') depth = Math.max(0, depth - 1);
  }
  return depth;
}

function innermostContainer(source: string, end: number): string | null {
  const stack: string[] = []; let quoted = false; let escaped = false;
  for (let index = 0; index < end; index += 1) {
    const char = source[index];
    if (quoted) { if (escaped) escaped = false; else if (char === '\\') escaped = true; else if (char === '"') quoted = false; continue; }
    if (char === '"') quoted = true;
    else if (char === '{' || char === '[') stack.push(char);
    else if (char === '}' || char === ']') stack.pop();
  }
  return stack.at(-1) ?? null;
}

function isInsideString(source: string, end: number): boolean {
  let quoted = false; let escaped = false;
  for (let index = 0; index < end; index += 1) {
    const char = source[index];
    if (quoted) { if (escaped) escaped = false; else if (char === '\\') escaped = true; else if (char === '"') quoted = false; }
    else if (char === '"') quoted = true;
  }
  return quoted;
}

function isPropertyInsertionPoint(source: string, end: number): boolean {
  const stack: string[] = []; let quoted = false; let escaped = false; let separator = -1;
  for (let index = 0; index < end; index += 1) {
    const char = source[index];
    if (quoted) { if (escaped) escaped = false; else if (char === '\\') escaped = true; else if (char === '"') quoted = false; continue; }
    if (char === '"') quoted = true;
    else if (char === '{' || char === '[') { stack.push(char); if (char === '{') separator = index; }
    else if (char === '}' || char === ']') stack.pop();
    else if (char === ',' && stack.at(-1) === '{') separator = index;
  }
  return stack.at(-1) === '{' && source.slice(separator + 1, end).trim() === '';
}

function completionContext(source: string, cursor: number, kind: InfraNodeKind): CompletionContextRange | null {
  const before = source.slice(0, cursor);
  const quoteStart = before.lastIndexOf('"');
  const openKey = quoteStart >= 0 && isInsideString(before, before.length);
  let from = cursor; let to = cursor; let prefix = ''; let contextPosition = cursor;
  if (openKey) {
    prefix = before.slice(quoteStart + 1);
    if (prefix.includes('\n') || !isPropertyInsertionPoint(source, quoteStart)) return null;
    from = quoteStart + 1;
    // Keep the generated closing quote outside CodeMirror's filter range so
    // typed key prefixes match completion labels (for example `end` → `endpoints`).
    to = cursor;
    contextPosition = quoteStart;
  } else if (!isPropertyInsertionPoint(source, cursor)) return null;
  if (innermostContainer(source, contextPosition) !== '{') return null;
  const depth = objectDepth(source, contextPosition);
  if (depth < 1) return null;
  let options: CompletionItem[];
  if (depth === 1) options = rootFields[kind];
  else {
    const containerStart = before.lastIndexOf('{', contextPosition);
    const parentKeys = [...before.slice(0, containerStart).matchAll(/"([^"\\]+)"\s*:\s*[\[{]/g)];
    const parentKey = parentKeys.at(-1)?.[1];
    options = parentKey === 'conditions' ? conditionFields : parentKey === 'rules' ? firewallRuleFields : endpointFields;
  }
  const matches = options.filter((option) => option.key.toLowerCase().startsWith(prefix.toLowerCase()));
  return matches.length ? { from, to, options: matches } : null;
}

const editorTheme = EditorView.theme({
  '&': { height: '100%', minHeight: '0', color: 'var(--text-primary)', backgroundColor: 'var(--bg-primary)', fontSize: '11px' },
  '.cm-scroller': { overflow: 'auto', fontFamily: 'var(--font-mono)', lineHeight: '1.55' },
  '.cm-content': { padding: '8px 10px', caretColor: 'var(--text-primary)' },
  '.cm-line': { padding: '0 2px' },
  '.cm-gutters': { backgroundColor: 'var(--bg-secondary)', color: 'var(--text-dim)', borderRight: '1px solid var(--border)' },
  '.cm-activeLine': { backgroundColor: 'var(--selection-bg)' },
  '.cm-activeLineGutter': { color: 'var(--accent-blue)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text-primary)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-tooltip': { backgroundColor: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border-strong)', borderRadius: '7px', boxShadow: 'var(--shadow-pop)' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--selection-bg)', color: 'var(--text-primary)' },
  '.cm-completionLabel': { fontFamily: 'var(--font-mono)', color: 'var(--accent-cyan)' },
  '.cm-completionDetail': { color: 'var(--text-secondary)', fontStyle: 'normal', marginLeft: '8px' },
  '.cm-lintRange-error': { backgroundImage: 'none', textDecoration: 'underline wavy var(--accent-red)' },
});

const jsonHighlight = HighlightStyle.define([
  { tag: tags.propertyName, color: 'var(--accent-cyan)' },
  { tag: tags.string, color: 'var(--accent-green)' },
  { tag: tags.number, color: 'var(--accent-orange)' },
  { tag: [tags.bool, tags.null], color: 'var(--accent-purple)' },
  { tag: tags.punctuation, color: 'var(--text-dim)' },
]);
const editorHistoryKeymap = [
  { key: 'Mod-z', run: undo },
  { key: 'Mod-Shift-z', run: redo },
  { key: 'Mod-y', run: redo },
];

export function InfraJsonEditor({ kind, value, ariaLabel, onChange }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!hostRef.current) return;
    const completions = (context: CompletionContext) => {
      const source = context.state.doc.toString();
      const result = completionContext(source, context.pos, kind);
      if (!result || (!context.explicit && result.from === result.to)) return null;
      return {
        from: result.from,
        to: result.to,
        validFor: /^[\w:-]*$/,
        options: result.options.map((option) => ({
          label: option.key,
          detail: option.detail,
          type: 'property',
          apply: (view: EditorView, _picked: unknown, from: number, to: number) => {
            const hasOpeningQuote = view.state.sliceDoc(from - 1, from) === '"';
            const hasClosingQuote = hasOpeningQuote && view.state.sliceDoc(to, to + 1) === '"';
            const insertion = `${hasOpeningQuote ? '' : '"'}${option.key}": ${option.value}`;
            const replaceTo = hasClosingQuote ? to + 1 : to;
            view.dispatch({ changes: { from, to: replaceTo, insert: insertion }, selection: { anchor: from + insertion.length } });
          },
        })),
      };
    };
    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(), foldGutter(), highlightActiveLine(), drawSelection(), bracketMatching(), closeBrackets(), indentOnInput(), indentUnit.of('  '),
        json(), syntaxHighlighting(jsonHighlight), history(), autocompletion({ override: [completions], activateOnTyping: true }), linter(jsonParseLinter()), editorTheme,
        EditorView.contentAttributes.of({ 'aria-label': ariaLabel, spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off' }),
        EditorView.domEventHandlers({
          copy: (event, view) => {
            const selected = view.state.selection.main;
            if (selected.empty || !event.clipboardData) return false;
            event.clipboardData.setData('text/plain', view.state.sliceDoc(selected.from, selected.to));
            event.preventDefault();
            return true;
          },
          cut: (event, view) => {
            const selected = view.state.selection.main;
            if (selected.empty || !event.clipboardData) return false;
            event.clipboardData.setData('text/plain', view.state.sliceDoc(selected.from, selected.to));
            event.preventDefault();
            view.dispatch({ changes: { from: selected.from, to: selected.to, insert: '' }, selection: { anchor: selected.from } });
            return true;
          },
          paste: (event, view) => {
            const text = event.clipboardData?.getData('text/plain');
            if (text == null) return false;
            const selected = view.state.selection.main;
            event.preventDefault();
            view.dispatch({ changes: { from: selected.from, to: selected.to, insert: text }, selection: { anchor: selected.from + text.length } });
            return true;
          },
        }),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return;
          const source = update.state.doc.toString();
          onChangeRef.current(source);
          const isTyping = update.transactions.some((transaction) => transaction.isUserEvent('input.type'));
          if (isTyping && completionContext(source, update.state.selection.main.head, kind)) {
            requestAnimationFrame(() => { if (viewRef.current === update.view) startCompletion(update.view); });
          }
        }),
        keymap.of([...editorHistoryKeymap, ...closeBracketsKeymap, ...completionKeymap, ...defaultKeymap, indentWithTab]),
      ],
    });
    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    return () => { view.destroy(); viewRef.current = null; };
  }, [kind, ariaLabel]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || view.state.doc.toString() === value) return;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
  }, [value]);

  return <div ref={hostRef} className="infra-json-editor-wrap infra-codemirror" aria-label={ariaLabel} />;
}
