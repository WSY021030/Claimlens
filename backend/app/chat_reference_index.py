"""Read-only, source-verified reference metadata for interactive Chat messages.

Cited IDs come from the saved answer. Relations are emitted only from usable,
completed per-Claim Mappings. This module never infers scientific support.
"""
from __future__ import annotations

import re

from app.core.mapping_views import RELATIONS, check_saved_mapping, display_view

_CITATION_ID = re.compile(r"^(claim|evidence|mapping)_\d{6}$")


def _anchor_element(record):
    """Return only a located canonical paper element for navigation."""
    if record is None or getattr(record, "source_status", None) != "located":
        return None
    if getattr(record, "source_anchor", None) is None:
        return None
    return getattr(record, "source_element_id", None)


def build_chat_reference_index(data, answer: dict) -> dict:
    """Expose real cited records and independently verified Mapping traces.

    Trace sources are marked as non-direct; their inclusion permits navigation
    from a cited Mapping but does not turn adopted Evidence into direct answer
    citations or invent a Claim-Evidence Link for other Claims.
    """
    index = {
        "schema_version": "reader.chat.references.v1",
        "sources": {},
        "mapping_traces": {},
    }
    cited = list(dict.fromkeys(
        value for value in (answer.get("used_source_ids") or [])
        if isinstance(value, str) and _CITATION_ID.fullmatch(value)
    ))

    def add_source(source_id: str, *, direct: bool) -> dict | None:
        existing = index["sources"].get(source_id)
        if existing is not None:
            if direct:
                existing["direct"] = True
            return existing
        match = _CITATION_ID.fullmatch(source_id)
        if match is None:
            return None
        kind = match.group(1)
        element_id = None
        claim_id = None
        if kind == "claim":
            element_id = _anchor_element(data.claim_pool.get(source_id))
        elif kind == "evidence":
            element_id = _anchor_element(data.evidence_pool.get(source_id))
        else:
            mapping = data.mappings.get(source_id)
            if not isinstance(mapping, dict):
                return None
            claim_id = mapping.get("claim_id")
            if not isinstance(claim_id, str) or not check_saved_mapping(data, claim_id, source_id)["usable"]:
                return None
            element_id = _anchor_element(data.claim_pool.get(claim_id))
        if not element_id:
            return None
        result = {
            "source_id": source_id,
            "source_type": kind,
            "source_element_id": element_id,
            "direct": direct,
        }
        if claim_id is not None:
            result["claim_id"] = claim_id
        index["sources"][source_id] = result
        return result

    for source_id in cited:
        add_source(source_id, direct=True)

    for mapping_id in cited:
        source = index["sources"].get(mapping_id)
        if source is None or source["source_type"] != "mapping":
            continue
        claim_id = source["claim_id"]
        view = display_view(data, claim_id, mapping_id)
        if view.get("status") != "available":
            continue
        add_source(claim_id, direct=claim_id in cited)
        edges = []
        for edge in view.get("edges") or []:
            evidence_id = edge.get("from")
            relation = edge.get("relation")
            if (edge.get("to") != claim_id or
                edge.get("mapping_id") != mapping_id or
                edge.get("relation_status") != "recorded" or
                relation not in RELATIONS or
                evidence_id not in view.get("evidence_ids", [])):
                continue
            if add_source(evidence_id, direct=evidence_id in cited) is None:
                continue
            edges.append({"evidence_id": evidence_id, "relation": relation})
        index["mapping_traces"][mapping_id] = {
            "claim_id": claim_id,
            "relations": edges,
            "material_status": view.get("material_status"),
        }

    return index
