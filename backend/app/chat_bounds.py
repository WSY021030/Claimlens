"""Question-bounded collection for interactive full-paper Chat.

Whole-paper access means eligible discovery locations, never exhaustive
Claim extraction. This module selects a small, auditable source scope; it does
not judge scientific sufficiency, create source records, or call a model.
"""
from __future__ import annotations

import re
from collections import defaultdict

from app.models.document_v2 import Paragraph

MAX_CHAT_TASKS = 3
MAX_CHAT_CLAIMS = 3
MAX_CHAT_PARAGRAPHS = 4
MAX_CHAT_EVIDENCE_SEEDS = 3
MAX_CHAT_COLLECTION_ROUNDS = 2
MAX_CHAT_CANDIDATES = 28

_WORD = re.compile(r"[A-Za-z][A-Za-z0-9-]{2,}|[\u4e00-\u9fff]{2,}")
_STOP = {
    "the", "and", "that", "with", "which", "what", "when", "where", "from",
    "have", "does", "their", "these", "those", "this", "about", "paper",
    "compare", "comparison", "between", "versus", "both", "model", "models",
    "result", "results", "analysis", "analyze", "evidence", "claim", "claims",
    "data", "dataset", "datasets", "study", "studies", "would", "could",
    "more", "less", "than", "into", "each", "using", "used", "use", "show",
}


def is_bounded_chat(run: dict) -> bool:
    return run.get("chat_collection_policy") == "bounded_question_v1"


def words(value: str) -> set[str]:
    return {w for w in _WORD.findall((value or "").lower()) if w not in _STOP}


def relevant_score(question: str, text: str) -> int:
    keys = words(question)
    content = words(text)
    # A ranking hint, not a scientific relevance judgment or authorization.
    return len(keys & content)


def _section(paper, element_id: str) -> str:
    element = paper.elements.get(element_id)
    return str(element.section_id) if element is not None else ""


def _round_robin_by_section(rows, paper, limit: int):
    """Do not allow one side of a multi-section comparison to crowd out another."""
    buckets = defaultdict(list)
    for score, ident, eid in rows:
        buckets[_section(paper, eid)].append((score, ident, eid))
    for bucket in buckets.values():
        bucket.sort(key=lambda row: (-row[0], row[1]))
    ordered_groups = sorted(buckets, key=lambda sid: (-buckets[sid][0][0], sid))
    result = []
    while len(result) < limit and any(buckets.values()):
        for sid in ordered_groups:
            if buckets[sid] and len(result) < limit:
                result.append(buckets[sid].pop(0))
    return result


def _paragraphs(paper, question: str, section_ids: list[str], element_ids: list[str], limit: int):
    explicitly_named = [eid for eid in element_ids if isinstance(paper.elements.get(eid), Paragraph)]
    candidates = dict.fromkeys(explicitly_named)
    # If the planner supplied only a section, locate paragraph candidates from
    # that section without requesting whole-section Claim extraction.
    for eid, element in paper.elements.items():
        if isinstance(element, Paragraph) and element.section_id in section_ids:
            candidates[eid] = None
    # A genuinely global user question is still a search across possible
    # paragraph locations, not permission to extract all of them.
    if not candidates:
        for eid, element in paper.elements.items():
            if isinstance(element, Paragraph):
                candidates[eid] = None
    rows = []
    for eid in candidates:
        element = paper.elements[eid]
        score = relevant_score(question, element.text)
        if eid in explicitly_named:
            score += 4
        if element.section_id in section_ids:
            score += 2
        rows.append((score, eid, eid))
    return [eid for _, eid, _ in _round_robin_by_section(rows, paper, limit)]


def _claim_candidates(data, paper, question: str, *, permitted_ids=None, source_elements=None, source_sections=None):
    allowed = set(permitted_ids) if permitted_ids else None
    source_elements = set(source_elements or [])
    source_sections = set(source_sections or [])
    rows = []
    for cid, claim in data.claim_pool.items():
        if allowed is not None and cid not in allowed:
            continue
        eid = claim.source_element_id
        if eid not in paper.elements:
            continue
        score = relevant_score(question, claim.source_quote or claim.model_quote or "")
        if eid in source_elements:
            score += 3
        if _section(paper, eid) in source_sections:
            score += 2
        # When deterministic selection is needed for newly extracted Claims,
        # prefer direct reported findings over interpretive background.
        if claim.type == "result":
            score += 4
        rows.append((score, cid, eid))
    return rows


def select_question_claims(data, paper, question: str, limit: int, *, allowed_ids=None,
                           element_ids=None, section_ids=None):
    rows = _claim_candidates(
        data, paper, question, permitted_ids=allowed_ids,
        source_elements=element_ids, source_sections=section_ids,
    )
    if allowed_ids is None:
        # When no Claim IDs were planned, only use records actually near the
        # targeted source locations. An empty scope is not a full-pool fallback.
        near = set(element_ids or [])
        if near:
            rows = [row for row in rows if row[2] in near]
        elif section_ids:
            sections = set(section_ids)
            rows = [row for row in rows if _section(paper, row[2]) in sections]
        else:
            rows = []
    return [cid for _, cid, _ in _round_robin_by_section(rows, paper, limit)]


def bounded_catalog_claims(data, paper, question: str, limit=30):
    """Avoid putting a 105+ Claim inventory into every planning prompt."""
    rows = _claim_candidates(data, paper, question)
    return [data.claim_pool[cid] for _, cid, _ in
            _round_robin_by_section(rows, paper, limit)]


def bound_chat_plan(plan, paper, data, question: str):
    """Constrain extraction scope without changing task intent or source meaning."""
    tasks = list(plan.tasks)
    # Preserve independent subquestions as far as the small interactive budget
    # permits; omitted work is recorded explicitly by the caller.
    plan.tasks = tasks[:MAX_CHAT_TASKS]
    remaining_claims = MAX_CHAT_CLAIMS
    remaining_paragraphs = MAX_CHAT_PARAGRAPHS
    details = {"policy": "bounded_question_v1", "original_task_count": len(tasks),
               "used_task_count": len(plan.tasks), "tasks": []}
    for index, task in enumerate(plan.tasks):
        originally_whole = task.scope.mode == "whole_paper"
        hints_sections = list(dict.fromkeys(task.scope.section_ids))
        hints_elements = list(dict.fromkeys(task.scope.element_ids))
        original_claims = [cid for cid in dict.fromkeys(task.scope.claim_ids)
                           if cid in data.claim_pool]
        # Keep the planner's original candidate Claims for a question-focused
        # semantic selection AFTER the cheap source-scope constraint. A lexical
        # shortlist is not a final scientific Claim selection.
        original_set = set(original_claims)
        other_candidates = _claim_candidates(
            data, paper, (question or "") + " " + (task.goal or ""),
            source_elements=hints_elements, source_sections=hints_sections,
        )
        other_candidates = [cid for _, cid, _ in _round_robin_by_section(
            other_candidates, paper, MAX_CHAT_CANDIDATES
        ) if cid not in original_set]
        candidate_ids = list(dict.fromkeys(original_claims + other_candidates))[:MAX_CHAT_CANDIDATES]
        tasks_left = len(plan.tasks) - index
        cap = max(1, remaining_claims - (tasks_left - 1)) if remaining_claims else 0
        cap = min(cap, 2) if tasks_left > 1 else cap
        cap = min(cap, max(0, remaining_paragraphs))
        task_query = (question or "") + " " + (task.goal or "")
        ids = select_question_claims(
            data, paper, task_query, cap,
            allowed_ids=original_claims if original_claims else None,
            element_ids=hints_elements, section_ids=hints_sections,
        )
        paragraphs = list(dict.fromkeys(data.claim_pool[cid].source_element_id for cid in ids))
        # Only unprocessed targeted paragraphs are eligible for new Claim work.
        # Do not count existing target Claim paragraphs as new extraction slots.
        available = max(0, remaining_paragraphs - len(set(paragraphs)))
        if not ids and available:
            paragraphs.extend(_paragraphs(
                paper, task_query, hints_sections, hints_elements,
                limit=min(2, available),
            ))
        paragraphs = list(dict.fromkeys(paragraphs))
        if not paragraphs and remaining_paragraphs:
            paragraphs = _paragraphs(paper, task_query, hints_sections, hints_elements, 1)
        # If the planner supplied directly relevant figure/table IDs, retain
        # only those assets; never turn them into a Claim extraction request.
        direct_assets = [eid for eid in hints_elements
                         if eid in paper.elements and
                         paper.elements[eid].kind in {"figure", "table", "equation"}]
        task.scope.mode = "selection"
        task.scope.section_ids = []
        task.scope.element_ids = list(dict.fromkeys(paragraphs + direct_assets[:3]))
        task.scope.claim_ids = ids
        task.scope.user_locked = False
        task.evidence_scope = "selection"
        remaining_claims -= len(ids)
        remaining_paragraphs -= len(set(paragraphs))
        details["tasks"].append({
            "task_id": task.task_id, "claim_ids": list(ids),
            "candidate_claim_ids": candidate_ids,
            "element_ids": list(task.scope.element_ids),
            "skipped_planned_claims": max(0, len(original_claims) - len(ids)),
            "had_whole_paper_scope": originally_whole,
        })
    return details


def bounded_expansion(session, task, review) -> bool:
    """Only allow a few concrete new paragraph locations; never a whole scan."""
    state = session.state(task)
    requested = list(review.additional_element_ids or [])
    sections = list(review.additional_section_ids or [])
    existing = set(task.scope.element_ids)
    current_paragraphs = sum(isinstance(session.paper.elements.get(eid), Paragraph)
                             for eid in existing)
    room = max(0, MAX_CHAT_PARAGRAPHS - current_paragraphs)
    already_expanded = bool(session.run.get("bounded_chat_expansion_used"))
    new_paragraphs = _paragraphs(
        session.paper, session.run["user_question"], sections,
        requested, min(1, room),
    ) if room and not already_expanded else []
    # Direct figure/table requests from the review are eligible source
    # locations, not permission to extract more author Claims.
    direct_assets = [eid for eid in requested
                     if eid in session.paper.elements
                     and session.paper.elements[eid].kind in {"figure", "table", "equation"}
                     and eid not in existing]
    additions = [eid for eid in new_paragraphs if eid not in existing]
    additions.extend(direct_assets[:2])
    state.setdefault("bounded_chat_scope_review", []).append({
        "review_requested_whole_paper": bool(review.search_whole_paper),
        "requested_sections": sections,
        "requested_elements": requested,
        "accepted_elements": additions,
        "scope_limit_reached": not bool(additions),
    })
    if additions:
        session.run["bounded_chat_expansion_used"] = True
        task.scope.element_ids.extend(additions)
        session.save()
        return True
    return False


def refine_bounded_chat_targets(plan, bounds, paper, data, question, coordinator):
    """Ask the existing Coordinator to select targets from bounded candidates.

    One small additional Coordinator decision per task with existing Claims.
    It does not search, extract Evidence, or create Claim-Evidence links.
    """
    from app.coordinator_runner import claim_view

    remaining = MAX_CHAT_CLAIMS
    explicit = set(re.findall(r"\bclaim_\d{6}\b", question or "", re.I))
    details = {entry["task_id"]: entry for entry in bounds["tasks"]}
    for task in plan.tasks:
        detail = details[task.task_id]
        candidate_ids = [cid for cid in detail.get("candidate_claim_ids", [])
                         if cid in data.claim_pool]
        cap = min(remaining, max(1, MAX_CHAT_CLAIMS - len(plan.tasks) + 1))
        if not candidate_ids or cap <= 0:
            detail["semantic_selection"] = "no_existing_candidates_or_capacity"
            continue

        requested = [cid for cid in candidate_ids if cid.casefold() in explicit]
        if requested:
            chosen = requested[:cap]
            missing_subjects = []
            mode = "explicit_claim_id"
        else:
            selection = coordinator.select_chat_claims(
                question=question,
                task_goal=task.goal,
                candidates=[claim_view(data.claim_pool[cid]) for cid in candidate_ids],
                max_claims=cap,
            )
            allowed = set(candidate_ids)
            if any(cid not in allowed for cid in selection.selected_claim_ids):
                raise ValueError("Chat semantic Claim selection returned unknown IDs.")
            chosen = list(dict.fromkeys(selection.selected_claim_ids))[:cap]
            missing_subjects = list(selection.uncovered_subjects)
            mode = "coordinator_semantic_question_targets"

        task.scope.claim_ids = chosen
        # Scope authorization is not expanded by these Claims: we only allow
        # the specific Claim source paragraphs, never entire sections.
        selected_elements = [data.claim_pool[cid].source_element_id for cid in chosen]
        previous = [eid for eid in task.scope.element_ids if eid in paper.elements]
        paragraphs = list(dict.fromkeys(
            selected_elements + [eid for eid in previous
                                 if isinstance(paper.elements[eid], Paragraph)]
        ))[:MAX_CHAT_PARAGRAPHS]
        other_sources = [eid for eid in previous
                         if not isinstance(paper.elements[eid], Paragraph)]
        task.scope.element_ids = list(dict.fromkeys(paragraphs + other_sources[:3]))
        remaining -= len(chosen)
        detail["claim_ids"] = list(chosen)
        detail["element_ids"] = list(task.scope.element_ids)
        detail["semantic_selection"] = mode
        detail["uncovered_required_topics"] = missing_subjects
    return bounds
