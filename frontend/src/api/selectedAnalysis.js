/** Live selected-analysis API. No mock endpoint or whole-analysis JSON download. */
import { prepareClaimSelection, waitForClaimTask } from "./claimOnly.js";

async function getData(path, signal) {
  const response = await fetch(`/api${path}`, { signal });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload.error?.message ||
      (typeof payload.detail === "string" ? payload.detail : `HTTP ${response.status}`);
    const error = new Error(message);
    error.code = payload.error?.code;
    error.status = response.status;
    throw error;
  }
  return payload.data ?? payload;
}

async function postAnalysis(paperId, revision, scope, requestId, confirmSpend, signal) {
  const response = await fetch(
    `/api/papers/${encodeURIComponent(paperId)}/analyze/selection`,
    {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_request_id: requestId,
        paper_revision: revision,
        element_ids: scope.element_ids,
        segments: scope.segments,
        question_limit_usd: 0.5,
        confirm_spend: confirmSpend,
      }),
    }
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error?.message ||
      (typeof payload.detail === "string" ? payload.detail : `HTTP ${response.status}`));
    error.code = payload.error?.code;
    error.status = response.status;
    throw error;
  }
  return payload.data ?? payload;
}

/** Submit only the existing Claims -> Evidence -> Mapping workflow. */
export async function runSelectedAnalysis(paperId, revision, selection, signal, onStatus) {
  const scope = await prepareClaimSelection(paperId, revision, selection, signal);
  const requestId = crypto.randomUUID();
  let task;
  try {
    task = await postAnalysis(paperId, revision, scope, requestId, false, signal);
  } catch (error) {
    if (error.code !== "SPEND_CONFIRMATION_REQUIRED") throw error;
    const approved = window.confirm(
      "Run full Analysis (Claims, Evidence & Mapping)?\n\n" +
      "Maximum task budget: $0.50.\n" +
      "Saved Claims and Evidence will be reused where available."
    );
    if (!approved) return null;
    task = await postAnalysis(paperId, revision, scope, requestId, true, signal);
  }
  onStatus?.(task.state);
  return waitForClaimTask(task.task_id, signal, onStatus);
}

function normalizeEvidence(details, highlight) {
  const content = details.content ?? {};
  return {
    evidence_id: details.evidence_id,
    kind: details.kind,
    source_element_id: details.source_element_id,
    source_status: details.source_status,
    source_anchor: highlight?.source_anchor ?? details.source_anchor,
    source_asset_id: highlight?.source_asset_id,
    source_quote: content.source_text ?? "",
    description: details.preview?.text || content.visual_observation || "",
    source_parts_used: details.source_parts_used ?? [],
    source_content: {
      passage: content.source_text ?? "",
      context: content.source_context ?? "",
      caption: content.caption ?? "",
      visual_observation: content.visual_observation ?? "",
      table: content.table ?? {},
    },
  };
}

/**
 * Read ONLY the saved Mapping adopted by each requested Claim.
 * The backend's display.edges provides the recorded relations and evidence IDs.
 */
export async function loadMappedAnalysis(paperId, revision, claimIds, signal, mappingPins = null) {
  const base = `/papers/${encodeURIComponent(paperId)}`;
  const claimPool = {};
  const evidencePool = {};
  const mappings = {};
  const mappingByClaim = {};
  const uniqueIds = [...new Set(claimIds ?? [])];
  let snapshotId = null;

  for (const claimId of uniqueIds) {
    const params = new URLSearchParams({ evidence_limit: "100" });
    if (snapshotId) params.set("snapshot_id", snapshotId);
    const pinnedId = mappingPins?.[claimId];
    if (pinnedId) params.set("mapping_id", pinnedId);
    const detail = await getData(
      `${base}/claims/${encodeURIComponent(claimId)}?${params.toString()}`,
      signal
    );
    if (detail.paper_revision !== revision) {
      throw new Error("Paper revision changed during Mapping read.");
    }
    snapshotId = detail.snapshot_id;
    const claim = detail.claim;
    if (!claim || claim.claim_id !== claimId) {
      throw new Error(`Claim is missing from the saved analysis: ${claimId}`);
    }
    claimPool[claimId] = { ...claim, source_quote: claim.text };

    if (mappingPins !== null && !pinnedId) continue;
    if (detail.mapping_status !== "available" || !detail.mapping || !detail.display) {
      if (pinnedId) throw new Error(`Saved Mapping is unavailable: ${pinnedId}`);
      continue;
    }
    if (pinnedId && detail.mapping.mapping_id !== pinnedId) {
      throw new Error(`Saved Mapping version mismatch: ${pinnedId}`);
    }

    const mapping = detail.mapping;
    const mappingId = mapping.mapping_id;
    const display = {
      edges: [...(detail.display.edges ?? [])],
      evidence_highlights: [...(detail.display.evidence_highlights ?? [])],
    };
    let nextUrl = detail.next_evidence_url;
    while (nextUrl) {
      if (!nextUrl.startsWith(`/api${base}/claims/`)) {
        throw new Error("Invalid saved Mapping pagination URL.");
      }
      const nextPage = await getData(nextUrl.slice(4), signal);
      if (nextPage.snapshot_id !== snapshotId) {
        throw new Error("Saved Mapping changed while it was being read.");
      }
      display.edges.push(...(nextPage.display?.edges ?? []));
      display.evidence_highlights.push(...(nextPage.display?.evidence_highlights ?? []));
      nextUrl = nextPage.next_evidence_url;
    }
    const adoptedIds = [...new Set(mapping.evidence_ids_used ?? [])];
    const relationRows = display.edges.map((edge) => ({
      evidence_id: edge.from,
      relation: edge.relation,
      explanation: edge.explanation,
      source_parts_used: edge.source_parts_used ?? [],
      relation_status: edge.relation_status,
    }));

    // Never infer support or contradiction from Claim text or pooled candidates.
    mappings[mappingId] = {
      mapping_id: mappingId,
      target_claim_ids: [claimId],
      claim_analyses: [{
        claim_id: claimId,
        explanation: mapping.explanation,
        qualifications: mapping.qualifications ?? [],
        material_status: mapping.material_status,
        evidence_ids_used: adoptedIds,
        evidence_relations: relationRows,
      }],
    };
    mappingByClaim[claimId] = mappingId;

    const highlights = new Map((display.evidence_highlights ?? []).map(
      (row) => [row.evidence_id, row]
    ));
    for (const evidenceId of adoptedIds) {
      if (evidencePool[evidenceId]) continue;
      const params = new URLSearchParams({
        claim_id: claimId,
        mapping_id: mappingId,
        snapshot_id: snapshotId,
      });
      const evidenceDetail = await getData(
        `${base}/evidence/${encodeURIComponent(evidenceId)}?${params.toString()}`,
        signal
      );
      evidencePool[evidenceId] = normalizeEvidence(
        evidenceDetail, highlights.get(evidenceId)
      );
    }
  }

  return {
    paper_id: paperId,
    paper_revision: revision,
    analysis_stage: "mapping",
    claim_pool: claimPool,
    evidence_pool: evidencePool,
    mappings,
    mapping_by_claim: mappingByClaim,
  };
}

/** Read the durable per-paper selection receipt. This never submits a task. */
export function loadReaderWorkspace(paperId, revision, signal) {
  const params = new URLSearchParams({ paper_revision: revision });
  return getData(`/papers/${encodeURIComponent(paperId)}/workspace?${params}`, signal);
}

/** Load only direct Evidence cited by a Chat answer, with no invented relations. */
export async function loadStandaloneEvidence(paperId, revision, ids, signal) {
  const pool = {};
  let snapshot = null;
  for (const eid of [...new Set(ids ?? [])]) {
    const params = new URLSearchParams();
    if (snapshot) params.set("snapshot_id", snapshot);
    const detail = await getData(`/papers/${encodeURIComponent(paperId)}/evidence/${encodeURIComponent(eid)}?${params}`, signal);
    if (detail.paper_revision !== revision || detail.evidence_id !== eid) throw new Error("Saved Evidence identity changed.");
    snapshot = detail.snapshot_id;
    pool[eid] = normalizeEvidence(detail, null);
  }
  return pool;
}
