import { Checkbox, Input, TextArea } from '@jpkell/ui';
import { Labelled } from './Labelled';
import { NativeSelect } from './NativeSelect';

/** A tool's JSON Schema property, as far as the argument form reads it. */
export interface ToolProperty {
  type?: string;
  description?: string;
  enum?: unknown[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  oneOf?: unknown;
  anyOf?: unknown;
  $ref?: string;
}
export interface ToolSchema { properties?: Record<string, ToolProperty>; required?: string[] }

/** What has been typed for a tool's arguments: each field as text, or the whole as raw JSON. */
export interface ArgumentDraft { raw: boolean; rawText: string; typed: Record<string, string> }

/** One MCP `tools/call` result. */
export interface ToolResultValue { content?: { type: string; text?: string }[]; isError?: boolean; [key: string]: unknown }

const SIMPLE = ['string', 'integer', 'number', 'boolean'];
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const chosen = (property: ToolProperty) => Boolean(property.enum) || property.type === 'boolean';

/** A new draft for a schema: its defaults, and raw JSON when a property is more than a plain value. */
export function draftFor(schema: ToolSchema = {}): ArgumentDraft {
  const properties = Object.entries(schema.properties ?? {});
  const typed = Object.fromEntries(properties.filter(([, property]) => property.default !== undefined)
    .map(([name, property]) => [name, chosen(property) ? JSON.stringify(property.default) : String(property.default)]));
  return {
    raw: properties.some(([, property]) => !SIMPLE.includes(property.type ?? '') || property.oneOf || property.anyOf || property.$ref),
    rawText: '{}',
    typed,
  };
}

/** The limits a property's schema puts on a typed value, said as the Jinja form said them. */
function limits(property: ToolProperty): string[] {
  const said: string[] = [];
  if (property.type === 'integer' || property.type === 'number') {
    if (finite(property.exclusiveMinimum)) said.push(`more than ${property.exclusiveMinimum}`);
    else if (finite(property.minimum)) said.push(`at least ${property.minimum}`);
    if (finite(property.exclusiveMaximum)) said.push(`less than ${property.exclusiveMaximum}`);
    else if (finite(property.maximum)) said.push(`at most ${property.maximum}`);
  } else if (property.type === 'string') {
    if (Number.isSafeInteger(property.minLength) && (property.minLength ?? 0) > 0) said.push(`at least ${property.minLength} characters`);
    if (Number.isSafeInteger(property.maxLength)) said.push(`at most ${property.maxLength} characters`);
    if (patternOf(property)) said.push(`matching ${property.pattern}`);
  }
  return said;
}

/** The property's pattern, or null when this browser cannot read it (then it is left to the server). */
function patternOf(property: ToolProperty): RegExp | null {
  if (typeof property.pattern !== 'string') return null;
  try { return new RegExp(property.pattern, 'u'); } catch { return null; }
}

/** The form attributes a property's limits give its field: min and max (not for an exclusive bound), and lengths. */
function bounds(property: ToolProperty): Record<string, number> {
  const found: Record<string, number> = {};
  if (property.type === 'integer' || property.type === 'number') {
    if (finite(property.exclusiveMinimum)) { if (property.type === 'integer') found.min = Math.floor(property.exclusiveMinimum) + 1; }
    else if (finite(property.minimum)) found.min = property.minimum;
    if (finite(property.exclusiveMaximum)) { if (property.type === 'integer') found.max = Math.ceil(property.exclusiveMaximum) - 1; }
    else if (finite(property.maximum)) found.max = property.maximum;
  } else if (property.type === 'string') {
    if (Number.isSafeInteger(property.minLength) && (property.minLength ?? 0) > 0) found.minLength = property.minLength as number;
    if (Number.isSafeInteger(property.maxLength)) found.maxLength = property.maxLength as number;
  }
  return found;
}

/** Why a typed value does not fit its property, or '' when it does. The server still checks the whole schema. */
export function problemOf(property: ToolProperty, value: string, required: boolean): string {
  if (value === '') return required ? 'Complete the required arguments.' : '';
  if (property.type === 'integer' || property.type === 'number') {
    const number = Number(value);
    if (!Number.isFinite(number) || (property.type === 'integer' && !Number.isInteger(number))) return `Enter ${property.type === 'integer' ? 'a whole number' : 'a number'}.`;
    const low = finite(property.exclusiveMinimum) ? number <= property.exclusiveMinimum : finite(property.minimum) && number < property.minimum;
    const high = finite(property.exclusiveMaximum) ? number >= property.exclusiveMaximum : finite(property.maximum) && number > property.maximum;
    if (low || high) return `Must be ${limits(property).join(' and ')}.`;
  } else if (property.type === 'string') {
    if (Number.isSafeInteger(property.minLength) && value.length < (property.minLength ?? 0)) return `Must be at least ${property.minLength} characters.`;
    if (Number.isSafeInteger(property.maxLength) && value.length > (property.maxLength ?? Infinity)) return `Must be at most ${property.maxLength} characters.`;
    const pattern = patternOf(property);
    if (pattern && !pattern.test(value)) return `Must match ${property.pattern}.`;
  }
  return '';
}

/**
 * The arguments to send: the raw JSON object, or each typed field (omitted ones left out, explicit false and zero
 * kept, numbers, booleans and choices as JSON). Throws an Error saying what to correct.
 */
export function readArguments(schema: ToolSchema, draft: ArgumentDraft): Record<string, unknown> {
  if (draft.raw) {
    let value: unknown;
    try { value = JSON.parse(draft.rawText); } catch { throw new Error('Arguments must be a JSON object.'); }
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Arguments must be a JSON object.');
    return value as Record<string, unknown>;
  }
  const args: Record<string, unknown> = {};
  for (const [name, property] of Object.entries(schema.properties ?? {})) {
    const value = draft.typed[name] ?? '';
    const problem = problemOf(property, value, Boolean(schema.required?.includes(name)));
    if (problem) throw new Error(problem.startsWith('Complete') ? problem : `Correct the ${name} argument: ${problem}`);
    if (value !== '') args[name] = chosen(property) || property.type !== 'string' ? JSON.parse(value) : value;
  }
  return args;
}

/**
 * A tool's arguments as a form: text, number, true/false and choice fields from its schema, each with its
 * description, allowed values and limits, and Raw JSON for nested schemas or extra properties (the Jinja
 * `argument_editor`). Fields are `tool-argument-NAME` (`prefix`-argument-NAME for another prefix).
 */
export function ToolArguments({ prefix = 'tools', schema, draft, onChange }: {
  prefix?: string;
  schema: ToolSchema;
  draft: ArgumentDraft;
  onChange: (draft: ArgumentDraft) => void;
}) {
  const fieldId = (name: string) => (prefix === 'tools' ? `tool-argument-${name}` : `${prefix}-argument-${name}`);
  return (
    <div className="flex flex-col gap-3">
      <div id={`${prefix}-arguments`} className="grid gap-3 md:grid-cols-2">
        {Object.entries(schema.properties ?? {}).map(([name, property]) => {
          const required = Boolean(schema.required?.includes(name));
          const value = draft.typed[name] ?? '';
          const problem = value === '' ? '' : problemOf(property, value, required);
          const notes = [property.description, property.enum ? `Values: ${property.enum.map((one) => JSON.stringify(one)).join(', ')}` : '',
            limits(property).length ? `Allowed: ${limits(property).join(', ')}` : ''].filter(Boolean).join(' · ');
          const set = (next: string) => onChange({ ...draft, typed: { ...draft.typed, [name]: next } });
          return (
            <Labelled key={name} id={fieldId(name)} label={`${name} (${property.type || 'JSON'}${required ? ', required' : ''})`}>
              {chosen(property) ? (
                <NativeSelect id={fieldId(name)} value={value} disabled={draft.raw} required={required} onChange={(event) => set(event.target.value)}
                  choices={[{ value: '', label: 'Choose…' }, ...(property.enum ?? [true, false]).map((one) => ({ value: JSON.stringify(one), label: String(one) }))]} />
              ) : (
                <Input id={fieldId(name)} value={value} disabled={draft.raw} required={required} aria-invalid={problem ? true : undefined} {...bounds(property)}
                  type={property.type === 'integer' || property.type === 'number' ? 'number' : 'text'}
                  step={property.type === 'integer' ? '1' : property.type === 'number' ? 'any' : undefined}
                  onChange={(event) => set(event.target.value)} />
              )}
              {(notes || problem) && <p className="m-0 text-sm text-text-muted">{problem ? <span className="text-danger">{problem} </span> : null}{notes}</p>}
            </Labelled>
          );
        })}
      </div>
      <details>
        <summary className="cursor-pointer">Raw JSON arguments</summary>
        <p className="text-sm text-text-muted">Enable this for nested schemas or additional properties.</p>
        <Checkbox id={`${prefix}-raw-enabled`} label="Use raw JSON" checked={draft.raw} onCheckedChange={(on) => onChange({ ...draft, raw: on === true })} />
        <Labelled id={`${prefix}-raw`} label="Arguments" className="mt-2">
          <TextArea id={`${prefix}-raw`} className="font-mono" rows={5} value={draft.rawText} disabled={!draft.raw}
            onChange={(event) => onChange({ ...draft, rawText: event.target.value })} />
        </Labelled>
      </details>
    </div>
  );
}

/** Every content part of a tool's result as text, whether it said isError, and the exact result JSON (the Jinja `tool_result`). */
export function ToolResult({ prefix = 'tools', result }: { prefix?: string; result: ToolResultValue | null }) {
  return (
    <div id={`${prefix}-result`} aria-live="polite" className="flex flex-col gap-2">
      <p id={`${prefix}-error-flag`} className="m-0 text-sm">{result ? `isError: ${result.isError === undefined ? 'not supplied' : String(result.isError)}` : ''}</p>
      <pre id={`${prefix}-answer`} className="m-0 min-h-10 whitespace-pre-wrap rounded-md border border-border bg-surface-sunken p-2 text-sm">
        {(result?.content ?? []).map((part) => (part.type === 'text' ? part.text : JSON.stringify(part, null, 2))).join('\n')}
      </pre>
      <details>
        <summary className="cursor-pointer">Exact result JSON</summary>
        <pre id={`${prefix}-result-json`} className="whitespace-pre-wrap rounded-md border border-border bg-surface-sunken p-2 text-sm">{result ? JSON.stringify(result, null, 2) : ''}</pre>
      </details>
    </div>
  );
}
