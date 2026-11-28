
/**
 * ClaimLens Paper Highlighter
 *
 * Claim         -> Blue text highlight
 * Text Evidence -> Green text highlight
 * Table Evidence-> Orange cell highlight
 * Figure Evidence-> Purple figure border + caption
 *
 * Supports:
 * 1. Persistent highlights
 * 2. Active graph-node highlights
 * 3. Graph node -> HTML source mapping
 * 4. Multiple evidence nodes referencing the same table
 * 5. DOM-preserving text highlights
 */

const HIGHLIGHTS = {
  claim: "claimlens-claims",
  text: "claimlens-text",
  activeClaim: "claimlens-active-claim",
  activeText: "claimlens-active-text",
};

const STYLE_ID = "claimlens-evidence-highlight-style";

const DOM_CLASSES = [
  "claimlens-table-cell",
  "claimlens-table-fallback",
  "claimlens-figure",
  "claimlens-figure-caption",
  "claimlens-active-cell",
  "claimlens-active-table",
  "claimlens-active-figure",
  "claimlens-active-caption",
];

/* =========================================
   1. Normalize analysis data
   ========================================= */

function payloadOf(analysis) {
  return analysis?.data ?? analysis ?? {};
}

function normalizeKind(raw, fallback = "text") {
  const value = String(
    raw?.kind ??
    raw?.evidence_type ??
    raw?.semantic_type ??
    raw?.type ??
    raw?.source_content?.type ??
    raw?.source_anchor?.selector?.type ??
    fallback
  ).toLowerCase();

  if (value.includes("table") || value === "table_cells") {
    return "table";
  }

  if (value.includes("figure") || value.includes("image")) {
    return "figure";
  }

  if (value.includes("claim")) {
    return "claim";
  }

  if (value.includes("reference")) {
    return "reference";
  }

  return "text";
}

function recordsOf(analysis) {
  const data = payloadOf(analysis);
  const records = [];

  const claims = data.claim_pool ?? {};
  const evidence = data.evidence_pool ?? {};

  for (const [id, raw] of Object.entries(claims)) {
    records.push({
      id,
      kind: "claim",
      raw,
    });
  }

  for (const [id, raw] of Object.entries(evidence)) {
    records.push({
      id,
      kind: normalizeKind(raw),
      raw,
    });
  }

  return records;
}

function findRecord(analysis, id) {
  if (!id) return null;

  return recordsOf(analysis).find(
    (record) =>
      record.id === id ||
      record.raw?.claim_id === id ||
      record.raw?.evidence_id === id
  ) ?? null;
}

/* =========================================
   2. HTML element lookup
   ========================================= */

function getElement(doc, id) {
  if (!doc || !id) return null;

  const element = doc.getElementById(String(id));

  if (element) return element;

  // Fallback for data-source-id elements.
  return Array.from(
    doc.querySelectorAll("[data-source-id]")
  ).find(
    (el) => el.getAttribute("data-source-id") === String(id)
  ) ?? null;
}

function getAnchorElement(doc, raw) {
  return getElement(
    doc,
    raw?.source_anchor?.element_id ??
    raw?.source_element_id
  );
}

/* =========================================
   3. Text -> DOM Range
   ========================================= */

function makeTextRange(doc, raw) {
  const anchor = raw?.source_anchor;
  const selector = anchor?.selector;

  const element = getAnchorElement(doc, raw);

  if (!element) return null;

  const exact =
    selector?.exact ??
    raw?.source_content?.passage ??
    raw?.source_quote;

  if (typeof exact !== "string" || !exact.length) {
    return null;
  }

  const fullText = element.textContent ?? "";

  let start = selector?.start;
  let end = selector?.end;

  const validOffsets =
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    end > start &&
    fullText.slice(start, end) === exact;

  if (!validOffsets) {
    start = fullText.indexOf(exact);

    if (start < 0) return null;

    // Avoid highlighting the wrong occurrence.
    if (fullText.indexOf(exact, start + 1) !== -1) {
      return null;
    }

    end = start + exact.length;
  }

  const view = doc.defaultView;

  if (!view) return null;

  const walker = doc.createTreeWalker(
    element,
    view.NodeFilter.SHOW_TEXT
  );

  let node;
  let offset = 0;

  let startNode = null;
  let endNode = null;

  let startOffset = 0;
  let endOffset = 0;

  while ((node = walker.nextNode())) {
    const length = node.textContent.length;
    const nextOffset = offset + length;

    if (
      !startNode &&
      start >= offset &&
      start < nextOffset
    ) {
      startNode = node;
      startOffset = start - offset;
    }

    if (
      startNode &&
      end <= nextOffset
    ) {
      endNode = node;
      endOffset = end - offset;
      break;
    }

    offset = nextOffset;
  }

  if (!startNode || !endNode) {
    return null;
  }

  const range = doc.createRange();

  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);

  // Final verification.
  if (range.toString() !== exact) {
    return null;
  }

  return range;
}

/* =========================================
   4. Table evidence lookup
   ========================================= */

function getTableCells(doc, raw) {
  const selector = raw?.source_anchor?.selector;

  const ids =
    selector?.cell_ids ??
    raw?.source_content?.cell_ids ??
    [];

  if (!Array.isArray(ids)) {
    return [];
  }

  return ids
    .map((id) => getElement(doc, id))
    .filter(Boolean);
}

function getTableElement(doc, raw) {
  const element = getAnchorElement(doc, raw);

  if (!element) return null;

  if (element.matches('figure[data-kind="table"]')) {
    return element;
  }

  return (
    element.closest('figure[data-kind="table"]') ??
    element
  );
}

/* =========================================
   5. Figure evidence lookup
   ========================================= */

function getFigureElement(doc, raw) {
  const element = getAnchorElement(doc, raw);

  if (!element) return null;

  if (element.matches("figure")) {
    return element;
  }

  return element.closest("figure") ?? element;
}

/* =========================================
   6. CSS Custom Highlight API
   ========================================= */

function setRanges(doc, name, ranges) {
  const view = doc?.defaultView;

  const registry = view?.CSS?.highlights;
  const HighlightClass = view?.Highlight;

  if (!registry || !HighlightClass) {
    return false;
  }

  registry.delete(name);

  if (ranges.length > 0) {
    registry.set(
      name,
      new HighlightClass(...ranges)
    );
  }

  return true;
}

function clearActiveHighlights(doc) {
  if (!doc) return;

  setRanges(doc, HIGHLIGHTS.activeClaim, []);
  setRanges(doc, HIGHLIGHTS.activeText, []);

  const classes = [
    "claimlens-active-cell",
    "claimlens-active-table",
    "claimlens-active-figure",
    "claimlens-active-caption",
  ];

  for (const className of classes) {
    doc
      .querySelectorAll(`.${className}`)
      .forEach((element) => {
        element.classList.remove(className);
      });
  }
}

/* =========================================
   7. Clear highlights
   ========================================= */

export function clearPaperHighlights(doc) {
  if (!doc) return;

  const registry = doc.defaultView?.CSS?.highlights;

  if (registry) {
    Object.values(HIGHLIGHTS).forEach((name) => {
      registry.delete(name);
    });
  }

  for (const className of DOM_CLASSES) {
    doc
      .querySelectorAll(`.${className}`)
      .forEach((element) => {
        element.classList.remove(className);
      });
  }
}

/**
 * Backward-compatible function.
 * Only removes persistent claim highlights.
 */
export function clearClaimHighlights(doc) {
  doc?.defaultView?.CSS?.highlights?.delete(
    HIGHLIGHTS.claim
  );
}

/* =========================================
   8. Persistent highlights
   ========================================= */

export function highlightPaper(
  doc,
  analysis,
  { showClaims = true, showEvidence = true } = {}
) {
  if (!doc) {
    return {
      success: 0,
      failed: 0,
      failedIds: [],
      error: "Document unavailable",
    };
  }

  clearPaperHighlights(doc);
  installPaperHighlightStyles(doc);

  const records = recordsOf(analysis);

  const claimRanges = [];
  const textRanges = [];

  const failedIds = [];

  let tableCount = 0;
  let figureCount = 0;
  let fallbackTableCount = 0;

  for (const record of records) {
    const { id, kind, raw } = record;

    if (
      raw?.source_status &&
      raw.source_status !== "located"
    ) {
      failedIds.push(id);
      continue;
    }

    /* Claim */

    if (kind === "claim") {
      if (!showClaims) continue;

      const range = makeTextRange(doc, raw);

      if (range) {
        claimRanges.push(range);
      } else {
        failedIds.push(id);
      }

      continue;
    }

    /* Text Evidence */

    if (kind === "text") {
      if (!showEvidence) continue;

      const range = makeTextRange(doc, raw);

      if (range) {
        textRanges.push(range);
      } else {
        failedIds.push(id);
      }

      continue;
    }

    /* Table Evidence */

    if (kind === "table") {
      if (!showEvidence) continue;

      const cells = getTableCells(doc, raw);

      if (cells.length > 0) {
        cells.forEach((cell) => {
          cell.classList.add(
            "claimlens-table-cell"
          );
        });

        tableCount++;
      } else {
        // No precise cells: highlight the container.
        const table = getTableElement(doc, raw);

        if (table) {
          table.classList.add(
            "claimlens-table-fallback"
          );

          fallbackTableCount++;
        } else {
          failedIds.push(id);
        }
      }

      continue;
    }

    /* Figure Evidence */

    if (kind === "figure") {
      if (!showEvidence) continue;

      const figure = getFigureElement(doc, raw);

      if (!figure) {
        failedIds.push(id);
        continue;
      }

      figure.classList.add(
        "claimlens-figure"
      );

      const caption = figure.querySelector(
        "figcaption"
      );

      caption?.classList.add(
        "claimlens-figure-caption"
      );

      figureCount++;

      continue;
    }
  }

  setRanges(
    doc,
    HIGHLIGHTS.claim,
    claimRanges
  );

  setRanges(
    doc,
    HIGHLIGHTS.text,
    textRanges
  );

  const success =
    claimRanges.length +
    textRanges.length +
    tableCount +
    figureCount +
    fallbackTableCount;

  return {
    success,
    failed: failedIds.length,
    failedIds,
    claims: claimRanges.length,
    texts: textRanges.length,
    tables: tableCount,
    fallbackTables: fallbackTableCount,
    figures: figureCount,
  };
}

/**
 * Backward-compatible API:
 * highlight only claims.
 */
export function highlightClaims(doc, analysis) {
  if (!doc) {
    return {
      success: 0,
      failed: 0,
      failedIds: [],
    };
  }

  clearClaimHighlights(doc);
  installPaperHighlightStyles(doc);

  const claims = Object.values(
    payloadOf(analysis)?.claim_pool ?? {}
  );

  const ranges = [];
  const failedIds = [];

  for (const claim of claims) {
    if (
      claim?.source_status &&
      claim.source_status !== "located"
    ) {
      failedIds.push(claim.claim_id);
      continue;
    }

    const range = makeTextRange(doc, claim);

    if (range) {
      ranges.push(range);
    } else {
      failedIds.push(claim.claim_id);
    }
  }

  setRanges(doc, HIGHLIGHTS.claim, ranges);

  return {
    success: ranges.length,
    failed: failedIds.length,
    failedIds,
  };
}

/* =========================================
   9. Graph selection -> Paper focus
   ========================================= */

function scrollToTarget(target) {
  if (!target) return;

  const element =
    target.nodeType === 1
      ? target
      : target.startContainer?.nodeType === 1
        ? target.startContainer
        : target.startContainer?.parentElement;

  element?.scrollIntoView({
    behavior: "smooth",
    block: "center",
    inline: "nearest",
  });
}

export function focusPaperNode(
  doc,
  analysis,
  selectedId,
  { scroll = true } = {}
) {
  if (!doc) return false;

  // Only remove active highlights.
  // Persistent highlights remain visible.
  clearActiveHighlights(doc);

  if (!selectedId) return false;

  const record = findRecord(
    analysis,
    selectedId
  );

  if (!record) {
    // Support direct HTML element IDs.
    const element = getElement(
      doc,
      selectedId
    );

    if (element && scroll) {
      scrollToTarget(element);
    }

    return Boolean(element);
  }

  const { kind, raw } = record;

  let target = null;

  /* Claim */

  if (kind === "claim") {
    const range = makeTextRange(doc, raw);

    if (range) {
      setRanges(
        doc,
        HIGHLIGHTS.activeClaim,
        [range]
      );

      target = range;
    } else {
      target = getAnchorElement(doc, raw);
    }
  }

  /* Text Evidence */

  else if (kind === "text") {
    const range = makeTextRange(doc, raw);

    if (range) {
      setRanges(
        doc,
        HIGHLIGHTS.activeText,
        [range]
      );

      target = range;
    } else {
      target = getAnchorElement(doc, raw);
    }
  }

  /* Table Evidence */

  else if (kind === "table") {
    const cells = getTableCells(doc, raw);

    if (cells.length > 0) {
      cells.forEach((cell) => {
        cell.classList.add(
          "claimlens-active-cell"
        );
      });

      target = cells[0];
    } else {
      const table = getTableElement(doc, raw);

      if (table) {
        table.classList.add(
          "claimlens-active-table"
        );

        target = table;
      }
    }
  }

  /* Figure Evidence */

  else if (kind === "figure") {
    const figure = getFigureElement(doc, raw);

    if (figure) {
      figure.classList.add(
        "claimlens-active-figure"
      );

      figure
        .querySelector("figcaption")
        ?.classList.add(
          "claimlens-active-caption"
        );

      target = figure;
    }
  }

  /* Reference or other types */

  else {
    target = getAnchorElement(doc, raw);
  }

  if (target && scroll) {
    scrollToTarget(target);
  }

  return Boolean(target);
}

/* =========================================
   10. Inject highlight styles into iframe
   ========================================= */

export function installPaperHighlightStyles(doc) {
  if (!doc?.head) return;

  if (doc.getElementById(STYLE_ID)) {
    return;
  }

  const style = doc.createElement("style");

  style.id = STYLE_ID;

  style.textContent = `

    /* -------------------------------
       Claim: Blue
       ------------------------------- */

    ::highlight(claimlens-claims) {
      background-color: rgba(59, 130, 246, 0.22);
      color: inherit;
    }

    ::highlight(claimlens-active-claim) {
      background-color: rgba(59, 130, 246, 0.48);
      color: inherit;
      text-decoration: underline;
      text-decoration-color: #3b82f6;
    }

    /* -------------------------------
       Text Evidence: Green
       ------------------------------- */

    ::highlight(claimlens-text) {
      background-color: rgba(54, 185, 133, 0.27);
      color: inherit;
    }

    ::highlight(claimlens-active-text) {
      background-color: rgba(54, 185, 133, 0.53);
      color: inherit;
      text-decoration: underline;
      text-decoration-color: #26a574;
    }

    /* -------------------------------
       Table Evidence: Orange
       ------------------------------- */

    .claimlens-table-cell {
      background-color: rgba(
        245, 158, 56, 0.22
      ) !important;

      box-shadow:
        inset 0 0 0 1px
        rgba(245, 158, 56, 0.3);

      transition:
        background-color 0.2s ease,
        box-shadow 0.2s ease;
    }

    .claimlens-active-cell {
      background-color: rgba(
        245, 158, 56, 0.50
      ) !important;

      box-shadow:
        inset 0 0 0 2px
        #f59e38 !important;
    }

    /* Fallback when exact cells are unavailable */

    .claimlens-table-fallback {
      outline: 2px solid
        rgba(245, 158, 56, 0.65);

      outline-offset: 3px;
      border-radius: 5px;
    }

    .claimlens-active-table {
      outline: 3px solid
        #f59e38 !important;

      outline-offset: 4px;
    }

    /* -------------------------------
       Figure Evidence: Purple
       ------------------------------- */

    figure.claimlens-figure {
      border: 2px solid
        rgba(166, 106, 245, 0.70) !important;

      border-radius: 7px;

      background-color:
        rgba(166, 106, 245, 0.035);

      transition:
        border-color 0.2s ease,
        box-shadow 0.2s ease;
    }

    .claimlens-figure-caption {
      background-color:
        rgba(166, 106, 245, 0.13);

      border-radius: 4px;
      padding: 5px;
    }

    figure.claimlens-active-figure {
      border-color: #a66af5 !important;

      box-shadow:
        0 0 0 3px
        rgba(166, 106, 245, 0.22);
    }

    .claimlens-active-caption {
      background-color:
        rgba(166, 106, 245, 0.28) !important;
    }

    /* -------------------------------
       Shared behavior
       ------------------------------- */

    .claimlens-table-cell,
    .claimlens-table-fallback,
    .claimlens-figure {
      scroll-margin-top: 100px;
    }

  `;

  doc.head.appendChild(style);
}
