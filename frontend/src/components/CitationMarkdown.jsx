import { cloneElement, isValidElement, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import './CitationMarkdown.css';

const SOURCE_PATTERN = /(claim|evidence|mapping)_\d{6}/gi;
const SOURCE_TOKEN = /^(claim|evidence|mapping)_\d{6}$/i;
const SKIP_NESTED = new Set(['code', 'pre', 'a', 'button']);

const RELATION_LABELS = {
  supports: 'Support',
  contradicts: 'Contradict',
  qualifies: 'Qualify',
  context: 'Context',
  insufficient_support: 'Insufficient',
};

function referenceLabel(sourceId) {
  const [kind, digits] = sourceId.split('_');
  const prefix = { claim: 'C', evidence: 'E', mapping: 'M' }[kind] || '?';
  return `${prefix}${digits}`;
}

function ReferenceButton({ sourceId, index, onCitationClick, relation = null }) {
  const source = index?.sources?.[sourceId];
  if (!source) return <span>{sourceId}</span>;
  const label = referenceLabel(sourceId);
  const detail = relation && RELATION_LABELS[relation];
  return (
    <button
      type="button"
      className={`chat-citation chat-citation-${source.source_type}${detail ? ` chat-relation-${relation}` : ''}`}
      onClick={() => onCitationClick?.(source)}
      title={`${label}${detail ? ` · ${detail} (saved Mapping)` : ''} · Open in Graph or paper`}
      aria-label={`Open ${label}${detail ? `, ${detail}` : ''} in analysis or paper`}
    >
      <span>{label}</span>
      {detail && <span className="chat-citation-relation">· {detail}</span>}
    </button>
  );
}

function MappingTrace({ mappingId, index, onCitationClick }) {
  const [expanded, setExpanded] = useState(false);
  const trace = index?.mapping_traces?.[mappingId];
  if (!trace) return null;

  const claim = index?.sources?.[trace.claim_id];
  const relations = (trace.relations ?? []).filter(row => index?.sources?.[row.evidence_id]);
  if (!claim && relations.length === 0) return null;

  // A Mapping citation is one citation, not an automatic list of its sources.
  // Readers can expand genuine saved relations without repeating the complete
  // Claim/Evidence graph after every sentence in the Chat reply.
  return (
    <span className="chat-citation-trace" aria-label="Saved Mapping source relations">
      {' '}
      <button
        type="button"
        className="chat-citation-more"
        aria-expanded={expanded}
        aria-label={`${expanded ? 'Hide' : 'Show'} saved sources for ${referenceLabel(mappingId)}`}
        onClick={() => setExpanded(value => !value)}
      >
        {expanded ? 'Hide sources' : `Sources (${relations.length})`}
      </button>
      {expanded && claim && (
        <>
          {' · '}
          <ReferenceButton sourceId={trace.claim_id} index={index} onCitationClick={onCitationClick} />
        </>
      )}
      {expanded && relations.map(row => (
        <span className="chat-citation-source" key={`${mappingId}-${row.evidence_id}`}>
          {' · '}
          <ReferenceButton
            sourceId={row.evidence_id}
            index={index}
            relation={row.relation}
            onCitationClick={onCitationClick}
          />
        </span>
      ))}
    </span>
  );
}

function SourceReference({ sourceId, index, onCitationClick, showMappingTrace }) {
  const source = index?.sources?.[sourceId];
  if (!source?.direct) return sourceId;
  return (
    <span className="chat-citation-group">
      <ReferenceButton sourceId={sourceId} index={index} onCitationClick={onCitationClick} />
      {source.source_type === 'mapping' && showMappingTrace && (
        <MappingTrace mappingId={sourceId} index={index} onCitationClick={onCitationClick} />
      )}
    </span>
  );
}

function decorateRawText(text, index, onCitationClick, shownMappingTraces) {
  const value = String(text);
  const items = [];
  const pattern = new RegExp(SOURCE_PATTERN.source, 'gi');
  let previous = 0;
  let match;
  while ((match = pattern.exec(value)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    // Do not turn IDs embedded in longer identifiers into references.
    if ((start > 0 && /[\w]/.test(value[start - 1])) ||
        (end < value.length && /[\w]/.test(value[end]))) continue;
    const sourceId = match[0].toLowerCase();
    if (!SOURCE_TOKEN.test(sourceId) || !index?.sources?.[sourceId]?.direct) continue;
    if (start > previous) items.push(value.slice(previous, start));
    // Only the first occurrence of a Mapping offers the optional inline trace.
    // Subsequent citations remain a single concise, navigable Mapping tag.
    const showMappingTrace = sourceId.startsWith('mapping_') && !shownMappingTraces.has(sourceId);
    if (showMappingTrace) shownMappingTraces.add(sourceId);
    items.push(<SourceReference key={`${start}-${sourceId}`} sourceId={sourceId}
      index={index} onCitationClick={onCitationClick} showMappingTrace={showMappingTrace} />);
    previous = end;
  }
  if (previous < value.length) items.push(value.slice(previous));
  return items.length ? items : value;
}

function decorateChildren(children, index, onCitationClick, shownMappingTraces) {
  if (typeof children === 'string') return decorateRawText(children, index, onCitationClick, shownMappingTraces);
  if (Array.isArray(children)) return children.map(child => decorateChildren(child, index, onCitationClick, shownMappingTraces));
  if (!isValidElement(children)) return children;
  if (typeof children.type === 'string' && SKIP_NESTED.has(children.type)) return children;
  if (children.props?.children === undefined) return children;
  return cloneElement(children, undefined, decorateChildren(children.props.children, index, onCitationClick, shownMappingTraces));
}

export default function CitationMarkdown({ content, referenceIndex, onCitationClick }) {
  // Scope de-duplication to a single rendered answer, not browser/global state.
  const shownMappingTraces = new Set();
  const present = children => decorateChildren(children, referenceIndex, onCitationClick, shownMappingTraces);
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        p: ({ children }) => <p>{present(children)}</p>,
        li: ({ children }) => <li>{present(children)}</li>,
        h1: ({ children }) => <h1>{present(children)}</h1>,
        h2: ({ children }) => <h2>{present(children)}</h2>,
        h3: ({ children }) => <h3>{present(children)}</h3>,
        blockquote: ({ children }) => <blockquote>{present(children)}</blockquote>,
        td: ({ children }) => <td>{present(children)}</td>,
        th: ({ children }) => <th>{present(children)}</th>,
      }}
    >
      {String(content ?? '').replace(/\n{3,}/g, '\n\n').trim()}
    </ReactMarkdown>
  );
}
