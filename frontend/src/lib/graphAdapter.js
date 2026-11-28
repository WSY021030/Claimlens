
const categoryMeta = {
  claim: { label: "Claim" },
  text: { label: "Evidence (text)" },
  figure: { label: "Figure" },
  table: { label: "Table" },
  reference: { label: "Reference" },
};

function asText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function truncate(value, maxLength = 220) {
  const text = asText(value).replace(/\s+/g, " ");
  return text.length > maxLength
    ? `${text.slice(0, maxLength - 1)}…`
    : text;
}

function getSemanticType(raw, isClaim) {
  if (isClaim) return "claim";

  const kind = String(raw?.kind ?? "").toLowerCase();

  if (kind === "table") return "table";
  if (kind === "figure") return "figure";
  if (kind === "reference") return "reference";

  return "text";
}

function getNodeContent(id, semanticType, raw) {
  const content = raw?.source_content ?? {};

  if (semanticType === "claim") {
    return {
      title: id,
      subtitle: truncate(
        raw?.source_quote ??
        raw?.model_quote ??
        raw?.text ??
        "Scientific claim"
      ),
      meta: raw?.type ?? "Claim",
    };
  }

  if (semanticType === "table") {
    const table = content.table ?? {};

    const caption =
      asText(table.caption) ||
      asText(content.caption) ||
      asText(raw?.caption);

    const selectedRows = table.selected_rows ?? [];
    const rowText = selectedRows
      .map((row) => asText(row.text))
      .filter(Boolean)
      .join(" ");

    return {
      title: table.label || content.label || "Table Evidence",
      subtitle: truncate(
        rowText || caption || "Table evidence"
      ),
      meta: id,
    };
  }

  if (semanticType === "figure") {
    const figure = content.figure ?? {};

    return {
      title:
        figure.label ||
        content.label ||
        "Figure Evidence",
      subtitle: truncate(
        figure.caption ??
        content.caption ??
        raw?.caption ??
        raw?.source_quote ??
        "Figure evidence"
      ),
      meta: id,
    };
  }

  if (semanticType === "reference") {
    return {
      title: "Reference",
      subtitle: truncate(
        raw?.source_quote ??
        content.text ??
        raw?.text ??
        "Reference evidence"
      ),
      meta: id,
    };
  }

  return {
    title: id,
    subtitle: truncate(
      content.passage ??
      raw?.source_quote ??
      raw?.text ??
      "Text evidence"
    ),
    meta: "Text Evidence",
  };
}

export function analysisToGraph(analysis) {
  const empty = { nodes: [], edges: [] };

  if (!analysis) return empty;

  const payload = analysis.data ?? analysis;

  const claims = payload.claim_pool ?? {};
  const evidence = payload.evidence_pool ?? {};

  // Supports the new multi-mapping format.
  // Also supports the previous single-mapping response.
  const mappings =
    payload.mappings &&
    Object.keys(payload.mappings).length > 0
      ? Object.values(payload.mappings)
      : payload.mapping
        ? [payload.mapping]
        : [];

  const nodes = [];
  const edges = [];

  const nodeIds = new Set();
  const edgeIds = new Set();

  const claimMappingIds = new Map();
  const claimExplanations = new Map();

  // Collect mapping metadata for Claim detail panels.
  for (const mapping of mappings) {
    if (!mapping) continue;

    const mappingId = mapping.mapping_id;

    for (const item of mapping.claim_analyses ?? []) {
      if (!item?.claim_id) continue;

      claimMappingIds.set(item.claim_id, mappingId);

      if (item.explanation) {
        claimExplanations.set(
          item.claim_id,
          item.explanation
        );
      }
    }
  }

  function addNode(id, isClaim = false, mappingId = null) {
    if (!id || nodeIds.has(id)) return;

    const raw = isClaim ? claims[id] : evidence[id];

    // Do not create placeholder Evidence nodes for
    // missing or unavailable evidence records.
    if (!isClaim && !raw) return;

    const semanticType = getSemanticType(raw, isClaim);
    const content = getNodeContent(id, semanticType, raw);

    const resolvedMappingId = isClaim
      ? claimMappingIds.get(id) ?? mappingId
      : mappingId;

    const nodeRaw = isClaim
      ? {
          ...(raw ?? { claim_id: id }),
          mapping_explanation:
            claimExplanations.get(id) ?? null,
        }
      : raw;

    nodeIds.add(id);

    nodes.push({
      id,
      type: "semanticNode",
      position: { x: 0, y: 0 },
      data: {
        semanticType,
        title: content.title,
        subtitle: content.subtitle,
        meta: content.meta,
        categoryLabel: categoryMeta[semanticType].label,
        claimType: isClaim
          ? raw?.type ?? "assertion"
          : undefined,

        raw: nodeRaw,
        mappingId: resolvedMappingId,
      },
    });
  }

  // =====================================================
  // Stage 0: Always create Claim nodes
  // =====================================================

  for (const claimId of Object.keys(claims)) {
    addNode(claimId, true);
  }

  // =====================================================
  // Stage 1: Add Mapping connections when available
  // =====================================================

  for (const mapping of mappings) {
    if (!mapping) continue;

    const mappingId =
      mapping.mapping_id ??
      payload.mapping_id ??
      "mapping";

    for (const claimId of mapping.target_claim_ids ?? []) {
      addNode(claimId, true, mappingId);
    }

    for (const item of mapping.claim_analyses ?? []) {
      const claimId = item.claim_id;

      if (!claimId) continue;

      addNode(claimId, true, mappingId);

      const recordedRelations = new Map(
        (item.evidence_relations ?? []).map((relation) => [
          relation.evidence_id,
          relation,
        ])
      );

      for (const evidenceId of item.evidence_ids_used ?? []) {
        if (!evidence[evidenceId]) continue;

        const recordedRelation = recordedRelations.get(evidenceId);

        addNode(evidenceId, false, mappingId);

        const edgeId =
          `${mappingId}-${claimId}-${evidenceId}`;

        if (edgeIds.has(edgeId)) continue;
        edgeIds.add(edgeId);

        edges.push({
          id: edgeId,
          source: claimId,
          target: evidenceId,
          type: "smoothstep",
          data: {
            mappingId,
            relation: recordedRelation?.relation ?? "mapped evidence",
            explanation: recordedRelation?.explanation ?? item.explanation ?? "",
            mappingExplanation: item.explanation ?? "",
            qualifications: item.qualifications ?? [],
            sourcePartsUsed: recordedRelation?.source_parts_used ?? [],
            evidenceId,
            claimId,
          },
        });
      }
    }
  }

  // Explicitly cited, independent Evidence does not imply Claim support.
  for (const evidenceId of payload.standalone_evidence_ids ?? []) {
    addNode(evidenceId, false);
  }
  return { nodes, edges };
}
