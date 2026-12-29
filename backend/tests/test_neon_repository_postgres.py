"""Runs the repository's SQL on a real server. Set C9_TEST_DATABASE_URL to a disposable database."""

from __future__ import annotations

import os
import uuid
from collections.abc import Iterator

import psycopg
import pytest

from c9_draftnexus.api.routes import build_instant_demo_state
from c9_draftnexus.catalog import LOL_CHAMPIONS
from c9_draftnexus.db.neon import (
    IdempotencyConflictError,
    NeonDraftSessionRepository,
    WorkspaceQuotaError,
)
from c9_draftnexus.models import DraftSessionDetail

DATABASE_URL = os.environ.get("C9_TEST_DATABASE_URL", "")
pytestmark = pytest.mark.skipif(not DATABASE_URL, reason="C9_TEST_DATABASE_URL is not set")


@pytest.fixture
def workspace() -> Iterator[str]:
    name = f"pytest-{uuid.uuid4().hex}"
    yield name
    with psycopg.connect(DATABASE_URL) as conn:
        conn.execute("DELETE FROM draft_sessions WHERE workspace_id = %s", (name,))


def _save(
    repo: NeonDraftSessionRepository,
    workspace_id: str,
    session_id: uuid.UUID,
    title: str = "Prep",
) -> DraftSessionDetail:
    state = build_instant_demo_state([str(c["championId"]) for c in LOL_CHAMPIONS])
    return repo.create_session(
        session_id=session_id,
        workspace_id=workspace_id,
        title=title,
        opponent_id=state.teamBId,
        patch_window="14.24",
        coach_notes="",
        game_number=3,
        team_a_wins=1,
        team_b_wins=1,
        fearless_lockout_count=20,
        series_completed=False,
        state=state,
    )


def test_saved_draft_round_trips_and_is_scoped_to_its_workspace(workspace: str) -> None:
    repo = NeonDraftSessionRepository(DATABASE_URL)
    saved = _save(repo, workspace, uuid.uuid4())
    assert repo.get_session(saved.id, workspace_id=workspace) == saved
    assert [s.id for s in repo.list_sessions(workspace_id=workspace) if not s.readOnly] == [saved.id]
    with pytest.raises(KeyError):
        repo.get_session(saved.id, workspace_id="someone-else")
    assert repo.delete_session(saved.id, workspace_id="someone-else")[0] == "not_found"
    assert repo.delete_session(saved.id, workspace_id=workspace)[0] == "deleted"


def test_retried_save_is_stored_once_even_at_quota(workspace: str) -> None:
    repo = NeonDraftSessionRepository(DATABASE_URL)
    key = uuid.uuid4()
    first = _save(repo, workspace, key)
    assert first.id == str(key)
    with pytest.raises(IdempotencyConflictError):
        _save(repo, workspace, key, title="Different")
    with pytest.raises(IdempotencyConflictError):
        _save(repo, "someone-else", key)
    for _ in range(49):
        _save(repo, workspace, uuid.uuid4())
    assert _save(repo, workspace, key) == first
    with pytest.raises(WorkspaceQuotaError):
        _save(repo, workspace, uuid.uuid4())
