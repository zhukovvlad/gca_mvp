# План: «Объект первым» (п. 11 карты, шаги 1 и 3 Б4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Спека:** [`docs/superpowers/specs/2026-12-01-object-first-design.md`](../specs/2026-12-01-object-first-design.md)
**Дизайн:** [`docs/superpowers/design/2026-12-01-object-first.md`](../design/2026-12-01-object-first.md), макет — [`mockup.html`](../design/2026-12-01-object-first/mockup.html) (данные вымышленные)
**Ветка:** `feat/object-first`, черновой PR #117

**Goal:** раздел «Объекты» (плитки с обложкой и карточка объекта с работами по видам), справочник видов
работ у тендеров и договоров, библиотека картинок объектов с защищённой загрузкой, команда «взять смету
из КП победителя» и страница «Справочники».

**Architecture:** миграция `0032` заводит `work_types`, `object_images` и ссылки на них. Правила вида
работ пары «тендер — договор» держатся замками строк в порядке «тендер → договор». Карточка объекта —
один эндпоинт `GET /objects/{id}/card` с готовым состоянием тендеров и последним заданием импорта.
Картинки проходят две чистые функции Pillow (заголовок, затем полная обработка), между ними —
проверка повтора по `sha256`; в хранилище лежат две версии WebP. Фронт: слой API и формы, затем
«Справочники», затем страницы объектов с чистой группировкой `groupObjectWorks`.

**Tech Stack:** FastAPI, SQLAlchemy, Alembic, Pillow (новая), pytest; React, TanStack Query,
shadcn/ui на base-ui, MSW, Vitest.

## Global Constraints

- Тексты интерфейса и отказов — дословно спека §3 (тексты отказов) и §5 (тексты экрана); фронт
  показывает текст отказа сервера как есть.
- Коды отказов — дословно: `contract_work_type_locked`, `work_type_mismatch`, `work_type_required`,
  `contract_not_linked`, `award_not_active`, `contract_has_estimate`, `contract_import_active`,
  `stage_file_missing`, `image_not_supported`, `image_too_many_pixels`, `image_too_small`,
  `image_in_use`.
- Пределы картинок — настройки `config.py`: `OBJECT_IMAGE_MAX_SIZE_MB = 15`,
  `OBJECT_IMAGE_MAX_PIXELS = 50_000_000`, `OBJECT_IMAGE_MIN_WIDTH = 600`, `OBJECT_IMAGE_MIN_HEIGHT =
  300`, `OBJECT_IMAGE_COVER_MAX = 1600`, `OBJECT_IMAGE_PREVIEW_MAX = 800`, `OBJECT_IMAGE_WEBP_QUALITY =
  80`; в коде литералами не повторяются.
- Порядок замков везде «тендер → договор»; правка договора **без** `work_type_id` замка не берёт.
- Чтение — любой вошедший, запись — `require_admin`; новые роутеры подключаются с `_auth_dep`.
- Компоненты — только shadcn/ui проекта (`npx shadcn add`, если нужного нет); `render=` вместо
  `asChild`. Админские кнопки — только при `useCurrentUser()?.role === "admin"`.
- Репозиторий публичный: в тестах, фикстурах и снимках в гите — только вымышленные данные.
- Ускоренный режим проверок (решения пользователя 28.10 и 10.11.2026) — осознанное отступление от
  `docs/process/implementation.md`: без знаменателя, перечислителя и таблиц по фрагментам диффа.
  Отдельное ревью — только у задач 2, 3 и 4 (конкурентность, атомарность с хранилищем, загрузка
  файлов): общий агент Opus с узким брифом — критические свойства задачи, по каждому риск, тест,
  результат; не `task-reviewer`. Задачи 1, 5, 6 и 7 — приёмка оркестратором: тесты, `tsc`, `eslint`,
  у фронта — снимок против макета в финале. Снятия — только шесть строк раздела «Снятия», их делает
  оркестратор лично; ревьюер доказательства исполнителя и оркестратора не повторяет. Итоговое
  ревью — Codex.
- Большие соседние наборы («Один раз в конце» в «Проверке») исполнитель гоняет один раз, в
  итерациях — только свои файлы; ревьюер и оркестратор их не перезапускают — доказательство в отчёте
  исполнителя.
- Исполнители — Sonnet 5.5 с рассуждением; модель указывается в каждом вызове.
- Исполнитель гоняет только наборы из «Проверки» своей задачи и сверяет числа тестов до и после;
  полный бэкенд и `just ci` локально не запускаются — их гоняет GitHub Actions.
- Тестовая база: `TEST_DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/gca_test"`. Стенд
  `gca_dev` — только чтение; обработчик очереди не возобновлять.
- Фронтовые тесты запускаются из `C:\…` с заглавной буквой диска.

## Review Focus

1. Старый тендер без вида работ (на стенде таких большинство): правка только предмета в форме
   проходит, `work_type_id` не уходит, сервер отвечает 200 — задачи 2 и 5.
2. Палитровый PNG с прозрачностью (режим `P` с `transparency`) и CMYK-JPEG: обложка на белом фоне,
   RGB, WebP — задача 4.
3. Имя загружаемого файла: «Фасад ночью.JPG» → название «Фасад ночью»; «.png» → «Картинка»; имя в 250
   символов → 200 — задача 4.
4. Нажатие «⋮» на плитке открывает меню и не уводит в карточку (меню поверх растянутой ссылки) —
   задача 7.
5. Двойное нажатие «Взять смету из КП победителя»: кнопка недоступна, пока команда в полёте, уходит
   один запрос — задача 7.

## Структура файлов

- Бэкенд, задача 1: `alembic/versions/2026_12_01_0032-object_first.py` (новый), `alembic/env.py`,
  `models.py`, `crud/references.py`, `routers/references.py`, `tests/conftest.py`, `tests/factories.py`;
  тесты `tests/integration/test_object_first_schema.py`, `tests/integration/test_work_types_api.py`
  (новые).
- Задача 2: `routers/tenders.py`, `routers/contracts.py`, `crud/tenders.py`, `crud/contracts.py`,
  `crud/tender_awards.py`; тесты `tests/integration/test_work_type_rules.py`,
  `tests/integration/test_work_type_race.py` (новые) и полезные нагрузки существующих.
- Задача 3: `crud/object_card.py` (новый), `crud/references.py`, `routers/references.py`,
  `crud/tender_awards.py`, `crud/contracts.py`, `routers/contracts.py`; тесты
  `tests/integration/test_object_card_api.py`, `tests/integration/test_take_award_kp.py` (новые).
- Задача 4: `pyproject.toml`, `uv.lock`, `config.py`, `services/object_images.py`,
  `crud/object_images.py`, `routers/object_images.py` (новые), `main.py`; тесты
  `tests/unit/test_object_image_prepare.py`, `tests/integration/test_object_images_api.py` (новые).
- Фронт, задача 5: `types/domain.ts`, `services/api/domain.ts`, `services/queryKeys.ts`,
  `services/queries.ts`, `test/handlers.ts`, `test/fixtures.ts`; `components/domain/WorkTypeCombobox.tsx`,
  `components/domain/LockedField.tsx` (вынос из `ContractFormDialog`),
  `components/objects/ObjectImageField.tsx`, `components/objects/ObjectImagePickerDialog.tsx` (новые);
  `components/objects/ObjectFormDialog.tsx`, `components/tenders/TenderFormDialog.tsx`,
  `components/contracts/ContractFormDialog.tsx`.
- Задача 6: `pages/standards/StandardsPage.tsx`, `components/standards/WorkTypesTab.tsx`,
  `components/standards/ObjectImagesTab.tsx` (новые), `components/layout/TopNav.tsx`.
- Задача 7: `pages/objects/ObjectsPage.tsx`, `ObjectTile.tsx`, `ObjectCardPage.tsx`,
  `ObjectWorksSection.tsx`, `objectWorks.ts` (новые), `App.tsx`, `pages/contracts/ContractCardPage.tsx`,
  `pages/tenders/TenderCardPage.tsx`, `pages/home/ObjectRanking.tsx`.
- Финал (оркестратор): `AGENTS.md`, `docs/reference/screens.md`, `docs/reference/schema.md`,
  `backend/scripts/check_agents_index.py`, devlog, карта.

## Решения плана, которых нет в спеке

- Фабрики — классы factory_boy: `WorkTypeFactory` (`title = Sequence("Вид работ {n}")`) и
  `ObjectImageFactory` (ключи — `storage.new_key()` без файлов, `width=1600`, `height=900`,
  `source_sha256` — последовательность, `uploaded_by` — `SubFactory(UserFactory)`). Спека §2.3
  уточнена тем же коммитом (`factories.WorkTypeFactory(title=…)`).
- Полезные нагрузки тендера и договора живут не в `tests/payloads.py`, а в самих тестовых файлах
  (`_payload` и `contract_payload` в `test_contracts_api.py`, константы в `test_tenders_api.py`,
  `test_tender_award_api.py`, `test_tender_award_deletions.py`); вид работ добавляется туда. Спека §8
  уточнена.
- Проверка повтора (§3.6 п. 5) стоит между чтением заголовка и полным декодированием, поэтому обработка
  — **две** чистые функции: `inspect_image` (п. 2–4) и `prepare_image` (п. 6–7). Спека §3.6 уточнена.
- `crud.tenders.create_tender` и `crud.contracts.create_contract` получают `work_type_id` обязательным
  именованным параметром — как API; вызовы в тестах правятся.
- `_read_within_limit` не выносится: импорт из `routers.estimates`, как в `routers/tenders.py`.
- Счётчик SQL-запросов — локальный `_count_queries(session)` в тестовом файле (в репозитории общего
  хелпера нет сознательно; образец — `test_comparison_rollup.py`).
- `LockedField` выносится из `ContractFormDialog` в `components/domain/LockedField.tsx` без изменения
  разметки (`data-testid` прежние) и переиспользуется в `TenderFormDialog`.
- Адрес картинки на фронте — `objectImageUrl(id, "cover" | "preview")` в `services/api/domain.ts`
  (`/api/v1/object-images/{id}/{kind}`): `<img>` идёт мимо axios.
- Решение о `can_take_award_kp` для списка договоров считается пачкой — `award_kp_available(db,
  contract_ids) -> set[int]`, чтобы карточка объекта не делала запрос на договор.

## Задачи

Числа тестов сняты 01.12.2026 на `54e4cb9`, у всех сборов код 0. Сбор и подсчёт — два шага: число
считается, только если сбор завершился с кодом 0 (`docs/pitfalls/runs.md`, «Код возврата после
конвейера…»). Команды:

- бэкенд (Git Bash, из `backend/`):
  `uv run pytest --collect-only -q <файлы> > "$TMP/collect.txt" 2>&1; code=$?; [ $code -eq 0 ] || { echo "сбор упал: $code"; exit 1; }; grep -c "::" "$TMP/collect.txt"`
- фронт (PowerShell, из `C:\…\frontend`):
  `$out = npx vitest list <путь>; $code = $LASTEXITCODE; if ($code -ne 0) { throw "vitest list: $code" }; ($out | Select-String -SimpleMatch ' > ').Count`

«Файла нет» — файл создаётся задачей, это не «собрано 0».

### Task 1: схема и справочник видов работ

**Files**
- Create: `backend/alembic/versions/2026_12_01_0032-object_first.py`,
  `backend/tests/integration/test_object_first_schema.py`, `backend/tests/integration/test_work_types_api.py`
- Edit: `backend/alembic/env.py` (`RAW_SQL_INDEXES` += `uq_work_types_title_ci`), `backend/models.py`,
  `backend/crud/references.py`, `backend/routers/references.py`, `backend/tests/conftest.py`
  (`_DOMAIN_TABLES` += `work_types`, `object_images`), `backend/tests/factories.py`

**Interfaces**
- Производит:

```python
# models.py
class WorkType(Base): id, title, created_at, updated_at          # __tablename__ = "work_types"
class ObjectImage(Base): id, title, cover_key, preview_key, width, height,
    cover_bytes, preview_bytes, source_sha256, uploaded_by, created_at, updated_at
Tender.work_type_id, Contract.work_type_id, ObjectModel.image_id   # Mapped[int | None]

# crud/references.py
def list_work_types(db: Session) -> list[dict]: ...
def get_work_type(db: Session, work_type_id: int) -> WorkType: ...      # 404 «Вид работ {id} не найден.»
def create_work_type(db: Session, *, title: str) -> dict: ...
def update_work_type(db: Session, work_type_id: int, *, title: str) -> dict: ...
def delete_work_type(db: Session, work_type_id: int) -> None: ...
def work_type_ref(wt: WorkType | None) -> dict | None: ...               # {id, title} | None

# tests/factories.py
class WorkTypeFactory, class ObjectImageFactory
```

- Запись вида работ: `id, title, tenders_count, contracts_count, created_at, updated_at`; роуты —
  спека §3.1 (схемы `WorkTypeCreate(title: str)`, `WorkTypeUpdate(title: str)`).
- Миграция по спеке §2.1–§2.2: засев пяти видов `op.bulk_insert`, разметка четырьмя шагами §2.1,
  сырой индекс `CREATE UNIQUE INDEX uq_work_types_title_ci ON work_types (lower(btrim(title)))`
  (образец — 0021, строки 184–189).

Основание утверждений: спека §2, §3.1, критерии 1–2.

**Утверждения**
- Паритет схемы: `alembic check` без расхождений; имена ограничений и индексов §2 есть в базе.
- Миграция на синтетических данных (тест с `@pytest.mark.migration_roundtrip`, откат к `0031`, вставка,
  подъём к `0032`): тендер «Генподряд по корпусу 1» и тендер «Договор генерального подряда» —
  «Генеральный подряд»; тендер «Фасады» — `NULL`; договор, привязанный к первому тендеру, — его вид;
  непривязанный договор «Генподряд…» — «Генеральный подряд»; непривязанный без названия — `NULL`; засев —
  ровно пять названий спеки. Откат `0032 → 0031` снимает таблицы и колонки.
- `ck_work_types_title_not_blank` и `ck_object_images_dims` отклоняют `'  '` и `width = 0`;
  `fk_tenders_work_type` не даёт удалить используемый вид на уровне базы.
- API: дубль «  фасады » к «Фасады» — 409 «Вид работ с таким названием уже есть.»; переименование в
  дубль — тот же 409; удаление используемого (тендер 1, договор 2) — 409 с «тендеры (1) и договоры
  (2)»; свободного — 204; нет записи — 404; список по `title` без учёта регистра со счётчиками;
  `member` читает, запись — 403.

**Проверка**
- В итерациях: `cd backend && uv run pytest tests/integration/test_object_first_schema.py tests/integration/test_work_types_api.py tests/integration/test_references_api.py`, затем `uv run alembic check` на тестовой базе.
- ДО: два новых файла — файлов нет; `test_references_api.py` — 72. ПОСЛЕ: `test_object_first_schema.py`
  — не меньше 6, `test_work_types_api.py` — не меньше 9, `test_references_api.py` — 72 зелёные.
- Один раз в конце: `uv run pytest tests/integration/test_schema_constraints.py tests/integration/test_suspicious_schema.py tests/test_auth_coverage.py` — ДО 130 + 29 + 207;
  ПОСЛЕ — 130 + 29 и `test_auth_coverage.py` больше 207 на число новых роутов. `uv run ruff check .`

- [ ] Тесты (красные) → миграция, модели, фабрики, API → зелёные → коммит.

### Task 2: вид работ у тендеров и договоров

**Files**
- Edit: `backend/routers/tenders.py` (`TenderCreate`, `TenderUpdate`, `ContractFromAward`),
  `backend/routers/contracts.py` (`ContractCreate`, `ContractUpdate`), `backend/crud/tenders.py`,
  `backend/crud/contracts.py`, `backend/crud/tender_awards.py`
- Test: `backend/tests/integration/test_work_type_rules.py`, `backend/tests/integration/test_work_type_race.py`
  (новые); полезные нагрузки — `test_contracts_api.py`, `test_tenders_api.py`, `test_tender_award_api.py`,
  `test_tender_award_deletions.py`; вызовы crud — `test_tender_award_from_kp.py`

**Interfaces**
- Потребляет: `WorkType`, `work_type_ref`, `get_work_type`, `WorkTypeFactory` (задача 1).
- Производит:

```python
# crud/tenders.py
def create_tender(db, *, object_id, title, tender_number, rate_class_id, notes, work_type_id: int) -> dict
def update_tender(db, tender_id, *, title=UNSET, notes=UNSET, work_type_id=UNSET) -> dict
# crud/contracts.py
def create_contract(db, *, ..., work_type_id: int) -> dict
def update_contract(db, contract_id, *, ..., work_type_id=UNSET) -> dict
# crud/tender_awards.py
@dataclass(frozen=True) class ContractFromAwardFields: ...; work_type_id: int | None = None
```

- Строки списков и карточки тендера и договора получают `work_type: {id, title} | null`.
- Протокол замков — дословно спека §3.3 «Сериализация вида работ пары».

Основание утверждений: спека §3.2–§3.3, критерии 3–7, Review Focus 1.

**Утверждения**
- Критерий 3: `POST` тендера и договора без `work_type_id` — 422; `PATCH` с `work_type_id: null` — 422
  «Поле work_type_id не может быть null.»; несуществующий вид — 404.
- Review Focus 1: `PATCH` предмета у тендера без вида (без поля `work_type_id`) — 200, вид остаётся
  `null`.
- Критерий 4: смена вида тендера ставит новый вид договору его действующей отметки и договору закрытой
  отметки того же тендера; договор другого тендера того же объекта и непривязанный договор — прежние.
- Критерий 5: «Завести договор» — поле не передано → вид тендера; равное — то же; другое — 409
  `work_type_mismatch`; у тендера без вида без поля — 422 `work_type_required`, с полем — вид у
  договора и у тендера.
- Критерий 6: привязка — разные виды — 409 `work_type_mismatch`, ни одна строка не изменена; пуст у
  договора — получает вид тендера; пуст у тендера — тендер получает вид договора и переносит его на
  свои привязанные договоры; пусты оба — привязка проходит.
- Критерий 7: привязанный договор — смена вида 409 `contract_work_type_locked` с номером тендера в
  тексте; то же значение — 200; отвязка вид не трогает.
- Критерий 7, гонка (`test_work_type_race.py`, `committing_*` фикстуры, два потока, барьер после
  чтения — приём `test_update_races_a_link_and_answers_parties_locked`: слушатель
  `after_cursor_execute` и два `threading.Event`, `_JOIN_TIMEOUT = 20.0`):
  - правка вида первой, привязка ждёт: привязка отвечает `work_type_mismatch` (тендер с другим видом)
    либо копирует вид (тендер без вида); в базе нет привязанной пары с разными видами;
  - привязка первой, правка вида ждёт на замке: правка отвечает `contract_work_type_locked`;
  - ни один поток не получает 500; `test_update_races_a_link_and_answers_parties_locked` проходит без
    изменений.
- Прежние тесты меняются только добавлением `work_type_id` в полезные нагрузки и вызовы crud.

**Проверка**
- В итерациях: `cd backend && uv run pytest tests/integration/test_work_type_rules.py tests/integration/test_work_type_race.py tests/integration/test_tender_award_contract_side.py`.
  ДО: два новых — файлов нет; `test_tender_award_contract_side.py` — 43. ПОСЛЕ:
  `test_work_type_rules.py` — не меньше 16 (критерии 3–7 и Review Focus 1),
  `test_work_type_race.py` — не меньше 3, `test_tender_award_contract_side.py` — 43.
- Один раз в конце: `uv run pytest tests/integration/test_contracts_api.py tests/integration/test_contract_filters.py tests/integration/test_tenders_api.py tests/integration/test_tenders_crud.py tests/integration/test_tenders_concurrency.py tests/integration/test_tender_award_api.py tests/integration/test_tender_award_commands.py tests/integration/test_tender_award_deletions.py tests/integration/test_tender_award_from_kp.py`
  — ДО и ПОСЛЕ 54 + 5 + 25 + 21 + 5 + 87 + 67 + 21 + 38 = 323. `uv run ruff check .`

- [ ] Тесты (красные) → реализация → зелёные → коммит.

### Task 3: объект — запись, удаление, карточка; «взять смету из КП»

**Files**
- Create: `backend/crud/object_card.py`, `backend/tests/integration/test_object_card_api.py`,
  `backend/tests/integration/test_take_award_kp.py`
- Edit: `backend/crud/references.py` (`_object_dict`, `create_object`, `update_object`, `delete_object`),
  `backend/routers/references.py` (`ObjectCreate`/`ObjectUpdate.image_id`, роут карточки),
  `backend/crud/tender_awards.py`, `backend/crud/contracts.py` (`get_contract_dict`),
  `backend/routers/contracts.py` (роут команды)

**Interfaces**
- Потребляет: модели и фабрики задачи 1, `work_type_ref`; `_stage_file`, `_lock_open_award` Б2.
- Производит:

```python
# crud/object_card.py
def get_object_card(db: Session, object_id: int) -> dict: ...   # {object, tenders, contracts}
def tender_state(awards: list[TenderAward], last_stage_no: int | None) -> tuple[str, TenderAward | None, list[TenderAward]]
    # (state, award, history) — чистая, по правилу спеки §3.4

# crud/tender_awards.py
def _create_copy_job(db, storage, award: TenderAward, contract: Contract) -> ImportJob: ...  # общий кусок шагов 6–7
def take_award_kp(db: Session, storage: Storage, contract_id: int) -> ImportJob: ...
def award_kp_available(db: Session, contract_ids: Sequence[int]) -> set[int]: ...
```

- Роуты: `GET /api/v1/objects/{object_id}/card`; `POST /api/v1/contracts/{contract_id}/estimate-from-award`
  → 202 `{"job": job_response(job)}`, затем `background.add_task(run_import_job, job.id,
  session_factory=session_factory, storage=storage, replace=False)`.
- Ответ карточки и запись объекта — дословно спека §3.4; `can_take_award_kp` — в `get_contract_dict` и
  в `contracts[]` карточки.

Основание утверждений: спека §3.4–§3.5, критерии 8–11.

**Утверждения**
- Запись объекта: `tenders_count`, `image` (`{id, title, width, height}` либо `null`), `can_delete`;
  `image_id` в создании и правке, `null` снимает, несуществующий — 404 «Картинка {id} не найдена.».
- Критерий 9: удаление объекта с тендером — 409 «…договоры (0) и тендеры (1).»; пустой — 204, его
  картинка в `object_images` осталась.
- Критерий 8 — все шесть сценариев состояния спеки (без отметок; действующая; этап 2 закрыт; этап 3
  заведён; этап 3 удалён; победитель на этапе 3) с `state`, `award` и `history`; `last_stage_no` —
  `null` без этапов.
- Критерий 8, запросы: число SQL-запросов карточки одинаково для объекта с 1 тендером и 1 договором и
  с 4 тендерами и 5 договорами.
- Порядок: тендеры по `created_at`, договоры по `signed_date`; `tender_id` договора — через отметку;
  `estimates_count` включает допсоглашения.
- Критерий 11: `import_job` — последнее по `created_at` задание у договора без смет (`pending`;
  `error` с `error_text`), `null` у договора со сметой.
- Критерий 10: команда ставит задание с `source_award_id`; после `run_import_job` у договора — смета;
  отказы каждый своим кодом: не привязан, отметка закрыта, есть смета, есть незавершённое задание
  основной сметы, файла этапа нет; нет договора — 404; `member` — 403; после упавшего задания — снова
  202; две параллельные команды (`committing_*`, два потока) — одно задание, вторая — 409
  `contract_import_active`; при отказе после `storage.save` ключ удалён.
- Критерий 10, импорт ДС: у привязанного договора без смет идёт задание `amendment_no = 1` в статусе
  `parsing` — команда отвечает 409 `contract_import_active`, число заданий договора и ключей хранилища
  не изменилось (индекс `uq_import_jobs_active_pair` эту пару не ловит — отказ даёт только предметная
  проверка по всем заданиям договора).
- Критерий 11: `can_take_award_kp` истинно на полной сцене и ложно по одному случаю на каждое условие
  §3.5 (не привязан; отметка закрыта; есть смета; есть незавершённое задание основной сметы; есть
  незавершённое задание ДС № 1 — ложно и в карточке договора, и в строке карточки объекта; задание
  сметы отметки не `done`).
- `create_contract_from_award` после выноса `_create_copy_job` — прежние тесты зелёные без изменений.

**Проверка**
- В итерациях: `cd backend && uv run pytest tests/integration/test_object_card_api.py tests/integration/test_take_award_kp.py tests/integration/test_references_api.py`.
  ДО: два новых — файлов нет; `test_references_api.py` — число ПОСЛЕ задачи 1 из её отчёта. ПОСЛЕ:
  `test_object_card_api.py` — не меньше 12, `test_take_award_kp.py` — не меньше 16,
  `test_references_api.py` — прежние зелёные (ожидания дополнены новыми ключами).
- Один раз в конце: `uv run pytest tests/integration/test_tender_award_from_kp.py tests/integration/test_tender_award_api.py tests/integration/test_contracts_api.py tests/test_auth_coverage.py`
  — прежние зелёные. `uv run ruff check .`

- [ ] Тесты (красные) → реализация → зелёные → коммит.

### Task 4: библиотека картинок

**Files**
- Create: `backend/services/object_images.py`, `backend/crud/object_images.py`,
  `backend/routers/object_images.py`, `backend/tests/unit/test_object_image_prepare.py`,
  `backend/tests/integration/test_object_images_api.py`
- Edit: `backend/pyproject.toml`, `backend/uv.lock` (`uv add "pillow>=11"`), `backend/config.py`,
  `backend/main.py`

**Interfaces**
- Потребляет: `ObjectImage`, `ObjectImageFactory` (задача 1); `Storage`, `purge_files_best_effort`,
  `ClosingStreamingResponse`, `_read_within_limit`.
- Производит:

```python
# services/object_images.py
@dataclass(frozen=True)
class ImageLimits: max_pixels: int; min_width: int; min_height: int; cover_max: int; preview_max: int; webp_quality: int
    @classmethod
    def from_settings(cls, s: Settings) -> "ImageLimits": ...
class ImageRejected(Exception): status: int; code: str; message: str
@dataclass(frozen=True)
class ImageHeader: format: str; width: int; height: int; display_width: int; display_height: int
@dataclass(frozen=True)
class PreparedImage: cover: bytes; preview: bytes; width: int; height: int   # размеры обложки
def inspect_image(data: bytes, limits: ImageLimits) -> ImageHeader: ...      # п. 2–4 §3.6, без load()
def prepare_image(data: bytes, limits: ImageLimits) -> PreparedImage: ...    # п. 6–7 §3.6
def image_title(filename: str | None) -> str: ...                            # п. 8: без расширения, ≤ 200, пустое — «Картинка»

# crud/object_images.py
def list_object_images(db) -> list[dict]: ...
def upload_object_image(db, storage, *, data: bytes, filename: str | None, user_id: int) -> tuple[dict, bool]: ...  # (запись, existing)
def rename_object_image(db, image_id: int, *, title: str) -> dict: ...
def delete_object_image(db, image_id: int) -> list[str]: ...   # ключи для чистки после коммита
def image_file_key(db, image_id: int, kind: Literal["cover", "preview"]) -> str: ...
```

- Роуты и ответы — спека §3.6; загрузка — синхронный `def`, отказ `ImageRejected` → `HTTPException`
  со `status`, `code`, `message` в принятом в проекте виде `DomainError`.

Основание утверждений: спека §3.6, критерий 12, Review Focus 2–3.

**Утверждения**
- Юнит, `inspect_image`: PDF под именем `.jpg` и SVG — `image_not_supported`; пустые байты — тот же
  отказ; PNG с заголовком 8000 × 7000 (создаётся правкой IHDR, без пикселей) — `image_too_many_pixels`
  и `load` не вызывается (подмена `PIL.ImageFile.ImageFile.load`, проверка числа вызовов); 500 × 250 —
  `image_too_small`; JPEG 400 × 800 с EXIF-ориентацией 6 — принят (`display_width = 800`); 800 × 400 с
  меткой 6 — `image_too_small`.
- Юнит, `prepare_image`: JPEG с обрезанными данными — `image_not_supported`; 4000 × 3000 → обложка
  1600 × 1200 и превью 800 × 600, обе — WebP (`Image.open(...).format == "WEBP"`) без EXIF
  (`getexif()` пуст); 900 × 600 не увеличивается; 400 × 800 с меткой 6 — обложка шире высоты; PNG RGBA
  с прозрачным углом, палитровый PNG с `transparency` и CMYK-JPEG — угловой пиксель обложки белый,
  режим RGB.
- Юнит, `image_title`: «Фасад ночью.JPG» → «Фасад ночью»; «.png» → «Картинка»; 250 символов → 200;
  `None` → «Картинка».
- API: файл 16 МБ — 413 «Файл больше 15 МБ.»; каждый отказ юнита доходит до ответа кодом и текстом
  спеки; новая — 201 `existing: false`, два ключа в хранилище, `cover_bytes`/`preview_bytes` равны
  длинам файлов, `uploaded_by` — текущий; повтор тех же байт — 200 `existing: true`, строк и файлов не
  прибавилось; отказ записи строки после `storage.save` (подмена `db.commit`) — оба ключа удалены.
- Выдача: `…/cover` и `…/preview` — `image/webp`, заголовки `Cache-Control` и `X-Content-Type-Options`
  дословно спеки; нет записи — 404; файла нет — 410; `member` читает; без входа — 401.
- Список: по `title`, поля спеки §3.6; у используемой — `objects: [{id, title}]`, у свободной — `[]`;
  `uploaded_by_email` — почта загрузившего.
- Удаление: используемая объектом — 409 `image_in_use` с `objects: [{id, title}]`; свободная — 204 и
  оба файла стёрты после коммита. `PATCH` — пустое название 422.
- Запись — 403 для `member` на `POST`, `PATCH`, `DELETE`.

**Проверка**
- В итерациях: `cd backend && uv run pytest tests/unit/test_object_image_prepare.py tests/integration/test_object_images_api.py`.
  ДО: файлов нет. ПОСЛЕ: `test_object_image_prepare.py` — не меньше 16,
  `test_object_images_api.py` — не меньше 16.
- Один раз в конце: `uv run pytest tests/test_auth_coverage.py tests/integration/test_maintenance.py` —
  ДО — числа после задачи 3 и 18; ПОСЛЕ — сторож вырос на новые роуты, 18 зелёные. `uv run ruff check .`

- [ ] Тесты (красные) → зависимость, настройки, сервис, crud, роутер → зелёные → коммит.

### Task 5: фронт — слой API, вид работ в формах, картинка в форме объекта

**Files**
- Edit: `frontend/src/types/domain.ts`, `services/api/domain.ts`, `services/queryKeys.ts`,
  `services/queries.ts`, `test/handlers.ts`, `test/fixtures.ts`,
  `components/objects/ObjectFormDialog.tsx`, `components/tenders/TenderFormDialog.tsx`,
  `components/contracts/ContractFormDialog.tsx`
- Create: `components/domain/WorkTypeCombobox.tsx`, `components/domain/LockedField.tsx`,
  `components/objects/ObjectImageField.tsx`, `components/objects/ObjectImagePickerDialog.tsx` и тесты
  `WorkTypeCombobox.test.tsx`, `ObjectImagePickerDialog.test.tsx`

**Interfaces**
- Потребляет: ответы задач 1–4.
- Производит:

```ts
// types/domain.ts
export interface WorkTypeRef { id: number; title: string }
export interface WorkType extends WorkTypeRef { tenders_count: number; contracts_count: number; created_at: string; updated_at: string }
export interface ObjectImageRef { id: number; title: string; width: number; height: number }
export interface ObjectImage extends ObjectImageRef { cover_bytes: number; uploaded_by_email: string; created_at: string; objects: Array<{ id: number; title: string }> }
export interface ObjectImageUploadResult { image: ObjectImage; existing: boolean }
export type TenderState = "awarded" | "not_concluded" | "running";
export interface ObjectCardTender { … }   // поля спеки §3.4
export interface ObjectCardContract { … } // поля спеки §3.4, import_job: { id: number; status: ImportJobStatus; error_text: string | null } | null
export interface ObjectCard { object: ObjectItem; tenders: ObjectCardTender[]; contracts: ObjectCardContract[] }
// ObjectItem += tenders_count, image: ObjectImageRef | null, can_delete; ObjectInput += image_id?: number | null
// TenderRow/TenderCard/ContractRow += work_type: WorkTypeRef | null; ContractCard += can_take_award_kp
// TenderInput, ContractInput += work_type_id; ContractFromAwardInput += work_type_id?

// services/api/domain.ts
export const workTypesApi: { list; create(title); update(id, title); remove(id) }
export const objectImagesApi: { list; upload(file: File): Promise<ObjectImageUploadResult>; rename(id, title); remove(id) }
export function objectImageUrl(id: number, kind: "cover" | "preview"): string
referencesApi.getObjectCard(id), referencesApi.deleteObject(id), contractsApi.takeAwardKp(contractId): Promise<{ job: ImportJob }>

// queryKeys.ts
qk.workTypes.all, qk.objectImages.all, qk.objects.card(id)
// queries.ts
useWorkTypes, useCreateWorkType, useUpdateWorkType, useDeleteWorkType,
useObjectImages, useUploadObjectImage, useRenameObjectImage, useDeleteObjectImage,
useObjectCard(id), useDeleteObject, useTakeAwardKp
ImportJobOwnerRef += objectId?: number

// компоненты
export function WorkTypeCombobox(p: { value: number | null; onChange(id: number | null): void; disabled?: boolean; id?: string }): JSX.Element
export function LockedField(p: { testId: string; label: string; children: ReactNode }): JSX.Element
export function ObjectImagePickerDialog(p: { open: boolean; onOpenChange(o: boolean): void; selectedId: number | null; onPick(img: ObjectImageRef): void }): JSX.Element
// ObjectFormDialog: objectId?: number; onCreated?: (o: ObjectItem) => void
// TenderFormDialog: lockedObject?: { id: number; title: string }
// ContractFormDialog: lockedObject?: { id: number; title: string }
```

- Инвалидации — дословно спека §4.8; `useImportJob` при `objectId` на `done` и `error` инвалидирует
  `qk.objects.card(objectId)`.

Основание утверждений: спека §4.4–§4.5, §4.8, критерий 14 — формы и окно, Review Focus 1.

**Утверждения**
- `useImportJob(id, { objectId: 4 })`: на `done` и на `error` инвалидирован `qk.objects.card(4)`; без
  `objectId` — не инвалидирован.
- `WorkTypeCombobox`: ищет по подстроке; admin видит «Создать вид работ», создание выбирает новый вид;
  дубль (MSW 409) — тост с текстом сервера; `member` создания не видит.
- `TenderFormDialog`: создание без вида — кнопка недоступна, сообщение у поля; с `lockedObject` поле
  объекта — `LockedField`, в запросе его `id`; правка старого тендера без вида: смена только предмета
  уходит без `work_type_id` (Review Focus 1); выбранный вид снять нельзя.
- `ContractFormDialog`: создание без вида — недоступно; `fromAward` при виде у тендера — `LockedField`
  «{вид} · по тендеру № {n}», `work_type_id` не уходит; без вида у тендера — обязательный выбор, уходит
  выбранный; правка привязанного (`tender_basis`) — `LockedField`; непривязанного — выбор без снятия;
  `lockedObject` — как у тендера. Прежние тесты `ContractFormDialog` с `LockedField` — те же `testId`.
- `ObjectFormDialog`: без `objectId` — «Новый объект», кнопка «Создать», `onCreated` получает запись;
  поле «Картинка (необязательно)»: «Выбрать или загрузить» → окно → «Выбрать» ставит превью
  (`src` = `objectImageUrl(id, "preview")`), «Убрать» шлёт `image_id: null` в правке.
- Окно библиотеки: поиск по названию; загрузка (MSW 201) — картинка в сетке и выбрана; повтор (200
  `existing: true`) — выбрана существующая и текст «Такая картинка уже есть в библиотеке»; отказ (MSW
  415 с текстом) — `role="alert"` с этим текстом; подсказка зоны — текст правил §5.

**Проверка**
- `cd frontend && npx vitest run src/components/objects src/components/tenders src/components/contracts src/components/domain src/services`, `npx tsc -b`, `npx eslint src`.
- ДО: `components/objects` — 16, `components/tenders` — 100, `components/contracts` — 64,
  `components/domain` — 27, `services` — 187. ПОСЛЕ: `objects` — не меньше 26, `tenders` — не меньше
  103, `contracts` — не меньше 69 (`fromAward` два случая, правка двух видов, `lockedObject`, создание
  без вида), `domain` — не меньше 31, `services` — не меньше 189; прежние зелёные
  (фикстуры дополнены полями, ожидания прежних тестов не меняются, кроме полезных нагрузок с
  `work_type_id`).

- [ ] Тесты (красные) → реализация → зелёные → коммит.

### Task 6: «Справочники» и меню

**Files**
- Edit: `frontend/src/pages/standards/StandardsPage.tsx`, `StandardsPage.test.tsx`,
  `components/layout/TopNav.tsx`, `TopNav.test.tsx`
- Create: `components/standards/WorkTypesTab.tsx`, `ObjectImagesTab.tsx` и их тесты

**Interfaces**
- Потребляет: хуки и `objectImageUrl` задачи 5, `Dropzone`, `Tooltip`, `AlertDialog`.
- `TopNav`: `NAV` получает `{to: "/objects", icon: Building2, label: "Объекты"}` вторым; «Нормативы» →
  «Справочники» с `BookOpen`.

Основание утверждений: спека §4.1, §4.6, критерий 14 — «Справочники», критерий 13.

**Утверждения**
- Заголовок «Справочники», подзаголовок дословно §5; вкладки в порядке «Нормативы», «Классы объектов»,
  «Виды работ», «Картинки объектов», «Индексы инфляции»; «Новый норматив» — только во вкладке
  «Нормативы».
- `WorkTypesTab`: добавление, переименование на месте («Сохранить», «Отмена»), удаление свободного с
  подтверждением; у используемого «Удалить» недоступно, подсказка «используется: тендеров — n,
  договоров — m».
- `ObjectImagesTab`: карточки «{w} × {h} · {КБ}», «Используется: …» / «Не используется», «загрузил
  {email}, {дата}»; загрузка через ту же зону и те же отказы; удаление используемой недоступно.
- `TopNav`: `member` видит «Объекты» и не видит «Справочники»; `admin` видит оба, «Объекты» второй.

**Проверка**
- `cd frontend && npx vitest run src/pages/standards src/components/standards src/components/layout`, `npx tsc -b`, `npx eslint src`.
- ДО: `pages/standards` — 17, `components/standards` — 7, `components/layout` — 7. ПОСЛЕ:
  `pages/standards` — не меньше 18, `components/standards` — не меньше 17, `components/layout` — не
  меньше 9; прежние зелёные (тест «Новый норматив» открывает форму из вкладки).

- [ ] Тесты (красные) → реализация → зелёные → коммит.

### Task 7: страницы объектов и ссылки

**Files**
- Create: `frontend/src/pages/objects/ObjectsPage.tsx`, `ObjectTile.tsx`, `ObjectCardPage.tsx`,
  `ObjectWorksSection.tsx`, `objectWorks.ts` и тесты `objectWorks.test.ts`, `ObjectsPage.test.tsx`,
  `ObjectCardPage.test.tsx`
- Edit: `frontend/src/App.tsx`, `pages/contracts/ContractCardPage.tsx`, `pages/tenders/TenderCardPage.tsx`,
  `pages/home/ObjectRanking.tsx` и их тесты

**Interfaces**
- Потребляет: всё задачи 5; `PageHeader`, `Breadcrumbs`, `EmptyState`, `Pager`, `Skeleton`,
  `useDebounce`, `DropdownMenu`, `AlertDialog`.
- Производит:

```ts
// pages/objects/objectWorks.ts
export interface WorkGroup { key: number | null; title: string | null; tenders: Array<{ tender: ObjectCardTender; contracts: ObjectCardContract[] }>; contracts: ObjectCardContract[] }
export function groupObjectWorks(card: ObjectCard): WorkGroup[];
export function tenderStateLabel(t: ObjectCardTender): string;   // тексты §5
export function historyLine(h: ObjectCardTender["history"][number]): string;
```

- Маршруты `/objects` и `/objects/:objectId` — вне `RequireAdmin`.

Основание утверждений: спека §4.2–§4.3, §4.7, критерии 13–14, Review Focus 4–5.

**Утверждения**
- `groupObjectWorks`: группы по `localeCompare(…, "ru")`, «без вида» последней; договор с `tender_id` —
  под своим тендером, даже если его `work_type` другой; договоры без тендера — после тендеров по
  `signed_date`; тендеры — по `created_at`.
- `tenderStateLabel`: «идёт, этап 2», «идёт» без этапов, «победитель выбран», «договор не заключён»;
  `historyLine` — «Этап 2: победитель ОСНОВА, договор не заключён 12.11.2026».
- Список: плитка с картинкой — `<img>` превью; без картинки — иконка; пробелы — «Адрес не указан»,
  «Класс не указан», «Площадь не указана» (без полоски); подписи «Надземная {n} м²», «Подземная {n} м²»,
  «Полезная {n} м²» с пробелами тысяч; поиск сбрасывает страницу; `page_size = 24`; пусто и ошибка —
  тексты §5.
- Меню: `member` не видит «⋮»; у `can_delete = false` «Удалить» недоступно с пояснением §5; удаление с
  подтверждением; Review Focus 4 — нажатие «⋮» открывает меню, адрес не сменился.
- Карточка: «Объект не найден» на 404; обложка при картинке; «Данные объекта» — класс и четыре
  площади; группы и строки; «Завести договор» только
  при `awarded` без договора (admin); «Взять смету из КП победителя» при `can_take_award_kp` (admin);
  после 202 строка «Смета импортируется…», задержанный импорт (MSW: `pending` → `done`) — без ручного
  обновления строка без плашки «сметы нет»; монтирование с `import_job.status = "pending"` в ответе
  карточки — сразу «Смета импортируется…» (перезагрузка); `error` — «Импорт сметы не удался: {текст}» и
  кнопка снова доступна; Review Focus 5 — двойное нажатие даёт один запрос.
- «Новый тендер» / «Новый договор» с карточки — формы с запертым объектом, после создания пользователь
  на карточке; удаление пустого объекта — переход в список.
- `member`: карточка и список без кнопок записи (критерий 13).
- Ссылки: объект в подзаголовке `ContractCardPage`, поле «Объект» `TenderCardPage`, название в
  `ObjectRanking` ведут на `/objects/{id}`; поле «Вид работ» в карточках договора и тендера; пустая
  вкладка «Сметы» при `can_take_award_kp` — вторая строка §5 и кнопка (admin).

**Проверка**
- `cd frontend && npx vitest run src/pages/objects src/pages/contracts src/pages/tenders/TenderCardPage.test.tsx src/pages/home`, `npx tsc -b`, `npx eslint src`.
- ДО: `pages/objects` — каталога нет; `pages/contracts` — 94; `TenderCardPage.test.tsx` — 40;
  `pages/home` — 26. ПОСЛЕ: `pages/objects` — не меньше 30, `pages/contracts` — не меньше 97,
  `TenderCardPage.test.tsx` — не меньше 41, `pages/home` — не меньше 27; прежние зелёные.

- [ ] Тесты (красные) → реализация → зелёные → коммит.

## Снятия (оркестратор, копия дерева)

Только критические свойства (конкурентность, атомарность записи с хранилищем, защита загрузки и
раскрытие метаданных). Каждое снятие обязано уронить названный тест; прочие утверждения
проверяются своими тестами без снятий.

| Снятие | Падает |
|---|---|
| `update_contract` с `work_type_id` без `FOR UPDATE` | задача 2, гонка «привязка первой» |
| `update_tender` не переносит вид на привязанные договоры | задача 2, критерий 4 |
| команда «взять КП» без проверки незавершённого задания (или с проверкой только основной сметы через `_active_job(db, contract_id, None)`) | задача 3, критерий 10 — вход «импорт ДС № 1» |
| предел пикселей после `load()` | задача 4, `load` не вызывается |
| WebP сохраняется с `exif` | задача 4, обложка без EXIF |
| ключи не удаляются при отказе после `storage.save` | задача 4, подмена `db.commit` |

## Финал (оркестратор)

- Критерий 1: копия `gca_dev` (`pg_dump` в отдельную базу, стенд только читается) → `alembic upgrade
  0032` → 5 тендеров и 4 привязанных договора «Генеральный подряд», 4 договора без тендера и без
  названия — `NULL`; роундтрип `0031 ↔ 0032`.
- Документация по спеке §6: `AGENTS.md` §7.1, §7.3, §8; `docs/reference/screens.md` (§1, заголовок «## 3.
  Справочники»); `EXPECTED_SCREEN_ANCHORS` в `backend/scripts/check_agents_index.py`; `docs/reference/schema.md`.
  Страж — `cd backend && uv run python scripts/check_agents_index.py`, 18 из 18.
- Критерий 16 после выкатки на стенд: снимки (Playwright через системный Chrome, обе темы) — список
  объектов, карточки объектов 4 и 11, договор объекта 12 получает смету кнопкой, «Справочники»;
  снимки — вне гита (реальные данные). Картинки на стенд загружает пользователь или оркестратор с его
  слова.
- Devlog `docs/devlog/2026-12-01-object-first.md`; карта — п. 11 и Б4; долги — `docs/TECH_DEBT.md` с №75.

## Команды проверки

- По задаче: в самой задаче.
- По фиче целиком: `just ci` в GitHub Actions; миграция на копии стенда и снимки — в финале.
