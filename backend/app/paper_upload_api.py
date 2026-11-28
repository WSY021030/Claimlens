
"""Local HTTP upload adapter for browser-saved research papers.

The existing publisher adapters and export pipeline remain authoritative.
No LLM calls or analysis operations are performed here.
"""

from __future__ import annotations

import re
import tempfile
from pathlib import Path

from fastapi import APIRouter, File, Form, UploadFile
from fastapi.responses import JSONResponse

from app.ingestion.loader import load_html_bundle
from app.ingestion.detector import detect_publisher
from app.ingestion.exporter import export_paper
from app.ingestion.adapters.acm import parse_acm_bundle
from app.ingestion.adapters.arxiv import parse_arxiv_bundle
from app.ingestion.adapters.ieee import parse_ieee_bundle
from app.ingestion.adapters.springer import parse_springer_bundle


MAX_FILE_BYTES = 50 * 1024 * 1024
MAX_TOTAL_BYTES = 256 * 1024 * 1024
MAX_RESOURCE_COUNT = 2000

PARSERS = {
    "acm": parse_acm_bundle,
    "arxiv": parse_arxiv_bundle,
    "ieee": parse_ieee_bundle,
    "springer": parse_springer_bundle,
}


def error_response(code: str, message: str, status: int):
    return JSONResponse(
        status_code=status,
        content={
            "error": {
                "code": code,
                "message": message,
            }
        },
    )


def safe_filename(name: str) -> str:
    if (
        not name
        or name in {".", ".."}
        or "/" in name
        or "\\" in name
        or "\x00" in name
        or len(name) > 240
    ):
        raise ValueError(f"Invalid uploaded filename: {name!r}")
    return name


def save_upload(upload: UploadFile, destination: Path) -> int:
    destination.parent.mkdir(parents=True, exist_ok=True)
    written = 0

    with destination.open("xb") as output:
        while True:
            chunk = upload.file.read(1024 * 1024)
            if not chunk:
                break

            written += len(chunk)

            if written > MAX_FILE_BYTES:
                raise ValueError(
                    "An uploaded file exceeds the 50 MB limit."
                )

            output.write(chunk)

    return written


def build_paper_upload_router(project: Path) -> APIRouter:
    root = Path(project).resolve()

    router = APIRouter(
        prefix="/api",
        tags=["Paper Upload"],
    )

    @router.post("/papers/upload", status_code=201)
    def upload_paper(
        html_file: UploadFile = File(...),
        resource_files: list[UploadFile] = File(default=[]),
        resource_paths: list[str] = Form(default=[]),
        client_request_id: str = Form(...),
        fetch_springer_tables: bool = Form(False),
    ):
        """Normalize one uploaded HTML paper without running Agents."""

        try:
            if not re.fullmatch(
                r"[A-Za-z0-9_-]{8,80}", client_request_id
            ):
                raise ValueError("Invalid client request ID.")

            html_name = safe_filename(html_file.filename or "")

            if Path(html_name).suffix.lower() not in {
                ".html", ".htm"
            }:
                raise ValueError("Upload an HTML paper.")

            if len(resource_files) != len(resource_paths):
                raise ValueError(
                    "Resource files and paths do not match."
                )

            if len(resource_files) > MAX_RESOURCE_COUNT:
                raise ValueError("Too many resource files.")

            staging_root = root / "data" / "upload_staging"
            staging_root.mkdir(parents=True, exist_ok=True)

            with tempfile.TemporaryDirectory(
                prefix="paper-",
                dir=staging_root,
            ) as temporary:
                stage = Path(temporary)
                html_path = stage / html_name

                total_bytes = save_upload(html_file, html_path)

                if total_bytes == 0:
                    raise ValueError("The HTML file is empty.")

                folder_name = Path(html_name).stem + "_files"
                resource_dir = stage / folder_name

                for upload, relative_path in zip(
                    resource_files, resource_paths
                ):
                    if "\\" in relative_path:
                        raise ValueError("Invalid resource path.")

                    parts = relative_path.split("/")

                    if (
                        len(parts) < 2
                        or parts[0] != folder_name
                        or any(
                            part in {"", ".", ".."}
                            or "\x00" in part
                            for part in parts
                        )
                    ):
                        raise ValueError(
                            "Resource path must belong to "
                            "the matching _files folder."
                        )

                    if (
                        safe_filename(upload.filename or "")
                        != parts[-1]
                    ):
                        raise ValueError(
                            "Resource filename does not match its path."
                        )

                    destination = stage.joinpath(*parts)

                    if destination.exists():
                        raise ValueError(
                            "Duplicate resource path."
                        )

                    total_bytes += save_upload(
                        upload, destination
                    )

                    if total_bytes > MAX_TOTAL_BYTES:
                        raise ValueError(
                            "The upload exceeds 256 MB."
                        )

                bundle = load_html_bundle(
                    html_path,
                    resource_dir if resource_dir.is_dir() else None,
                )

                detection = detect_publisher(
                    html_path,
                    bundle.source_url,
                )

                parser = PARSERS[detection.publisher]
                if detection.publisher == "springer":
                    # Network table recovery is opt-in; other publishers stay offline.
                    paper = parser(bundle, fetch_tables=fetch_springer_tables)
                else:
                    paper = parser(bundle)

                report = export_paper(
                    paper,
                    bundle,
                    root / "data" / "standardized",
                    overwrite=False,
                )

                return {
                    "status": "success",
                    "data": {
                        "paper_id": paper.paper_id,
                        "paper_revision": paper.revision,
                        "title": paper.metadata.title,
                        "publisher": detection.publisher,
                        "html_url": (
                            f"/api/papers/{paper.paper_id}/html"
                        ),
                        "paper_url": (
                            f"/api/papers/{paper.paper_id}"
                        ),
                        "assets_copied": report.copied_assets,
                        "assets_missing": report.missing_assets,
                        "tables_total": sum(1 for el in paper.elements.values() if el.kind == "table"),
                        "tables_with_cells": sum(1 for el in paper.elements.values()
                                                 if el.kind == "table" and el.grid and el.grid.cells),
                        "tables_partial": paper.quality.tables == "partial",
                    },
                }

        except FileExistsError:
            return error_response(
                "PAPER_EXISTS",
                "This paper is already standardized. "
                "Existing data was not overwritten.",
                409,
            )

        except ValueError as exc:
            return error_response(
                "INVALID_PAPER",
                str(exc),
                422,
            )

    return router
