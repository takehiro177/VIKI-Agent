"""What a learning run's reply may change, checked against the snapshot its prompt showed: pure.

`check` turns the ops `dream_reply.parse_reply` kept into proposals and lesson scores, refusing
each op that fails a rule:

- every quote is copied exactly from the excerpt of the episode it names, MIN_QUOTE to
  dream_reply.MAX_QUOTE characters, and a `profile_add` quote from the owner's own words in it;
- a target is one of this Bot's records the prompt showed (R or L), never the owner's (P);
- a `record_supersede` needs evidence from an episode that ended after its target was made;
- a new lesson or fact must not repeat one already kept or proposed in the same reply
  (`repeats`, with DUPLICATE_LESSON or DUPLICATE_FACT);
- a `lesson_score` names a lesson its episode recalled.

The run's limits refuse the whole reply: more than the mode's proposals (`reflect` MAX_REFLECT,
`dream` MAX_DREAM_OPS), or more retirements and replacements than `removal_limit`, which the
prompt names. Nothing here writes: an accepted proposal is sealed for the owner
(`bot_proposals`), and only the owner's approval applies it.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import Any, Literal

from viki_agent.decision_loop.improve import match_tokens
from viki_agent.messaging.bot_excerpts import Excerpt
from viki_agent.messaging.bot_recall import LessonStat, dormant, scored_out
from viki_agent.messaging.dream_reply import as_data
from viki_agent.vaults import lesson_body
from viki_agent.vaults.memory import MemoryItem

Mode = Literal["reflect", "dream"]
ProposalOp = Literal["lesson_add", "fact_add", "profile_add", "record_supersede", "record_retire"]

MIN_QUOTE = 8
MAX_REFLECT = 3
MAX_DREAM_OPS = 40
MAX_REMOVED_SHARE = 0.10
# Leaves room for the episodes, both in a turn's text and in the model's context.
MAX_MEMORY_BYTES = 128 * 1024
DUPLICATE_LESSON = 0.8
DUPLICATE_FACT = 0.9
MAX_DORMANT = 10
# A number with its sign and inner separators, or a run of the kanji numerals 0-10, 100, 1,000,
# 10,000 and 100,000,000.
_NUMBER = re.compile(
    r"[-\u2212]?\d+(?:[.,:/]\d+)*"
    r"|[\u3007\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u5341\u767e\u5343\u4e07\u5104]+"
)
_CLAUSE_END = re.compile(r"[.,;:!?()\n\u3001\u3002]")
_NOT_SHORT = re.compile(r"n['\u2019]t(?![a-z])")
_NOT = re.compile(r"(?<![a-z])(?:not|no|never|without|cannot|nor|neither|none|nothing)(?![a-z])")
# Japanese negation follows what it negates, as a verb's or adjective's ending or a kanji: nai,
# naku, naka(tta), nake(reba), nashi; na as a clause's last letter; masen; zu, nu, zaru; kinshi;
# fu-, hi-, mu-, mi-. Some also sit in words that negate nothing, which can only keep a proposal.
_NOT_BEFORE = re.compile(
    r"\u306a[\u3044\u304f\u304b\u3051\u3057]|\u306a\s*$|\u307e\u305b\u3093|[\u305a\u306c]"
    r"|\u3056\u308b|\u7981\u6b62|[\u4e0d\u975e\u7121\u672a]"
)


@dataclass(frozen=True)
class RecordView:
    """One active record: R (a Bot fact), L (a Bot lesson) or P (the owner's)."""

    label: str
    memory_id: str
    sha256: str
    created: str
    claim: str
    lesson: lesson_body.Lesson | None
    shown: bool = True  # whether the prompt has room for it

    @property
    def owned(self) -> bool:
        return self.label[0] in "RL"


@dataclass(frozen=True)
class Evidence:
    episode_id: str
    session_id: str
    quote: str


@dataclass(frozen=True)
class Proposal:
    op: ProposalOp
    claim: str  # the record text to write; "" for a retirement
    evidence: tuple[Evidence, ...]
    why: str
    target_id: str | None = None
    target_sha256: str | None = None
    target_claim: str = ""
    notes: tuple[tuple[str, str], ...] = ()  # (vault ref, SHA-256) sources of an import

    def body(self) -> dict[str, Any]:
        """What is sealed: everything the owner reads and the applier needs."""
        return {
            "op": self.op,
            "claim": self.claim,
            "evidence": [
                {"episode_id": e.episode_id, "session_id": e.session_id, "quote": e.quote}
                for e in self.evidence
            ],
            "why": self.why,
            "target_id": self.target_id,
            "target_sha256": self.target_sha256,
            "target_claim": self.target_claim,
            "notes": [{"note": ref, "sha256": digest} for ref, digest in self.notes],
        }


@dataclass(frozen=True)
class Score:
    memory_id: str
    verdict: Literal["helpful", "harmful"]
    episode_id: str
    session_id: str


@dataclass(frozen=True)
class Checked:
    proposals: tuple[Proposal, ...] = ()
    scores: tuple[Score, ...] = ()
    rejected: int = 0
    reason: str | None = None  # "over_limit" when the whole reply was refused


@dataclass(frozen=True)
class Gist:
    """What `repeats` compares of a text. `words` alone (`improve.match_tokens`) leaves out
    numbers and "not", which can be all that a corrected fact changes."""

    words: frozenset[str]
    numbers: tuple[str, ...]
    negated: frozenset[frozenset[str]]  # per negation, the words of its clause it applies to


def gist(text: str) -> Gist:
    folded = unicodedata.normalize("NFKC", text).casefold()
    negated = {
        match_tokens(part)
        for clause in _CLAUSE_END.split(_NOT_SHORT.sub(" not", folded))
        for part in (*_NOT.split(clause)[1:], *_NOT_BEFORE.split(clause)[:-1])
    }
    return Gist(match_tokens(text), tuple(_NUMBER.findall(folded)), frozenset(negated))


def repeats(new: Gist, seen: Iterable[Gist], limit: float) -> bool:
    """Whether `new` says what one of `seen` says: the same numbers in the same order, the same
    things negated, and words that overlap by at least `limit`. In doubt it does not: the owner
    decides on what is proposed, and never sees what is dropped here."""
    return any(
        new.numbers == other.numbers
        and new.negated == other.negated
        and bool(new.words and other.words)
        and len(new.words & other.words) / len(new.words | other.words) >= limit
        for other in seen
    )


@dataclass
class _Seen:
    lessons: list[Gist] = field(default_factory=list)
    facts: list[Gist] = field(default_factory=list)


def views(items: Iterable[MemoryItem], bot_id: str, *, with_profile: bool) -> list[RecordView]:
    """The active records, labelled: the Bot's facts R1.., its lessons L1.., and, `with_profile`,
    the owner's records P1... The prompt shows MAX_MEMORY_BYTES of them, the Bot's own before the
    owner's and the newest first."""
    mine = f"bot:{bot_id}"
    facts: list[RecordView] = []
    lessons: list[RecordView] = []
    profile: list[RecordView] = []
    for item in items:
        if item.state != "active":
            continue
        lesson = lesson_body.parse(item.claim)
        if item.fields.creator == mine:
            target = lessons if lesson is not None else facts
            prefix = "L" if lesson is not None else "R"
            target.append(
                RecordView(
                    f"{prefix}{len(target) + 1}",
                    item.fields.id,
                    item.sha256,
                    item.fields.created,
                    item.claim,
                    lesson,
                )
            )
        elif item.fields.creator is None and with_profile:
            profile.append(
                RecordView(
                    f"P{len(profile) + 1}",
                    item.fields.id,
                    item.sha256,
                    item.fields.created,
                    item.claim,
                    None,
                )
            )
    listed = [*facts, *lessons, *profile]
    shown: set[str] = set()
    room = MAX_MEMORY_BYTES
    for record in sorted(listed, key=lambda r: (r.owned, r.created), reverse=True):
        room -= len(as_data(record.claim).encode("utf-8"))
        if room < 0:
            break
        shown.add(record.label)
    return [replace(record, shown=record.label in shown) for record in listed]


def removal_limit(records: Iterable[RecordView]) -> int:
    """How many of the Bot's records one dream may replace or retire: a tenth of them, and at
    least the two that merging a pair of duplicates takes."""
    return max(2, int(sum(record.owned for record in records) * MAX_REMOVED_SHARE))


def _evidence(
    raw: Sequence[Mapping[str, str]], excerpts: Mapping[str, Excerpt], *, owner: bool
) -> tuple[Evidence, ...] | None:
    kept: list[Evidence] = []
    for item in raw:
        excerpt = excerpts.get(item["episode"])
        quote = item["quote"].strip()
        if excerpt is None or len(quote) < MIN_QUOTE:
            return None
        source = excerpt.owner_text if owner else excerpt.text
        # The model copies from the prompt, where `as_data` swapped the brackets one for one.
        start = as_data(source).find(as_data(quote))
        if start < 0:
            return None
        quote = source[start : start + len(quote)]
        kept.append(Evidence(excerpt.episode.episode_id, excerpt.episode.session_id, quote))
    return tuple(kept)


def _lesson_claim(trigger: str, action: str, evidence: Sequence[Evidence]) -> str | None:
    examples = []
    for item in evidence[: lesson_body.MAX_EXAMPLES]:
        quote = lesson_body.normalize_quote(item.quote)
        if quote:
            examples.append(quote)
    try:
        return lesson_body.compose(
            lesson_body.Lesson(" ".join(trigger.split()), " ".join(action.split()), tuple(examples))
        )
    except ValueError:
        return None


def _flat_claim(text: str) -> str | None:
    lines = [line.strip() for line in text.strip().split("\n") if line.strip()]
    claim = "\n".join(lines)
    if not claim or lesson_body.parse(claim) is not None or "\r" in claim:
        return None
    return claim


def check(
    ops: Sequence[Mapping[str, Any]],
    *,
    mode: Mode,
    excerpts: Sequence[Excerpt],
    records: Sequence[RecordView],
) -> Checked:
    by_episode = {excerpt.label: excerpt for excerpt in excerpts}
    by_label = {record.label: record for record in records if record.shown}
    owned = [record for record in records if record.owned]
    seen = _Seen(
        lessons=[gist(f"{r.lesson.trigger} {r.lesson.action}") for r in owned if r.lesson],
        facts=[gist(r.claim) for r in records if r.lesson is None],
    )
    proposals: list[Proposal] = []
    scores: list[Score] = []
    rejected = 0
    targeted: set[str] = set()
    # The additions last, so that each is compared with every correction of the same reply.
    for op in sorted(ops, key=lambda op: str(op["op"]).endswith("_add")):
        result = _one(op, by_episode, by_label, seen, targeted)
        if result is None:
            rejected += 1
        elif isinstance(result, Score):
            scores.append(result)
        else:
            proposals.append(result)
    limit = MAX_REFLECT if mode == "reflect" else MAX_DREAM_OPS
    removals = sum(p.op in ("record_supersede", "record_retire") for p in proposals)
    if len(proposals) > limit or removals > removal_limit(records):
        return Checked(rejected=len(ops), reason="over_limit")
    return Checked(tuple(proposals), tuple(scores), rejected)


def _one(
    op: Mapping[str, Any],
    excerpts: Mapping[str, Excerpt],
    records: Mapping[str, RecordView],
    seen: _Seen,
    targeted: set[str],
) -> Proposal | Score | None:
    kind = op["op"]
    why = " ".join(str(op.get("why", "")).split())
    if kind == "lesson_score":
        target, excerpt = records.get(op["target"]), excerpts.get(op["episode"])
        if target is None or target.lesson is None or not target.owned or excerpt is None:
            return None
        if target.memory_id not in excerpt.episode.lessons:
            return None
        return Score(
            target.memory_id,
            op["verdict"],
            excerpt.episode.episode_id,
            excerpt.episode.session_id,
        )
    if kind == "record_retire":
        target = records.get(op["target"])
        if target is None or not target.owned or target.memory_id in targeted:
            return None
        targeted.add(target.memory_id)
        return Proposal("record_retire", "", (), why, target.memory_id, target.sha256, target.claim)
    evidence = _evidence(op["evidence"], excerpts, owner=kind == "profile_add")
    if evidence is None:
        return None
    if kind == "lesson_add":
        claim = _lesson_claim(op["trigger"], op["action"], evidence)
        new = gist(f"{op['trigger']} {op['action']}")
        if claim is None or repeats(new, seen.lessons, DUPLICATE_LESSON):
            return None
        seen.lessons.append(new)
        return Proposal("lesson_add", claim, evidence, why)
    if kind in ("fact_add", "profile_add"):
        claim = _flat_claim(op["claim"])
        if claim is None:
            return None
        new = gist(claim)
        if repeats(new, seen.facts, DUPLICATE_FACT):
            return None
        seen.facts.append(new)
        return Proposal(kind, claim, evidence, why)
    # record_supersede
    target = records.get(op["target"])
    if target is None or not target.owned or target.memory_id in targeted:
        return None
    newest = max(
        (excerpts[item["episode"]].episode.finished_at for item in op["evidence"]), default=""
    )
    if newest <= target.created:
        return None
    if target.lesson is not None:
        if "trigger" not in op:
            return None
        claim = _lesson_claim(op["trigger"], op["action"], evidence)
        said, known = f"{op['trigger']} {op['action']}", seen.lessons
    else:
        claim = _flat_claim(op["claim"]) if "claim" in op else None
        said, known = claim or "", seen.facts
    if claim is None or claim == target.claim:
        return None
    targeted.add(target.memory_id)
    known.append(gist(said))
    return Proposal(
        "record_supersede", claim, evidence, why, target.memory_id, target.sha256, target.claim
    )


def dormant_retirements(
    records: Sequence[RecordView],
    items: Mapping[str, MemoryItem],
    stats: Mapping[str, LessonStat],
    now: datetime,
    *,
    open_targets: Iterable[str],
) -> list[Proposal]:
    """Code's own retirement proposals for this Bot's dormant lessons (`bot_recall.dormant`),
    leaving out a lesson that already has an open proposal; at most MAX_DORMANT."""
    taken = set(open_targets)
    found: list[Proposal] = []
    for record in records:
        item = items.get(record.memory_id)
        if record.lesson is None or not record.owned or item is None:
            continue
        if record.memory_id in taken or not dormant(item, stats.get(record.memory_id), now):
            continue
        stat = stats.get(record.memory_id)
        why = (
            f"Resting: {stat.harmful} harmful and {stat.helpful} helpful "
            f"score{'' if stat.helpful == 1 else 's'}."
            if stat is not None and scored_out(stat)
            else "Dormant: not used in the last 60 days."
        )
        found.append(
            Proposal("record_retire", "", (), why, record.memory_id, record.sha256, record.claim)
        )
        if len(found) == MAX_DORMANT:
            break
    return found
