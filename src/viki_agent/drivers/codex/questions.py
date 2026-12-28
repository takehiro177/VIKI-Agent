"""Codex question ids stay private to the pending request."""

import asyncio
import json
import uuid
from dataclasses import dataclass

from viki_agent.drivers.base import QuestionAnswer
from viki_agent.drivers.cards import MAX_QUESTION_BYTES, card_json
from viki_agent.drivers.codex.transport import Object
from viki_agent.events import Question, QuestionAsked, QuestionOption

_DISMISSED = "The owner did not choose an answer. Do not assume an answer; ask in the chat."
_REFUSED = (
    "VIKI Agent could not show the question card. Do not assume an answer; ask in plain text."
)


def _text(value: object) -> str:
    if not isinstance(value, str) or "\0" in value or any("\ud800" <= c <= "\udfff" for c in value):
        return ""
    return value if value.strip() else ""


def refused_question(params: Object) -> Object | None:
    """Use only a bounded first id. Without one the transport sends a JSON-RPC error."""
    raw = params.get("questions")
    if not isinstance(raw, list) or not raw or not isinstance(raw[0], dict):
        return None
    key = raw[0].get("id")
    if not isinstance(key, str) or len(key) > MAX_QUESTION_BYTES or not _text(key):
        return None
    return {"answers": {key: {"answers": [_REFUSED]}}}


@dataclass
class QuestionRequest:
    item_id: str
    card: QuestionAsked
    ids: dict[str, str]
    answer: asyncio.Future[QuestionAnswer]
    questions_json: str

    def details(self) -> Object:
        # The relay compares the native input again on delivery. Give it a fresh copy
        # without the RPC envelope. Only the card itself is rendered in messaging.
        return {
            "tool": "request_user_input",
            "input": {"questions": json.loads(self.questions_json)},
        }

    def result(self, answer: QuestionAnswer) -> Object:
        # Codex can treat an empty map as permission to use its own judgment.
        # Other and refusals are one reply for the whole card, under the first id.
        picks = {
            key: {"answers": [answer.answers[text]]}
            for text, key in self.ids.items()
            if answer.answers.get(text, "").strip()
        }
        if picks and not answer.response.strip():
            return {"answers": picks}
        reply = answer.response if answer.response.strip() else _DISMISSED
        return {"answers": {next(iter(self.ids.values())): {"answers": [reply]}}}


def question_request(item_id: str, params: Object) -> QuestionRequest | None:
    raw = params.get("questions")
    if (
        not isinstance(params.get("isBlocking", False), bool)
        or not isinstance(raw, list)
        or not 1 <= len(raw) <= 3
        or card_json("request_user_input", params, limit=MAX_QUESTION_BYTES) is None
    ):
        return None
    questions: list[Question] = []
    ids: dict[str, str] = {}
    for entry in raw:
        if not isinstance(entry, dict):
            return None
        key = _text(entry.get("id"))
        text = _text(entry.get("question"))
        header = _text(entry.get("header"))
        choices = entry.get("options")
        if (
            entry.get("isSecret") is not False
            or not isinstance(entry.get("isOther"), bool)
            or not key
            or key in ids.values()
            or not text
            or text in ids
            or not header
            or not isinstance(choices, list)
            or not choices
        ):
            return None
        options: list[QuestionOption] = []
        for choice in choices:
            if not isinstance(choice, dict):
                return None
            label = _text(choice.get("label"))
            description = choice.get("description")
            if (
                not label
                or not isinstance(description, str)
                or (description and not _text(description))
            ):
                return None
            options.append(QuestionOption(label=label, description=description))
        ids[text] = key
        questions.append(Question(header=header, question=text, options=options))
    card = QuestionAsked(tool_use_id=f"codex-question-{uuid.uuid4()}", questions=questions)
    return QuestionRequest(
        item_id,
        card,
        ids,
        asyncio.get_running_loop().create_future(),
        json.dumps(raw, separators=(",", ":")),
    )
