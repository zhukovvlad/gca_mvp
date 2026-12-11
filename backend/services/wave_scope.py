"""Охват волны по смыслу правки: чистые функции ролей строк (спека охвата
`2026-12-10-wave-scope-design.md` §3.2-§3.5). В базу не ходят: входы — снимки списка семей,
нынешний список кандидатов, заголовки и номера. Сборка плана из входов и запись состава —
`services/family_waves.py` (`plan_roles`, `_begin_wave`).

Метод основ перенесён из замера (`docs/superpowers/design/2026-12-10-wave-scope/search_sim.py`):
пять букв слова без морфологии. Замена метода — отдельный замер (спека §3.4)."""
from __future__ import annotations

import random
import re
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal

from services.semantic_request import CandidateFamily

if TYPE_CHECKING:  # `family_waves` импортирует этот модуль; обратная ссылка нужна только типам
    from services.family_waves import LastAnswer

#: Роль строки в составе волны (спека §2.2).
Role = Literal["touched", "search", "control", "full", "expanded", "kept"]

#: Стоп-список основ и слов (спека §3.4, дословно).
STOP_STEMS: frozenset[str] = frozenset(
    "для или все том числе при без под над это как что так его них шт поставк монта устро "
    "устан издел работ входи семья также".split()
)

_WORD = re.compile(r"[a-zа-я0-9]+")
_INCLUDED_LABEL = re.compile(r"входит\s*:", re.IGNORECASE)
_EXCLUDED_MARK = re.compile("не входит", re.IGNORECASE)


def stems(text: str | None) -> frozenset[str]:
    """Основы текста: нижний регистр, `ё` -> `е`, слова `[a-zа-я0-9]+` длиной от трёх букв, не
    числа; основа — первые пять букв; основы и слова из `STOP_STEMS` отбрасываются."""
    found: set[str] = set()
    for word in _WORD.findall((text or "").lower().replace("ё", "е")):
        if len(word) < 3 or word.isdigit():
            continue
        stem = word[:5]
        if stem in STOP_STEMS or word in STOP_STEMS:
            continue
        found.add(stem)
    return frozenset(found)


def definition_parts(definition: str | None) -> tuple[str, str]:
    """(«Входит», «Не входит») определения семьи. «Не входит» — текст после первого вхождения
    `не входит` (без учёта регистра), «Входит» — текст до него с удалённой меткой `Входит:`; без
    «Не входит» всё определение — «Входит» (спека §3.2)."""
    text = definition or ""
    mark = _EXCLUDED_MARK.search(text)
    if mark is None:
        included, excluded = text, ""
    else:
        included, excluded = text[: mark.start()], text[mark.end():]
    return (
        _INCLUDED_LABEL.sub(" ", included).strip(),
        excluded.lstrip(" \t\r\n:").strip(),
    )


@dataclass(frozen=True)
class ListDiff:
    """Разница прошлого и нынешнего списка кандидатов (спека §3.2): правленые семьи `E`, слова
    правки `W` и наборы основ снятого ограничения `P` — оба до вычета частых основ единицы."""

    edited: frozenset[int]
    words: frozenset[str]
    phrases: tuple[frozenset[str], ...]


def list_diff(snapshot: Sequence[Mapping], current: Sequence[CandidateFamily]) -> ListDiff:
    """`E`, `W`, `P` по паре «снимок прошлого ответа — нынешний список» (спека §3.2).

    `E`: семья отличается названием, единицей или определением; снята (есть в снимке, нет в
    списке); новая. `W`: у семьи из обоих списков — основы, добавленные в «Входит» и в название,
    и основы, снятые из «Не входит»; у новой семьи — основы названия и «Входит»; снятые слов не
    дают. `P`: если из «Входит» семьи сняты основы — набор основ её нынешнего «Входит» (пустой
    набор не идёт)."""
    was = {int(entry["id"]): entry for entry in snapshot}
    now = {candidate.id: candidate for candidate in current}
    edited: set[int] = set(was) - set(now)
    words: set[str] = set()
    phrases: list[frozenset[str]] = []
    for family_id, candidate in now.items():
        old = was.get(family_id)
        included_now, excluded_now = definition_parts(candidate.definition)
        if old is None:
            edited.add(family_id)
            words |= stems(candidate.title) | stems(included_now)
            continue
        if (candidate.title, candidate.unit_code, candidate.definition) == (
            old.get("title"), old.get("unit_code"), old.get("definition"),
        ):
            continue
        edited.add(family_id)
        included_was, excluded_was = definition_parts(old.get("definition"))
        included_was_stems, included_now_stems = stems(included_was), stems(included_now)
        words |= included_now_stems - included_was_stems
        words |= stems(excluded_was) - stems(excluded_now)
        words |= stems(candidate.title) - stems(old.get("title"))
        dropped = bool(included_was_stems - included_now_stems)
        if dropped and included_now_stems and included_now_stems not in phrases:
            phrases.append(included_now_stems)
    phrases.sort(key=sorted)
    return ListDiff(frozenset(edited), frozenset(words), tuple(phrases))


def frequent_stems(titles: Iterable[str], share: float) -> frozenset[str]:
    """Основы, встречающиеся в наименованиях больше чем `share` строк (спека §3.3, «Частые
    основы»); считаются при каждом плане."""
    titles = list(titles)
    counts: Counter[str] = Counter()
    for title in titles:
        counts.update(stems(title))
    limit = share * len(titles)
    return frozenset(stem for stem, count in counts.items() if count > limit)


def touched(
    last: LastAnswer,
    current_family_id: int | None,
    diff: ListDiff,
    current_ids: frozenset[int],
    snapshot_ids: frozenset[int],
) -> bool:
    """Задетость строки с прошлым ответом (спека §3.3.1): семья строки изменилась с ответа или
    правлена, правлена семья, которую предложил ответ, либо ответ просил новую семью, а в списке
    появилась семья, которой в снимке нет. Номера — из неизменяемых `context_family_id` и
    `answered_family_id`. Семья, которой нет в одном из списков, считается задетой."""

    def unchanged(family_id: int) -> bool:
        return family_id in current_ids and family_id in snapshot_ids and family_id not in diff.edited

    if current_family_id is None or last.context_family_id != current_family_id:
        return True
    if not unchanged(current_family_id):
        return True
    if last.answered_family_id is None:
        return bool(current_ids - snapshot_ids)
    return not unchanged(last.answered_family_id)


def is_search(title: str, diff: ListDiff, frequent: frozenset[str]) -> bool:
    """Кандидат поиска (спека §3.3, шаг 6): основы наименования пересекаются со словами правки за
    вычетом частых основ единицы, либо делят с набором из `P` (за вычетом частых) не меньше
    `min(2, |набор|)` основ. Набор, опустевший после вычета, правила не даёт."""
    title_stems = stems(title)
    if title_stems & (diff.words - frequent):
        return True
    for phrase in diff.phrases:
        kept = phrase - frequent
        if kept and len(title_stems & kept) >= min(2, len(kept)):
            return True
    return False


def control_sample(
    rest: Sequence[int], wave_id: int, *, share: float, low: int, high: int
) -> list[int]:
    """Контрольная выборка из остатка (спека §3.5): `k = min(|R|, clamp(round(|R| * share), low,
    high))`, строки — `random.Random(wave_id).sample` от остатка по возрастанию номеров. Зерно —
    номер волны: план воспроизводим."""
    ordered = sorted(rest)
    size = min(len(ordered), max(low, min(high, round(len(ordered) * share))))
    if size <= 0:
        return []
    return random.Random(wave_id).sample(ordered, size)
