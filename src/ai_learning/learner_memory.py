"""Persistent cross-session learner memory, concept mastery & spaced-retest queue.

Inspired by LearnHarness's persistent knowledge graph and session-evidence
architecture, adapted for subject-scoped local study workspaces.

Storage layout:
    `<project_root>/data/memory/<safe_subject>.json`
"""

from __future__ import annotations

import json
import os
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field

from ai_learning.pdf_pipeline.extractor import sanitize_filename

ConceptStatus = Literal["mastered", "fragile", "misconception", "learning"]


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _normalize_concept_key(raw: str) -> str:
    cleaned = " ".join((raw or "").strip().split())
    return cleaned.lower()[:96]


class ConceptRecord(BaseModel):
    id: str
    title: str
    status: ConceptStatus = "learning"
    attempts: int = 0
    correct_count: int = 0
    avg_confidence: float | None = None
    last_confidence: int | None = None
    misconceptions: list[str] = Field(default_factory=list)
    last_thinking: str = ""
    source_threads: list[str] = Field(default_factory=list)
    updated_at: str = Field(default_factory=_now_iso)


class ReviewQueueItem(BaseModel):
    id: str
    concept: str
    question_text: str = ""
    kind: str = "check"
    error_type: str = "概念误解"
    confidence: int | None = None
    hints_used: int = 0
    thinking: str = ""
    takeaway: str = ""
    priority: int = 1  # 2 = high-confidence misconception, 1 = normal wrong/gap
    resolved: bool = False
    thread_id: str = ""
    created_at: str = Field(default_factory=_now_iso)
    resolved_at: str | None = None


class EvidenceEntry(BaseModel):
    id: str
    concept: str
    kind: str = "check"
    verdict: str = "submitted"  # correct | wrong | dont_know | partial | submitted
    confidence: int | None = None
    hints_used: int = 0
    error_type: str = ""
    thinking: str = ""
    thread_id: str = ""
    recorded_at: str = Field(default_factory=_now_iso)


class ProbeProfile(BaseModel):
    goal: str = ""
    solid_ground: list[str] = Field(default_factory=list)
    gaps: list[str] = Field(default_factory=list)
    starting_point: str = ""
    thread_id: str = ""
    updated_at: str = Field(default_factory=_now_iso)


class SubjectLearnerMemory(BaseModel):
    subject: str
    updated_at: str = Field(default_factory=_now_iso)
    concepts: dict[str, ConceptRecord] = Field(default_factory=dict)
    review_queue: list[ReviewQueueItem] = Field(default_factory=list)
    recent_evidence: list[EvidenceEntry] = Field(default_factory=list)
    latest_probe: ProbeProfile | None = None


def _memory_file_path(memory_dir: Path, subject: str) -> Path:
    safe = sanitize_filename((subject or "").strip() or "__general__", fallback="__general__")
    memory_dir.mkdir(parents=True, exist_ok=True)
    target = (memory_dir / f"{safe}.json").resolve()
    if not target.is_relative_to(memory_dir.resolve()):
        raise ValueError(f"Invalid subject memory path: {subject!r}")
    return target


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=str(path.parent), prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, indent=2)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def load_subject_memory(memory_dir: Path, subject: str) -> SubjectLearnerMemory:
    clean_subj = (subject or "").strip() or "__general__"
    path = _memory_file_path(memory_dir, clean_subj)
    if not path.is_file():
        return SubjectLearnerMemory(subject=clean_subj)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        return SubjectLearnerMemory.model_validate(raw)
    except Exception:
        return SubjectLearnerMemory(subject=clean_subj)


def save_subject_memory(memory_dir: Path, memory: SubjectLearnerMemory) -> SubjectLearnerMemory:
    memory.updated_at = _now_iso()
    # Bound history sizes cleanly
    if len(memory.recent_evidence) > 40:
        memory.recent_evidence = memory.recent_evidence[-40:]
    if len(memory.review_queue) > 80:
        unresolved = [r for r in memory.review_queue if not r.resolved]
        resolved = [r for r in memory.review_queue if r.resolved][-20:]
        memory.review_queue = unresolved + resolved
    path = _memory_file_path(memory_dir, memory.subject)
    _atomic_write_json(path, memory.model_dump())
    return memory


def _upsert_concept(
    memory: SubjectLearnerMemory,
    title: str,
    *,
    correct: bool | None = None,
    dont_know: bool = False,
    confidence: int | None = None,
    thinking: str = "",
    error_type: str = "",
    hints_used: int = 0,
    thread_id: str = "",
    explicit_status: ConceptStatus | None = None,
) -> ConceptRecord | None:
    clean_title = " ".join((title or "").strip().split())
    if not clean_title:
        return None
    key = _normalize_concept_key(clean_title)
    existing = memory.concepts.get(key)
    now = _now_iso()
    if existing is None:
        existing = ConceptRecord(id=key, title=clean_title, updated_at=now)
        memory.concepts[key] = existing
    else:
        if len(clean_title) > len(existing.title) and len(clean_title) <= 48:
            existing.title = clean_title

    if thread_id and thread_id not in existing.source_threads:
        existing.source_threads = (existing.source_threads + [thread_id])[-8:]

    if thinking.strip():
        existing.last_thinking = thinking.strip()[:220]

    if explicit_status is not None:
        existing.status = explicit_status
        existing.updated_at = now
        return existing

    if correct is not None or dont_know:
        existing.attempts += 1
        if correct is True and not dont_know:
            existing.correct_count += 1
        if confidence is not None and not dont_know:
            existing.last_confidence = int(confidence)
            if existing.avg_confidence is None:
                existing.avg_confidence = float(confidence)
            else:
                existing.avg_confidence = round(
                    (existing.avg_confidence * max(1, existing.attempts - 1) + confidence)
                    / max(1, existing.attempts),
                    1,
                )

        if dont_know:
            if existing.status != "misconception":
                existing.status = "learning"
        elif correct is False:
            if confidence is not None and confidence >= 70:
                existing.status = "misconception"
                note = f"高信心误解({int(confidence)}%)" + (f" · {error_type}" if error_type else "")
                if note not in existing.misconceptions:
                    existing.misconceptions = (existing.misconceptions + [note])[-4:]
            else:
                existing.status = "learning"
                if error_type and error_type not in existing.misconceptions:
                    existing.misconceptions = (existing.misconceptions + [error_type])[-4:]
        elif correct is True:
            if hints_used >= 2 or (confidence is not None and confidence < 60):
                existing.status = "fragile"
            else:
                existing.status = "mastered"

    existing.updated_at = now
    return existing


def _enqueue_review(
    memory: SubjectLearnerMemory,
    *,
    concept: str,
    question_text: str,
    kind: str,
    error_type: str,
    confidence: int | None,
    hints_used: int,
    thinking: str,
    takeaway: str,
    priority: int,
    thread_id: str,
) -> ReviewQueueItem:
    clean_concept = " ".join((concept or "").strip().split()) or "核心考点"
    clean_q = (question_text or "").strip()[:240]
    now = _now_iso()

    # Deduplicate against an existing unresolved item for the same concept + question
    for item in memory.review_queue:
        if (
            not item.resolved
            and _normalize_concept_key(item.concept) == _normalize_concept_key(clean_concept)
            and (not clean_q or item.question_text[:60] == clean_q[:60])
        ):
            item.error_type = error_type or item.error_type
            item.confidence = confidence if confidence is not None else item.confidence
            item.hints_used = max(item.hints_used, hints_used)
            item.priority = max(item.priority, priority)
            if thinking.strip():
                item.thinking = thinking.strip()[:220]
            if takeaway.strip():
                item.takeaway = takeaway.strip()[:220]
            item.created_at = now
            return item

    new_item = ReviewQueueItem(
        id=f"rev_{uuid.uuid4().hex[:10]}",
        concept=clean_concept,
        question_text=clean_q,
        kind=kind or "check",
        error_type=error_type or "概念误解",
        confidence=confidence,
        hints_used=hints_used,
        thinking=thinking.strip()[:220],
        takeaway=takeaway.strip()[:220],
        priority=priority,
        resolved=False,
        thread_id=thread_id,
        created_at=now,
    )
    memory.review_queue.insert(0, new_item)
    return new_item


def _resolve_reviews_for_concept(memory: SubjectLearnerMemory, concept: str) -> None:
    target_key = _normalize_concept_key(concept)
    if not target_key:
        return
    now = _now_iso()
    for item in memory.review_queue:
        if not item.resolved and _normalize_concept_key(item.concept) == target_key:
            item.resolved = True
            item.resolved_at = now


def record_answer_to_memory(
    memory_dir: Path,
    subject: str,
    *,
    answer: dict[str, Any],
    learning_plan: dict[str, Any] | None = None,
    thread_id: str = "",
) -> SubjectLearnerMemory:
    """Ingest a learner answer from `learn-question` / `learn-problem` into subject memory."""
    memory = load_subject_memory(memory_dir, subject)
    kind = str(answer.get("kind") or "check").strip().lower()
    if kind == "ask":
        return memory

    node_id = str(answer.get("node_id") or answer.get("nodeId") or "").strip()
    concept_title = str(answer.get("concept") or answer.get("target") or "").strip()
    if not concept_title and node_id and isinstance(learning_plan, dict):
        for n in learning_plan.get("nodes") or []:
            if isinstance(n, dict) and str(n.get("id") or "").strip() == node_id:
                concept_title = str(n.get("title") or "").strip()
                break

    q_text = str(answer.get("question_text") or answer.get("questionText") or "").strip()
    if not concept_title:
        concept_title = q_text[:36].rstrip("？?。:：") or "课堂检验"

    dont_know = bool(answer.get("dont_know") or answer.get("dontKnow"))
    correct = answer.get("correct")
    if not isinstance(correct, bool):
        correct = None
    raw_conf = answer.get("confidence")
    confidence = int(raw_conf) if isinstance(raw_conf, (int, float)) else None
    hints_used = int(answer.get("hints_used") or answer.get("hintsUsed") or 0)
    thinking = str(answer.get("thinking") or "").strip()

    error_type = ""
    if dont_know:
        error_type = "知识盲区"
    elif correct is False:
        error_type = "高信心误解" if (confidence is not None and confidence >= 70) else "概念误解"
    elif correct is True and hints_used >= 2:
        error_type = "高提示通过"

    _upsert_concept(
        memory,
        concept_title,
        correct=correct,
        dont_know=dont_know,
        confidence=confidence,
        thinking=thinking,
        error_type=error_type,
        hints_used=hints_used,
        thread_id=thread_id,
    )

    if dont_know or correct is False or (correct is True and hints_used >= 2):
        priority = 2 if (correct is False and confidence is not None and confidence >= 70) else 1
        _enqueue_review(
            memory,
            concept=concept_title,
            question_text=q_text,
            kind=kind,
            error_type=error_type or "概念误解",
            confidence=None if dont_know else confidence,
            hints_used=hints_used,
            thinking=thinking,
            takeaway="",
            priority=priority,
            thread_id=thread_id,
        )
    elif correct is True and (confidence is None or confidence >= 70) and hints_used < 2:
        _resolve_reviews_for_concept(memory, concept_title)

    verdict = (
        "dont_know"
        if dont_know
        else ("correct" if correct is True else ("wrong" if correct is False else "submitted"))
    )
    memory.recent_evidence.append(
        EvidenceEntry(
            id=f"ev_{uuid.uuid4().hex[:10]}",
            concept=concept_title,
            kind=kind,
            verdict=verdict,
            confidence=None if dont_know else confidence,
            hints_used=hints_used,
            error_type=error_type,
            thinking=thinking[:160],
            thread_id=thread_id,
        )
    )
    return save_subject_memory(memory_dir, memory)


def record_plan_to_memory(
    memory_dir: Path,
    subject: str,
    plan: dict[str, Any],
    *,
    thread_id: str = "",
) -> SubjectLearnerMemory:
    """Sync mastered/current roadmap nodes into persistent subject memory."""
    memory = load_subject_memory(memory_dir, subject)
    nodes = plan.get("nodes") if isinstance(plan, dict) else None
    if not isinstance(nodes, list):
        return memory
    changed = False
    for n in nodes:
        if not isinstance(n, dict):
            continue
        title = str(n.get("title") or "").strip()
        status = str(n.get("status") or "pending").strip().lower()
        if not title:
            continue
        key = _normalize_concept_key(title)
        existing = memory.concepts.get(key)
        if status == "done":
            if existing is None or existing.status != "misconception":
                _upsert_concept(memory, title, explicit_status="mastered", thread_id=thread_id)
                changed = True
        elif status == "current" and existing is None:
            _upsert_concept(memory, title, explicit_status="learning", thread_id=thread_id)
            changed = True
    return save_subject_memory(memory_dir, memory) if changed else memory


def record_probe_summary_to_memory(
    memory_dir: Path,
    subject: str,
    probe_summary: dict[str, Any],
    *,
    thread_id: str = "",
) -> SubjectLearnerMemory:
    """Persist structured `probe-summary` diagnostic baseline into subject memory."""
    memory = load_subject_memory(memory_dir, subject)
    solid = [str(x).strip() for x in (probe_summary.get("solid_ground") or []) if str(x).strip()]
    gaps = [str(x).strip() for x in (probe_summary.get("gaps") or []) if str(x).strip()]
    memory.latest_probe = ProbeProfile(
        goal=str(probe_summary.get("goal") or "").strip(),
        solid_ground=solid[:8],
        gaps=gaps[:8],
        starting_point=str(probe_summary.get("starting_point") or "").strip(),
        thread_id=thread_id,
        updated_at=_now_iso(),
    )
    for item in solid:
        key = _normalize_concept_key(item)
        if key not in memory.concepts:
            _upsert_concept(memory, item, explicit_status="mastered", thread_id=thread_id)
    for gap in gaps:
        key = _normalize_concept_key(gap)
        if key not in memory.concepts:
            _upsert_concept(memory, gap, explicit_status="learning", thread_id=thread_id)
    return save_subject_memory(memory_dir, memory)


def record_practice_conclude_to_memory(
    memory_dir: Path,
    subject: str,
    conclude: dict[str, Any],
    *,
    thread_id: str = "",
) -> SubjectLearnerMemory:
    """Ingest a `learn-conclude` verdict block from Practice mode into subject memory."""
    memory = load_subject_memory(memory_dir, subject)
    target = str(conclude.get("target") or "").strip() or "刷题考点"
    verdict = str(conclude.get("verdict") or "partial").strip().lower()
    error_type = str(conclude.get("error_type") or "").strip()
    hints_used = int(conclude.get("hints_used") or 0)
    takeaway = str(conclude.get("takeaway") or "").strip()
    needs_retest = bool(conclude.get("needs_retest"))

    correct = True if verdict == "correct" else (False if verdict == "wrong" else None)
    _upsert_concept(
        memory,
        target,
        correct=correct,
        hints_used=hints_used,
        error_type=error_type,
        thinking=takeaway,
        thread_id=thread_id,
    )

    if needs_retest or verdict in ("wrong", "partial") or hints_used >= 2:
        _enqueue_review(
            memory,
            concept=target,
            question_text=takeaway or target,
            kind="practice",
            error_type=error_type or ("高提示通过" if hints_used >= 2 else "待巩固"),
            confidence=None,
            hints_used=hints_used,
            thinking="",
            takeaway=takeaway,
            priority=2 if verdict == "wrong" else 1,
            thread_id=thread_id,
        )
    elif verdict == "correct" and hints_used < 2:
        _resolve_reviews_for_concept(memory, target)

    memory.recent_evidence.append(
        EvidenceEntry(
            id=f"ev_{uuid.uuid4().hex[:10]}",
            concept=target,
            kind="practice",
            verdict=verdict,
            hints_used=hints_used,
            error_type=error_type,
            thinking=takeaway[:160],
            thread_id=thread_id,
        )
    )
    return save_subject_memory(memory_dir, memory)


def resolve_review_item(memory_dir: Path, subject: str, item_id: str) -> SubjectLearnerMemory:
    memory = load_subject_memory(memory_dir, subject)
    now = _now_iso()
    for item in memory.review_queue:
        if item.id == item_id:
            item.resolved = True
            item.resolved_at = now
            key = _normalize_concept_key(item.concept)
            if key in memory.concepts and memory.concepts[key].status in ("misconception", "learning"):
                memory.concepts[key].status = "fragile"
                memory.concepts[key].updated_at = now
            break
    return save_subject_memory(memory_dir, memory)


def delete_concept_record(memory_dir: Path, subject: str, concept_id: str) -> SubjectLearnerMemory:
    memory = load_subject_memory(memory_dir, subject)
    memory.concepts.pop(concept_id, None)
    memory.concepts.pop(_normalize_concept_key(concept_id), None)
    return save_subject_memory(memory_dir, memory)


def clear_subject_memory(memory_dir: Path, subject: str) -> SubjectLearnerMemory:
    clean_subj = (subject or "").strip() or "__general__"
    fresh = SubjectLearnerMemory(subject=clean_subj)
    return save_subject_memory(memory_dir, fresh)


def summarize_memory_stats(memory: SubjectLearnerMemory) -> dict[str, Any]:
    concepts = list(memory.concepts.values())
    mastered = sum(1 for c in concepts if c.status == "mastered")
    fragile = sum(1 for c in concepts if c.status == "fragile")
    misconception = sum(1 for c in concepts if c.status == "misconception")
    learning = sum(1 for c in concepts if c.status == "learning")
    pending_reviews = [r for r in memory.review_queue if not r.resolved]
    return {
        "total_concepts": len(concepts),
        "mastered_count": mastered,
        "fragile_count": fragile,
        "misconception_count": misconception,
        "learning_count": learning,
        "pending_reviews_count": len(pending_reviews),
        "high_priority_reviews_count": sum(1 for r in pending_reviews if r.priority >= 2),
    }


def serialize_subject_memory(memory: SubjectLearnerMemory) -> dict[str, Any]:
    status_rank = {"misconception": 0, "fragile": 1, "learning": 2, "mastered": 3}
    sorted_concepts = sorted(
        memory.concepts.values(),
        key=lambda c: (status_rank.get(c.status, 9), c.updated_at),
    )
    sorted_reviews = sorted(
        memory.review_queue,
        key=lambda r: (r.resolved, -r.priority, r.created_at),
    )
    return {
        "subject": memory.subject,
        "updated_at": memory.updated_at,
        "stats": summarize_memory_stats(memory),
        "concepts": [c.model_dump() for c in sorted_concepts],
        "review_queue": [r.model_dump() for r in sorted_reviews],
        "recent_evidence": [e.model_dump() for e in memory.recent_evidence[-12:]],
        "latest_probe": memory.latest_probe.model_dump() if memory.latest_probe else None,
    }


def format_memory_prompt_block(
    memory: SubjectLearnerMemory | None,
    *,
    mode: str = "chat",
) -> str:
    """Format a compact cross-session learning profile block for prompt injection."""
    if memory is None:
        return ""
    concepts = list(memory.concepts.values())
    pending_reviews = [r for r in memory.review_queue if not r.resolved]
    if not concepts and not pending_reviews and memory.latest_probe is None:
        return ""

    lines = [f"### 跨会话学习画像（学科：{memory.subject}，来自历史教学与刷题沉淀）"]

    misconceptions = [c for c in concepts if c.status == "misconception"]
    fragile = [c for c in concepts if c.status == "fragile"]
    mastered = [c for c in concepts if c.status == "mastered"]

    if misconceptions:
        items = [
            f"{c.title}（{'; '.join(c.misconceptions[-2:])}）" if c.misconceptions else c.title
            for c in misconceptions[:6]
        ]
        lines.append("- **高信心误解（须优先精准修补）**：" + "；".join(items))
    if fragile:
        lines.append("- **脆弱掌握（需换情境巩固）**：" + "、".join(c.title for c in fragile[:8]))
    if mastered:
        lines.append("- **已稳固掌握（可直接作为前提，勿重复讲基础）**：" + "、".join(c.title for c in mastered[:10]))

    if memory.latest_probe and (memory.latest_probe.solid_ground or memory.latest_probe.gaps):
        if memory.latest_probe.solid_ground:
            lines.append("- **历史摸底稳固下界**：" + "、".join(memory.latest_probe.solid_ground[:5]))
        if memory.latest_probe.gaps:
            lines.append("- **历史摸底薄弱上界**：" + "、".join(memory.latest_probe.gaps[:5]))

    if pending_reviews:
        top_reviews = sorted(pending_reviews, key=lambda r: (-r.priority, r.created_at))[:5]
        lines.append(
            "- **待复测错题/高提示队列**"
            + ("（刷题模式请在合适时机用新情境交错复测）：" if mode == "practice" else "：")
        )
        for r in top_reviews:
            meta = [r.error_type]
            if r.confidence is not None:
                meta.append(f"当时信心 {r.confidence}%")
            if r.hints_used > 0:
                meta.append(f"用了 {r.hints_used} 级提示")
            snippet = f" — {r.question_text[:55]}" if r.question_text else ""
            lines.append(f"  - {r.concept}（{'，'.join(meta)}）{snippet}")

    return "\n".join(lines)
