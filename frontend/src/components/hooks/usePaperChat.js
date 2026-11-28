import { useEffect, useRef, useState } from "react";
import { submitChat, getChatResult, waitForChatTask, chatTaskId, buildChatSegments } from "../../api/chat.js";

const WELCOME = { id: "welcome", role: "assistant", content: "Hi! I can help you explore the claims and evidence in this paper.", contexts: [] };
const id = prefix => `${prefix}_${crypto.randomUUID()}`;
const storageKey = (paperId, revision) => `claimlens:chat:v2:${paperId}:${revision}`;
function read(key) {
  try {
    const stored = JSON.parse(localStorage.getItem(key) || "null");
    if (Array.isArray(stored?.messages)) return stored;
  } catch { /* Start a new local conversation. */ }
  return { messages: [WELCOME], pending: null };
}
function write(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}
const clip = (text, max = 600) => Array.from(String(text ?? "")).slice(0, max).join("");

export default function usePaperChat({ paperId, paperRevision, onAnalysisReceived, blocked = false }) {
  const key = paperId && paperRevision ? storageKey(paperId, paperRevision) : null;
  const [messages, setMessages] = useState([WELCOME]);
  const [pendingContexts, setPendingContexts] = useState([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [readyKey, setReadyKey] = useState(null);
  const session = useRef({ messages: [WELCOME], pending: null });
  const controllerRef = useRef(null);
  const activeKey = useRef(key);
  activeKey.current = key;
  const onAnalysisRef = useRef(onAnalysisReceived);
  onAnalysisRef.current = onAnalysisReceived;

  function persist(next, targetKey = key) {
    if (activeKey.current !== targetKey) return;
    session.current = next;
    setMessages(next.messages);
    try { write(targetKey, next); } catch { setError("Browser chat storage is unavailable. The backend analysis is still saved."); }
  }

  async function receive(pending, signal, targetKey) {
    const task = await waitForChatTask(pending.taskId, signal);
    const result = await getChatResult(paperId, pending.taskId, signal);
    if (signal.aborted || activeKey.current !== targetKey) return;
    if (result.paper_revision !== paperRevision || result.paper_id !== paperId) throw new Error("Chat result belongs to another paper revision.");
    if (typeof result.answer !== "string") throw new Error("Chat result has no answer.");
    const reply = { id: `reply_${task.task_id}`, role: "assistant", content: result.answer,
      contexts: [], created_at: new Date().toISOString(), need_extend: result.need_extend === true,
      original_question: pending.question, original_segments: pending.segments,
      used_source_ids: result.used_source_ids ?? [],
      reference_index: result.reference_index ?? null, limitations: result.limitations ?? [],
      workflow_id: result.workflow_id, answer_status: result.answer_status, task_id: task.task_id };
    const prior = session.current.messages.filter(m => m.id !== reply.id);
    persist({ messages: [...prior, reply], pending: null }, targetKey);
    if (result.analysis) {
      try { await onAnalysisRef.current?.(result, task.task_id, signal); }
      catch (err) { if (!signal.aborted) setError(`Answer saved. Graph recovery: ${err.message}`); }
    }
    if (task.state === "partial" && !signal.aborted) setError("The answer is partial. Only available analysis results are shown.");
  }

  useEffect(() => {
    controllerRef.current?.abort();
    setPendingContexts([]); setError(null); setSending(false);
    const loaded = key ? read(key) : { messages: [WELCOME], pending: null };
    session.current = loaded; setMessages(loaded.messages); setReadyKey(key);
    if (!key || !loaded.pending) return;
    const controller = new AbortController(); controllerRef.current = controller;
    setSending(true);
    receive(loaded.pending, controller.signal, key).catch(err => {
      if (controller.signal.aborted || activeKey.current !== key) return;
      if (err.terminal || err.status === 404) persist({ messages: session.current.messages, pending: null }, key);
      setError(`Previous request was not resubmitted. ${err.message}`);
    }).finally(() => { if (!controller.signal.aborted && activeKey.current === key) setSending(false); });
    return () => controller.abort();
  }, [key]);

  function addChatContext(selection) {
    if (!key || !selection) return;
    setPendingContexts(previous => [...previous, {
      context_id: id("ctx"), source: "paper_selection", paper_id: paperId, paper_revision: paperRevision,
      selection: structuredClone(selection), preview: selection.text || "",
      label: selection.type === "element" ? `${selection.elementIds?.length || 0} selected element(s)` : "Selected text",
    }]);
  }
  function removeContext(contextId) { setPendingContexts(previous => previous.filter(c => c.context_id !== contextId)); }
  function clearConversation() {
    if (sending || session.current.pending || !key) return;
    persist({ messages: [WELCOME], pending: null }); setPendingContexts([]); setError(null);
  }

  async function sendMessage({ message, scope, extendMessage = null }) {
    if (!key || readyKey !== key || !message?.trim() || sending || blocked || controllerRef.current?.busy) return false;
    // An uncertain submission is never automatically replayed or replaced.
    if (session.current.pending) {
      const controller = new AbortController(); controllerRef.current = controller; controller.busy = true;
      setSending(true); setError(null);
      try { await receive(session.current.pending, controller.signal, key); }
      catch (err) { if (!controller.signal.aborted) { if (err.terminal || err.status === 404) persist({ messages: session.current.messages, pending: null }); setError(err.message); } }
      finally { controller.busy = false; if (activeKey.current === key && !controller.signal.aborted) setSending(false); }
      return false;
    }
    const contexts = scope === "paper" ? [] : structuredClone(pendingContexts);
    const controller = new AbortController(); controller.busy = true; controllerRef.current = controller;
    setSending(true); setError(null);
    let pending = null;
    try {
      const segments = await buildChatSegments(paperId, paperRevision, contexts, controller.signal);
      const question = message.trim();
      if (!window.confirm(`${segments.length ? "Ask about the selected text" : "Search the full paper"}?\n\nMaximum new task budget: $0.50.`)) return false;
      const history = session.current.messages.filter(m => m.id !== "welcome" && !m.error && ["user", "assistant"].includes(m.role))
        .slice(-6).map(m => ({ role: m.role, content: clip(m.content) })).filter(m => m.content.trim());
      // Keep the identical question on expansion. The earlier excerpt is only
      // a conversation hint for resolving words such as "it", not a scope or Evidence.
      if (extendMessage?.original_segments?.length) {
        history.push({ role: "user", content: clip("Previous selected passage (reference only): " + extendMessage.original_segments.map(s => s.exact).join(" ")) });
      }
      const requestId = id("chat");
      const taskId = await chatTaskId(paperId, requestId);
      pending = { taskId, question, segments };
      const userMessage = { id: id("msg"), role: "user", content: question, contexts,
        scope: segments.length ? "selection" : "paper", created_at: new Date().toISOString() };
      persist({ messages: [...session.current.messages.map(m => m.id === extendMessage?.id ? { ...m, scope_expanded: true } : m), userMessage], pending });
      setPendingContexts([]);
      const task = await submitChat(paperId, { client_request_id: requestId, paper_revision: paperRevision,
        question, segments, chat_history: history.slice(-6), language: "en", question_limit_usd: 0.5, confirm_spend: true }, controller.signal);
      if (task.task_id !== taskId) throw new Error("Unexpected task identifier.");
      await receive(pending, controller.signal, key);
      return true;
    } catch (err) {
      if (controller.signal.aborted || activeKey.current !== key) return false;
      // HTTP validation errors mean no new task was accepted. Network failures
      // are ambiguous; retain the task identifier for safe read-only recovery.
      if (pending && (err.terminal || (err.status >= 400 && err.status < 500))) {
        persist({ messages: session.current.messages.map(m => m.id === extendMessage?.id ? { ...m, scope_expanded: false } : m), pending: null });
        setPendingContexts(contexts);
      }
      setError(err.message || "Chat failed.");
      return false;
    } finally {
      controller.busy = false;
      if (activeKey.current === key && !controller.signal.aborted) setSending(false);
    }
  }
  function expandScope(messageId) {
    const target = session.current.messages.find(m => m.id === messageId);
    if (!target?.need_extend || target.scope_expanded || !target.original_question) return;
    return sendMessage({ message: target.original_question, scope: "paper", extendMessage: target });
  }
  return { messages, pendingContexts, sending, error, addChatContext, removeContext, clearConversation, sendMessage, expandScope };
}
