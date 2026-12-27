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
    data = package(
        {
            "ppt/presentation.xml": '<p xmlns:r="r"><sldId r:id="r1"/><sldId r:id="r2"/></p>',
            "ppt/_rels/presentation.xml.rels": (
                '<r><a Id="r1" Target="slides/slide1.xml"/>'
                '<a Id="r2" Target="slides/slide2.xml"/></r>'
            ),
            **{f"ppt/slides/slide{i}.xml": "<p><t>Text</t></p>" for i in (1, 2)},
        }
    )
    # Three elements each in the deck and its links, and two in each slide.
    monkeypatch.setattr(document_text, "_MAX_ELEMENTS", 10)
    assert extract_text("file.pptx", data) == "Text\n\nText"
    monkeypatch.setattr(document_text, "_MAX_ELEMENTS", 9)
    with pytest.raises(ValueError):
        extract_text("file.pptx", data)


def test_a_slide_run_that_names_a_symbol_font_adds_no_character() -> None:
    font = '<latin typeface="Arial"/><sym typeface="Arial"/>'
    run = f"<p><r><rPr>{font}</rPr><t>Dose</t></r></p>"
    slide = f"<sld>{run}<p><endParaRPr>{font}</endParaRPr></p></sld>"
    data = package(
        {
            "ppt/presentation.xml": '<deck xmlns:r="r"><sldId r:id="r1"/></deck>',
            "ppt/_rels/presentation.xml.rels": '<a><b Id="r1" Target="slides/slide1.xml"/></a>',
            "ppt/slides/slide1.xml": slide,
        }
    )
    assert extract_text("file.pptx", data) == "Dose"


def test_slides_come_in_the_order_of_the_decks_list() -> None:
    """A tool that moves a slide may keep its file number, so only the list knows the order."""
    slides = {"r1": "slides/slide10.xml", "r2": "/ppt/slides/slide2.xml", "r3": "slides/slide1.xml"}
    data = package(
        {
            "ppt/presentation.xml": (
                '<p:presentation xmlns:p="p" xmlns:r="r" xmlns:p14="p14"><p:sldIdLst>'
                '<p:sldId id="256" r:id="r2"/><p:sldId id="257" r:id="r1"/>'
                '<p:sldId id="258" r:id="r3"/></p:sldIdLst>'
                '<p14:sldIdLst><p14:sldId id="258"/></p14:sldIdLst></p:presentation>'
            ),
            "ppt/_rels/presentation.xml.rels": "<Relationships>"
            + "".join(f'<Relationship Id="{i}" Target="{name}"/>' for i, name in slides.items())
            + "</Relationships>",
            "ppt/slides/slide1.xml": "<p><t>Last</t></p>",
            "ppt/slides/slide2.xml": "<p><t>First</t></p>",
            "ppt/slides/slide10.xml": "<p><t>Second</t></p>",
            "ppt/notesSlides/notesSlide1.xml": "<p><t>Notes</t></p>",
        }
    )
    assert extract_text("file.pptx", data) == "First\n\nSecond\n\nLast"


def word(body: str) -> bytes:
    names = " ".join(f'xmlns:{p}="urn:{p}"' for p in ("w", "mc", "wps", "v"))
    return package({"word/document.xml": f"<w:document {names}>{body}</w:document>"})


def test_a_word_text_box_is_read_once() -> None:
    """Word stores the box twice: for itself, and as a fallback for older programs."""
    box = "<w:txbxContent><w:p><w:r><w:t>In the box</w:t></w:r></w:p></w:txbxContent>"
    body = (
        "<w:p><w:r><w:t>Before</w:t></w:r><w:r><mc:AlternateContent>"
        f'<mc:Choice Requires="wps"><wps:txbx>{box}</wps:txbx></mc:Choice>'
        f"<mc:Fallback><v:textbox>{box}</v:textbox></mc:Fallback>"
        "</mc:AlternateContent></w:r></w:p><w:p><w:r><w:t>After</w:t></w:r></w:p>"
    )
    text = extract_text("a.docx", word(body))
    assert text.count("In the box") == 1
    assert text.startswith("Before") and text.endswith("After")


def test_word_characters_written_as_elements_leave_a_trace() -> None:
    run = "<w:t>5</w:t><w:noBreakHyphen/><w:t>10 mg</w:t><w:cr/><w:t>if </w:t><w:sym/><w:t>3</w:t>"
    assert extract_text("a.docx", word(f"<w:p><w:r>{run}</w:r></w:p>")) == "5-10 mg\nif \ufffd3"


def test_word_text_moved_away_is_read_only_where_it_went() -> None:
    moved = "<w:p><w:{0}><w:r><w:t>Moved</w:t></w:r></w:{0}></w:p>"
    middle = "<w:p><w:r><w:t>Middle</w:t></w:r></w:p>"
    body = moved.format("moveFrom") + middle + moved.format("moveTo")
    assert extract_text("a.docx", word(body)) == "Middle\nMoved"


def word_pdf(*contents: bytes, font: bytes = b"/Subtype/TrueType", extra: bytes = b"") -> bytes:
    """A PDF laid out as Word exports one: each page's dictionary right before its text stream."""
    parts = [b"%PDF-1.7\r\n1 0 obj\r\n<</Type/Catalog/Pages 2 0 R>>\r\nendobj\r\n"]
    for index, content in enumerate(contents):
        number, body = 3 + 2 * index, zlib.compress(content)
        parts += [
            b"%d 0 obj\r\n<</Type/Page/Parent 2 0 R/Resources<</Font<</F1 90 0 R>>" % number,
            b"/ProcSet[/PDF/Text/ImageB/ImageC/ImageI] >>/MediaBox[ 0 0 612 792] ",
            b"/Contents %d 0 R/Group<</Type/Group/S/Transparency/CS/DeviceRGB>>" % (number + 1),
            b"/Tabs/S/StructParents 0>>\r\nendobj\r\n",
            b"%d 0 obj\r\n<</Filter/FlateDecode/Length %d>>\r\n" % (number + 1, len(body)),
            b"stream\r\n" + body + b"\r\nendstream\r\nendobj\r\n",
        ]
    parts += [b"90 0 obj\r\n<</Type/Font", font, b"/Name/F1>>\r\nendobj\r\n", extra]
    parts.append(b"trailer\r\n<</Root 1 0 R>>\r\n%%EOF")
    return b"".join(parts)


def test_every_page_of_a_word_pdf_is_read() -> None:
    data = word_pdf(b"BT /F1 11 Tf (Page one) Tj ET", b"BT /F1 11 Tf (Page two) Tj ET")
    assert extract_text("a.pdf", data) == "Page one\nPage two"


@pytest.mark.parametrize(
    "own",
    [
        b"/Type/XObject/Subtype/Image/Width 1",
        b"/Type /XObject /Subtype /Image /Width 1",
        b"/Length1 40",
        b"/Subtype/Type1C",
        b"/Subtype/CIDFontType0C",
        b"/Subtype/OpenType",
    ],
)
def test_a_picture_or_font_stream_holds_no_text(own: bytes) -> None:
    body = zlib.compress(b"BT (Not text) Tj ET")
    stream = b"91 0 obj\r\n<<%s/Filter/FlateDecode/Length %d>>\r\nstream\r\n" % (own, len(body))
    extra = stream + body + b"\r\nendstream\r\nendobj\r\n"
    assert extract_text("a.pdf", word_pdf(b"BT (Text) Tj ET", extra=extra)) == "Text"


def test_the_object_before_a_stream_does_not_describe_it() -> None:
    extra = b"91 0 obj\r\n<</Type/Sig/Filter/Adobe.PPKLite>>\r\nendobj\r\n"
    extra += (
        b"92 0 obj\r\n<</Length 21>>\r\nstream\r\nBT (Signed page) Tj ET\r\nendstream\r\nendobj\r\n"
    )
    assert extract_text("a.pdf", word_pdf(b"BT (Text) Tj ET", extra=extra)) == "Text\nSigned page"


def packed_fonts() -> bytes:
    body = zlib.compress(b"92 0 <</Type/Font/Subtype/Type0/Encoding/Identity-H>>")
    head = b"91 0 obj\r\n<</Type/ObjStm/N 1/First 5/Filter/FlateDecode/Length %d>>" % len(body)
    return head + b"\r\nstream\r\n" + body + b"\r\nendstream\r\nendobj\r\n"


@pytest.mark.parametrize(
    "font",
    [
        {"font": b"/Subtype/Type0/BaseFont/BCDEEE+Gothic/Encoding/Identity-H"},
        {"extra": packed_fonts()},
    ],
    ids=["plain", "in an object stream"],
)
def test_a_pdf_whose_font_uses_glyph_numbers_is_refused(font: dict[str, bytes]) -> None:
    """The second page would read as nonsense, and leaving it out would hide the gap."""
    data = word_pdf(b"BT (Readable) Tj ET", b"BT [<0A3B2C41>-3<1B2E3344>] TJ ET", **font)
    with pytest.raises(ValueError):
        extract_text("a.pdf", data)


def test_the_word_stream_in_a_link_or_a_title_begins_none() -> None:
    link = b"80 0 obj\r\n<</URI(https://x.example/bitstream/1/a.pdf)>>\r\nendobj\r\n"
    title = b"81 0 obj\r\n<</Title(Upstream processing)>>\r\nendobj\r\n"
    pages = word_pdf(b"BT (One) Tj ET", b"BT (Two) Tj ET", extra=title)
    data = pages.replace(b"endobj\r\n", b"endobj\r\n" + link, 1)
    assert extract_text("a.pdf", data) == "One\nTwo"


def test_a_strings_own_balanced_parentheses_are_text() -> None:
    page = word_pdf(b"BT (dose (5 mg (max)) daily) Tj ET")
    assert extract_text("a.pdf", page) == "dose (5 mg (max)) daily"


def test_pdf_text_objects() -> None:
    stream = zlib.compress(rb"BT [(Hello) -50 ( world)] TJ (a \(test\)) Tj ET")
    pdf = b"%PDF-1.7\n<</Filter /FlateDecode>>stream\n" + stream + b"\nendstream\n%%EOF"
    assert extract_text("test.pdf", pdf) == "Hello world\na (test)"


def test_a_word_gap_written_as_a_move_is_a_space_and_a_kern_is_none() -> None:
    stream = zlib.compress(
        rb"BT /F8 9.96 Tf -333 0 Td [(This)-333(is)-250.5(k)28(er)-27(ned)-1000(T)83(eX)]TJ ET"
    )
    data = b"%PDF-1.4\n<</Filter /FlateDecode>>stream\n" + stream + b"\nendstream\n%%EOF"
    assert extract_text("paper.pdf", data) == "This is kerned TeX"


def test_word_main_part_is_the_one_the_package_names() -> None:
    kind = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument"
    data = package(
        {
            "_rels/.rels": f'<r><x Type="{kind}" Target="word/document2.xml"/></r>',
            "word/document2.xml": "<p><t>Text</t></p>",
        }
    )
    assert extract_text("file.docx", data) == "Text"


def test_pdf_token_budget_is_shared_by_streams(monkeypatch: pytest.MonkeyPatch) -> None:
    pdf = b"%PDF-1.7\n" + b"<<>>stream\nBT (Text) Tj ET\nendstream\n" * 2 + b"%%EOF"
    monkeypatch.setattr(document_text, "_MAX_PDF_TOKENS", 8)
    assert extract_text("test.pdf", pdf) == "Text\nText"
    monkeypatch.setattr(document_text, "_MAX_PDF_TOKENS", 7)
    with pytest.raises(ValueError):
        extract_text("test.pdf", pdf)


@pytest.mark.parametrize(
    ("name", "data"),
    [
        ("test.docx", package({"word/document.xml": "<p><t>Text</t></p>"})),
        ("test.pdf", b"%PDF-1.7\n<<>>stream\nBT (Text) Tj ET\nendstream\n%%EOF"),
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
