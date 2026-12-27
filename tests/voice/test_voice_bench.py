"""voice_bench's pure helpers and its exit code: no real engine, no GPU, no network."""

from __future__ import annotations

import io
import json
import math
import struct
import sys
import wave
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))

import voice_bench  # noqa: E402

from viki_agent.voice.voice_engine import Fallback  # noqa: E402


def test_normalize_drops_punctuation_and_folds_width_and_case() -> None:
    assert voice_bench.normalize("Hello, World! It's ＡＢＣ.", "word") == [
        "hello",
        "world",
        "its",
        "abc",
    ]
    assert voice_bench.normalize("今日は、 晴れ。", "char") == list("今日は晴れ")


def test_error_rate_counts_words_for_english_and_characters_for_japanese() -> None:
    assert voice_bench.error_rate("The cat sat.", "the cat sat", "word") == 0
    assert voice_bench.error_rate("the cat sat down", "the cat sit", "word") == 0.5
    assert voice_bench.error_rate("今日は晴れです。", "今日は雨です", "char") == 2 / 7
    assert voice_bench.error_rate("", "", "word") == 0
    assert voice_bench.error_rate("", "text", "word") == 1


def test_edit_distance() -> None:
    assert voice_bench.edit_distance("", "") == 0
    assert voice_bench.edit_distance("abc", "") == 3
    assert voice_bench.edit_distance("kitten", "sitting") == 3
    assert voice_bench.edit_distance(["a", "b"], ["a", "c", "b"]) == 1


def test_percentile_ranks_a_miss_last() -> None:
    values = [1.0, 2.0, 3.0, 4.0, math.inf]
    assert voice_bench.percentile(values, 50) == 3.0
    assert voice_bench.percentile(values, 80) == 4.0
    assert voice_bench.percentile(values, 95) == math.inf
    assert voice_bench.percentile([], 50) is None


def _frame(level: int) -> bytes:
    return struct.pack("<320h", *([level] * 320))


def test_onset_is_the_first_frame_above_minus_35_dbfs() -> None:
    assert voice_bench.onset_ms(bytes(640 * 10)) is None
    tone = _frame(2000)  # -24 dBFS
    assert voice_bench.onset_ms(bytes(640 * 10) + tone + tone) == 200
    quiet = _frame(300)  # -41 dBFS: under the threshold
    assert voice_bench.onset_ms(quiet * 5) is None


def test_memory_used_reads_the_first_gpu_line() -> None:
    assert voice_bench.memory_used_mib("1481\n") == 1481
    assert voice_bench.memory_used_mib(" 812 \n 20\n") == 812
    assert voice_bench.memory_used_mib("[N/A]\n") is None
    assert voice_bench.memory_used_mib("") is None


def test_child_pid_is_the_python_child_of_the_parent() -> None:
    rows = [
        (100, 1, "explorer.exe"),
        (200, 100, "python.exe"),  # the venv launcher
        (201, 200, "conhost.exe"),
        (202, 200, "Python.exe"),  # its child, the worker
        (300, 999, "python.exe"),
    ]
    assert voice_bench.child_pid(rows, 200) == 202
    assert voice_bench.child_pid(rows, 202) is None
    assert voice_bench.child_pid([], 200) is None


def test_select_items_takes_the_first_n_per_language_and_quiet_kind() -> None:
    items = [
        {"wav": "ja0", "kind": "speech", "language": "ja"},
        {"wav": "ja1", "kind": "speech", "language": "ja"},
        {"wav": "en0", "kind": "speech", "language": "en"},
        {"wav": "fr0", "kind": "speech", "language": "fr"},
        {"wav": "sw0", "kind": "switch", "language": "auto"},
        {"wav": "s0", "kind": "silence", "language": "auto"},
        {"wav": "s1", "kind": "silence", "language": "auto"},
        {"wav": "n0", "kind": "noise", "language": "auto"},
    ]
    chosen = voice_bench.select_items(items, ["ja", "en"], 1)
    assert [item["wav"] for item in chosen] == ["ja0", "en0", "s0", "n0"]
    assert len(voice_bench.select_items(items, ["ja", "en"], None)) == 6


def test_summarize_counts_a_miss_in_the_percentile_and_text_on_quiet_items() -> None:
    def row(kind: str, language: str, onset: float | None, release: float | None) -> dict:
        return {
            "kind": kind,
            "language": language,
            "onset_partial_s": onset,
            "release_done_s": release,
            "error": 0.1,
            "partials": 1 if kind == "noise" else 0,
            "finals": 0,
            "capture_error": None,
        }

    rows = [
        row("speech", "ja", 1.0, 0.2),
        row("speech", "ja", None, 16.0),
        row("noise", "auto", None, 0.1),
    ]
    summary = voice_bench.summarize(rows, latency=True)
    ja = summary["languages"]["ja"]
    assert ja["onset_partial_p50_s"] == 1.0
    assert ja["onset_partial_p95_s"] is None
    assert ja["release_done_misses"] == 1
    assert ja["mean_error_pct"] == 10.0
    assert summary["silence_and_noise"] == {
        "captures": 1,
        "nonempty_finals": 0,
        "nonempty_partials": 1,
    }
    assert (
        "onset_partial_p95_s" not in voice_bench.summarize(rows, latency=False)["languages"]["ja"]
    )


def _stub_engine(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, engine: SimpleNamespace) -> None:
    monkeypatch.setattr(voice_bench.voice_engine, "VoiceEngine", lambda *_a, **_k: engine)
    monkeypatch.setattr(voice_bench.config, "data_dir", lambda _env: tmp_path)
    monkeypatch.setattr(voice_bench.shutil, "which", lambda _name: None)
    monkeypatch.setattr(voice_bench, "hash_seconds", lambda _data, _engine: 0.0)


def _engine() -> SimpleNamespace:
    return SimpleNamespace(
        start=AsyncMock(),
        close=AsyncMock(),
        model_id="large-v3-turbo-q8_0",
        backend="cuda",
        device="gpu",
        fallback=None,
        pid=None,
    )


def _fixtures(folder: Path, *items: tuple[str, str], reference: str = "hello") -> str:
    """A manifest of (kind, language) items, each with a short silent clip."""
    entries = []
    for number, (kind, language) in enumerate(items):
        with wave.open(str(folder / f"{number}.wav"), "wb") as wav:
            wav.setparams((1, 2, 16_000, 0, "NONE", "NONE"))
            wav.writeframes(bytes(640))
        entry = {"wav": f"{number}.wav", "kind": kind, "language": language}
        entries.append(entry | {"reference": reference})
    (folder / "manifest.json").write_text(json.dumps({"items": entries}), encoding="utf-8")
    return str(folder)


def test_a_fallback_during_the_run_is_told_per_row_and_in_the_report(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    engine = _engine()

    async def start() -> None:
        if engine.start.await_count == 2:
            engine.model_id, engine.backend, engine.device = "small-q8_0", "cpu", None
            engine.fallback = Fallback("cuda", "worker_crashed", None)

    engine.start.side_effect = start
    _stub_engine(monkeypatch, tmp_path, engine)
    captures = [voice_bench.Capture(error="worker_crashed"), voice_bench.Capture(done=1.0)]
    monkeypatch.setattr(voice_bench, "run_capture", AsyncMock(side_effect=captures))
    fixtures = _fixtures(tmp_path, ("speech", "en"), ("speech", "en"))
    out = tmp_path / "r.json"

    assert voice_bench.main([fixtures, "--languages", "en", "--out", str(out)]) == 0
    saved = json.loads(out.read_text(encoding="utf-8"))
    assert [(r["backend"], r["model"]) for r in saved["rows"]] == [
        ("cuda", "large-v3-turbo-q8_0"),
        ("cpu", "small-q8_0"),
    ]
    report = saved["report"]
    assert (report["backend"], report["model"], report["device"]) == ("cpu", "small-q8_0", None)
    assert report["fallback"]["code"] == "worker_crashed"
    assert report["mixed"] == ["cpu small-q8_0", "cuda large-v3-turbo-q8_0"]


def test_a_run_where_no_speech_item_finished_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _stub_engine(monkeypatch, tmp_path, _engine())
    failed = voice_bench.Capture(error="worker_timeout")
    monkeypatch.setattr(voice_bench, "run_capture", AsyncMock(return_value=failed))
    fixtures = _fixtures(tmp_path, ("speech", "en"))

    assert voice_bench.main([fixtures, "--languages", "en"]) == 1


def test_languages_that_match_no_speech_item_are_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _stub_engine(monkeypatch, tmp_path, _engine())
    monkeypatch.setattr(voice_bench, "run_capture", AsyncMock())
    fixtures = _fixtures(tmp_path, ("speech", "ja"), ("silence", ""))

    assert voice_bench.main([fixtures, "--languages", "jp"]) == 2
    assert "--languages" in capsys.readouterr().err


def test_zero_fixtures_per_language_are_refused_before_an_engine_starts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    run = AsyncMock()
    monkeypatch.setattr(voice_bench, "run_capture", run)
    fixtures = _fixtures(tmp_path, ("speech", "en"))

    with pytest.raises(SystemExit) as refused:
        voice_bench.main([fixtures, "--per-language", "0"])
    assert refused.value.code == 2 and "at least 1" in capsys.readouterr().err
    run.assert_not_called()


def test_texts_outside_the_console_code_page_are_escaped_and_saved(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _stub_engine(monkeypatch, tmp_path, _engine())
    done = voice_bench.Capture(done=1.0)
    monkeypatch.setattr(voice_bench, "run_capture", AsyncMock(return_value=done))
    fixtures = _fixtures(tmp_path, ("speech", "ja"), reference="\u3053")
    out = tmp_path / "r.json"
    buffer = io.BytesIO()
    console = io.TextIOWrapper(buffer, encoding="cp1252")
    monkeypatch.setattr(sys, "stdout", console)

    argv = [fixtures, "--languages", "ja", "--show-text", "--out", str(out)]
    assert voice_bench.main(argv) == 0
    console.flush()
    assert b"\\u3053" in buffer.getvalue()
    assert json.loads(out.read_text(encoding="utf-8"))["rows"][0]["reference"] == "\u3053"


@pytest.mark.parametrize(
    ("asked", "fallback", "code"),
    [
        ("cuda", None, 0),
        ("cuda", Fallback("cuda", "backend_unavailable", "no_device"), 1),
        ("auto", Fallback("cuda", "backend_unavailable", "no_device"), 0),
    ],
)
def test_a_smoke_of_a_named_backend_fails_when_the_cpu_did_the_work(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    asked: str,
    fallback: Fallback | None,
    code: int,
) -> None:
    engine = SimpleNamespace(
        start=AsyncMock(),
        close=AsyncMock(),
        model_id="small-q8_0",
        backend="cpu" if fallback else "cuda",
        device=None,
        fallback=fallback,
        pid=None,
    )
    _stub_engine(monkeypatch, tmp_path, engine)
    done = {"done_within_final_timeout": True}
    monkeypatch.setattr(voice_bench, "_smoke", AsyncMock(return_value=done))

    assert voice_bench.main(["--smoke", "--backend", asked]) == code
    err = capsys.readouterr().err
    reason = "cuda failed (backend_unavailable no_device): used the CPU instead\n"
    assert err == (reason if fallback else "")
