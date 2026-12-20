from __future__ import annotations

import io
import zipfile
import zlib
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from viki_agent.media import document_text
from viki_agent.media.document_text import MAX_TEXT, extract_text


def package(parts: dict[str, str]) -> bytes:
    result = io.BytesIO()
    with zipfile.ZipFile(result, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, xml in parts.items():
            archive.writestr(name, xml)
    return result.getvalue()


def test_word_runs_and_only_document_body() -> None:
    data = package(
        {
            "word/document.xml": '<w:p xmlns:w="word"><w:t>One</w:t><w:t> two</w:t></w:p>',
            "word/comments.xml": "<p><t>Comment</t></p>",
        }
    )
    assert extract_text("file.DOCX", data) == "One two"


def test_word_only_reads_tabs_in_runs(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(document_text, "_XML_CHUNK", 7)
    xml = (
        '<w:body xmlns:w="word"><w:p><w:r><w:t>First</w:t></w:r></w:p>'
        '<w:p><w:pPr><w:tabs><w:tab w:pos="42"/></w:tabs></w:pPr>'
        "<w:r><w:t>Next</w:t><w:tab/><w:t>column</w:t><w:br/><w:t>line</w:t></w:r>"
        "</w:p></w:body>"
    )
    assert (
        extract_text("file.docx", package({"word/document.xml": xml}))
        == "First\nNext\tcolumn\nline"
    )


@pytest.mark.parametrize("limit", ["_MAX_DEPTH", "_MAX_ELEMENTS"])
def test_word_enforces_xml_limits(limit: str, monkeypatch: pytest.MonkeyPatch) -> None:
    xml = "<p><r><t>Text</t></r></p>"
    data = package({"word/document.xml": xml})
    monkeypatch.setattr(document_text, limit, 3)
    assert extract_text("file.docx", data) == "Text"
    monkeypatch.setattr(document_text, limit, 2)
    with pytest.raises(ValueError):
        extract_text("file.docx", data)


def test_slide_element_budget_is_shared(monkeypatch: pytest.MonkeyPatch) -> None:
    data = package({f"ppt/slides/slide{i}.xml": "<p><t>Text</t></p>" for i in (1, 2)})
    monkeypatch.setattr(document_text, "_MAX_ELEMENTS", 4)
    assert extract_text("file.pptx", data) == "Text\n\nText"
    monkeypatch.setattr(document_text, "_MAX_ELEMENTS", 3)
    with pytest.raises(ValueError):
        extract_text("file.pptx", data)


def test_slide_order() -> None:
    data = package(
        {
            "ppt/slides/slide10.xml": "<p><t>Last</t></p>",
            "ppt/slides/slide2.xml": "<p><t>First</t></p>",
            "ppt/notesSlides/notesSlide1.xml": "<p><t>Notes</t></p>",
        }
    )
    assert extract_text("file.pptx", data) == "First\n\nLast"


def test_pdf_text_objects() -> None:
    stream = zlib.compress(rb"BT [(Hello) -50 ( world)] TJ (a \(test\)) Tj ET")
    pdf = b"%PDF-1.7\n<</Filter /FlateDecode>>stream\n" + stream + b"\nendstream\n%%EOF"
    assert extract_text("test.pdf", pdf) == "Hello world\na (test)"


def test_pdf_token_budget_is_shared_by_streams(monkeypatch: pytest.MonkeyPatch) -> None:
    pdf = b"%PDF-1.7\n" + b"stream\nBT (Text) Tj ET\nendstream\n" * 2 + b"%%EOF"
    monkeypatch.setattr(document_text, "_MAX_PDF_TOKENS", 8)
    assert extract_text("test.pdf", pdf) == "Text\nText"
    monkeypatch.setattr(document_text, "_MAX_PDF_TOKENS", 7)
    with pytest.raises(ValueError):
        extract_text("test.pdf", pdf)


@pytest.mark.parametrize(
    ("name", "data"),
    [
        ("test.docx", package({"word/document.xml": "<p><t>Text</t></p>"})),
        ("test.pdf", b"%PDF-1.7\nstream\nBT (Text) Tj ET\nendstream\n%%EOF"),
    ],
    ids=["xml", "pdf"],
)
def test_extraction_has_a_deadline(name: str, data: bytes, monkeypatch: pytest.MonkeyPatch) -> None:
    clock = SimpleNamespace(monotonic=Mock(side_effect=[0, 6]))
    monkeypatch.setattr(document_text, "time", clock)
    monkeypatch.setattr(document_text, "_CHECK_INTERVAL", 2)
    with pytest.raises(ValueError):
        extract_text(name, data)


@pytest.mark.parametrize(
    "text",
    ["<!DOCTYPE p><p/>", "<bad", "<p><t>" + "a" * (MAX_TEXT + 1) + "</t></p>"],
    ids=["doctype", "invalid", "over-limit"],
)
def test_invalid_word_text(text: str) -> None:
    with pytest.raises(ValueError):
        extract_text("test.docx", package({"word/document.xml": text}))


def test_no_readable_text() -> None:
    for name, data in (("a.docx", b"x"), ("a.pdf", b"%PDF-1.7\n%%EOF"), ("a.ppt", b"x")):
        with pytest.raises(ValueError):
            extract_text(name, data)
