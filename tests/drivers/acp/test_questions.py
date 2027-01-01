"""An agent's form as a question card, and what the agent gets back."""

from __future__ import annotations

from typing import Any

import pytest

from viki_agent.drivers.acp.questions import (
    MAX_FIELDS,
    MSG_DISMISSED,
    Form,
    form,
)
from viki_agent.drivers.base import QuestionAnswer
from viki_agent.events import QuestionOption


def asked(*required: str, message: str = "Which one?", **fields: dict[str, Any]) -> dict[str, Any]:
    schema = {"type": "object", "properties": fields, "required": list(required)}
    return {"mode": "form", "message": message, "requestedSchema": schema, "toolCallId": "c"}


MANY = asked()
MANY["requestedSchema"]["properties"] = {
    f"f{n}": {"type": "boolean"} for n in range(MAX_FIELDS + 1)
}


async def shown(params: dict[str, Any]) -> Form:
    card = form(params)
    assert card is not None
    return card


def picks(card: Form, *answers: str) -> Any:
    """What the agent gets when the card's questions are answered in turn."""
    named = {q.question: answer for q, answer in zip(card.card.questions, answers, strict=True)}
    return card.result(QuestionAnswer(answers=named))


def accept(**content: Any) -> dict[str, Any]:
    return {"action": "accept", "content": content}


async def test_one_field_is_one_question_in_the_agents_words() -> None:
    card = await shown(asked("pick", pick={"type": "string", "enum": ["one", "two"]}))
    (question,) = card.card.questions
    assert (question.question, question.header) == ("Which one?", "pick")
    assert question.options == [QuestionOption(label="one"), QuestionOption(label="two")]
    assert card.call_id == "c" and not question.multi_select
    assert picks(card, "two") == accept(pick="two")
    assert picks(card, "neither") == accept(pick="neither")  # the card takes other words too
    assert card.details()["input"]["questions"][0]["question"] == "Which one?"


@pytest.mark.parametrize(
    ("field", "labels", "picked", "value"),
    [
        ({"type": "boolean"}, ["Yes", "No"], "No", False),
        ({"type": "string", "enum": ["a"], "enumNames": ["First"]}, ["First"], "First", "a"),
        ({"oneOf": [{"const": 1, "title": "One"}, {"const": 2}]}, ["One", "2"], "2", 2),
        ({"type": "string", "enum": ["", "b"]}, ["b"], "b", "b"),
        ({"type": "string"}, [], "In my words", "In my words"),
    ],
)
async def test_a_label_goes_back_as_its_value(
    field: dict[str, Any], labels: list[str], picked: str, value: object
) -> None:
    card = await shown(asked("x", x=field))
    assert [option.label for option in card.card.questions[0].options] == labels
    assert picks(card, picked) == accept(x=value)


async def test_what_a_choice_means_is_on_the_card() -> None:
    choice = {"const": "a", "title": "First", "description": " The quick one "}
    card = await shown(asked("x", x={"oneOf": [choice, {"const": "b"}]}))
    options = card.card.questions[0].options
    assert [(o.label, o.description) for o in options] == [("First", "The quick one"), ("b", "")]
    assert picks(card, "First") == accept(x="a")


async def test_several_choices_go_back_as_a_list() -> None:
    names = ["Red, dark", "Red", "Blue"]
    card = await shown(asked("x", x={"type": "array", "items": {"enum": names}}))
    assert card.card.questions[0].multi_select
    assert picks(card, "Red, dark, Blue") == accept(x=["Red, dark", "Blue"])
    assert picks(card, "Red") == accept(x=["Red"])
    assert picks(card, "Green") == accept(x=["Green"])


async def test_several_fields_are_several_questions() -> None:
    card = await shown(
        asked(
            "a",
            "b",
            a={"type": "string", "description": "Name?"},
            b={"type": "string", "description": "Name?", "title": "Second"},
            note={"type": "string"},
            more={"type": "boolean", "title": "More?"},
        )
    )
    # Free text that the form can do without is not asked for: the card needs every answer.
    assert [(q.header, q.question) for q in card.card.questions] == [
        ("a", "Which one?\nName?"),
        ("Second", "Name?"),
        ("More?", "More?"),
    ]
    assert picks(card, "x", "y", "Yes") == accept(a="x", b="y", more=True)


async def test_two_questions_with_the_same_words_stay_apart() -> None:
    same = {"type": "string", "description": "Name?"}
    card = await shown(asked("a", "b", "c", a=same, b=same, c=same))
    assert len({q.question for q in card.card.questions}) == 3
    assert picks(card, "1", "2", "3") == accept(a="1", b="2", c="3")


async def test_a_form_of_free_text_alone_is_still_asked() -> None:
    card = await shown(asked(x={"type": "string"}))
    assert picks(card, "Fine") == accept(x="Fine")


async def test_no_answer_never_tells_the_agent_to_decide() -> None:
    """A "decline" makes one agent go on by its own judgment."""
    card = await shown(asked("x", x={"type": "string", "enum": ["a"]}))
    assert card.result(QuestionAnswer(response="Do neither.")) == accept(answer="Do neither.")
    for empty in (QuestionAnswer(), QuestionAnswer(answers={"Which one?": "  "}, response=" ")):
        assert card.result(empty) == accept(answer=MSG_DISMISSED)
    assert card.result(None) == {"action": "cancel"}


@pytest.mark.parametrize(
    "params",
    [
        {**asked("x", x={"type": "string"}), "mode": "url"},
        asked("x", message="  ", x={"type": "string"}),
        asked(),
        MANY,
        asked("x", x={"type": "string", "description": "x" * 2_000_000}),
        {},
    ],
)
async def test_a_form_that_no_card_can_show_is_none(params: dict[str, Any]) -> None:
    assert form(params) is None


def several(*labels: str) -> dict[str, Any]:
    return asked("x", x={"type": "array", "items": {"enum": list(labels)}})


@pytest.mark.parametrize(
    "labels",
    [
        ("A", "B", "A, B"),
        ("Red, dark", "Red", "dark"),
        # No label is made of the others, yet "a, b, c" still reads two ways.
        ("a, b", "c", "a", "b, c"),
        # It can read one way only, but to find that out would take long.
        (", ".join(["x"] * 200), ", ".join(["y"] * 200)),
    ],
    ids=["a label of two", "a part of one", "no label of others", "many commas"],
)
async def test_several_choices_that_join_two_ways_are_asked_in_plain_text(
    labels: tuple[str, ...],
) -> None:
    assert form(several(*labels)) is None
    # One choice of the same labels goes back as it is.
    one = await shown(asked("x", x={"type": "string", "enum": list(labels)}))
    assert picks(one, labels[-1]) == accept(x=labels[-1])


@pytest.mark.parametrize(
    ("labels", "picked", "values"),
    [
        (("Red, dark", "Red", "Blue"), "Red, Red, dark", ["Red", "Red, dark"]),
        (("Yes, now", "No, later"), "Yes, now, No, later", ["Yes, now", "No, later"]),
        # The longest label that fits first is not the one that was picked.
        (("a", "a, b", "b, c"), "a, b, c", ["a", "b, c"]),
    ],
)
async def test_labels_with_commas_that_join_one_way_are_read(
    labels: tuple[str, ...], picked: str, values: list[str]
) -> None:
    card = await shown(several(*labels))
    assert picks(card, picked) == accept(x=values)
