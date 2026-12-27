"""What counts as one line of text a person reads: a name, a path, a sentence."""

from __future__ import annotations

import unicodedata

# What breaks a line, or hides text from its reader.
_REFUSED = frozenset({"Cc", "Cf", "Cs", "Zl", "Zp"})
_JOINERS = "\u200b\u200c\u200d"  # format characters that emoji and pasted text hold


def is_one_line(text: str) -> bool:
    """`str.isprintable` is too narrow for this: it also refuses the ideographic space of
    Japanese text and the joiner inside an emoji."""
    return all(char in _JOINERS or unicodedata.category(char) not in _REFUSED for char in text)
