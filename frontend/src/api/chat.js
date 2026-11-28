/** Unified chat API. Only the optional canonical segments change the entry mode. */
import { prepareClaimSelection } from "./claimOnly.js";

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.error?.message || (typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail ?? `HTTP ${response.status}`)));
    error.status = response.status;
    throw error;
  }
  return body.data ?? body;
}

export function submitChat(paperId, payload, signal) {
  return requestJson(`/api/papers/${encodeURIComponent(paperId)}/chat`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload), signal,
  });
}
export function getChatTaskStatus(taskId, signal) {
  return requestJson(`/api/tasks/${encodeURIComponent(taskId)}`, { signal });
}
export function getChatResult(paperId, taskId, signal) {
  return requestJson(`/api/papers/${encodeURIComponent(paperId)}/chat?task_id=${encodeURIComponent(taskId)}`, { signal });
}
export async function chatTaskId(paperId, requestId) {
  const bytes = new TextEncoder().encode(`chat:${paperId}:${requestId}`);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("").slice(0, 20);
}
export async function waitForChatTask(taskId, signal) {
  while (!signal?.aborted) {
    const task = await getChatTaskStatus(taskId, signal);
    if (["completed", "partial"].includes(task.state)) return task;
    if (!["queued", "running"].includes(task.state)) {
      const error = new Error(task.message || task.error_code || `Chat task ${task.state}`);
      error.terminal = true;
      throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw new DOMException("Aborted", "AbortError");
}

export async function buildChatSegments(paperId, revision, contexts, signal) {
  const segments = [];
  for (const context of contexts) {
    if (context.paper_id !== paperId || context.paper_revision !== revision) throw new Error("The selected paper revision changed.");
    const scope = await prepareClaimSelection(paperId, revision, context.selection, signal);
    segments.push(...scope.segments);
    for (const elementId of scope.element_ids) {
      const data = await requestJson(`/api/papers/${encodeURIComponent(paperId)}/elements/${encodeURIComponent(elementId)}?paper_revision=${encodeURIComponent(revision)}`, { signal });
      const element = data.element;
      if (element?.kind !== "paragraph" || !element.text) throw new Error(`Not a selectable paragraph: ${elementId}`);
      segments.push({ element_id: elementId, start: 0, end: Array.from(element.text).length, exact: element.text });
    }
  }
  const unique = [...new Map(segments.map(s => [`${s.element_id}:${s.start}:${s.end}`, s])).values()];
  unique.sort((a, b) => a.element_id.localeCompare(b.element_id) || a.start - b.start);
  if (unique.length > 12 || unique.reduce((n, s) => n + Array.from(s.exact).length, 0) > 16000) throw new Error("Selection exceeds the Chat limit.");
  for (let i = 1; i < unique.length; i++) {
    if (unique[i].element_id === unique[i-1].element_id && unique[i].start < unique[i-1].end) throw new Error("Selected text contexts overlap.");
  }
  return unique;
}
