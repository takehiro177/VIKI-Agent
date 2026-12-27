"""One line of text a person reads."""

from __future__ import annotations

import pytest

from viki_agent.one_line import is_one_line


@pytest.mark.parametrize(
    "text",
    ["", "plain words", "仕事\u3000の場所", "\U0001f469\u200d\U0001f4bb", "a\u200bb", "a\xa0b"],
)
def test_ordinary_text_is_one_line(text: str) -> None:
    assert is_one_line(text)


@pytest.mark.parametrize(
    "char",
    ["\n", "\t", "\x00", "\x85", "\u2028", "\u2029", "\ud800", "\u202e", "\U000e0041"],
)
def test_a_break_or_a_hidden_character_is_not(char: str) -> None:
    assert not is_one_line(f"a{char}b")
