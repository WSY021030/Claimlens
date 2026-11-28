
import {
  BarChart3,
  BookOpenText,
  FileText,
  Quote,
  Table2,
  X,
  Link2,
  MessageSquareText,
  MapPin,
  ChevronRight,
  PanelRight,
  Network,
  AlertCircle,
} from "lucide-react";

import "./DetailPanel.css";

const typeIcon = {
  claim: Quote,
  text: FileText,
  figure: BarChart3,
  table: Table2,
  reference: BookOpenText,
};

const typeLabels = {
  claim: "Claim",
  text: "Text Evidence",
  figure: "Figure",
  table: "Table",
  reference: "Reference",
};

function getSourceId(raw) {
  return (
    raw?.source_anchor?.element_id ??
    raw?.source_element_id ??
    null
  );
}

function getNodeTitle(selected, semanticType) {
  const raw = selected.data?.raw ?? {};
  const content = raw.source_content ?? {};

  if (semanticType === "figure") {
    return content.label ?? selected.data.title;
  }

  if (semanticType === "table") {
    return content.label ?? selected.data.title;
  }

  return selected.data?.title ?? selected.id;
}

/* =========================================
   Text evidence with highlighted context
   ========================================= */

function TextEvidence({ raw }) {
  const content = raw?.source_content ?? {};

  const passage =
    content.passage ??
    raw?.source_quote ??
    "";

  const context = content.context ?? "";

  if (!context) {
    return (
      <p className="detail-main-text">
        {passage || "Source text unavailable."}
      </p>
    );
  }

  // Locate the passage inside the returned context.
  const start = passage
    ? context.indexOf(passage)
    : -1;

  if (start === -1) {
    return (
      <div className="detail-context-box">
        <p>{context}</p>
      </div>
    );
  }

  const before = context.slice(0, start);
  const highlighted = context.slice(
    start,
    start + passage.length
  );
  const after = context.slice(start + passage.length);

  return (
    <div className="detail-context-box">
      <p>
        <span className="detail-context-muted">
          {before && `…${before}`}
        </span>

        <mark className="detail-context-highlight">
          {highlighted}
        </mark>

        <span className="detail-context-muted">
          {after && `${after}…`}
        </span>
      </p>
    </div>
  );
}

/* =========================================
   Figure: caption only
   ========================================= */

function FigureEvidence({ raw }) {
  const content = raw?.source_content ?? {};
  const figure = content.figure ?? content;

  const caption =
    figure.caption ??
    raw?.caption ??
    raw?.description;

  return (
    <div className="detail-evidence-content">
      <div className="detail-content-label">
        Figure Caption
      </div>

      <p className="detail-main-text">
        {caption || "Caption unavailable."}
      </p>
    </div>
  );
}

/* =========================================
   Table: caption and selected row summary
   ========================================= */

function TableEvidence({ raw }) {
  const content = raw?.source_content ?? {};
  const table = content.table ?? content;

  const caption =
    table.caption ??
    raw?.caption;

  const cells = Array.isArray(table.cells)
    ? table.cells
    : [];

  const selectedCellIds = new Set(
    raw?.source_anchor?.selector?.cell_ids ?? []
  );

  const selectedCells = cells.filter(
    (cell) => selectedCellIds.has(cell.cell_id)
  );

  const headers = new Map(
    cells
      .filter((cell) => cell.role === "column_header")
      .map((cell) => [cell.col, cell.text])
  );

  const rowGroup = table.row_group_context?.[0];
  const dataset = rowGroup?.dataset_label;

  return (
    <div className="detail-evidence-content">
      <div className="detail-content-label">
        Table Caption
      </div>

      <p className="detail-main-text">
        {caption || "Caption unavailable."}
      </p>

      {selectedCells.length > 0 && (
        <div className="detail-table-summary">
          <div className="detail-table-summary-head">
            <span>Referenced Data</span>

            {dataset && (
              <span className="detail-dataset-chip">
                {dataset}
              </span>
            )}
          </div>

          <div className="detail-metrics-grid">
            {selectedCells
              .filter((cell) => cell.text)
              .map((cell) => (
                <div
                  className="detail-metric"
                  key={cell.cell_id}
                >
                  <span className="detail-metric-label">
                    {headers.get(cell.col) ??
                      `Column ${cell.col}`}
                  </span>

                  <strong className="detail-metric-value">
                    {cell.text}
                  </strong>
                </div>
              ))}
          </div>
        </div>
      )}

      {selectedCells.length === 0 && raw?.description && (
        <p className="detail-table-description">
          {raw.description}
        </p>
      )}
    </div>
  );
}

/* =========================================
   Source content router
   ========================================= */

function SourceContent({ semanticType, raw }) {
  if (semanticType === "claim") {
    return (
      <p className="detail-main-text">
        {raw?.source_quote ??
          raw?.model_quote ??
          "Claim content unavailable."}
      </p>
    );
  }

  if (semanticType === "text") {
    return <TextEvidence raw={raw} />;
  }

  if (semanticType === "figure") {
    return <FigureEvidence raw={raw} />;
  }

  if (semanticType === "table") {
    return <TableEvidence raw={raw} />;
  }

  if (semanticType === "reference") {
    return (
      <p className="detail-main-text">
        {raw?.source_quote ??
          raw?.source_content?.text ??
          raw?.text ??
          "Reference unavailable."}
      </p>
    );
  }

  return (
    <p className="detail-main-text">
      {raw?.source_quote ??
        raw?.text ??
        "Content unavailable."}
    </p>
  );
}

/* =========================================
   Main Detail Panel
   ========================================= */

export default function DetailPanel({
  selected,
  incidentEdges = [],
  onSelect,
  onClose,
}) {
  if (!selected) {
    return (
      <aside className="detail-panel">
        <div className="detail-topbar">
          <div className="detail-topbar-title">
            <PanelRight size={16} />
            <span>Node Details</span>
          </div>
        </div>

        <div className="empty-detail">
          <div className="empty-detail-icon">
            <Network size={24} strokeWidth={1.5} />
          </div>

          <h3>No node selected</h3>

          <p>
            Select a node to inspect its content
            and connections.
          </p>
        </div>
      </aside>
    );
  }

  const {
    semanticType = "text",
    raw = {},
    categoryLabel,
  } = selected.data ?? {};

  const Icon = typeIcon[semanticType] ?? FileText;

  const title = getNodeTitle(
    selected,
    semanticType
  );

  const sourceId = getSourceId(raw);

  const isClaim = semanticType === "claim";

  // These are mapping-level explanations.
  // Show them only when inspecting a claim.
  const explanations = isClaim
    ? [
        ...new Set([
          raw.mapping_explanation,
          ...incidentEdges.map((edge) => edge.data?.explanation),
        ].filter(Boolean)),
      ]
    : [];

  const qualifications = isClaim
    ? [
        ...new Set(
          incidentEdges.flatMap(
            (edge) => edge.data?.qualifications ?? []
          )
        ),
      ]
    : [];

  const connectedNodes = [
    ...new Set(
      incidentEdges
        .map((edge) =>
          edge.source === selected.id
            ? edge.target
            : edge.source
        )
        .filter(Boolean)
    ),
  ];

  return (
    <aside className="detail-panel">

      {/* Header */}
      <div className="detail-topbar">
        <div className="detail-topbar-title">
          <PanelRight size={16} />
          <span>Node Details</span>
        </div>

        {onClose && (
          <button
            type="button"
            className="detail-close-btn"
            onClick={onClose}
            aria-label="Close details"
          >
            <X size={17} />
          </button>
        )}
      </div>

      <div className="detail-scroll">

        {/* Overview */}
        <div className="detail-overview">
          <div
            className={`detail-node-icon ${semanticType}`}
          >
            <Icon size={21} strokeWidth={1.8} />
          </div>

          <div className="detail-overview-content">
            <h2 className="detail-node-title">
              {title}
            </h2>

            <div className="detail-node-meta">
              <span
                className={`detail-type-chip ${semanticType}`}
              >
                {categoryLabel ??
                  typeLabels[semanticType] ??
                  semanticType}
              </span>

              <span className="detail-node-kind">
                {isClaim
                  ? "Research claim"
                  : "Evidence node"}
              </span>
            </div>
          </div>
        </div>

        {/* Source Content */}
        <section className="detail-section">
          <div className="detail-section-header">
            <h3>
              {isClaim
                ? "Claim Content"
                : semanticType === "text"
                  ? "Source Context"
                  : "Source Content"}
            </h3>
          </div>

          <SourceContent
            semanticType={semanticType}
            raw={raw}
          />

          {sourceId && (
            <div className="detail-source-location">
              <MapPin size={13} />

              <span className="detail-source-label">
                Source
              </span>

              <span className="detail-source-id">
                {sourceId}
              </span>
            </div>
          )}
        </section>

        {/* Claim-only analysis */}
        {isClaim && explanations.length > 0 && (
          <section className="detail-section">
            <div className="detail-section-header">
              <div className="detail-section-heading">
                <MessageSquareText size={16} />
                <h3>Analysis Explanation</h3>
              </div>
            </div>

            <div className="detail-analysis-list">
              {explanations.map((explanation, index) => (
                <div
                  className="detail-analysis-item"
                  key={index}
                >
                  <p>{explanation}</p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Claim-only qualifications */}
        {isClaim && qualifications.length > 0 && (
          <section className="detail-section">
            <div className="detail-section-header">
              <div className="detail-section-heading">
                <AlertCircle size={16} />
                <h3>Qualifications</h3>
              </div>
            </div>

            <ul className="detail-qualifications">
              {qualifications.map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ul>
          </section>
        )}

        {/* Connections */}
        {connectedNodes.length > 0 && (
          <section className="detail-section">
            <div className="detail-section-header">
              <div className="detail-section-heading">
                <Link2 size={16} />
                <h3>Connections</h3>
              </div>

              <span className="detail-count">
                {connectedNodes.length}
              </span>
            </div>

            <div className="detail-connections">
              {connectedNodes.map((otherId) => {
                const connectedType = otherId
                  .toLowerCase()
                  .startsWith("claim")
                  ? "claim"
                  : "evidence";

                const ConnectedIcon =
                  connectedType === "claim"
                    ? Quote
                    : FileText;

                return (
                  <button
                    type="button"
                    key={otherId}
                    className="detail-connection-card"
                    onClick={() => onSelect?.(otherId)}
                  >
                    <span
                      className={`detail-connection-icon ${connectedType}`}
                    >
                      <ConnectedIcon size={17} />
                    </span>

                    <span className="detail-connection-info">
                      <strong>{otherId}</strong>
                      <span>
                        {connectedType === "claim"
                          ? "Connected claim"
                          : "Connected evidence"}
                      </span>
                    </span>

                    <ChevronRight
                      size={16}
                      className="detail-connection-arrow"
                    />
                  </button>
                );
              })}
            </div>
          </section>
        )}

      </div>
    </aside>
  );
}
