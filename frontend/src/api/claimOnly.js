
const API_BASE = "/api";

async function request(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, options);
  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    const detail = body.detail;
    const message =
      body.error?.message ||
      (typeof detail === "string"
        ? detail
        : detail
          ? JSON.stringify(detail)
          : `HTTP ${response.status}`);

    const error = new Error(message);
    error.code = body.error?.code || body.code;
    error.status = response.status;
    throw error;
  }

  return body.data ?? body;
}

function codePointLength(text) {
  return Array.from(text).length;
}

async function readParagraph(paperId, paperRevision, elementId, signal) {
  const path =
    `/papers/${encodeURIComponent(paperId)}` +
    `/elements/${encodeURIComponent(elementId)}` +
    `?paper_revision=${encodeURIComponent(paperRevision)}`;

  const data = await request(path, { signal });
  const element = data.element;

  if (element?.kind !== "paragraph" ||
      typeof element.text !== "string") {
    throw new Error(
      `Selected element is not a paragraph: ${elementId}`
    );
  }

  return element.text;
}

export async function prepareClaimSelection(
  paperId,
  paperRevision,
  selection,
  signal
) {
  if (selection?.type === "element") {
    const ids = [...new Set(selection.elementIds || [])];

    if (!ids.length || ids.length > 12) {
      throw new Error("Select between 1 and 12 paragraphs.");
    }

    return {
      element_ids: ids,
      segments: [],
    };
  }

  if (selection?.type !== "text") {
    throw new Error("Unsupported paper selection.");
  }

  const sourceSegments = selection.segments || [];

  if (!sourceSegments.length || sourceSegments.length > 12) {
    throw new Error("Select between 1 and 12 text spans.");
  }

  const segments = [];

  for (const item of sourceSegments) {
    const elementId = item.sourceId;
    const exact = item.text;

    if (!elementId || typeof exact !== "string" || !exact.trim()) {
      throw new Error("Invalid selected text.");
    }

    const canonical = await readParagraph(
      paperId,
      paperRevision,
      elementId,
      signal
    );

    const index = canonical.indexOf(exact);

    if (index < 0) {
      throw new Error(
        `Selected text does not exactly match ${elementId}. ` +
        "Refresh the paper and select the text again."
      );
    }

    if (canonical.indexOf(exact, index + 1) !== -1) {
      throw new Error(
        `Ambiguous text selection in ${elementId}. ` +
        "Please select a longer, unique passage."
      );
    }

    const start = codePointLength(canonical.slice(0, index));

    segments.push({
      element_id: elementId,
      start,
      end: start + codePointLength(exact),
      exact,
    });
  }

  return {
    element_ids: [],
    segments,
  };
}

export function submitClaimExtraction(
  paperId,
  paperRevision,
  scope,
  clientRequestId,
  confirmSpend = false,
  signal
) {
  return request(
    `/papers/${encodeURIComponent(paperId)}/claims/extract`,
    {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        client_request_id: clientRequestId,
        paper_revision: paperRevision,
        element_ids: scope.element_ids,
        segments: scope.segments,
        question_limit_usd: 0.50,
        confirm_spend: confirmSpend,
      }),
    }
  );
}

export async function waitForClaimTask(
  taskId,
  signal,
  onStatus
) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (signal?.aborted) {
      throw new Error("Claim extraction cancelled.");
    }

    const task = await request(
      `/tasks/${encodeURIComponent(taskId)}`,
      { signal }
    );

    onStatus?.(task.state);

    if (task.state === "completed" ||
        task.state === "partial") {
      return task;
    }

    if (task.state === "failed" ||
        task.state === "needs_reconciliation") {
      throw new Error(
        task.message ||
        task.error_code ||
        `Claim extraction ${task.state}.`
      );
    }

    if (!["queued", "running"].includes(task.state)) {
      throw new Error(`Unexpected task state: ${task.state}`);
    }

    await new Promise((resolve) => setTimeout(resolve, 2000));
  }

  throw new Error(
    "Claim extraction is still pending. Check the task status."
  );
}


export async function loadSavedClaims(
  paperId,
  paperRevision,
  signal
) {
  const base =
    `/papers/${encodeURIComponent(paperId)}`;

  const claimPool = {};
  let offset = 0;
  let snapshotId = null;

  while (true) {
    const params = new URLSearchParams({
      offset: String(offset),
      limit: "100",
    });

    if (snapshotId) {
      params.set("snapshot_id", snapshotId);
    }

    const page = await request(
      `${base}/claims?${params.toString()}`,
      { signal }
    );

    if (page.paper_revision !== paperRevision) {
      throw new Error(
        "Paper revision changed. Refresh the reader."
      );
    }

    snapshotId = page.snapshot_id;

    if (!snapshotId) {
      throw new Error("Missing saved analysis snapshot.");
    }

    const items = page.items ?? [];

    // Fetch full Claim records in small batches.
    for (let i = 0; i < items.length; i += 8) {
      const batch = await Promise.all(
        items.slice(i, i + 8).map(async (item) => {
          const detail = await request(
            `${base}/claims/${encodeURIComponent(item.claim_id)}` +
            `?snapshot_id=${encodeURIComponent(snapshotId)}`,
            { signal }
          );

          const claim = detail.claim;

          if (
            !claim ||
            claim.claim_id !== item.claim_id ||
            typeof claim.text !== "string"
          ) {
            throw new Error(
              `Invalid saved Claim: ${item.claim_id}`
            );
          }

          return {
            ...claim,
            source_quote: claim.text,
          };
        })
      );

      for (const claim of batch) {
        claimPool[claim.claim_id] = claim;
      }
    }

    if (!page.page?.has_more) {
      break;
    }

    const nextOffset = page.page.next_offset;

    if (
      !Number.isInteger(nextOffset) ||
      nextOffset <= offset
    ) {
      throw new Error("Invalid Claim pagination.");
    }

    offset = nextOffset;
  }

  return claimPool;
}
