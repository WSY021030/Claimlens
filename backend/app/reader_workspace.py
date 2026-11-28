"""A single durable reader workspace per paper revision, not a task history."""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path


OPERATIONS = {"selected_claims", "selected_analysis", "chat"}
TASK_FILE = re.compile(r"[0-9a-f]{20}\.json")


def workspace_path(root: Path, paper_id: str) -> Path:
    return root / "data" / "analysis" / paper_id / "reader_workspace.json"


def read_record(path: Path):
    try:
        value = json.loads(path.read_text(encoding="utf-8-sig"))
        return value if isinstance(value, dict) else None
    except (OSError, ValueError):
        return None


def workspace_from_task(record: dict, fingerprint_payload=None):
    """Completed tasks and partial Analysis with usable Mapping may replace the view."""
    result = record.get("result")
    operation = record.get("operation")
    if (record.get("state") not in {"completed", "partial"} or operation not in OPERATIONS
            or not isinstance(result, dict)):
        return None
    if operation == "chat" and (result.get("need_extend") or not result.get("analysis")):
        return None
    paper_id = record.get("paper_id")
    revision = result.get("paper_revision")
    if not paper_id or not revision or result.get("paper_id") != paper_id:
        return None
    ids = result.get("claim_ids")
    if ids is None and operation == "selected_claims" and isinstance(result.get("claim_pool"), dict):
        ids = list(result["claim_pool"])
    if not isinstance(ids, list) or not all(isinstance(cid, str) and cid for cid in ids):
        return None
    ids = list(dict.fromkeys(ids))
    bindings = result.get("mapping_by_claim") or {}
    if not isinstance(bindings, dict):
        return None
    if operation == "selected_claims":
        bindings = {}
    else:
        bindings = {cid: mid for cid, mid in bindings.items()
                    if cid in ids and isinstance(mid, str) and mid}
    # A partial Analysis can still have an honestly displayable Mapping result.
    # Partial Claim extraction or a partial Analysis without Mapping must not
    # replace the last successful reader state.
    standalone = result.get("standalone_evidence_ids") or [] if operation == "chat" else []
    if not isinstance(standalone, list) or not all(isinstance(eid, str) for eid in standalone):
        return None
    if record["state"] == "partial" and not (
            operation == "selected_analysis" and bindings or
            operation == "chat" and (ids or bindings or standalone)):
        return None
    selection = result.get("selected_segments") or result.get("selection")
    if not selection and fingerprint_payload:
        selection = fingerprint_payload.get("selection")
        if not selection:
            selection = {key: fingerprint_payload[key] for key in ("element_ids", "segments")
                         if key in fingerprint_payload}
    return {
        "schema_version": 1,
        "paper_id": paper_id,
        "paper_revision": revision,
        "task_id": record.get("task_id"),
        "workflow_id": result.get("workflow_id") or record.get("workflow_id") or result.get("run_id"),
        "operation": operation,
        "status": record["state"],
        "claim_ids": ids,
        "mapping_by_claim": bindings,
        "standalone_evidence_ids": standalone,
        "entry_mode": result.get("entry_mode"),
        "selection": selection,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }


def commit_workspace(root: Path, record: dict, fingerprint_payload: dict, write_json):
    workspace = workspace_from_task(record, fingerprint_payload)
    if workspace is not None:
        write_json(workspace_path(root, workspace["paper_id"]), workspace)
    return workspace


def load_workspace(root: Path, paper_id: str, revision: str, write_json):
    """One-time migration of existing completed API receipts, then direct reads."""
    path = workspace_path(root, paper_id)
    workspace = read_record(path)
    if workspace and workspace.get("paper_id") == paper_id and workspace.get("paper_revision") == revision:
        return workspace
    candidates = []
    for receipt in (root / "data" / "api_tasks").glob("*.json"):
        if not TASK_FILE.fullmatch(receipt.name) or receipt.is_symlink():
            continue
        try:
            candidates.append((receipt.stat().st_mtime_ns, receipt))
        except OSError:
            continue
    for _, receipt in sorted(candidates, key=lambda item: item[0], reverse=True):
        record = read_record(receipt)
        if not record or record.get("paper_id") != paper_id:
            continue
        workspace = workspace_from_task(record)
        if not workspace or workspace.get("paper_revision") != revision:
            continue
        # Older receipts may not contain the original spans. Recover them only
        # from the exact saved workflow, not from another run or guessed text.
        if not workspace.get("selection") and workspace.get("workflow_id"):
            analysis = read_record(path.parent / "analysis.json") or {}
            run = next((r for r in analysis.get("runs", [])
                        if r.get("run_id") == workspace["workflow_id"]), None)
            if run and run.get("paper_revision") == revision:
                workspace["selection"] = (run.get("selection") or {}).get("segments")
        write_json(path, workspace)
        return workspace
    # A revision-specific empty marker avoids repeatedly scanning old receipts.
    empty = {"schema_version": 1, "paper_id": paper_id, "paper_revision": revision,
             "status": "empty"}
    write_json(path, empty)
    return empty


def protected_workspace_mappings(base: Path, paper_id: str, revision: str) -> set[str]:
    """Keep only Mapping versions needed by the current successful workspace."""
    workspace = read_record(Path(base) / "reader_workspace.json") or {}
    if (workspace.get("paper_id") != paper_id or workspace.get("paper_revision") != revision
            or workspace.get("status") not in {"completed", "partial"}):
        return set()
    bindings = workspace.get("mapping_by_claim") or {}
    return {mid for mid in bindings.values() if isinstance(mid, str)} if isinstance(bindings, dict) else set()
