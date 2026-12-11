# План: охват волны по смыслу правки (п. 13в)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Спека:** [`docs/superpowers/specs/2026-12-10-wave-scope-design.md`](../specs/2026-12-10-wave-scope-design.md), редакция 4, гейт 2 одобрен 10.12.2026
**Дизайн:** [`docs/superpowers/design/2026-12-10-wave-scope.md`](../design/2026-12-10-wave-scope.md), редакция 7
**Ветка:** `feat/wave-scope` от `main` (`da4093c`), черновой PR #132
**Гейт 3 одобрен пользователем 10.12.2026** после ревью Codex редакции 3 (блокирующих замечаний нет).

**Редакция 3** — по ревью Codex редакции 2 (задания нынешнего отпечатка во входах планировщика; спека
§3.1 поправлена тем же коммитом); **редакция 2** — по ревью редакции 1 (спека §7.1–7.2). Разбор — в
разделе «Ревью Codex» в конце.

**Goal:** авто-волна после правки семей спрашивает только задетые строки, кандидатов поиска и
контрольную выборку, остальным оставляет прошлый ответ с отметкой; ответ контроля в правленую семью
доводит волну до полной; ревизия не срывается из-за занятой строки; список ревизии показывает
оставленные строки и дату полного прохода; снимок кандидатов хранится один раз на отпечаток.

**Architecture:** миграция `0038` заводит `family_candidate_snapshots`, `family_wave_members` и
столбцы охвата у `family_waves`, колонка снимка у подсказки уходит. Новый модуль
`services/wave_scope.py` — чистые функции основ, разницы списков и ролей строк; `plan_wave` собирает
по ним план и пишет состав в фазе A. Тик проверяет сигнал контроля и расширяет волну; передача
остатка переносит полноту. Ревизия хранит разрешения отложенных строк. `_coverage_scan` и статус волн
отдают новые поля; фронт показывает охват, расширение и строку списка ревизии.

**Tech Stack:** FastAPI, SQLAlchemy 2.0, Alembic, PostgreSQL, pytest; React, TanStack Query,
shadcn/ui, MSW, Vitest.

## Global Constraints

- Решение человека сильнее автоматики (`AGENTS.md`, инвариант): правило применения ответа
  (`rule_outcome`, `disposition`), закрепление и запреты не меняются (спека §1).
- Тело запроса, четыре отпечатка, захват, сверка (`reconcile_semantic_jobs`) не меняются, кроме
  названного в задачах: ревизия сверяет отпечатки (§5), обработчик пишет снимок в таблицу (§8).
- Волна планирует только подсказки семьи; значения и схемы волны не ставят (§1).
- Числа спеки — дословно: контроль `0.05`, `30`, `100`; частые основы `0.02`; сразу полная `> 0.6`;
  уверенность сигнала `≥ 0.6`; стоп-список §3.4; зерно контроля — `wave.id` (§2.4, §3.4, §3.5).
  `WAVE_POLICY_VERSION = 2`.
- Фаза A (`_start_phase_a`) не берёт замков контекстов и заданий; у
  `family_wave_members.context_id` нет внешнего ключа (§2.2, сцена 31).
- Порядок волн — пара `(started_at, id)` (§2.2, §4.3, как `_handed_over`).
- Сигнал контроля — по `answered_family_id`, не по `family_id` (§4.1).
- Миграция не импортирует код приложения (`_sha256_hex` повторяется в миграции побайтно: канонический
  JSON `ensure_ascii=False, sort_keys=True, separators=(",", ":")`); старые миграции не правятся;
  `0038` обратима.
- Репозиторий публичный: в тестах и фикстурах — вымышленные данные.
- Тестовая база: `TEST_DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/gca_test"`, pytest с
  `-n 0`.
- **Миграции и DDL — только с явной целью и проверкой цели до DDL.** Alembic берёт адрес из
  `DATABASE_URL` (`alembic/env.py`; `alembic.ini` пуст), а `backend/.env` указывает на `gca_dev`;
  `load_dotenv` уже заданную переменную не перекрывает. Каждая команда миграции задаёт `DATABASE_URL`
  явно и сначала проверяет имя базы:

  ```bash
  cd backend && export DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/<база>" \
    && uv run python -c "import os, sqlalchemy as sa; n = sa.create_engine(os.environ['DATABASE_URL']).connect().execute(sa.text('select current_database()')).scalar(); assert n == '<база>', n; print('цель', n)" \
    && uv run alembic <команда>
  ```

  `<база>` — `gca_test` в задачах, `gca_wave_rehearsal` в репетиции; `gca_dev` — только при выкатке,
  по слову пользователя. `gca_dev` — только чтение до мержа; обработчик очереди не возобновлять (`claim_paused = t`,
  `manual_relay`).
- Фронтовые тесты — из `C:\…` с заглавной буквой диска.
- Исполнители — Sonnet 5.5 с рассуждением, модель указывается в каждом вызове. Исполнитель гоняет
  только наборы из «Проверки» своей задачи; полный бэкенд и `just ci` гоняет GitHub Actions.
- Проверки по риску (решения пользователя 28.10 и 10.11.2026): отдельное ревью общим агентом Opus с
  узким брифом, не больше 7 снятий на задачу, — у задач 1–4 (миграция живых данных; конкурентность
  фазы A; тик и расширение; ревизия и деньги). Задача 5 — ревью по изменённому без снятий сверх двух
  (счёт отметок и порядок). Задача 6 — приёмка оркестратором: тесты, `tsc`, `eslint`, снимок стенда в
  обеих темах. Итоговое ревью — Codex.

## Review Focus

1. Слияние семей держит контексты под `FOR UPDATE` и ждёт ждущую волну, а фаза A держит её и пишет
   состав: обе транзакции завершаются — задача 2 (сцена 31, две транзакции).
2. Последний контрольный ответ закоммичен между проверкой сигнала и проверкой «держит ли»: волна
   расширяется, а не закрывается суженной — задача 3 (сцена 26, барьер; проверка снятием повторной
   проверки).
3. Отпечаток строки ревизии сменился между подсчётом и сверкой: ни платной работы, ни публикации, ни
   отмен по новому отпечатку, `released_count > 0`, даты нет — задача 4 (сцена 23 и варианты).
4. Миграция на живых данных: 49 568 подсказок → 45 снимков, ни одна подсказка не теряет снимок;
   рассогласование отпечатка и снимка — отказ, а не выбор — задача 1 и репетиция на копии `gca_dev`.
5. Ревизия с большим `id` стартовала раньше ждущей волны: отметка «оставлена» волны действует, строка
   не попадает в счётчик — задача 5 (сцена 28).

## Замеры для плана

Сняты 10.12.2026 запросами только на чтение к `gca_dev` (миграция `0037`, `claim_paused = t`):

- `family_suggestions` — 49 568 строк, 45 различных пар «`candidates_hash` — снимок», 45 различных
  отпечатков; `_sha256_hex(снимок)` совпал с отпечатком у всех 45. Таблица — 664 МБ, из них 630 МБ —
  TOAST снимков.
- Доля единицы на волну по правилу спеки на волнах аудита «шт» 102/108/127/155/168
  (`docs/superpowers/design/2026-12-10-wave-scope/wave_cost_acc.py --phrase`): 38 / 6 / 32 / 40 / 18 %,
  среднее 26,8 %. Сразу полной не стала ни одна.

## Структура файлов

- Задача 1 (схема, снимки): `backend/alembic/versions/2026_12_10_0038-wave_scope.py` (новый),
  `backend/models.py`, `backend/config.py`, `backend/.env.example`, `backend/services/semantic_worker.py`,
  `backend/services/family_waves.py` (`pinned_touched`, `_last_answers`); тест
  `backend/tests/integration/test_wave_scope_schema.py` (новый); правка тестов, читающих или пишущих
  `candidates_snapshot` (девять файлов, список в «Имена» задачи 1).
- Задача 2 (план): `backend/services/wave_scope.py` (новый), `backend/services/family_waves.py`
  (`WavePlan`, `plan_wave`, `_begin_wave`); тесты `backend/tests/unit/test_wave_scope.py` (новый),
  `backend/tests/integration/test_wave_scope_plan.py` (новый).
- Задача 3 (расширение, передача, тик): `backend/services/family_waves.py` (`_finish_one`,
  `launch_deferred`); тесты `backend/tests/integration/test_wave_scope_expand.py` (новый),
  `backend/tests/integration/test_waves_revision.py` (тест «Перехода»).
- Задача 4 (ревизия): `backend/services/semantic_decisions.py` (`confirm_unit_reask`,
  `_preview_and_pairs`), `backend/services/semantic_reconcile.py` (`estimate_enqueue`),
  `backend/services/family_waves.py` (`launch_deferred`, `_classify`); тест
  `backend/tests/integration/test_wave_scope_revision.py` (новый); правка
  `backend/tests/integration/test_waves_revision.py` (тесты 409 за отложенные).
- Задача 5 (список ревизии, статус волн): `backend/crud/semantic_queue.py` (`RevisionUnitInfo`,
  `_coverage_scan`), `backend/services/family_waves.py` (`WaveInfo`, `wave_infos`, `_count_answers`,
  `_finish_one`, `_rollback_state`), `backend/services/family_change.py`
  (`unapplied_suggestion_ids`), `backend/services/semantic_decisions.py` (`Preview`),
  `backend/routers/semantic.py`; тест `backend/tests/integration/test_wave_scope_coverage.py` (новый).
- Задача 6 (фронт): `frontend/src/types/domain.ts`, `frontend/src/test/fixtures.ts`,
  `frontend/src/test/handlers.ts`, `frontend/src/pages/families/{WavesBlock,WaveSummarySheet,RevisionUnitsDialog,SuggestionsTab,PreviewDialog}.tsx`
  и их тесты.
- Финал (оркестратор): раздел «Финальные документы».

## Решения плана, которых нет в спеке

На утверждение гейта 3.

1. **Шесть задач, граница — по слою риска:** схема и снимки отдельно от плана (задача 1 трогает
   живые данные), план отдельно от тика (разные виды конкурентности), ревизия отдельно (деньги).
2. **Модуль `services/wave_scope.py`** — только чистые функции (основы, части определения, `E`, `W`,
   `P`, роль строки, выборка контроля) без доступа к базе; `plan_wave` остаётся в `family_waves.py` и
   собирает входы. Так правило ролей проверяется unit-тестами по таблице, без базы.
3. **Отпечатки предпросмотра для присоединения** (спека §5, `hash`): новая `estimate_enqueue_full`
   отдаёт `EnqueueEstimate` — пары, резерв, кэш и отпечаток подсказки каждого применимого контекста;
   `estimate_enqueue` остаётся с прежним кортежем `(pairs, reserve, cached)` и становится обёрткой над
   ней, поэтому её потребители (`semantic_decisions.py:1095`, тесты вариантов, параметров, очереди,
   волн — 17 вызовов, проверено `grep` 10.12.2026) не меняются. `_preview_and_pairs` переходит на
   `estimate_enqueue_full` и отдаёт отпечатки вместе с парами. Подтверждение сравнивает с ним
   `report.suggestion_request_hashes` своей сверки по всем обработанным контекстам: расхождение — 409
   (правка справочника между проверкой хэша и сверкой), как сейчас для поставленного. Хэш
   предпросмотра от этих отпечатков не зависит (в каноническом JSON их нет) — показанная оценка не
   меняется.
4. **`Preview.kept: int | None = None`** — заполняется только у ревизии единицы; маршрут отдаёт поле
   только если оно не `None`.
5. **`unapplied_suggestion_ids` не меняется** (её зовут `reapply_unapplied`, `_finish_one`,
   `_rollback_state`, тесты тика и сводки — проверено `grep` 10.12.2026). Рядом заводится
   `unapplied_by_wave(db, thresholds, *, wave_ids) -> dict[int, list[int]]` — один запрос на набор
   волн; её зовёт только `_count_answers`. Спека §7.2 правится тем же коммитом плана: вместо смены
   сигнатуры — новая функция.
6. **Порядок сцен по задачам** — таблица критериев спеки §12: задача 1 — 16; задача 2 — 1, 2, 5, 8,
   13, 24, 25, 29, 30, 31; задача 3 — 3, 4, 11, 12, 21, 22, 26, 27 и §10; задача 4 — 18, 23 с
   вариантами; задача 5 — 6, 7, 9, 10, 14, 15, 19, 20, 28; задача 6 — экран 6.3 и 7.3; сцена 17
   (миграция на копии `gca_dev`) — оркестратор перед финалом.

## Задачи

### Task 1: схема `0038`, снимки один раз на отпечаток, настройки

**Files**
- Create: `backend/alembic/versions/2026_12_10_0038-wave_scope.py`,
  `backend/tests/integration/test_wave_scope_schema.py`
- Edit: `backend/models.py` (`FamilySuggestion` `:2862`, `FamilyWave` `:~4025`, новые классы),
  `backend/config.py` (`:92`), `backend/.env.example`, `backend/services/semantic_worker.py`
  (`_candidates_snapshot` `:694`, вставка подсказки в `record_result` `:718`),
  `backend/services/family_waves.py` (`pinned_touched` `:122`, `_last_answers` `:150`)
- Test: правка девяти файлов, читающих или пишущих `candidates_snapshot` (ниже)

**Interfaces**
- Потребляет: `_sha256_hex` (`services/semantic_request.py:213`), `_candidates_snapshot`.
- Производит:

```python
# models.py
class FamilyCandidateSnapshot(Base):
    __tablename__ = "family_candidate_snapshots"
    candidates_hash: str  # PK
    snapshot: list[dict]  # JSONB
    created_at: datetime

class FamilyWaveMember(Base):
    __tablename__ = "family_wave_members"
    wave_id: int          # FK family_waves ON DELETE CASCADE
    context_id: int       # БЕЗ внешнего ключа
    role: str             # touched|search|control|full|expanded|kept
    request_hash: str | None
    edited_family_ids: list[int] | None

# FamilyWave — новые столбцы спеки §2.3: scope, scope_reason, force_full, expanded_at,
# expansion_reason, expansion_suggestion_id, expansion_source_wave_id, released_count,
# approved_hashes

# semantic_worker.py
def store_snapshot(db: Session, candidates_hash: str, snapshot: list[dict]) -> None
    # INSERT ... ON CONFLICT (candidates_hash) DO NOTHING; ValueError, если
    # _sha256_hex(snapshot) != candidates_hash

# family_waves.py
def load_snapshots(db: Session, hashes: Iterable[str]) -> dict[str, list[dict]]
def pinned_touched(material: ContextRequestMaterial, last: LastAnswer | None,
                   current_family_id: int, snapshot: Sequence[Mapping] | None) -> bool

@dataclass(frozen=True)
class LastAnswer:
    suggestion_id: int
    request_hash: str
    candidates_hash: str
    context_family_id: int | None
    answered_family_id: int | None
    job_status: str
    covering: bool   # done и подсказка опубликована или решена (спека §3.3, шаг 1)

def _last_answers(db: Session, context_ids: list[int]) -> dict[int, LastAnswer]  # без снимка
```

Основание утверждений: спека §2.1–§2.4, §8, §9; сцена 16; Review Focus 4.

**Утверждения**
- `alembic upgrade head` на пустой базе даёт таблицы и ограничения §2.1–§2.3 с именами спеки
  (`pk_family_candidate_snapshots`, `fk_family_suggestions_snapshot`, `ck_family_wave_members_role`,
  `ck_family_wave_members_kept`, `ck_family_wave_members_control`, `ck_family_waves_scope`,
  `ck_family_waves_scope_reason`, `ck_family_waves_expansion`, `ck_family_waves_approved`,
  `ix_family_wave_members_context`); у `family_suggestions` нет `candidates_snapshot`; у
  `family_wave_members.context_id` нет внешнего ключа.
- Миграция данных на фикстуре из двух подсказок с одним снимком и одной с другим: в
  `family_candidate_snapshots` ровно 2 строки, у всех трёх подсказок отпечаток ссылается на
  существующий снимок; снимок в таблице побайтно равен прежнему (канонический JSON).
- Отказ миграции: два разных снимка с одним отпечатком — `RuntimeError`, в тексте число
  расхождений; снимок, чей пересчитанный отпечаток не равен хранимому, — `RuntimeError`; в обоих
  случаях схема не изменена.
- Начатые волны до `0038` получают `scope = 'full'`, `scope_reason = 'revision'` у ревизий и
  `'policy1'` у авто-волн, `released_count = 0`; ждущие — `scope IS NULL`.
- `alembic downgrade -1` возвращает колонку `candidates_snapshot`, заполненную по таблице снимков у
  каждой подсказки, и удаляет новое; повторный `upgrade` даёт то же, что первый.
- CHECK-и: `role = 'kept'` без `request_hash` — отказ; `role = 'control'` без `edited_family_ids` —
  отказ; `scope = 'expanded'` без `expanded_at` — отказ; `approved_hashes` у `kind = 'auto'` — отказ.
- Обработчик (сцена 16): два ответа на одном списке семей — в таблице снимков одна строка, обе
  подсказки ссылаются на неё; снимок с отпечатком, не равным `candidates_hash` задания, — `ValueError`,
  подсказка не записана.
- `pinned_touched` по снимку из таблицы даёт те же ответы, что прежняя функция по колонке, на всех
  сценах существующих тестов закреплённых (`test_waves_launch.py`).
- Настройки спеки §2.4 читаются с умолчаниями 0.05 / 30 / 100 / 0.02 / 0.6 / 0.6; отрицательная доля
  и `MIN > MAX` — ошибка валидации.
- **Совместимость на границе миграции:** `_begin_wave` этой задачи пишет `scope = 'full'` и
  `scope_reason = 'revision'` у ревизии, `'policy1'` у авто-волны (план ещё прежний, правило §3 —
  задача 2); после задачи 1 запуск авто-волны и ревизии проходит `ck_family_waves_scope`. Фикстуры,
  вставляющие начатые волны напрямую (`INSERT INTO family_waves` или `FamilyWave(...)` с
  `started_at`; по `grep` 10.12.2026 — `test_waves_launch.py`, `test_waves_mark.py`,
  `test_waves_race.py`, `test_waves_revision.py`, `test_waves_schema.py`, `test_waves_tick.py` и
  помощник `make_wave` в `test_waves_summary.py`, которым пользуется `test_waves_rollback.py`),
  получают `scope` и `scope_reason` в этой же задаче.

**Имена**
- Заводятся этой задачей: всё из блока выше; `SEMANTIC_WAVE_CONTROL_SHARE`,
  `SEMANTIC_WAVE_CONTROL_MIN`, `SEMANTIC_WAVE_CONTROL_MAX`, `SEMANTIC_WAVE_FREQUENT_STEM_SHARE`,
  `SEMANTIC_WAVE_FULL_SHARE`, `SEMANTIC_WAVE_EXPAND_CONFIDENCE`.
- Существуют, проверено `grep` 10.12.2026: `_sha256_hex` — `services/semantic_request.py:213`;
  `_candidates_snapshot` — `services/semantic_worker.py:694`; `record_result` — `:718`;
  `pinned_touched` — `services/family_waves.py:122`; `_last_answers` — `:150`;
  `SEMANTIC_WAVE_QUIET_S` — `config.py:92`. Тесты с `candidates_snapshot`: `test_reask_migration.py`,
  `test_semantic_queue_api.py`, `test_semantic_queue_decisions.py`, `test_semantic_queue_reconcile.py`,
  `test_semantic_queue_schema.py`, `test_semantic_queue_worker.py`, `test_waves_launch.py`,
  `test_waves_tick.py`, `test_work_variants_schema.py` (integration), `test_semantic_queue_request.py`
  (unit).

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_wave_scope_schema.py tests/integration/test_reask_migration.py tests/integration/test_semantic_queue_api.py tests/integration/test_semantic_queue_decisions.py tests/integration/test_semantic_queue_reconcile.py tests/integration/test_semantic_queue_schema.py tests/integration/test_semantic_queue_worker.py tests/integration/test_waves_launch.py tests/integration/test_waves_tick.py tests/integration/test_waves_race.py tests/integration/test_waves_revision.py tests/integration/test_waves_schema.py tests/integration/test_waves_mark.py tests/integration/test_waves_summary.py tests/integration/test_waves_rollback.py tests/integration/test_work_variants_schema.py tests/unit/test_semantic_queue_request.py tests/unit/test_semantic_queue_settings.py`.
  ДО (`--collect-only`, `main` `da4093c`, 10.12.2026): новый — файла нет; 8 + 199 + 112 + 65 + 95 + 75
  + 57 + 29 + 21 + 33 + 47 + 28 + 48 + 23 + 292 + 60 + 37 = 1 229. ПОСЛЕ: новый — не меньше 14; прочие — не меньше
  прежнего, все зелёные.
- Миграция туда и обратно на `gca_test` командой из Global Constraints (`<база>` = `gca_test`,
  `<команда>` — по очереди `upgrade head`, `downgrade -1`, `upgrade head`; проверка цели перед
  каждой); `uv run ruff check .`

### Task 2: план авто-волны — роли, основы, состав в фазе A

**Files**
- Create: `backend/services/wave_scope.py`, `backend/tests/unit/test_wave_scope.py`,
  `backend/tests/integration/test_wave_scope_plan.py`
- Edit: `backend/services/family_waves.py` (`WavePlan` `:92`, `plan_wave` `:168`, `_begin_wave`
  `:219`, `WAVE_POLICY_VERSION` `:46`)

**Interfaces**
- Потребляет: задачу 1 (`LastAnswer`, `_last_answers`, `load_snapshots`, `FamilyWaveMember`,
  настройки), `RequestHasher` (`services/semantic_request.py:516`), `CandidateFamily`,
  `ContextRequestMaterial`.
- Производит:

```python
# wave_scope.py — чистые функции, без базы
STOP_STEMS: frozenset[str]          # стоп-список спеки §3.4 дословно
def stems(text: str | None) -> frozenset[str]
def definition_parts(definition: str | None) -> tuple[str, str]   # («Входит», «Не входит»)

@dataclass(frozen=True)
class ListDiff:
    edited: frozenset[int]                   # E
    words: frozenset[str]                    # W (до вычета частых)
    phrases: tuple[frozenset[str], ...]      # P (до вычета частых)
def list_diff(snapshot: Sequence[Mapping], current: Sequence[CandidateFamily]) -> ListDiff
def frequent_stems(titles: Iterable[str], share: float) -> frozenset[str]

Role = Literal["touched", "search", "control", "full", "expanded", "kept"]
def touched(last: LastAnswer, current_family_id: int | None, diff: ListDiff,
            current_ids: frozenset[int], snapshot_ids: frozenset[int]) -> bool   # §3.3.1
def is_search(title: str, diff: ListDiff, frequent: frozenset[str]) -> bool      # §3.3 шаг 6
def control_sample(rest: Sequence[int], wave_id: int, *, share: float, low: int,
                   high: int) -> list[int]                                        # §3.5

# family_waves.py
@dataclass(frozen=True)
class WavePlan:
    context_ids: tuple[int, ...]              # спрашиваемые, по возрастанию
    pinned_ids: frozenset[int]
    scope: Literal["narrow", "full"]
    scope_reason: str | None                  # revision|share|unit_change|forced у full
    roles: Mapping[int, Role]                 # все рассмотренные, кроме kept
    kept: Mapping[int, str]                   # контекст -> нынешний request_hash
    control_edits: Mapping[int, frozenset[int]]
def plan_wave(db: Session, wave: FamilyWave) -> WavePlan   # = plan_roles(load_plan_inputs(...))

@dataclass(frozen=True)
class PlanInputs:
    kind: Literal["auto", "revision"]
    force_full: bool
    unit_change: bool                              # среди правок есть family_updated с unit_id
    merge_targets: frozenset[int]                  # into_family_id событий family_merged волны
    materials: Mapping[int, ContextRequestMaterial]   # применимые контексты единицы
    pinned: frozenset[int]
    last: Mapping[int, LastAnswer]
    snapshots: Mapping[str, tuple[Mapping, ...]]   # candidates_hash -> снимок
    current_hashes: Mapping[int, str]              # нынешний request_hash применимых контекстов
    current_jobs: Mapping[int, CurrentJob]         # задания нынешнего отпечатка; нет ключа — заданий нет

CurrentJob = Literal["covered", "open"]
# covered — есть задание done с нынешним request_hash, и его подсказка опубликована, решена или её
#   нет (часть answered предиката _covers_context, crud/semantic_queue.py:1215) — шаг 1, пропуск;
# open — покрывающего нет, но есть задание или подсказка нынешнего отпечатка: pending, running,
#   privacy_hold, error, cancelled с privacy_declined, done со снятой с публикации нерешённой
#   подсказкой — шаг 1, touched. Задания cancelled по другим причинам не учитываются.
def current_job_states(db: Session, hashes: Mapping[int, str]) -> dict[int, CurrentJob]
# один запрос по парам (context_id, request_hash) вида family_suggestion; зовут load_plan_inputs и
# скрипт репетиции (оба загрузчика — шаги 2 и 4 финала)
def load_plan_inputs(db: Session, wave: FamilyWave) -> PlanInputs   # снимки — из таблицы 2.1
def plan_roles(inputs: PlanInputs, *, wave_id: int, settings: Settings) -> WavePlan  # без базы
```

- `_begin_wave` пишет `scope`, `scope_reason`, `policy_version = 2` и строки `family_wave_members`
  (роли из `roles`, `kept` с `request_hash`, `control` с `edited_family_ids`) той же транзакцией;
  `deferred_context_ids` — только `context_ids`. Замков контекстов не берёт.
- Проверка «устарел не только по списку» (§3.3 шаг 4): `RequestHasher` по
  `dataclasses.replace(material, candidates=<кандидаты снимка>)`, по одному на пару «отпечаток снимка
  — вид запроса».

Основание утверждений: спека §3.1–§3.5; сцены 1, 2, 5, 8, 13, 24, 25, 29, 30, 31; Review Focus 1.

**Утверждения**
- `stems`: «Алюминиевая дверь входной группы» → `{"алюми", "дверь", "входн", "групп"}`; «ё» и «е»
  дают одну основу; слова короче 3 букв, числа и стоп-слова не дают основ.
- `definition_parts`: «Входит: А. Не входит: Б» → («А.», «Б»); без «Не входит» — всё в первой части;
  метка `Входит:` удаляется.
- `list_diff` по паре снимков: правка определения → семья в `E`, `W` — добавленные в «Входит» и снятые
  из «Не входит» основы; переименование → основы, добавленные в название; новая семья → её номер в
  `E`, основы названия и «Входит» в `W`; снятая семья → в `E`, слов нет; правка «Входит: только
  стальные двери входных групп» → «Входит: двери входных групп» → `W` пуст, в `P` один набор
  `{"двери", "входн", "групп"}`.
- Сцена 1 (правка определения семьи B): строки B — `touched`; строка, чей прошлый ответ предлагал B, —
  `touched`; строки без семьи — `touched`; строка чужой семьи со словом, добавленным в «Входит» B, —
  `search`; из остатка — `control` по `control_sample`; прочие — `kept` с нынешним `request_hash`.
- Сцена 2 (новая семья): строки чужих семей со словами её названия и «Входит» — `search`; строка, чей
  ответ просил новую семью, — `touched`.
- Сцена 5: охват + поиск + контроль больше 60 % применимых строк → `scope = 'full'`,
  `scope_reason = 'share'`, все строки полного плана — `full`, `kept` нет; ровно 60 % — `narrow`.
- `unit_change`: событие `family_updated` с полем `unit_id` среди правок волны → `full`,
  `'unit_change'`; `force_full = true` → `full`, `'forced'`; ревизия → `full`, `'revision'`.
- Сцена 8: закреплённая незадетая строка не входит ни в одну роль и не попадает в контроль;
  закреплённая задетая — `touched`.
- Сцена 13: из «Не входит» B снято исключение, «Входит» и название прежние → строки чужих семей со
  словами исключения — `search`.
- Сцены 24 и 25 по спеке §12 дословно (правило фраз и обратная правка) при контроле, зафиксированном
  так, что он строку сцены 24 не берёт.
- Сцена 29: ответ на A снят с публикации при переходе на B, запрос вернулся к A → строка `touched`,
  после запуска волны подсказка снова опубликована; строка с покрывающим ответом (опубликован или
  решён) в состав не входит.
- Сцена 30: нынешнее «Входит» правленой семьи целиком из частых основ → правило фраз кандидатов не
  даёт (снятие этой проверки делает кандидатом каждую строку остатка).
- Шаг 4 §3.3: строка с правленым наименованием до волны и строка, у которой одновременно поменялись
  список и модель, — `touched`, не `kept` (сцена 20 на уровне плана).
- `control_sample`: размер `min(|R|, clamp(round(|R|·0.05), 30, 100))`; одинаковый для одной волны при
  повторном вызове; при `|R| = 0` — пусто.
- Сцена 31 (две транзакции): Т1 — `merge_families` держит контексты источника `FOR UPDATE` и ждёт
  ждущую волну в `mark_unit_edited`; Т2 — фаза A держит эту волну и пишет её состав с этими
  контекстами. Т2 завершается, Т1 после её коммита заводит новую ждущую волну; взаимной блокировки нет
  (таймаут блокировки теста — 5 с). Снятие: внешний ключ на `catalog_contexts` в тестовой схеме → тест
  падает по таймауту.
- Число запросов `plan_wave` к базе одинаково для единицы из 20 и из 200 строк при 1 и при 3 различных
  снимках; `plan_roles` к базе не обращается (вызов на `PlanInputs` без сессии).
- Шаг 1 §3.3 по заданию нынешнего отпечатка: две строки с одинаковой прошлой опубликованной подсказкой
  на отпечаток A и нынешним отпечатком B, правка их не задевает и в поиск не берёт, настройки
  контроля дают пустую выборку (`CONTROL_SHARE = 0`, `CONTROL_MIN = 0`). У первой есть живое задание B
  без ответа → `current_job_states` даёт `open`, роль `touched`; у второй заданий B нет → `kept` с
  отпечатком B. Тот же разбор для B в `error`, в отказе по приватности и `done` со снятой с
  публикации подсказкой → `touched`; `done` с опубликованной → строка в состав не входит.

**Имена**
- Заводятся этой задачей: всё из блока выше.
- Существуют, проверено `grep` 10.12.2026: `RequestHasher` — `services/semantic_request.py:516`;
  `ContextRequestMaterial` — `:152`; `load_request_material`, `is_applicable` — тот же модуль;
  `_start_phase_a` — `services/family_waves.py:453`; `merge_families` — `services/work_families.py:1255`;
  `_lock_contexts` — `:764`; `mark_unit_edited` — `services/family_waves.py:49`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/unit/test_wave_scope.py tests/integration/test_wave_scope_plan.py tests/integration/test_waves_launch.py tests/integration/test_waves_race.py tests/integration/test_waves_mark.py`.
  ДО: два новых — файлов нет; `test_waves_launch.py` + `test_waves_race.py` + `test_waves_mark.py` на
  `main` — 57 + 21 + 28 = 106, плюс добавленное задачей 1 (число — из её отчёта). ПОСЛЕ: новые — не меньше 40
  вместе; прочие — не меньше прежнего (тесты `test_waves_launch.py`, ожидавшие «все незакреплённые в
  плане», переходят на волну, где правка задевает всех, либо на `scope = 'full'`; список — в отчёте),
  все зелёные.
- `uv run ruff check .`

### Task 3: расширение, передача остатка, тик, тест «Перехода»

**Files**
- Create: `backend/tests/integration/test_wave_scope_expand.py`
- Edit: `backend/services/family_waves.py` (`_finish_one` `:540`, `launch_deferred` `:310`,
  `_handed_over` `:260`), `backend/tests/integration/test_waves_revision.py`
  (`test_a_stale_unit_without_edits_gets_no_wave_and_no_jobs_until_the_human_asks` `:551`)

**Interfaces**
- Потребляет: задачи 1–2 (`FamilyWaveMember`, роли, `WavePlan`, `plan_wave`).
- Производит:

```python
def expansion_signal(db: Session, wave: FamilyWave, *, confidence: Decimal) -> int | None
    # id первой по id подсказки-сигнала (§4.1) или None
def expand_wave(db: Session, wave: FamilyWave, *, reason: Literal["control", "inherited"],
                suggestion_id: int | None, source_wave_id: int | None) -> int
    # §4.2; волна под замком вызывающего; возвращает число добавленных строк
```

- `_finish_one`: (1) сигнал → если есть, `expand_wave` и доисполнение; (2) «держит ли»; (3) если не
  держит — сигнал ещё раз, есть → расширение, нет → `done` (§4.1).
- `launch_deferred`: отданные строки → `released_count +=`; отдающая `expanded` или `force_full` →
  принявшей ждущей `force_full = true`, принявшей идущей `narrow` — `expand_wave(reason="inherited")`
  (§4.3). Принявшая — самая новая волна единицы контекста по `(started_at, id)`, ждущая новее любой
  идущей.

Основание утверждений: спека §4.1–§4.3, §10; сцены 3, 4, 11, 12, 21, 22, 26, 27; Review Focus 2.

**Утверждения**
- Сцена 3: контрольный ответ называет правленую семью (`answered_family_id` ∈ `edited_family_ids`,
  ≠ `context_family_id`, уверенность 0,7) → после тика `scope = 'expanded'`, `expansion_reason =
  'control'`, бывшие `kept` и строки полного плана вне состава — `expanded`, они в
  `deferred_context_ids` или поставлены; отметок `kept` у волны нет.
- Граница уверенности: 0,6 — расширение, 0,59 — нет.
- Сцена 4: ответ в неправленую семью или «нужна новая семья» → волна не расширяется и завершается.
- Сцена 11: уверенный ответ контроля сам сменил семью строки до тика → расширение есть (сравнение с
  `context_family_id`).
- Сцена 12: контрольное задание в `error` или `privacy_hold` → волна завершается `done` суженной, без
  расширения и без ожидания.
- Сцена 26 (барьер): последний контрольный ответ коммитится между шагами (1) и (2) `_finish_one` →
  волна `expanded`, не `done`. Снятие шага (3) → тест падает.
- Сцена 27: контроль назвал правленую B, до тика B слита в C (`family_id` подсказки переписан на C) →
  сигнал есть, `expansion_suggestion_id` волны — эта подсказка, её `answered_family_id` — B (семья в
  статусе и сводке — задача 5).
- Повторный тик расширенной волны второго расширения не делает; у `scope = 'full'` сигнал не
  проверяется.
- Сцена 21: волна расширилась, до отправки остатка новая правка → остаток передан ждущей волне,
  `released_count` старой равен числу переданных, у ждущей `force_full = true`, после её старта
  `scope = 'full'`, `scope_reason = 'forced'`; вариант с идущей суженной принявшей — она `expanded`,
  `expansion_reason = 'inherited'`, `expansion_source_wave_id` — старая.
- Сцена 22: сразу полная (`share`) волна передала часть остатка → `released_count > 0`, принявшая
  `force_full` не получает (полнота `share` не переносится).
- Тест «Перехода» (§10): в единице A идущая суженная волна с сигналом у строки `control`, в единице B
  устаревшие строки без правок и без волн; один `tick_waves` → волна A `expanded`, её остаток
  поставлен; у B ни волны, ни новых заданий. Снятие проверки сигнала в тике → тест падает.

**Имена**
- Заводятся этой задачей: `expansion_signal`, `expand_wave`.
- Существуют, проверено `grep` 10.12.2026: `_finish_one` — `services/family_waves.py:540`;
  `launch_deferred` — `:310`; `_handed_over` — `:260`; `tick_waves` — `:605`;
  `unapplied_suggestion_ids` — `services/family_change.py:1262`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_wave_scope_expand.py tests/integration/test_waves_tick.py tests/integration/test_waves_revision.py tests/integration/test_waves_race.py`.
  ДО: новый — файла нет; `test_waves_tick.py` + `test_waves_revision.py` + `test_waves_race.py` на
  `main` — 29 + 33 + 21 = 83, плюс добавленное задачами 1–2 (из их отчётов). ПОСЛЕ: новый — не меньше 16;
  прочие — не меньше прежнего, все зелёные.
- `uv run ruff check .`

### Task 4: ревизия — разрешения отложенных строк, сверка отпечатков

**Files**
- Create: `backend/tests/integration/test_wave_scope_revision.py`
- Edit: `backend/services/semantic_reconcile.py` (`estimate_enqueue` `:1600`),
  `backend/services/semantic_decisions.py` (`_preview_and_pairs` `:733`, `confirm_unit_reask` `:812`),
  `backend/services/family_waves.py` (`launch_deferred` `:310`, `_classify` `:365`),
  `backend/tests/integration/test_waves_revision.py` (тесты, ожидавшие 409 за непустой
  `deferred_context_ids`)

**Interfaces**
- Потребляет: задачи 1–3.
- Производит:

```python
# semantic_reconcile.py
def estimate_enqueue_full(db, context_ids, family_ids=(), *, kinds=...) -> EnqueueEstimate
def estimate_enqueue(db, context_ids, family_ids=(), *, kinds=...) \
    -> tuple[list[Fingerprint], Decimal, Decimal]          # прежняя, обёртка над _full
@dataclass(frozen=True)
class EnqueueEstimate:
    pairs: list[Fingerprint]
    reserve_usd: Decimal
    cached_usd: Decimal
    suggestion_request_hashes: Mapping[int, str]   # применимые контексты -> отпечаток подсказки
    # хэш предпросмотра от suggestion_request_hashes не зависит

# semantic_decisions.py
def _preview_and_pairs(db, context_ids, *, family_ids=(), kinds=...) \
    -> tuple[Preview, list[Fingerprint], Mapping[int, str]]

# family_waves.py — approved_hashes ревизии
ApprovedEntry = TypedDict("ApprovedEntry", {"hash": str, "paid": bool})
```

Основание утверждений: спека §5, решение плана 3; сцены 18, 23 с вариантами; Review Focus 3.

**Утверждения**
- Сцена 18: строку ревизии держит обработчик (живое задание текущего отпечатка, не из пар оценки) →
  подтверждение без 409, `approved_hashes[строка] = {"hash": <отпечаток>, "paid": false}`; на тике
  строка присоединена к этому заданию, новых заданий нет, денег нет.
- Строка с `paid = true`, занятая другой транзакцией при подтверждении, на тике ставится по `hash`.
- Подтверждение: присоединённое задание с отпечатком, не равным отпечатку предпросмотра, — 409 и
  откат; поставленное вне пар — 409 и откат (как сейчас).
- Сцена 23: справочник правят до обработки отложенной строки → тик снимает её до сверки,
  `released_count = 1`, заданий по новому отпечатку ревизия не ставит и к ним не присоединяется.
- Сцена 23, вариант 1: отпечаток меняется между предварительным подсчётом и сверкой, новое задание
  уже принадлежит авто-волне правки → строка снята, `released_count > 0`, задание осталось авто-волне
  (`wave_id` прежний).
- Сцена 23, вариант 2: то же, но по новому отпечатку есть `done` с подсказкой, снятой с публикации →
  строка снята, подсказка **осталась снятой**, отмен заданий строки нет (откат всей сверки к точке).
  Снятие отката к точке → тест падает на публикации.
- Строка без `paid`, чьё живое задание кончилось `done` до тика → исход «отвечено», без нового
  задания; `error` → пропуск без денег.
- Ревизия, снявшая хоть одну строку, имеет `released_count > 0` (дата полного прохода — задача 5).
- `estimate_enqueue` на тех же входах даёт то же, что `estimate_enqueue_full` по полям `pairs`,
  `reserve_usd`, `cached_usd`; `preview_hash` оценки ревизии до и после задачи одинаков на одной
  фикстуре.

**Имена**
- Заводятся этой задачей: `estimate_enqueue_full`, `EnqueueEstimate`, `ApprovedEntry`; третий элемент
  `_preview_and_pairs`. `estimate_enqueue` — прежний кортеж на прежних вызовах (утверждение ниже).
- Существуют, проверено `grep` 10.12.2026: `estimate_enqueue` — `services/semantic_reconcile.py:1600`;
  `ReconcileReport.suggestion_request_hashes` — `:192`; `_publish_suggestions` — `:1946`;
  `_preview_and_pairs` — `services/semantic_decisions.py:733`; `confirm_unit_reask` — `:812`;
  `CODE_PREVIEW_CHANGED` — `services/family_waves.py:641`; маршруты `POST /unit-reask/preview`,
  `POST /unit-reask` — `routers/semantic.py:1785`, `:1794`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_wave_scope_revision.py tests/integration/test_waves_revision.py tests/integration/test_semantic_queue_decisions.py tests/integration/test_semantic_queue_reconcile.py tests/integration/test_semantic_queue_api.py`.
  ДО: новый — файла нет; `test_waves_revision.py` + `test_semantic_queue_decisions.py` +
  `test_semantic_queue_reconcile.py` + `test_semantic_queue_api.py` на `main` — 33 + 112 + 65 + 199 =
  409, плюс добавленное задачами 1–3. ПОСЛЕ: новый — не меньше 10;
  прочие — не меньше прежнего минус тесты 409 за отложенные (список и замена — в отчёте), все зелёные.
- `uv run ruff check .`

### Task 5: список ревизии, дата полного прохода, статус волн в SQL

**Files**
- Create: `backend/tests/integration/test_wave_scope_coverage.py`
- Edit: `backend/crud/semantic_queue.py` (`RevisionUnitInfo` `:204`, `_coverage_scan` `:1242`),
  `backend/services/family_waves.py` (`WaveInfo` `:676`, `_infos` `:891`, `wave_infos` `:920`,
  `_count_answers` `:793`, `_finish_one`, `_rollback_state` `:994`),
  `backend/services/family_change.py` (`unapplied_suggestion_ids` `:1262`),
  `backend/services/semantic_decisions.py` (`Preview` `:144`, `preview_unit_reask` `:806`),
  `backend/routers/semantic.py`

**Interfaces**
- Потребляет: задачи 1–4.
- Производит:

```python
class RevisionUnitInfo(TypedDict):
    unit_id: int | None
    unit_code: str | None
    unanswered: int
    kept: int
    no_model_answer: int
    last_full_pass_at: str | None
    wave_open: bool

class WaveComposition(TypedDict):
    touched: int; search: int; control: int; full: int; expanded: int; kept: int
class WaveExpansion(TypedDict):
    reason: Literal["control", "inherited"]
    at: str
    family_id: int | None
    family_title: str | None
    source_wave_id: int | None
class WaveInfo(TypedDict):   # + поля
    scope: Literal["narrow", "full", "expanded"] | None
    scope_reason: Literal["revision", "share", "unit_change", "forced", "policy1"] | None
    composition: WaveComposition | None
    expansion: WaveExpansion | None
    released: int

@dataclass(frozen=True)
class Preview:   # + поле
    kept: int | None = None

def unapplied_by_wave(db, thresholds, *, wave_ids: Sequence[int]) -> dict[int, list[int]]
# unapplied_suggestion_ids — без изменений
```

Основание утверждений: спека §6.1–§6.3 (бэкенд), §7.1–§7.2, решения плана 4–5; сцены 6, 7, 9, 10,
14, 15, 19, 20, 28; Review Focus 5.

**Утверждения**
- Сцена 6: после суженной волны строки `kept` — в `kept`, не в `unanswered`; новая правка списка → они
  снова в `unanswered`.
- Сцены 9, 10, 20: правка наименования (или статьи, пути) оставленной строки → `unanswered`; смена
  модели при прежнем списке → `unanswered`.
- Сцена 28: ревизия R с большим `id` стартовала раньше ждущей W; W после смены запроса оставила
  строку → строка в `kept`. Снятие порядка `(started_at, id)` (порядок по `wave_id`) → тест падает.
- Сцена 14: у единицы нет строк без ответа, но есть `kept` → единица в `revision_units`.
- Сцена 15: единственная строка без результата на проверке приватности, остальные с ответом на
  текущий запрос → единица в списке, `unanswered = 0`, `no_model_answer = 1`,
  `last_full_pass_at` — завершение расширенной волны.
- `last_full_pass_at`: суженная волна даты не даёт; полная с `released_count > 0` — не даёт; ревизия
  без снятий — даёт; волны до `0038` (`policy1`) — дают.
- `wave_open = true` у единицы с ждущей или идущей волной.
- Сцена 7: `preview_unit_reask` отдаёт `kept` — число контекстов предпросмотра с действующей
  отметкой; у остальных оценок поля в ответе API нет.
- `WaveInfo`: у суженной волны `composition` с ролями из `family_wave_members`; у расширенной —
  `expansion` с семьёй `answered_family_id` и её названием; у ждущей `composition = None`.
- Сцена 27 в статусе и сводке: волна расширена ответом в B, затем B слита в C → `expansion.family_id`
  — B, название — «B» (архивная семья читается по `id`).
- Сцена 19: число запросов `wave_infos` при 1 и при 10 показанных волнах одинаково; при 30 волнах в
  истории единицы в ответе — последняя `done` за 7 дней, если открытых нет.
- `unapplied_by_wave(wave_ids=[a, b])` даёт то же, что `unapplied_suggestion_ids(wave_id=a)` и
  `(wave_id=b)`, на фикстуре с недоприменёнными ответами в обеих; волна без таких ответов — ключ с
  пустым списком.
- Число запросов `_coverage_scan` не зависит от числа контекстов (20 против 200).

**Имена**
- Заводятся этой задачей: `WaveComposition`, `WaveExpansion`, новые поля, `unapplied_by_wave`.
- Существуют, проверено `grep` 10.12.2026: `_coverage_scan` — `crud/semantic_queue.py:1242`;
  `_covers_context` — `:1215`; `heavy_status_parts` — `:1317`; `RevisionUnitInfo` — `:204`;
  `WAVE_VISIBLE_DAYS` — `services/family_waves.py:644`; `UnitHashes` — `services/family_change.py:262`;
  `preview_unit_reask` — `services/semantic_decisions.py:806`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_wave_scope_coverage.py tests/integration/test_waves_summary.py tests/integration/test_waves_rollback.py tests/integration/test_waves_tick.py tests/integration/test_semantic_queue_api.py tests/integration/test_reask_disposition.py`.
  ДО: новый — файла нет; `test_waves_summary.py` + `test_waves_rollback.py` + `test_waves_tick.py` +
  `test_semantic_queue_api.py` + `test_reask_disposition.py` на `main` — 48 + 23 + 29 + 199 + 57 = 356,
  плюс добавленное задачами 1–4. ПОСЛЕ: новый — не меньше 18;
  прочие — не меньше прежнего, все зелёные.
- `uv run ruff check .`

### Task 6: экран — охват и расширение волны, список ревизии

**Files**
- Edit: `frontend/src/types/domain.ts` (`WaveInfo` `:2964`, `RevisionUnitInfo` `:3012`, `Preview`),
  `frontend/src/test/fixtures.ts`, `frontend/src/test/handlers.ts`,
  `frontend/src/pages/families/WavesBlock.tsx`, `WaveSummarySheet.tsx`, `RevisionUnitsDialog.tsx`,
  `SuggestionsTab.tsx` (кнопка `:395`), `PreviewDialog.tsx`
- Test: `WavesBlock.test.tsx`, `WaveSummarySheet.test.tsx`, `SuggestionsTab.test.tsx`,
  `PreviewDialog.test.tsx`; новый `RevisionUnitsDialog.test.tsx`

**Interfaces**
- Потребляет: ответ API задачи 5 (поля `WaveInfo`, `RevisionUnitInfo`, `Preview.kept`).
- Производит: типы TypeScript, повторяющие поля задачи 5 (`kept?: number` у `Preview`).

Основание утверждений: спека §6.3, §7.3 (тексты дословно).

**Утверждения**
- `WavesBlock`, `narrow` идущая: «по правке N · найдено поиском N · контроль N · оставлено с прошлым
  ответом N»; `done` — с хвостом «(расхождений из-за правки нет)».
- `expanded`: «волна расширена до полной»; у `control` — «контроль: ответ ушёл в правленую семью
  «<название>» — спрашиваем всю единицу»; у `inherited` — «принят остаток расширенной волны».
- `full`: строки охвата нет; `share` — «сразу полная: сужение не экономит», `unit_change` — «сразу
  полная: семья сменила единицу», `forced` — «сразу полная: принят остаток расширенной волны»;
  `revision` и `policy1` — без подписи.
- `WaveSummarySheet`: те же строки; у расширения ссылка «в журнал» ведёт на `?tab=journal&wave=<id>`.
- Число на «Ревизия единицы…» — единицы с `unanswered > 0` и `wave_open = false`; при одной единице
  только с `kept` — числа нет, кнопка доступна, тон не «предупреждение».
- `RevisionUnitsDialog`: «<ед.> — без ответа N · оставлены волнами M · без ответа модели K · полный
  проход ДД.ММ»; нулевые части, кроме «без ответа», скрыты; без даты — «полного прохода не было».
- `PreviewDialog` ревизии с `kept > 0`: строка «из них оставлены волнами по охвату: M»; без поля —
  строки нет.

**Имена**
- Существуют, проверено `grep` 10.12.2026: `WavesBlock`, `WaveSummarySheet`, `RevisionUnitsDialog`,
  `PreviewDialog` — `frontend/src/pages/families/`; `revisionUnits` — `SuggestionsTab.tsx:236`.

**Проверка**
- `cd C:\Users\zhukov_v\Projects\GCA_MVP\frontend && npx vitest run src/pages/families/WavesBlock.test.tsx src/pages/families/WaveSummarySheet.test.tsx src/pages/families/RevisionUnitsDialog.test.tsx src/pages/families/SuggestionsTab.test.tsx src/pages/families/PreviewDialog.test.tsx`.
  ДО (`npx vitest list`, `main` `da4093c`, 10.12.2026): `RevisionUnitsDialog.test.tsx` — файла нет;
  13 + 27 + 23 + 37 = 100. ПОСЛЕ: новый — не меньше 4; прочие — не меньше прежнего, все зелёные.
- `npx tsc -b` (как в `npm run build`: корневой `tsconfig.json` — `files: []` со ссылками на
  проекты, `--noEmit` по нему кода не проверяет), `npx eslint src/pages/families src/types src/test`.
- Приёмка оркестратором: стенд ветки на копии `gca_dev` после миграции, блок волн в состояниях
  `narrow` (идёт и готово), `expanded`, `full`; список ревизии; обе темы, ховер.

## Финальные документы

После задачи 6 и приёмки, тем же PR, оркестратор:

- **Репетиция миграции (сцена 17)** на базе `gca_wave_rehearsal` (копия `gca_dev`: `pg_dump -Fc` →
  `pg_restore`, порт 5459), все команды — с явным `DATABASE_URL` и проверкой цели (Global
  Constraints):
  1. до миграции, на копии, только чтение: число подсказок, различных пар «отпечаток — снимок» и
     различных отпечатков, размер `family_suggestions` — ожидаемые числа для шагов ниже (49 568 / 45 —
     ориентир 10.12, не ожидание);
  2. до миграции: `PlanInputs` единицы «шт» для ждущей волны-заглушки (не записывается) собирается
     скриптом репетиции — материалы через `load_request_material`, последние ответы и снимки — SQL по
     колонке `candidates_snapshot` в те же `LastAnswer` и словарь снимков, нынешние отпечатки — тем
     же расчётом, что в `load_plan_inputs`, задания нынешнего отпечатка — `current_job_states`
     (таблица заданий миграцией не меняется); результат — `pickle` в скретчпад;
  3. `alembic upgrade head`; затем: снимков — столько, сколько различных отпечатков в шаге 1, колонки
     нет, у каждой подсказки ссылка действует;
  4. после миграции: `load_plan_inputs` той же волны-заглушки; `PlanInputs` шага 2 и шага 4 **равны**
     (материалы, последние ответы, снимки, нынешние отпечатки, задания нынешнего отпечатка), и `plan_roles` с `wave_id = 1` и одними настройками даёт
     на обоих одинаковые `roles`, `kept`, `control_edits`;
  5. `VACUUM FULL family_suggestions` с той же проверкой цели; размер таблицы до и после — в devlog.
  Скрипт репетиции — в `tasks/wave-scope/` (вне гита), в репозиторий не идёт.
- **`docs/reference/schema.md`** — `family_candidate_snapshots`, `family_wave_members`, столбцы
  `family_waves`, без `candidates_snapshot`.
- **`docs/reference/screens.md`** — блок «Пересмотр семей» (охват, расширение), «Ревизия единицы…»
  (число, строка списка, «из них оставлены волнами»).
- **`docs/TECH_DEBT.md`** — №82 закрыть ссылкой на devlog; в №81 зачеркнуть статус волн, 409
  ревизии и тест «Перехода».
- **`docs/product-roadmap.md`** — п. 13в.
- **Devlog** — `docs/devlog/2026-12-XX-wave-scope.md`: что сделано по задачам, репетиция миграции,
  приёмка, снятия, отступления.
- **Выкатка** (по слову пользователя): `alembic upgrade head` на `gca_dev`, `VACUUM FULL
  family_suggestions`, перезапуск 8260.

## Ревью Codex

**Редакция 2** (`c148d24`) — одна правка: [P2] в `PlanInputs` не было состояния заданий нынешнего
отпечатка, а от него зависит шаг 1 §3.3 (строка с живым заданием B и без него при одинаковой
прошлой подсказке на A давала одинаковые входы). В редакции 3: поля `current_hashes` и
`current_jobs`, общий запрос `current_job_states` для `load_plan_inputs` и скрипта репетиции,
утверждение задачи 2 на эту пару строк и на прочие состояния задания B; спека §3.1 называет этот вход.

**Редакция 1** (`8b9e9d9`) — доработка, шесть замечаний; в редакции 2:

1. [P1] команда миграции без явной цели → `DATABASE_URL` в каждой команде и проверка имени базы до
   DDL; то же в репетиции и при `VACUUM FULL` (Global Constraints, задача 1, финал);
2. [P1] CHECK `scope` раньше, чем `_begin_wave` его пишет → задача 1 пишет `scope = 'full'` с
   `revision` / `policy1` и чинит прямые фикстуры начатых волн (семь файлов и помощник
   `make_wave`, найдены `grep`); её команда выбирает эти файлы;
3. [P2] сравнение планов на `0037` невозможно → чистый `plan_roles(PlanInputs)`, репетиция сравнивает
   входы, собранные со старой колонки и с новой таблицы, и роли на них (задача 2, финал);
4. [P2] потребители сменённых сигнатур → сигнатуры не меняются: `estimate_enqueue_full` рядом с
   прежней `estimate_enqueue`, `unapplied_by_wave` рядом с прежней `unapplied_suggestion_ids`
   (решения плана 3 и 5; спека §7.2 поправлена);
5. [P2] сцена 27 в статусе до контракта статуса → в задаче 3 — сигнал и подсказка, в задаче 5 —
   семья в статусе и сводке;
6. [P2] `tsc --noEmit` по корневому конфигу ничего не проверяет → `npx tsc -b`; числа выбора тестов
   ДО сняты `--collect-only` и `vitest list` на `main`.
