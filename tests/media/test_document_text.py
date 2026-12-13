from __future__ import annotations

import io
import zipfile
import zlib

import pytest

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
