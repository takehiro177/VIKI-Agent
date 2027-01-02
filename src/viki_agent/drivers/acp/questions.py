"""An agent's question form as a question card, and the card's answer as the form's."""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Iterable, Mapping
from dataclasses import asdict, dataclass
from typing import Any

from viki_agent.drivers.acp.signals import Object
from viki_agent.drivers.acp.updates import items, obj, text
from viki_agent.drivers.base import QuestionAnswer
from viki_agent.drivers.cards import MAX_QUESTION_BYTES, card_json
from viki_agent.events import Question, QuestionAsked, QuestionOption

MAX_FIELDS = 8
MAX_OPTIONS = 64
MAX_LABEL_PARTS = 256  # of all labels together, cut at their commas
# A form's own "decline" can tell an agent to decide by itself. So each reply goes back as words.
ANSWER = "answer"
MSG_DISMISSED = "The owner did not choose an answer. Do not assume one; ask in the chat."
MSG_NOT_SHOWN = (
    "VIKI Agent could not show this question. Do not assume an answer; ask in plain text."
)


@dataclass(frozen=True)
class _Field:
    key: str
    options: Mapping[str, Any]  # label to value; empty for free text
    many: bool


@dataclass(frozen=True)
class _Choice:
    value: Any
    about: str = ""


@dataclass
class Form:
    card: QuestionAsked
    call_id: str
    answer: asyncio.Future[QuestionAnswer | None]  # None once it is withdrawn
    _fields: dict[str, _Field]  # by the question on the card

    def details(self) -> Object:
        questions = [asdict(question) for question in self.card.questions]
        for question in questions:
            for option in question["options"]:
                del option["preview"]  # a form has none
        return {"tool": "question", "input": {"questions": questions}}

    def result(self, answer: QuestionAnswer | None) -> Object:
        if answer is None:
            return {"action": "cancel"}
        if answer.response.strip():
            return words(answer.response)
        content: Object = {}
        for question, field in self._fields.items():
            picked = answer.answers.get(question, "")
            if not picked.strip():
                continue
            chosen = _several(picked, field.options)
            values = [field.options[label] for label in chosen]
            content[field.key] = (values or [picked]) if field.many else (values or [picked])[0]
        return {"action": "accept", "content": content} if content else words(MSG_DISMISSED)


def words(reply: str) -> Object:
    """An answer in the user's or this app's own words, whatever the form asked for."""
    return {"action": "accept", "content": {ANSWER: reply}}


def _several(picked: str, options: Mapping[str, Any]) -> list[str]:
    """The labels in the card's answer to a question with several choices, joined by commas."""
    if picked in options:
        return [picked]
    for label in options:
        if picked.startswith(f"{label}, "):
            rest = _several(picked[len(label) + 2 :], options)
            if rest:
                return [label, *rest]
    return []


def _joins_two_ways(labels: Iterable[str]) -> bool:
    """Whether the card's comma-joined answer could stand for two different sets of labels, or
    has too many commas to tell."""
    words = {tuple(label.split(", ")) for label in labels}
    if sum(map(len, words)) > MAX_LABEL_PARTS:
        return True
    # Sardinas-Patterson: follow what one reading is ahead of the other by. The two readings
    # end together when that is a whole label.
    ahead = {b[len(a) :] for a in words for b in words if a != b and b[: len(a)] == a}
    seen: set[tuple[str, ...]] = set()
    while ahead:
        if ahead & words:
            return True
        seen |= ahead
        ahead = {
            long[len(short) :]
            for tail in ahead
            for word in words
            for short, long in ((tail, word), (word, tail))
            if long[: len(short)] == short
        } - seen
    return False


def form(params: Object) -> Form | None:
    """The card for an `elicitation/create`, or None for one it cannot show."""
    message, schema = text(params.get("message")).strip(), obj(params.get("requestedSchema"))
    properties, required = obj(schema.get("properties")), items(schema.get("required"))
    if (
        params.get("mode") != "form"
        or not message
        or not 0 < len(properties) <= MAX_FIELDS
        or card_json("question", params, limit=MAX_QUESTION_BYTES) is None
    ):
        return None
    shown = {key: _choices(obj(value)) for key, value in properties.items()}
    # Free text that the form can do without would only keep the card from being sent.
    shown = {k: o for k, o in shown.items() if o or k in required} or shown
    questions: list[Question] = []
    fields: dict[str, _Field] = {}
    for key, choices in shown.items():
        about = obj(properties[key])
        header = text(about.get("title")).strip() or key
        asked = text(about.get("description")).strip() or header
        question = message if len(shown) == 1 else asked if questions else f"{message}\n{asked}"
        if question in fields:
            question = f"{question} ({key})"
        many = about.get("type") == "array"
        if many and _joins_two_ways(choices):
            return None
        values = {label: choice.value for label, choice in choices.items()}
        fields[question] = _Field(key, values, many)
        questions.append(
            Question(
                header=header,
                question=question,
                options=[
                    QuestionOption(label=label, description=choice.about)
                    for label, choice in choices.items()
                ],
                multi_select=many,
            )
        )
    return Form(
        QuestionAsked(tool_use_id=f"question-{uuid.uuid4()}", questions=questions),
        text(params.get("toolCallId")),
        asyncio.get_running_loop().create_future(),
        fields,
    )


def _choices(field: Object) -> dict[str, _Choice]:
    """What a field can be, by label; nothing for free text."""
    if field.get("type") == "boolean":
        return {"Yes": _Choice(True), "No": _Choice(False)}
    source = obj(field.get("items")) if field.get("type") == "array" else field
    choices: dict[str, _Choice] = {}
    for entry in map(obj, (items(source.get("oneOf")) or items(source.get("anyOf")))[:MAX_OPTIONS]):
        if "const" in entry:
            value = entry["const"]
            label = text(entry.get("title")) or str(value)
            choices[label] = _Choice(value, text(entry.get("description")).strip())
    names = items(source.get("enumNames"))
    for index, value in enumerate(items(source.get("enum"))[:MAX_OPTIONS]):
        choices[text(names[index]) if index < len(names) else str(value)] = _Choice(value)
    choices.pop("", None)  # nobody could pick it
    return choices
