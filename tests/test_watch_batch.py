import importlib

from ai_learning.config import AppConfig


def test_asset_batch_scans_library_once_and_keeps_distinct_note_events(tmp_path, monkeypatch):
    web = importlib.import_module("ai_learning.web.app")
    calls = []

    def scan(*args):
        calls.append(args)
        return []

    monkeypatch.setattr(web, "_watch_book_targets", scan)
    vault = tmp_path.resolve() / "vault"
    paths = [vault / "算法" / "assets" / f"{n}.png" for n in range(100)]
    paths += [vault / "算法" / "笔记.md"] * 2
    args = tmp_path / "notes", tmp_path / "books", vault, AppConfig()
    events = web._classify_change_batch(paths, *args)
    assert len(calls) == 1
    assert len(events) == 101
    assert events[-1]["filename"] == "笔记.md"
    web._classify_change_batch(paths[:1], *args)
    assert len(calls) == 2
