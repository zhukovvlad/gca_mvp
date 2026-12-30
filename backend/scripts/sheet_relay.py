"""Ручной прогон ждущих частей ведомостей (спека проверки ведомости §4.5): на подтверждённые
части отвечает не провайдер, а человек или сессия Claude файлами.

Запуск из `backend/`, база и настройки — из `backend/.env`:

    uv run python -m scripts.sheet_relay dump --dir ПАПКА [--check-id N]
    uv run python -m scripts.sheet_relay apply --dir ПАПКА

`dump` пишет по файлу `<check_id>-<request_hash>.request.json` на ждущую часть; в базу не
пишет. Ответ кладётся рядом файлом `<check_id>-<request_hash>.answer.json` — в том же виде,
в каком отвечает модель: `{"findings": [...]}`. `apply` сперва проверяет все ответы и при
любом негодном не пишет ничего, затем проводит их через `process_sheet_request`: захват,
сверка текста и запись исхода те же, что у потока, резерв и цена — ноль.

Во время `apply` приложение не перезапускать: восстановление при старте закрывает
незаконченные попытки.
"""
from __future__ import annotations

import json
import re
import sys
from decimal import Decimal
from pathlib import Path

import click
import sqlalchemy as sa

from config import settings
from database import SessionLocal
from db_guard import ensure_mutation_allowed, normalize_target
from models import SheetModelRequest
from services.section_volume_request import AnswerShapeError
from services.semantic_client import ModelResponse, PermanentModelError
from services.sheet_answer import parse_answer
from services.sheet_check_runner import (
    CustomerNamesMissing,
    PendingBody,
    pending_bodies,
    process_sheet_request,
)
from utils import utcnow_aware

#: Что попытка получает вместо имени модели и провайдера.
_LABEL = "claude-code-relay"
_ANSWER_SUFFIX = ".answer.json"
_NAME_RE = re.compile(r"(\d+)-([0-9a-f]{64})\.answer\.json")


class _FileClient:
    """Клиент модели с готовым ответом на одну часть. Сети не знает."""

    def __init__(self, body: dict | None, content: str | None) -> None:
        self._body = body
        self._content = content

    def complete(self, body: dict, *, timeout_s: float) -> ModelResponse:
        if self._content is None or body != self._body:
            raise PermanentModelError("нет готового ответа на это тело")
        return ModelResponse(
            content=self._content,
            actual_model=_LABEL,
            provider=_LABEL,
            prompt_tokens=0,
            completion_tokens=0,
            cache_write_tokens=0,
            cached_tokens=0,
            cost_usd=Decimal(0),
        )


def _waiting_parts() -> tuple[PendingBody, ...]:
    with SessionLocal() as db:
        try:
            return pending_bodies(db, settings=settings, now=utcnow_aware())
        except CustomerNamesMissing as exc:
            raise click.ClickException(str(exc)) from exc


def _requests() -> dict[tuple[int, str], SheetModelRequest]:
    with SessionLocal() as db:
        return {
            (request.check_id, request.request_hash): request
            for request in db.scalars(sa.select(SheetModelRequest))
        }


@click.group()
def cli() -> None:
    """Ручной прогон ждущих частей ведомостей."""


_folder = click.option(
    "--dir",
    "folder",
    required=True,
    type=click.Path(file_okay=False, path_type=Path),
    help="Папка файлов запросов и ответов",
)


@cli.command()
@_folder
@click.option("--check-id", type=int, help="Только одна ведомость")
def dump(folder: Path, check_id: int | None) -> None:
    """Выгрузить тела ждущих частей. В базу не пишет."""
    click.echo(f"База: {normalize_target(settings.DATABASE_URL)} (только чтение)")
    parts = [part for part in _waiting_parts() if check_id in (None, part.check_id)]
    unsendable = sum(
        request.status == "pending" and check_id in (None, request.check_id)
        for request in _requests().values()
    ) - len(parts)
    if unsendable > 0:
        click.echo(
            f"Ждут, но текст уже не тот (не выгружены, apply пометит outdated только с файлом "
            f"ответа): {unsendable}"
        )
    if not parts:
        click.echo("Ждущих частей нет.")
        return
    folder.mkdir(parents=True, exist_ok=True)
    for part in parts:
        path = folder / f"{part.check_id}-{part.request_hash}.request.json"
        content = {
            "check_id": part.check_id,
            "request_hash": part.request_hash,
            "rows": part.rows,
            "body": part.body,
        }
        path.write_text(json.dumps(content, ensure_ascii=False, indent=1), encoding="utf-8")
        click.echo(f"{path.name}: строк {part.rows}")
    click.echo(f"Выгружено частей: {len(parts)}, папка {folder.resolve()}")


def _read_answer(path: Path, row_count: int) -> str:
    """Текст ответа, прошедший ту же проверку, что ответ модели.

    Raises:
        AnswerShapeError: не UTF-8, не JSON или не по схеме.
    """
    try:
        content = path.read_text(encoding="utf-8-sig")
    except UnicodeDecodeError as exc:
        raise AnswerShapeError("файл не в UTF-8") from exc
    parse_answer(content, row_count=row_count)
    return content


@cli.command()
@_folder
def apply(folder: Path) -> None:
    """Провести файлы ответов."""
    click.echo(f"База: {normalize_target(settings.DATABASE_URL)} (запись)")
    ensure_mutation_allowed(settings.DATABASE_URL, "sheet_relay apply")

    requests = _requests()
    # Отпечаток у двух ведомостей бывает один, поэтому ответ держится за пару с ведомостью.
    sendable = {(part.check_id, part.request_hash): part for part in _waiting_parts()}
    accepted: list[tuple[Path, tuple[int, str], int, _FileClient]] = []
    errors: list[str] = []
    for path in sorted(folder.glob(f"*{_ANSWER_SUFFIX}")):
        name = _NAME_RE.fullmatch(path.name)
        if name is None:
            click.echo(f"{path.name}: имя не разобрано — пропущен")
            continue
        ident = (int(name[1]), name[2])
        request = requests.get(ident)
        if request is None:
            click.echo(f"{path.name}: такой части нет — пропущен")
            continue
        if request.status != "pending":
            said = "уже отвечена" if request.status == "done" else "не в очереди"
            click.echo(f"{path.name}: часть {said} ({request.status}) — пропущен")
            continue
        part = sendable.get(ident)
        client = _FileClient(None, None)
        if part is not None:
            try:
                client = _FileClient(part.body, _read_answer(path, part.rows))
            except AnswerShapeError as exc:
                errors.append(f"{path.name}: {exc}")
                continue
        # Часть без отправляемого текста идёт в захват без ответа: он пометит её outdated.
        accepted.append((path, ident, request.id, client))

    if errors:
        raise click.ClickException(
            "ответы не приняты, в базу ничего не записано:\n" + "\n".join(errors)
        )
    if not accepted:
        click.echo("Ответов нет: проводить нечего.")
        return

    for _path, _ident, request_id, client in accepted:
        process_sheet_request(
            SessionLocal,
            client,
            settings=settings,
            now=utcnow_aware(),
            clock=utcnow_aware,
            relay_ids=frozenset({request_id}),
        )

    after = _requests()
    for path, ident, _request_id, _client in accepted:
        request = after.get(ident)
        if request is None:
            said = "ведомость удалена"
        elif request.status == "done":
            said = f"принят, замечаний: {len(request.answer['findings'])}"
        elif request.status == "outdated":
            said = "outdated: текст изменился, ответ не применён"
        else:
            said = f"не проведён, часть в состоянии {request.status}"
        click.echo(f"{path.name}: {said}")


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    cli()


if __name__ == "__main__":
    main()
