"""HTTP submission for the existing selected Claim/Evidence/Mapping workflow.

The router only validates the selection, requires spending confirmation, and
submits the existing CLI workflow through the server's shared task scheduler.
No new agents, data stores, or claim/evidence links are created here.
"""
from __future__ import annotations

import json
import logging
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Callable

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse

from app.claim_only_api import ExtractClaimsRequest
from app.models.document_v2 import PaperDocument
from app.selection_claims import _validated_segments
from app.core.reader_queries import ReadRepository, ReadError

LOG = logging.getLogger("reader.selected_analysis")
PAPER_ID_RE = re.compile(r"^[A-Za-z0-9_-]{2,100}$")
WORKFLOW_ID_RE = re.compile(r"^[0-9a-f]{12}$")


def build_selected_analysis_router(
    root: Path,
    enqueue_task: Callable,
    write_json: Callable,
) -> APIRouter:
    """Mount the real selected-analysis workflow on the existing server."""
    root = Path(root).resolve()
    task_dir = root / "data" / "api_tasks"
    router = APIRouter(prefix="/api", tags=["Selected Analysis"])

    @router.post("/papers/{paper_id}/analyze/selection", status_code=202)
    def submit_selected_analysis(paper_id: str, request: ExtractClaimsRequest):
        if not PAPER_ID_RE.fullmatch(paper_id):
            raise HTTPException(422, "Invalid paper ID.")

        paper_path = root / "data" / "standardized" / paper_id / "paper.json"
        if not paper_path.is_file() or paper_path.is_symlink():
            raise HTTPException(404, "Standardized paper not found.")

        try:
            paper = PaperDocument.model_validate_json(
                paper_path.read_text(encoding="utf-8-sig")
            )
        except (OSError, ValueError) as exc:
            raise HTTPException(503, "Standardized paper cannot be read.") from exc

        if paper.paper_id != paper_id or paper.revision != request.paper_revision:
            raise HTTPException(409, "Paper revision changed. Refresh the reader.")

        selection = {
            "paper_id": paper_id,
            "paper_revision": paper.revision,
            "element_ids": request.element_ids,
            "segments": [item.model_dump() for item in request.segments],
        }
        try:
            checked = _validated_segments(paper, selection)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc

        # Full Analysis may invoke Claim, Evidence, Mapping and Coordinator.
        # Unlike Claim-only, a Claim cache hit does not guarantee zero spending.
        if not request.confirm_spend:
            return JSONResponse(status_code=409, content={
                "error": {
                    "code": "SPEND_CONFIRMATION_REQUIRED",
                    "message": (
                        "Selected Analysis may call Claim, Evidence, Mapping and "
                        "Coordinator models. Confirm the $0.50 task budget."
                    ),
                }
            })
        if not os.environ.get("OPENAI_API_KEY"):
            raise HTTPException(409, "Backend OPENAI_API_KEY is not configured.")

        def perform(record: dict) -> None:
            task_id = record["task_id"]
            selection_file = task_dir / f"{task_id}.selection.json"
            write_json(selection_file, selection)
            try:
                command = [
                    sys.executable, "-u", "-m", "app.workflow_runner",
                    "--paper", str(paper_path),
                    "--analyze-selection-file", str(selection_file),
                    "--question-limit-usd", str(request.question_limit_usd),
                    "--model", "gpt-5.4-mini",
                    "--language", "en",
                    "--image-mode", "relevant",
                ]
                workflow_id = None
                workflow_status = None
                output_tail = []

                with subprocess.Popen(
                    command, cwd=root, stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT, text=True,
                    encoding="utf-8", errors="replace", shell=False,
                ) as process:
                    if process.stdout is not None:
                        for raw_line in process.stdout:
                            line = raw_line.strip()
                            if line:
                                output_tail.append(line[:600])
                                output_tail = output_tail[-12:]
                            if line.startswith("Workflow ID:"):
                                candidate = line.partition(":")[2].strip()
                                if WORKFLOW_ID_RE.fullmatch(candidate):
                                    workflow_id = candidate
                            elif line.startswith("Status:"):
                                workflow_status = line.partition(":")[2].strip().lower()
                    exit_code = process.wait()

                record["exit_code"] = exit_code
                record["workflow_id"] = workflow_id
                if workflow_id:
                    record["response_url"] = (
                        f"/api/papers/{paper_id}/response?workflow_id={workflow_id}"
                    )
                if exit_code != 0 or not workflow_id:
                    LOG.error("Selected Analysis process failed: %s", output_tail)
                    record["state"] = "failed"
                    record["error_code"] = "SELECTED_ANALYSIS_PROCESS_FAILED"
                    return

                try:
                    _, data, _ = ReadRepository(root).snapshot(paper_id)
                except ReadError:
                    LOG.exception("Failed to read saved selected-analysis result")
                    record["state"] = "failed"
                    record["error_code"] = "ANALYSIS_RESULT_UNAVAILABLE"
                    return

                run = next((
                    item for item in data.runs
                    if item.get("run_id") == workflow_id
                    and item.get("mode") == "selected_analysis"
                ), None)
                if run is None:
                    record["state"] = "failed"
                    record["error_code"] = "ANALYSIS_RUN_NOT_SAVED"
                    return

                state = run.get("status") or workflow_status
                ids = list(dict.fromkeys(run.get("selection", {}).get("claim_ids") or []))
                record["result"] = {
                    "paper_id": paper_id,
                    "paper_revision": paper.revision,
                    "operation": "selected_analysis",
                    "workflow_id": workflow_id,
                    "status": state,
                    "claim_ids": ids,
                    "mapping_by_claim": {
                        cid: mid
                        for task_state in (run.get("task_states") or {}).values()
                        for cid, mid in (task_state.get("mapping_ids_by_claim") or {}).items()
                        if cid in ids and mid in data.mappings
                    },
                    "selected_segments": checked,
                    "response_url": record.get("response_url"),
                }
                record["state"] = state if state in {"completed", "partial"} else "failed"
                if record["state"] == "failed":
                    record["error_code"] = "SELECTED_ANALYSIS_NOT_COMPLETED"
            finally:
                try:
                    selection_file.unlink(missing_ok=True)
                except OSError:
                    LOG.warning("Unable to delete temporary selection file: %s", task_id)

        fingerprint = {
            "paper_revision": paper.revision,
            "selection": checked,
            "question_limit_usd": request.question_limit_usd,
            "workflow": "selected_analysis",
        }
        record = enqueue_task(
            operation="selected_analysis",
            paper_id=paper_id,
            client_request_id=request.client_request_id,
            fingerprint_payload=fingerprint,
            perform=perform,
        )
        return {"status": "accepted", "data": record}

    return router
