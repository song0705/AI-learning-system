"""Async background job queue for batch material ingestion and append-merge workflows."""

from ai_learning.jobs.queue import (
    AsyncJobManager,
    JobKind,
    JobRecord,
    JobStatus,
    job_manager,
)

__all__ = [
    "AsyncJobManager",
    "JobKind",
    "JobRecord",
    "JobStatus",
    "job_manager",
]
