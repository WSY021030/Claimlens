

"""Claim-only HTTP API.

Accepts full paragraphs and exact text spans.
Reuses the existing selection_claims workflow and shared task scheduler.
Does not invoke Evidence or Mapping agents.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Callable

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from starlette.responses import JSONResponse

from app.models.document_v2 import PaperDocument
from app.selection_claims import _validated_segments, run_selection


PAPER_ID_RE = re.compile(r"^[A-Za-z0-9_-]{2,100}$")


class TextSpan(BaseModel):
    model_config = ConfigDict(extra="forbid")

    element_id: str = Field(min_length=1, max_length=160)
    start: int = Field(ge=0)
    end: int = Field(gt=0)
    exact: str = Field(min_length=1, max_length=16000)


class ExtractClaimsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_request_id: str = Field(
        pattern=r"^[A-Za-z0-9_-]{8,80}$"
    )
    paper_revision: str = Field(min_length=8, max_length=200)

    # Full-paragraph clicks.
    element_ids: list[str] = Field(
        default_factory=list,
        max_length=12,
    )

    # Partial text selections, including cross-paragraph spans.
    segments: list[TextSpan] = Field(
        default_factory=list,
        max_length=12,
    )

    question_limit_usd: float = Field(
        default=0.50,
        gt=0,
        le=0.50,
    )
    confirm_spend: bool = False

    @model_validator(mode="after")
    def validate_scope(self):
        if not self.element_ids and not self.segments:
            raise ValueError(
                "Select at least one paragraph or text span."
            )

        if len(self.element_ids) + len(self.segments) > 12:
            raise ValueError(
                "At most 12 paragraphs or spans are supported."
            )

        if sum(len(s.exact) for s in self.segments) > 16000:
            raise ValueError(
                "Selected text exceeds 16000 characters."
            )

        return self


def build_claim_only_router(
    root: Path,
    enqueue_task: Callable,
) -> APIRouter:
    """Register Claim-only routes using shared task infrastructure."""

    root = Path(root).resolve()

    router = APIRouter(
        prefix="/api",
        tags=["Claim Extraction"],
    )

    @router.post(
        "/papers/{paper_id}/claims/extract",
        status_code=202,
    )
    def extract_claims(
        paper_id: str,
        request: ExtractClaimsRequest,
    ):
        if not PAPER_ID_RE.fullmatch(paper_id):
            raise HTTPException(422, "Invalid paper ID.")

        paper_path = (
            root
            / "data"
            / "standardized"
            / paper_id
            / "paper.json"
        )

        if not paper_path.is_file() or paper_path.is_symlink():
            raise HTTPException(
                404,
                "Standardized paper not found.",
            )

        try:
            paper = PaperDocument.model_validate_json(
                paper_path.read_text(encoding="utf-8-sig")
            )
        except (ValueError, OSError) as exc:
            raise HTTPException(
                503,
                "Standardized paper is unreadable.",
            ) from exc

        if (
            paper.paper_id != paper_id
            or paper.revision != request.paper_revision
        ):
            raise HTTPException(
                409,
                "Paper revision changed. Refresh the reader.",
            )

        selection = {
            "paper_id": paper_id,
            "paper_revision": paper.revision,
            "element_ids": request.element_ids,
            "segments": [
                segment.model_dump()
                for segment in request.segments
            ],
        }

        # Validate exact canonical selection before any model call.
        try:
            checked = _validated_segments(paper, selection)

            preview = run_selection(
                paper_path=paper_path,
                selection=selection,
                limit_usd=request.question_limit_usd,
                preview=True,
            )
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        except (OSError, RuntimeError) as exc:
            raise HTTPException(
                503,
                "Saved Claim state cannot be read.",
            ) from exc

        # Cached extraction does not need another model call.
        if not preview["cache_hit"]:
            if not request.confirm_spend:
                return JSONResponse(
                    status_code=409,
                    content={
                        "error": {
                            "code": "SPEND_CONFIRMATION_REQUIRED",
                            "message": (
                                "New Claim extraction may incur "
                                f"up to ${request.question_limit_usd:.2f}. "
                                "Confirm to continue."
                            ),
                        }
                    },
                )

            if not os.environ.get("OPENAI_API_KEY"):
                raise HTTPException(
                    409,
                    "Backend OPENAI_API_KEY is not configured.",
                )

        def perform(record: dict):
            """Execute only the existing Claim extraction workflow."""

            result = run_selection(
                paper_path=paper_path,
                selection=selection,
                model="gpt-5.4-mini",
                limit_usd=request.question_limit_usd,
                preview=False,
            )

            claim_pool = {
                claim["claim_id"]: claim
                for claim in result["claims"]
            }

            record["workflow_id"] = result["run_id"]

            record["state"] = (
                result["status"]
                if result["status"] in {"completed", "partial"}
                else "failed"
            )

            record["result"] = {
                "paper_id": result["paper_id"],
                "paper_revision": result["paper_revision"],
                "operation": "selected_claims",
                "status": result["status"],
                "cache_hit": result["cache_hit"],
                "claim_ids": result["claim_ids"],
                "claim_pool": claim_pool,
                "evidence_pool": {},
                "mappings": {},
                "mapping_by_claim": {},
            }

        fingerprint = {
            "paper_revision": paper.revision,
            "selection": checked,
            "question_limit_usd": request.question_limit_usd,
        }

        record = enqueue_task(
            operation="selected_claims",
            paper_id=paper_id,
            client_request_id=request.client_request_id,
            fingerprint_payload=fingerprint,
            perform=perform,
        )

        return {
            "status": "accepted",
            "data": record,
        }

    return router

