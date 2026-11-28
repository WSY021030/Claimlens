
function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

function sameRecord(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function mergePool(oldPool, newPool, label) {
  const result = { ...asObject(oldPool) };

  for (const [id, record] of Object.entries(asObject(newPool))) {
    if (id in result && !sameRecord(result[id], record)) {
      throw new Error(
        `Conflicting ${label} ID: ${id}. Cannot safely merge.`
      );
    }
    result[id] = record;
  }

  return result;
}

function mergeMapping(oldMapping, newMapping) {
  const oldAnalyses = oldMapping.claim_analyses ?? [];
  const newAnalyses = newMapping.claim_analyses ?? [];

  const byClaim = new Map();

  for (const item of [...oldAnalyses, ...newAnalyses]) {
    const claimId = item.claim_id;

    if (!claimId) {
      throw new Error("Mapping analysis has no claim_id.");
    }

    if (!byClaim.has(claimId)) {
      byClaim.set(claimId, {
        ...item,
        evidence_ids_used: [
          ...new Set(item.evidence_ids_used ?? []),
        ],
      });
      continue;
    }

    const previous = byClaim.get(claimId);

    byClaim.set(claimId, {
      ...previous,
      evidence_ids_used: [
        ...new Set([
          ...(previous.evidence_ids_used ?? []),
          ...(item.evidence_ids_used ?? []),
        ]),
      ],
      explanation:
        previous.explanation || item.explanation,
    });
  }

  return {
    ...oldMapping,
    claim_analyses: [...byClaim.values()],
  };
}

export function mergeAnalysis(previous, incoming) {
  if (!incoming) return previous;
  if (!previous) return structuredClone(incoming);

  if (
    previous.paper_id &&
    incoming.paper_id &&
    previous.paper_id !== incoming.paper_id
  ) {
    throw new Error("Cannot merge analyses from different papers.");
  }

  if (
    previous.paper_revision &&
    incoming.paper_revision &&
    previous.paper_revision !== incoming.paper_revision
  ) {
    throw new Error("Cannot merge different paper revisions.");
  }

  const claim_pool = mergePool(
    previous.claim_pool,
    incoming.claim_pool,
    "claim"
  );

  const evidence_pool = mergePool(
    previous.evidence_pool,
    incoming.evidence_pool,
    "evidence"
  );

  const mappings = { ...asObject(previous.mappings) };

  for (const [id, mapping] of Object.entries(
    asObject(incoming.mappings)
  )) {
    mappings[id] = mappings[id]
      ? mergeMapping(mappings[id], mapping)
      : structuredClone(mapping);
  }

  const mapping_by_claim = {
    ...asObject(previous.mapping_by_claim),
  };

  for (const [claimId, mappingId] of Object.entries(
    asObject(incoming.mapping_by_claim)
  )) {
    if (
      mapping_by_claim[claimId] &&
      mapping_by_claim[claimId] !== mappingId
    ) {
      throw new Error(
        `Claim ${claimId} has conflicting mapping IDs.`
      );
    }

    mapping_by_claim[claimId] = mappingId;
  }

  return {
    ...previous,
    analysis_stage: "mapping",
    claim_pool,
    evidence_pool,
    mappings,
    mapping_by_claim,
    counts: {
      claims: Object.keys(claim_pool).length,
      evidence: Object.keys(evidence_pool).length,
      mappings: Object.keys(mappings).length,
    },
  };
}
