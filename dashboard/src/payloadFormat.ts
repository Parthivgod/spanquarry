/**
 * payloadFormat.ts — Turns span input/output payloads into readable blocks.
 *
 * JSON.stringify escapes newlines and quotes inside strings, which made
 * issue reports and prompts unreadable in the InspectPanel. This module
 * keeps short values as key/value fields and renders long text with real
 * line breaks. It knows the LangChain shapes the adapter emits (prompt
 * lists, chat messages, generations, JSON-string tool results) and falls
 * back to pretty JSON for anything else. Pure, so it is unit-testable.
 */

export type PayloadField = { key: string; value: string };

export type PayloadBlock =
  | { kind: 'fields'; items: PayloadField[] }
  | { kind: 'text'; label: string; text: string; tone?: 'system' | 'human' | 'ai'; code?: boolean }
  | { kind: 'json'; label: string; text: string };

const SHORT_LIMIT = 90;
const ROLE_PREFIX = /^(System|Human|AI|Assistant|Tool): /gm;
const ROLE_TONES: Record<string, 'system' | 'human' | 'ai'> = {
  system: 'system',
  human: 'human',
  user: 'human',
  ai: 'ai',
  assistant: 'ai',
};

function normalizeText(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim();
}

/** Parse strings that hold a JSON object/array (tool results are json.dumps output). */
function parseJsonString(text: string): unknown {
  const trimmed = text.trim();
  if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** Split a LangChain buffer string ("System: …\nHuman: …") into role blocks. */
function promptBlocks(prompt: string, label: string): PayloadBlock[] {
  const text = normalizeText(prompt);
  const matches = [...text.matchAll(ROLE_PREFIX)];
  if (matches.length === 0) return [{ kind: 'text', label, text }];
  return matches.map((match, index) => {
    const start = (match.index ?? 0) + match[0].length;
    const end = index + 1 < matches.length ? matches[index + 1].index : text.length;
    const role = match[1];
    return { kind: 'text', label: role, text: text.slice(start, end).trim(), tone: ROLE_TONES[role.toLowerCase()] };
  });
}

/** Chat messages, either plain ({type, content}) or LangChain-serialized ({id: [..., 'SystemMessage'], kwargs}). */
function messageBlock(message: unknown): PayloadBlock | null {
  if (!isRecord(message)) return null;
  const kwargs = isRecord(message.kwargs) ? message.kwargs : message;
  if (typeof kwargs.content !== 'string') return null;
  let role = typeof message.role === 'string' ? message.role : typeof kwargs.type === 'string' ? kwargs.type : '';
  if (!role && Array.isArray(message.id)) {
    role = String(message.id[message.id.length - 1] ?? '').replace(/Message(Chunk)?$/, '');
  }
  const lower = role.toLowerCase();
  const tone = ROLE_TONES[lower];
  const label = tone === 'human' ? 'Human' : tone === 'ai' ? 'AI' : tone === 'system' ? 'System' : role || 'Message';
  return { kind: 'text', label, text: normalizeText(kwargs.content), tone };
}

/** A search hit from the demo's search_repo tool, or any {path, start_line, …} record. */
function sourceHitBlock(hit: unknown): PayloadBlock | null {
  if (!isRecord(hit) || typeof hit.path !== 'string') return null;
  const range = typeof hit.start_line === 'number'
    ? ` · L${hit.start_line}${typeof hit.end_line === 'number' ? `–${hit.end_line}` : ''}`
    : '';
  const score = typeof hit.score === 'number' ? ` · score ${hit.score.toFixed(1)}` : '';
  const body = typeof hit.snippet === 'string' ? hit.snippet : typeof hit.content === 'string' ? hit.content : '';
  return { kind: 'text', label: `${hit.path}${range}${score}`, text: normalizeText(body) || '—', code: true };
}

function blocksFor(value: unknown, label: string, fields: PayloadField[], out: PayloadBlock[]): void {
  if (value == null) {
    fields.push({ key: label, value: '—' });
    return;
  }
  if (typeof value === 'string') {
    const parsed = parseJsonString(value);
    if (parsed !== undefined) {
      blocksFor(parsed, label, fields, out);
      return;
    }
    const text = normalizeText(value);
    if (text.length <= SHORT_LIMIT && !text.includes('\n')) fields.push({ key: label, value: text });
    else out.push({ kind: 'text', label, text });
    return;
  }
  if (typeof value !== 'object') {
    fields.push({ key: label, value: String(value) });
    return;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      fields.push({ key: label, value: '[]' });
      return;
    }
    if (value.every((item) => typeof item === 'string')) {
      if (label === 'prompts') {
        value.forEach((prompt, index) => out.push(...promptBlocks(prompt as string, value.length > 1 ? `Prompt ${index + 1}` : 'Prompt')));
        return;
      }
      const joined = (value as string[]).join(', ');
      if (joined.length <= SHORT_LIMIT) fields.push({ key: label, value: joined });
      else out.push({ kind: 'text', label, text: (value as string[]).map(normalizeText).join('\n\n') });
      return;
    }
    const messages = value.map(messageBlock);
    if (messages.every(Boolean)) {
      out.push(...(messages as PayloadBlock[]));
      return;
    }
    const hits = value.map(sourceHitBlock);
    if (hits.every(Boolean)) {
      out.push(...(hits as PayloadBlock[]));
      return;
    }
    out.push({ kind: 'json', label, text: prettyJson(value) });
    return;
  }
  const record = value as Record<string, unknown>;
  // LLM output: show the generated text instead of the full metadata envelope.
  if (Array.isArray(record.generations)) {
    const first = (record.generations as unknown[]).flat()[0];
    if (isRecord(first) && typeof first.text === 'string') {
      out.push({ kind: 'text', label: 'Response', text: normalizeText(first.text), tone: 'ai' });
      return;
    }
  }
  const hit = sourceHitBlock(record);
  if (hit && typeof record.content === 'string') {
    out.push(hit);
    return;
  }
  const entries = Object.entries(record);
  if (entries.length === 0) {
    fields.push({ key: label, value: '{}' });
    return;
  }
  // Unwrap single-key envelopes such as {output: …} / {input: …}.
  if (entries.length === 1 && isRecord(value) && label === '') {
    const [key, inner] = entries[0];
    blocksFor(inner, key, fields, out);
    return;
  }
  const depthLabel = (key: string) => (label ? `${label}.${key}` : key);
  for (const [key, inner] of entries) {
    if (isRecord(inner) && label !== '' && Object.keys(inner).length > 0) {
      out.push({ kind: 'json', label: depthLabel(key), text: prettyJson(inner) });
    } else {
      blocksFor(inner, depthLabel(key), fields, out);
    }
  }
}

/** Convert a span payload into display blocks: one fields grid first, then text/JSON blocks. */
export function formatPayload(value: unknown): PayloadBlock[] {
  if (value == null) return [];
  const fields: PayloadField[] = [];
  const out: PayloadBlock[] = [];
  blocksFor(value, '', fields, out);
  // A bare top-level scalar lands under an empty key; label it plainly.
  const items = fields.map((field) => (field.key ? field : { key: 'value', value: field.value }));
  return items.length > 0 ? [{ kind: 'fields', items }, ...out] : out;
}

/** Exact payload for the Raw JSON view and the Copy button. */
export function rawPayload(value: unknown): string {
  if (value == null) return '';
  return typeof value === 'string' ? value : prettyJson(value);
}
