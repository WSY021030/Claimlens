
// const API_BASE = "http://localhost:8000";
const API_BASE = window.location.origin;


async function request(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, options);
  const json = await response.json();

  if (!response.ok) {
    const error = new Error(
      json.error?.message || `HTTP ${response.status}`
    );
    error.code = json.error?.code;
    throw error;
  }

  return json.data;
}

export function getCanonicalPaper(paperId, signal) {
  return request(
    `/api/papers/${encodeURIComponent(paperId)}?include_content=true`,
    { signal }
  );
}

export function toApiSelection(selection) {
  if (selection?.type === "element") {
    if (!selection.elementIds?.length) {
      throw new Error("No elements selected");
    }

    return {
      type: "elements",
      element_ids: selection.elementIds
    };
  }

  if (selection?.type === "text") {
    if (!selection.text || !selection.elementIds?.length) {
      throw new Error("Invalid text selection");
    }

    // Current mock supports text within one paragraph.
    if (selection.elementIds.length !== 1) {
      throw new Error(
        "Text selection across multiple paragraphs is not supported yet"
      );
    }

    return {
      type: "text",
      text: selection.text,
      element_ids: selection.elementIds
    };
  }

  throw new Error("Unsupported selection type");
}



export const ANALYSIS_OPERATIONS = {
  CLAIMS: "selected_claims",
  MAPPING: "claim_evidence_mapping",
};

export function analyzeSelection(
  paperId,
  paperRevision,
  selection,
  operation = ANALYSIS_OPERATIONS.CLAIMS
) {
  return request(
    `/api/papers/${encodeURIComponent(paperId)}/analyze`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        operation,
        paper_revision: paperRevision,
        selection: toApiSelection(selection),
        options: {
          question_limit_usd: 0.5,
        },
        client_request_id: crypto.randomUUID(),
      }),
    }
  );
}



export function getTaskStatus(taskId, signal) {
  return request(
    `/api/tasks/${encodeURIComponent(taskId)}`,
    { signal }
  );
}

export function getAnalysisResult(paperId, taskId, signal) {
  return request(
    `/api/papers/${encodeURIComponent(paperId)}/analysis` +
    `?task_id=${encodeURIComponent(taskId)}&view=full`,
    { signal }
  );
}
