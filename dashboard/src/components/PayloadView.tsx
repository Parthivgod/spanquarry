/**
 * PayloadView.tsx — Readable rendering of a span's input or output.
 *
 * Short values go in a key/value grid, long text keeps its real line
 * breaks (collapsed past a few lines), prompts render as role-labelled
 * blocks. "Raw JSON" and "Copy" always give the exact stored payload.
 */

import { useMemo, useState } from 'react';
import { formatPayload, rawPayload, type PayloadBlock } from '../payloadFormat';

const CLAMP_LINES = 12;
const CLAMP_CHARS = 900;

function TextBlock({ block }: { block: Extract<PayloadBlock, { kind: 'text' | 'json' }> }) {
  const [expanded, setExpanded] = useState(false);
  const lines = block.text.split('\n');
  const long = lines.length > CLAMP_LINES || block.text.length > CLAMP_CHARS;
  const shown = !long || expanded
    ? block.text
    : lines.slice(0, CLAMP_LINES).join('\n').slice(0, CLAMP_CHARS).trimEnd() + ' …';
  const tone = block.kind === 'text' && block.tone ? ` payload__block--${block.tone}` : '';
  return (
    <div className={`payload__block${tone}`}>
      <div className={`payload__block-label${block.kind === 'text' && block.code ? ' payload__block-label--path' : ''}`}>{block.label || 'Value'}</div>
      <pre className={`payload__text${block.kind === 'json' || (block.kind === 'text' && block.code) ? ' payload__text--json' : ''}`}>{shown}</pre>
      {long && (
        <button type="button" className="payload__more" onClick={() => setExpanded((value) => !value)}>
          {expanded ? 'Show less' : `Show all ${lines.length} lines`}
        </button>
      )}
    </div>
  );
}

export default function PayloadView({ title, value }: { title: string; value: unknown }) {
  const [raw, setRaw] = useState(false);
  const [copied, setCopied] = useState(false);
  const blocks = useMemo(() => formatPayload(value), [value]);
  const rawText = useMemo(() => rawPayload(value), [value]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(rawText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard can be blocked; Raw JSON stays selectable.
    }
  };

  return (
    <section className="inspect-panel__section">
      <div className="payload__header">
        <h3 className="inspect-panel__section-title">{title}</h3>
        {rawText && (
          <div className="payload__actions">
            <button type="button" aria-pressed={raw} onClick={() => setRaw((value) => !value)}>
              {raw ? 'Formatted' : 'Raw JSON'}
            </button>
            <button type="button" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</button>
          </div>
        )}
      </div>
      {!rawText ? (
        <p className="payload__empty">—</p>
      ) : raw ? (
        <pre className="inspect-panel__code">{rawText}</pre>
      ) : (
        <div className="payload">
          {blocks.map((block, index) =>
            block.kind === 'fields' ? (
              <dl key={index} className="payload__fields">
                {block.items.map((item) => (
                  <div key={item.key} className="payload__field">
                    <dt>{item.key}</dt>
                    <dd>{item.value}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <TextBlock key={index} block={block} />
            ),
          )}
        </div>
      )}
    </section>
  );
}
