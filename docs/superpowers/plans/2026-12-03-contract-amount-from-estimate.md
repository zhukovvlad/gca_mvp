# План: «Сумма договора из сметы»

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Спека:** [`docs/superpowers/specs/2026-12-03-contract-amount-from-estimate-design.md`](../specs/2026-12-03-contract-amount-from-estimate-design.md)
**Дизайн:** [`docs/superpowers/design/2026-12-03-contract-amount-from-estimate.md`](../design/2026-12-03-contract-amount-from-estimate.md)
**Ветка:** `feat/contract-amount-from-estimate`, черновой PR #121

**Goal:** у договора с базовой сметой, дающей итог, `contracts.total_amount` равна «Итого с НДС» сметы с
пересчётом НДС; её пишут импорт и правка ставок НДС, ручная правка запрещена; экран это показывает.

**Architecture:** новый модуль `crud/contract_amount.py` — правило суммы (чтение), замок договора и запись.
Три пути записи зовут его: финал импорта базовой сметы, правка ставок НДС (договор `NOWAIT`), ручная
правка договора (проверка после замка). Данные-миграция `0035` приводит существующие договоры к правилу.
Фронт: состояние суммы из ответа карточки, запертое поле, подписи, инвалидации.

**Tech Stack:** FastAPI, SQLAlchemy 2.0, Alembic, PostgreSQL, pytest; React, TanStack Query, shadcn/ui,
MSW, Vitest.

## Global Constraints

- Правило суммы — дословно спека §2.1 (порядок шагов 1–5); тексты — дословно §5, фронт показывает текст
  отказа сервера как есть.
- Замки — спека §3.1: «смета → договор»; договор — `with_for_update(key_share=True)` (это `FOR NO KEY
  UPDATE`, `docs/pitfalls/db.md`), в пересчёте НДС — плюс `nowait=True`; ручная правка проверяет итог
  **после** замка. `FOR UPDATE` в ручной правке суммы запрещён (ждал бы конца импорта).
- Схема не меняется: ни колонок, ни ограничений; `ck_contracts_total_amount_non_negative` остаётся.
- Миграции не импортируют код приложения (как `0033`, `0034`); старые миграции не правятся.
- Округление — `quantize_money` и только при пересчёте (`RESTATED`); без пересчёта значение файла
  пишется как есть.
- Репозиторий публичный: в тестах, фикстурах и снимках в гите — только вымышленные данные; номера
  договоров стенда в гит не попадают (devlog — буквы А/Б/В).
- Тестовая база: `TEST_DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/gca_test"`; pytest — с
  `-n 0`. Стенд `gca_dev` — только чтение; обработчик очереди не возобновлять.
- Фронтовые тесты — из `C:\…` с заглавной буквой диска.
- Исполнители — Sonnet 5.5 с рассуждением; модель указывается в каждом вызове. Исполнитель гоняет только
  наборы из «Проверки» своей задачи; полный бэкенд и `just ci` локально не запускаются — их гоняет
  GitHub Actions.
- Ускоренный режим проверок (решения пользователя 28.10 и 10.11.2026). Отдельное ревью — у задач 1–3
  (денежное правило, конкурентность, миграция живых данных): общий агент Opus с узким брифом, не
  `task-reviewer`. Задача 4 — приёмка оркестратором: тесты, `tsc`, `eslint`. Снятия — строки раздела
  «Снятия», их делает оркестратор лично в копии дерева. Итоговое ревью — Codex.

## Review Focus

1. Ставка пересчёта с дробной частью (база `16.5`, цель `20`): сумма до копеек `ROUND_HALF_UP`, подпись
   «16.5 % → 20 %» без лишних нулей — задачи 1 и 4.
2. Поправка базы задана, цели нет (`20`, `NULL`): сумма = итог файла без арифметики и без округления,
   `vat_base`/`vat_target` — `null` — задача 1.
3. Итог ровно `0` — это итог (`state == "estimate"`, сумма `0`), а не «нет итога»: правило «ноль — нет
   цены» к сумме договора не относится — задача 1.
4. У договора только ДС (базовой сметы нет) — `state == "none"`, ручная правка проходит — задача 1.
5. `PATCH` с `total_amount: null` у договора со сметой — тоже 409 (сброс суммы — тоже ручная правка) —
   задача 2.

## Структура файлов

- Задача 1 (правило): `crud/contract_amount.py` (новый), `crud/estimate_totals.py`
  (`estimate_declared_vat_rate`), `crud/project_passport.py` (зовёт перенесённую функцию),
  `crud/contracts.py` (`get_contract_dict` — ключ `total_amount_source`); тесты
  `tests/contract_amount_helpers.py`, `tests/integration/test_contract_amount_rule.py` (новые).
- Задача 2 (пути записи): `services/import_pipeline.py`, `services/estimate_vat.py`,
  `routers/estimate_vat.py`, `crud/contracts.py` (`update_contract`); тесты
  `tests/integration/test_contract_amount_writes.py`, `tests/integration/test_contract_amount_race.py`
  (новые).
- Задача 3 (миграция): `alembic/versions/2026_12_03_0035-contract_amount_from_estimate.py` (новый);
  тест `tests/integration/test_contract_amount_migration.py` (новый).
- Задача 4 (фронт): `types/domain.ts`, `test/fixtures.ts`, `test/handlers.ts`,
  `components/contracts/contractAmountCopy.ts` (новый), `components/contracts/ContractFormDialog.tsx`,
  `pages/contracts/ContractCardPage.tsx`, `services/queries.ts`.
- Финал (оркестратор): `AGENTS.md` (§3 и ревизия), `docs/AGENTS-revisions.md`,
  `docs/reference/schema.md`, `docs/reference/screens.md`, `docs/product-roadmap.md`, devlog.

## Решения плана, которых нет в спеке

- **Тип результата.** `EstimateAmount` — `@dataclass(frozen=True)`: `state: Literal["none", "estimate",
  "no_total", "negative_total"]`, `amount: Decimal | None`, `vat_base: Decimal | None`,
  `vat_target: Decimal | None`. Метод `as_source() -> dict` отдаёт ключ ответа спеки §4
  (`{"state", "vat_base", "vat_target"}`, ставки — `Decimal`, строкой их делает `decimal_json`).
- **Код отказа ручной правки** — константа `CONTRACT_AMOUNT_FROM_ESTIMATE = "contract_amount_from_estimate"`
  в `crud/contract_amount.py`; отказ — `DomainError(409, текст, code=…)`.
- **Отказ правки НДС.** Роутер НДС отдаёт ошибки строкой `detail` без кода (`routers/estimate_vat.py:88`);
  `contract_busy` идёт тем же путём: `_STATUS["contract_busy"] = 409`, `detail` — текст §5. Код живёт в
  `EstimateVatError.code`. `LockNotAvailable` распознаётся как `sa.exc.OperationalError` с
  `exc.orig.sqlstate == "55P03"`; другое `OperationalError` пробрасывается.
- **Ставки в подписи.** Сервер отдаёт `vat_base`/`vat_target` строками `Decimal` как есть; фронт
  форматирует их функцией `formatVatPercent(value: Decimal): string` (без хвостовых нулей: `"22.00"` →
  `"22"`, `"16.50"` → `"16.5"`) в `contractAmountCopy.ts` вместе с `contractAmountCaption(source):
  string | null`.
- **Помощник сцены** — `tests/contract_amount_helpers.py::estimate_with_totals(db, factories, contract, *,
  totals: list[Decimal | None], vat_rates: list[Decimal | None], amendment_no: int | None = None,
  base_override: Decimal | None = None, target: Decimal | None = None) -> Estimate`: смета договора,
  по лоту и предложению на каждый элемент `totals`, у предложения строка `ProposalSummaryLine` с ключом
  `total_cost_including_vat` (элемент `None` — строки нет вовсе). Образец — строки итогов в
  `tests/integration/test_project_passport_api.py`.
- **Гонки** — образцом `tests/integration/test_object_class_race.py`. Его приватные помощники
  `_pause_after`, `_in_thread`, `_JOIN_TIMEOUT` (`:51`, `:62`) переезжают в новый
  `tests/race_helpers.py` публичными `pause_after`, `in_thread`, `JOIN_TIMEOUT` без изменения тел;
  `test_object_class_race.py` импортирует их оттуда (задача 2). Ожидание замка — через
  `pg_blocking_pids()` с текстом ожидающего запроса (`docs/pitfalls/db.md`).
- **Сцены миграции** — сырым SQL на `_scratch_alembic` (`tests/integration/test_work_variants_schema.py`),
  как `test_object_class_migration.py`; оракул — `estimate_amount` в `Session` на том же движке после
  подъёма. Импорт в гонке представлен его финалом: поток вставляет смету помощником и зовёт
  `apply_estimate_amount` — та же последовательность, что в конвейере; то, что конвейер зовёт её перед
  `finalize_done` и только для базовой сметы, доказывают тесты задачи 2 через `job_env`
  (`tests/integration/test_import_pipeline.py`).

## Задачи

Числа тестов сняты 03.12.2026 на `76d9edb` сбором с кодом 0 (команды — как в плане
`2026-12-02-object-class.md`, раздел «Задачи»). «Файла нет» — файл создаётся задачей.

### Task 1: правило суммы и состояние в карточке

**Files**
- Create: `backend/crud/contract_amount.py`, `backend/tests/contract_amount_helpers.py`,
  `backend/tests/integration/test_contract_amount_rule.py`
- Edit: `backend/crud/estimate_totals.py`, `backend/crud/project_passport.py:583` (тело `_vat_rate`
  уходит в `estimate_declared_vat_rate`, вызов `:1761` — на неё), `backend/crud/contracts.py:401`

**Interfaces**
- Производит: `estimate_declared_vat_rate(db, estimate_id: int) -> Decimal | None`;
  `EstimateAmount`; `estimate_amount(db, contract_id: int) -> EstimateAmount`;
  `lock_contract_for_amount(db, contract_id: int, *, nowait: bool = False) -> Contract` (404 —
  `DomainError(404, f"Договор {contract_id} не найден.")`); `apply_estimate_amount(db, contract_id: int,
  *, nowait: bool = False) -> EstimateAmount` (замок, затем правило, запись при `"estimate"`, без
  коммита); `CONTRACT_AMOUNT_FROM_ESTIMATE`; ключ `total_amount_source` в `get_contract_dict`.

**Имена**
- Заводит: `estimate_declared_vat_rate`, `EstimateAmount`, `EstimateAmount.as_source`, `estimate_amount`,
  `lock_contract_for_amount`, `apply_estimate_amount`, `CONTRACT_AMOUNT_FROM_ESTIMATE`, ключ
  `total_amount_source`, `estimate_with_totals`.
- Существуют (проверено `grep` 03.12.2026): `estimate_total_including_vat` — `crud/estimate_totals.py:25`;
  `restate_gross` — `money/vat.py:92`; `AmountStatus` — `money/vat.py:51`; `quantize_money` —
  `money/vat.py:149`; `_vat_rate` — `crud/project_passport.py:583`; `get_contract_dict` —
  `crud/contracts.py:401`; `_lock_contract` — `crud/contracts.py:571`; `DomainError` — `crud/common.py:26`;
  `JSON_KEY_TOTAL_COST_INCLUDING_VAT` — `parser/constants.py:108`; модели `Contract`, `Estimate`, `Lot`,
  `Proposal`, `ProposalSummaryLine` — `models.py`; фикстуры `factories` — `tests/conftest.py:764`,
  `admin_client` — `tests/integration/conftest.py:123`.

Основание утверждений: спека §2, §4; критерии 2, 3, 4 (уровень правила); Review Focus 1–4.

**Утверждения**
- Итог `1000.00` у одного предложения, без ставок НДС — `("estimate", 1000.00, None, None)`; значение
  посимвольно равно файловому (без округления).
- Поправка базы `20`, цель `22`, итог `40800000000` — сумма `41480000000.00`; `vat_base == 20`,
  `vat_target == 22`.
- Review Focus 1: база `16.5`, цель `20`, итог `100.00` — `quantize_money(100 × 120 / 116.5)` =
  `103.00`; подпись проверяет задача 4.
- Review Focus 2: поправка `20`, цели нет — сумма = итог файла, ставки `None`.
- Цель `22`, поправки нет, заявленные ставки предложений `20` и `22` (разногласие) — `"no_total"`.
- Цель `22`, поправки нет, ставки обоих `20` — пересчёт от единогласной `20`.
- Два лота с итогами `100` и `200` — `"no_total"`; предложение без строки итога — `"no_total"`.
- Итог `-5.00` — `"negative_total"`, `amount is None`; Review Focus 3: итог `0` — `"estimate"`, сумма `0`.
- Сметы нет — `"none"`; Review Focus 4: есть только смета ДС (`amendment_no = 1`) — `"none"`.
- `apply_estimate_amount` при `"estimate"` пишет сумму; при `"no_total"`/`"negative_total"`/`"none"`
  сумма прежняя; результат совпадает с `estimate_amount`.
- `lock_contract_for_amount`: скомпилированный запрос содержит `FOR NO KEY UPDATE` (и `NOWAIT` при
  `nowait=True`), не `FOR UPDATE`; несуществующий договор — 404.
- `GET /contracts/{id}`: `total_amount_source == {"state": "estimate", "vat_base": "20", "vat_target":
  "22"}` у сцены с пересчётом; `{"state": "none", "vat_base": null, "vat_target": null}` без сметы.
- Паспорт после переноса `_vat_rate` не меняется: `test_project_passport_api.py` зелёный без правок.

**Проверка**
- В итерациях: `cd backend && uv run pytest -n 0 tests/integration/test_contract_amount_rule.py tests/integration/test_project_passport_api.py tests/integration/test_contracts_api.py`.
  ДО: новый — файла нет; 68 + 54. ПОСЛЕ: новый — не меньше 16, прочие — не меньше прежнего, зелёные.
- Один раз в конце: `uv run ruff check .`

- [ ] Тесты правила (красные) → модуль, перенос функции, ключ карточки → зелёные → коммит.

### Task 2: пути записи — импорт, правка НДС, ручная правка; гонки

**Files**
- Create: `backend/tests/integration/test_contract_amount_writes.py`,
  `backend/tests/integration/test_contract_amount_race.py`
- Create: `backend/tests/race_helpers.py`
- Edit: `backend/services/import_pipeline.py:398-497`, `backend/services/estimate_vat.py:39`,
  `backend/routers/estimate_vat.py:36,88`, `backend/crud/contracts.py:598`,
  `backend/tests/integration/test_object_class_race.py` (импорт помощников, тела тестов не меняются)

**Interfaces**
- Потребляет: задачу 1 (`apply_estimate_amount`, `lock_contract_for_amount`, `estimate_amount`,
  `CONTRACT_AMOUNT_FROM_ESTIMATE`).
- Производит: `EstimateVatError("contract_busy", …)` → 409; отказ ручной правки 409
  `contract_amount_from_estimate`.

**Имена**
- Заводит: `pause_after`, `in_thread`, `JOIN_TIMEOUT` (`tests/race_helpers.py`), код `contract_busy`,
  запись `_STATUS["contract_busy"]`.
- Существуют (проверено `grep` 03.12.2026): `finalize_done` — `services/import_pipeline.py:182`
  (вызов `:488`); `set_vat_rates` — `services/estimate_vat.py:39`; `EstimateVatError` —
  `services/estimate_vat.py:23`; `_STATUS` — `routers/estimate_vat.py:36`; `update_contract` —
  `crud/contracts.py:598`; `delete_contract` — `crud/contracts.py:759`; `rollback_on_domain_error` —
  `crud/common.py:98`; `job_env`, `fake_parse` — `tests/integration/test_import_pipeline.py:54`, `:43`;
  `committing_db` — `tests/conftest.py:676`; фикстура сцены `s` — `tests/integration/test_object_class_race.py:34`
  (образец); `_pause_after`, `_in_thread` — `tests/integration/test_object_class_race.py:51`, `:62`.

Основание утверждений: спека §3; критерии 1, 4–12; Review Focus 5.

**Утверждения**
- Критерий 1 (через `job_env`): импорт базовой сметы с итогом пишет сумму; повторный импорт с
  `replace=True` и другим итогом — сумма нового; критерий 8: импорт ДС (`amendment_no = 1`) с итогом сумму
  не меняет — на сцене, где ошибочный вызов виден: базовая смета с итогом `100`, сумма договора
  записана в БД напрямую `50`, импорт ДС с итогом `300` — сумма `50` (вызов `apply_estimate_amount` на
  ДС сделал бы `100`); критерий 7: задание копии КП (`source_award_id`) — сумма из копии; отказ импорта после
  `apply_estimate_amount` (сбой на финале) — сумма прежняя.
- Критерий 12: замена сметы с итогом на смету без итога — сумма прежняя, `state == "no_total"`.
- Критерий 2/4 через API `PATCH /estimates/{id}/vat`: цель `22` при поправке `20` — сумма пересчитана;
  снятие цели (`target: null`) — сумма = итог файла; смета оферты — сумма договоров не тронута;
  отрицательный итог — ставки меняются, сумма прежняя, `total_amount_source.state ==
  "negative_total"`, следом `PATCH` с суммой — 200.
- Критерий 4 через импорт (`job_env`): смета с итогом `-5.00` — задание `done`, смета сохранена, сумма
  договора прежняя, `state == "negative_total"`; следом `PATCH` с суммой — 200 и сумма записана.
- Критерий 5: `PATCH /contracts/{id}` с `total_amount` при `"estimate"` — 409, `detail.code ==
  "contract_amount_from_estimate"`, текст §5; строка договора не изменилась (сравнение `to_jsonb`
  строки до и после); та же сумма — 409; Review Focus 5: `total_amount: null` — 409; без сметы и при
  `"no_total"` — 200.
- Критерий 6: `PATCH` только с `signer` у договора со сметой — 200, сумма прежняя.
- Критерий 9, импорт первым: поток А — смета помощником + `apply_estimate_amount`, пауза после замка
  договора (`_pause_after(table="contracts", lock="FOR NO KEY UPDATE")`); поток Б — `update_contract`
  с суммой ждёт (виден в `pg_blocking_pids()` с текстом запроса к `contracts`); А коммитит → Б — 409,
  сумма = итог. Ручная правка первой: Б держит замок (пауза), А ждёт; Б коммитит ручную сумму → А пишет
  итог, сумма = итог.
- Критерий 10: правка НДС держит смету и договор (пауза после замка договора) — ручная правка ждёт и
  после коммита получает 409; ручная правка держит договор — `set_vat_rates` сразу отдаёт
  `contract_busy` (ответ пришёл, пока Б держит замок), ставки и сумма прежние.
- Критерий 10а: `delete_contract` держит договор (пауза после `FOR UPDATE` на `contracts`) —
  `set_vat_rates` на базовой смете сразу `contract_busy`, удаление после снятия паузы проходит; правка
  НДС держит смету и договор — удаление ждёт и после её коммита проходит. Ни в одной очерёдности нет
  `DeadlockDetected`; каждый поток завершается до `_JOIN_TIMEOUT`.
- Критерий 11: поток А вставил смету договору и не коммитит (держит `FOR KEY SHARE` по внешнему ключу);
  `update_contract` с суммой в потоке Б завершается под `SET LOCAL lock_timeout = '2s'` без ошибки —
  200, сумма записана.

**Проверка**
- В итерациях: `cd backend && uv run pytest -n 0 tests/integration/test_contract_amount_writes.py tests/integration/test_contract_amount_race.py tests/integration/test_estimate_vat_api.py tests/integration/test_contracts_api.py`.
  ДО: новые — файлов нет; 17 + 54. ПОСЛЕ: новые — не меньше 14 и 7, прочие — не меньше прежнего
  (тесты `test_contracts_api.py`, правящие сумму у договора со сметой, меняются только если сцена
  давала итог, — коммит называет каждый), зелёные.
- Один раз в конце: `uv run pytest -n 0 tests/integration/test_import_pipeline.py` (37 — не меньше,
  зелёные); `uv run ruff check .`

- [ ] Тесты путей и гонок (красные) → три пути → зелёные → коммит.

### Task 3: данные-миграция `0035`

**Files**
- Create: `backend/alembic/versions/2026_12_03_0035-contract_amount_from_estimate.py`,
  `backend/tests/integration/test_contract_amount_migration.py`

**Interfaces**
- Потребляет: задачу 1 (`estimate_amount` — оракул теста, сама миграция его не импортирует).
- Производит: ревизию `0035` (`down_revision = "0034"`), спека §7.

**Имена**
- Заводит: ревизию `0035`.
- Существуют (проверено `grep` 03.12.2026): `_scratch_alembic` — `:2175` в
  `tests/integration/test_work_variants_schema.py` (им пользуется
  `tests/integration/test_object_class_migration.py:16`); маркер `migration_roundtrip` —
  `test_object_class_migration.py:70`; `estimate_amount` — задача 1.

Основание утверждений: спека §7; критерий 13.

**Утверждения**
- Сцена до `0035` (`@pytest.mark.migration_roundtrip`, откат к `0034`, вставка, подъём): по договору на
  каждую ветвь — итог без НДС-поправки (ручная сумма другая), пересчёт `20 → 22`, многолотовая без
  итога (итоги лотов `100` и `200`), многолотовая с единогласным итогом (два лота по `100`, ручная сумма
  `70` — после миграции `100`, не `200`), отрицательный итог, без сметы, только ДС, итог равен ручной
  сумме. После подъёма сумма каждого
  договора равна `estimate_amount(...).amount`, если состояние `"estimate"`, иначе прежней.
- Журнал: по строке `WARNING` на каждый изменённый договор (`договор {id} «{номер}»: сумма {было} →
  {стало}`) и на отрицательный итог; на договор с совпавшей суммой — строки нет.
- Повторный `upgrade` после `downgrade` (роундтрип `0034 ↔ 0035`) проходит; `downgrade` сумм не
  трогает; `alembic check` чист.

**Проверка**
- В итерациях: `cd backend && uv run pytest -n 0 tests/integration/test_contract_amount_migration.py tests/integration/test_object_class_migration.py`.
  ДО: новый — файла нет; 11. ПОСЛЕ: новый — не меньше 4, прежний — не меньше 11, зелёные.
- Один раз в конце: `uv run alembic check` на тестовой базе; `uv run ruff check .`

- [ ] Тест миграции (красный) → миграция → зелёный → коммит.

### Task 4: фронт — форма, карточка, инвалидации

**Files**
- Create: `frontend/src/components/contracts/contractAmountCopy.ts` (+ `.test.ts`)
- Edit: `frontend/src/types/domain.ts:148` (`ContractCard.total_amount_source`),
  `frontend/src/test/fixtures.ts`, `frontend/src/test/handlers.ts`,
  `frontend/src/components/contracts/ContractFormDialog.tsx:386,730`,
  `frontend/src/pages/contracts/ContractCardPage.tsx:202`, `frontend/src/services/queries.ts:833,1201`
- Test: `ContractFormDialog.test.tsx`, `ContractCardPage.test.tsx`, `services/queries.test.tsx`

**Interfaces**
- Потребляет: ключ `total_amount_source` задачи 1.
- Производит: `contractAmountCaption(source: ContractCard["total_amount_source"]): string | null`,
  `formatVatPercent(value: Decimal): string`.

**Имена**
- Заводит: `contractAmountCaption`, `formatVatPercent`, поле `ContractCard.total_amount_source`.
- Существуют (проверено `grep` 03.12.2026): `ContractCard` — `types/domain.ts:148`;
  `sampleContractCard` — `test/fixtures.ts:281`; обработчик `GET /api/v1/contracts/:id` —
  `test/handlers.ts:3950`; `handleSubmit` — `ContractFormDialog.tsx:386`; `normalizeDecimalInput` —
  `lib/decimal.ts:21`; `MoneyCell` — `components/ui-domain/MoneyCell.tsx:30`; `useImportJob` —
  `services/queries.ts:833`; `useSetEstimateVat` — `services/queries.ts:1201`; `qk.contracts.all` —
  `services/queryKeys.ts:67`; `qk.objects.cards` — `services/queryKeys.ts:49`.

Основание утверждений: спека §5, §6; критерии 15, 16; Review Focus 1.

**Утверждения**
- `contractAmountCaption`: четыре состояния дают тексты §5 дословно (`"none"` — `null`); пересчёт
  `"20.00"`/`"22.00"` — «Из сметы договора, с пересчётом НДС 20 % → 22 %»; Review Focus 1 —
  `"16.50"`/`"20"` — «… 16.5 % → 20 %».
- Форма правки, `"estimate"`: поле «Сумма договора» `readOnly`, подпись видна; правка подписанта и
  «Сохранить» — тело `PATCH` (перехват MSW) **без** ключа `total_amount`, ответ 200.
- Форма правки, `"no_total"` и `"negative_total"`: поле правится, подпись своя, `total_amount` уходит.
- Форма правки, `"none"`, и создание — как сегодня (прежние тесты зелёные без правок).
- Карточка: под суммой подпись по состоянию; при `"none"` подписи нет.
- `useSetEstimateVat` успех: инвалидированы `qk.contracts.all` и `qk.objects.cards` (шпион на
  `invalidateQueries`), паспорт — как раньше.
- `useImportJob`, статус `done`, у задания `contract_id`: инвалидирован `qk.contracts.all` и при
  `ownerRef = { contractId }`, и при `ownerRef = { objectId }`; задание раунда (без `contract_id`,
  `ownerRef = { tenderId, roundId }`) — `qk.contracts.all` не инвалидирован.

**Проверка**
- В итерациях (из `C:\…\frontend`): `npx vitest run src/components/contracts src/pages/contracts/ContractCardPage.test.tsx src/services/queries.test.tsx`.
  ДО: `ContractFormDialog.test.tsx` 65, `ContractCardPage.test.tsx` 56, `queries.test.tsx` 31,
  `contractAmountCopy.test.ts` — файла нет. ПОСЛЕ: не меньше прежнего, новый — не меньше 6, зелёные.
- Один раз в конце: `npx tsc --noEmit -p tsconfig.app.json`, `npx eslint src`.

- [ ] Тесты (красные) → тип, копирайт, форма, карточка, инвалидации → зелёные → коммит.

## Снятия (оркестратор, копия дерева)

| Снятие | Падает |
|---|---|
| `estimate_amount` без проверки знака | задача 1, отрицательный итог; задача 2, критерий 4 через импорт (задание `error` вместо `done`) |
| пересчёт без `quantize_money` | задача 1, `16.5 → 20` |
| `lock_contract_for_amount` — `with_for_update()` вместо `key_share=True` | задача 1, компиляция; задача 2, критерий 11 |
| `update_contract` проверяет итог **до** замка договора | задача 2, критерий 9, импорт первым |
| `update_contract` с суммой без `lock_contract_for_amount` | задача 2, критерий 9, импорт первым |
| `set_vat_rates` зовёт `apply_estimate_amount` без `nowait` | задача 2, критерии 10 и 10а |
| конвейер зовёт `apply_estimate_amount` и для ДС | задача 2, критерий 8 (сцена с суммой `50`) |
| миграция `0035` без пропуска отрицательного итога | задача 3 |
| миграция `0035` складывает итоги предложений вместо единогласия | задача 3, два лота по `100` |
| `handleSubmit` кладёт `total_amount` при `"estimate"` | задача 4, тело `PATCH` |
| `useImportJob` инвалидирует договоры по `ownerRef.contractId` | задача 4, `ownerRef = { objectId }` |

## Финал (оркестратор)

- Критерий 14: миграция `0035` на копии `gca_dev` (`pg_dump` → `gca_devcopy`): меняются ровно договоры Б и
  В и договор без суммы, у договора А сумма та же; журнал миграции — в devlog буквами.
- Документы — спека §8: `AGENTS.md` §3 и ревизия вместе с `docs/AGENTS-revisions.md`, `schema.md`,
  `screens.md`, карта (пункт 12 сделан, вопрос о классе снят, пункт «Сумма договора из сметы»), devlog;
  страж `check_agents_index.py` — 18 из 18.
- Описание PR #121, итоговое ревью Codex комментарием `@codex`; перед отчётом — перечитать ревью и
  инлайн-комментарии.
- Выкатка на стенд — только по слову пользователя.

## Команды проверки

- Бэкенд: из `backend/`, `TEST_DATABASE_URL` из Global Constraints, `uv run pytest -n 0 <файлы>`.
- Фронт: из `C:\Users\zhukov_v\Projects\GCA_MVP\frontend`, `npx vitest run <пути>`.
- Перечислитель утверждений: `cd backend && uv run python scripts/enumerate_review_units.py assertions --plan docs/superpowers/plans/2026-12-03-contract-amount-from-estimate.md --task N`.
