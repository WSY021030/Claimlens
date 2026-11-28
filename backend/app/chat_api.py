"""Unified Chat API over the existing Ask AI and full-paper runners."""
from __future__ import annotations

import logging
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app.core.request_contract import (
    ReaderRequest, SelectionReference, SelectionReferenceSpan,
    ConversationMessage, validate_selection_reference,
)
from app.core.reader_queries import ReadRepository, ReadError
from app.core.mapping_views import check_saved_mapping, display_view
from app.chat_reference_index import build_chat_reference_index
from app.models.document_v2 import PaperDocument

LOG = logging.getLogger(__name__)
PAPER_ID = re.compile(r"[A-Za-z0-9_-]{2,100}")
WORKFLOW_ID = re.compile(r"[0-9a-f]{12}")


class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    client_request_id: str = Field(pattern=r"^[A-Za-z0-9_-]{8,80}$")
    paper_revision: str = Field(min_length=8, max_length=200)
    question: str = Field(min_length=1, max_length=8000)
    segments: list[SelectionReferenceSpan] | None = Field(default=None, max_length=12)
    chat_history: list[ConversationMessage] = Field(default_factory=list, max_length=6)
    language: Literal["en", "zh"] = "en"
    question_limit_usd: float = Field(default=0.50, gt=0, le=0.50)
    confirm_spend: bool = False


def graph_references(data, run, answer):
    """Project actual answer/task sources; never use candidate-pool membership as an edge."""
    cited = list(dict.fromkeys(s for s in answer.get("used_source_ids", []) if isinstance(s, str)))
    is_ask = run.get("mode") == "ask_ai"
    bindings = {}
    # The runner records exact Mapping versions bound to its answer material.
    # Ask AI's narrower provenance is already validated by its own runner.
    for mid in dict.fromkeys(run.get("used_mapping_ids") or []):
        mapping = data.mappings.get(mid)
        if not isinstance(mapping, dict):
            continue
        cid = mapping.get("claim_id")
        if cid not in data.claim_pool or not check_saved_mapping(data, cid, mid)["usable"]:
            continue
        if cid in bindings and bindings[cid] != mid:
            raise ValueError("Multiple Mapping versions for a single answer Claim.")
        bindings[cid] = mid
    claims = list(dict.fromkeys([*bindings, *[s for s in cited if s in data.claim_pool]]))
    if is_ask:
        claims = list(dict.fromkeys([*claims, *[s for s in run.get("used_claim_ids", []) if s in data.claim_pool]]))
    adopted = list(dict.fromkeys(eid for cid, mid in bindings.items()
                                for eid in display_view(data, cid, mid).get("evidence_ids", [])))
    direct = list(dict.fromkeys(s for s in cited if s in data.evidence_pool and s not in adopted))
    if is_ask:
        direct = list(dict.fromkeys([*direct, *[s for s in run.get("used_evidence_ids", [])
                                              if s in data.evidence_pool and s not in adopted]]))
    if not claims and not direct:
        return None
    return {"claim_ids": claims, "mapping_by_claim": bindings,
            "standalone_evidence_ids": direct, "evidence_ids": list(dict.fromkeys(adopted + direct))}


def build_chat_router(root, enqueue_task, write_json, load_task):
    root = Path(root).resolve()
    router = APIRouter(prefix="/api", tags=["Chat"])

    @router.post("/papers/{paper_id}/chat", status_code=202)
    def submit_chat(paper_id: str, request: ChatRequest):
        if not PAPER_ID.fullmatch(paper_id):
            raise HTTPException(422, "Invalid paper ID.")
        paper_path = root / "data" / "standardized" / paper_id / "paper.json"
        if not paper_path.is_file() or paper_path.is_symlink():
            raise HTTPException(404, "Standardized paper not found.")
        paper = PaperDocument.model_validate_json(paper_path.read_text(encoding="utf-8-sig"))
        if paper.paper_id != paper_id or paper.revision != request.paper_revision:
            raise HTTPException(409, "Paper revision changed. Refresh the reader.")
        try:
            selection = SelectionReference(paper_revision=paper.revision, segments=request.segments) if request.segments else None
            validate_selection_reference(selection, paper)
            structured = ReaderRequest(paper_id=paper_id, paper_revision=paper.revision,
                                       question=request.question, selection_context=selection,
                                       chat_history=request.chat_history)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        if not request.confirm_spend:
            raise HTTPException(409, "Explicit spending confirmation is required for this chat task.")
        if not os.environ.get("OPENAI_API_KEY"):
            raise HTTPException(409, "Backend OPENAI_API_KEY is not configured.")
        mode = structured.resolved_entry_mode()
        payload = structured.model_dump(mode="json")

        def perform(record):
            request_file = root / "data" / "api_tasks" / f"{record['task_id']}.request.json"
            write_json(request_file, payload)
            try:
                command = [sys.executable, "-u", "-m", "app.workflow_runner",
                           "--paper", str(paper_path), "--request-file", str(request_file),
                           "--model", "gpt-5.4-mini", "--language", request.language,
                           "--image-mode", "relevant", "--question-limit-usd", str(request.question_limit_usd)]
                workflow_id = None
                env = dict(
                    os.environ,
                    READER_CHAT_NEW_REQUEST_EXTENSION="1",
                    READER_CHAT_BOUNDED="1" if mode == "chatbot" else "0",
                    READER_CHAT_CONCISE="1",
                )
                with subprocess.Popen(command, cwd=root, env=env, stdout=subprocess.PIPE,
                                      stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace") as process:
                    for line in process.stdout or []:
                        line = line.strip()
                        if line.startswith("Workflow ID:"):
                            candidate = line.partition(":")[2].strip()
                            if WORKFLOW_ID.fullmatch(candidate):
                                workflow_id = candidate
                        # Preserve stage diagnostics in the server terminal.
                        LOG.info("Chat %s: %s", record["task_id"], line)
                    exit_code = process.wait()
                record["workflow_id"] = workflow_id
                record["exit_code"] = exit_code
                if exit_code or not workflow_id:
                    record.update(state="failed", error_code="CHAT_WORKFLOW_FAILED")
                    return
                saved_paper, data, _ = ReadRepository(root).snapshot(paper_id)
                if saved_paper.revision != paper.revision:
                    raise ValueError("Paper revision changed during chat.")
                run = next((r for r in data.runs if r.get("run_id") == workflow_id), None)
                expected_mode = "ask_ai" if mode == "ask_ai" else "full_pipeline"
                if not run or run.get("mode") != expected_mode or run.get("user_question") != structured.question:
                    raise ValueError("Chat workflow receipt does not match the request.")
                answer = run.get("answer") or {}
                need_extend = mode == "ask_ai" and run.get("qa_outcome") == "needs_scope_approval"
                state = run.get("status")
                answer_status = run.get("answer_status")
                if state not in {"completed", "partial"} or not isinstance(answer.get("answer"), str) or not answer["answer"].strip():
                    record.update(state="failed", error_code="CHAT_ANSWER_UNAVAILABLE")
                    return
                if need_extend and state != "completed":
                    record.update(state="failed", error_code="CHAT_EXTENSION_PATCH_REQUIRED")
                    return
                # Do not publish a graph for an extension prompt, an unrelated question,
                # or an answer whose reference validation failed.
                graph = None
                if not need_extend and run.get("qa_outcome") not in {"unanswerable", "scope_declined"} and answer_status != "needs_reference_review":
                    graph = graph_references(data, run, answer)
                message = answer["answer"]
                # Navigation metadata comes exclusively from saved, validated IDs.
                references = (
                    build_chat_reference_index(data, answer)
                    if not need_extend and run.get("qa_outcome") not in {"unanswerable", "scope_declined"}
                    and answer_status != "needs_reference_review"
                    else {"sources": {}, "mapping_traces": {}}
                )
                result = {"paper_id": paper_id, "paper_revision": paper.revision,
                          "operation": "chat", "entry_mode": mode, "workflow_id": workflow_id,
                          "status": state, "answer_status": answer_status,
                          "answer": message, "need_extend": bool(need_extend), "analysis": graph,
                          "question": structured.question, "selected_segments": payload.get("selection_context", {}).get("segments", []) if selection else [],
                          "used_source_ids": answer.get("used_source_ids") or [],
                          "reference_index": references,
                          "limitations": answer.get("limitations") or []}
                if graph:
                    result.update(graph)
                record.update(state=state, result=result,
                              response_url=f"/api/papers/{paper_id}/chat?task_id={record['task_id']}")
            finally:
                request_file.unlink(missing_ok=True)

        fingerprint = {"paper_revision": paper.revision, "request": payload,
                       "selection": payload.get("selection_context"), "language": request.language,
                       "question_limit_usd": request.question_limit_usd}
        record = enqueue_task(operation="chat", paper_id=paper_id,
                              client_request_id=request.client_request_id,
                              fingerprint_payload=fingerprint, perform=perform)
        return {"status": "accepted", "data": record}

    @router.get("/papers/{paper_id}/chat")
    def get_chat(paper_id: str, task_id: str):
        record = load_task(task_id)
        if record.get("paper_id") != paper_id or record.get("operation") != "chat":
            raise HTTPException(404, "Chat task not found.")
        if record.get("state") not in {"completed", "partial"} or not record.get("result"):
            raise HTTPException(409, "Chat result is not available.")
        return {"status": "success", "data": record["result"]}

    return router
