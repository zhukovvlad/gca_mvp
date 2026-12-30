# План: Проверка ведомости тендера до рассылки

**Спека:** [`docs/superpowers/specs/2026-12-29-tender-sheet-check-design.md`](../specs/2026-12-29-tender-sheet-check-design.md),
редакция 3, гейт 2 пройден 29.12.2026 (ревью Codex `8cc405e7`: «блокирующих замечаний нет»)
**Дизайн:** [`docs/superpowers/design/2026-12-29-tender-sheet-check.md`](../design/2026-12-29-tender-sheet-check.md), макет
[`index.html`](../design/2026-12-29-tender-sheet-check/index.html)
**Ветка:** `feat/tender-sheet-check`, черновой PR #163

**Редакция 1, 29.12.2026.**

**Редакция 2, 30.12.2026** — по ревью Codex к `d1677449`: одна проверка части для подтверждения, повтора и захвата (задачи 3, 4); ответ
ложится на строки нынешней части (задача 4); правило кэша сцен (задача 2); точки и ставки договоров в ответе ориентира (задача 5);
порядок замечаний, скачивание и маршруты (задачи 6, 7).

Ссылки «§N» без уточнения — на спеку.

## Global Constraints

- **Наружу уходит только закрытый список полей** (§4.1) и только текст, который человек увидел целиком и подтвердил. Цены,
  площадь, подрядчики, договоры, объекты, адреса, номера тендеров, имя файла и строка «Лот №…» — никогда, в том числе внутри текста.
- **Исправленный файл отличается только названными ячейками** и, при правке объёма, `calcPr` книги. Расчётная формула не
  меняется никогда.
- **Каталог не трогать**: `claim_paused` не читается и не пишется, `semantic_jobs` не меняется. Общие — суточный бюджет, замок
  строки `semantic_worker_state` и пауза по деньгам, которую очередь ведомостей соблюдает, но не ставит.
- Деньги — `Decimal`, считает сервер. Порядок: нетто → инфляция → сложение смет → деление на площадь → медиана → ставка показа.
- Чтение и правка ведомостей — любой вошедший; удаление — загрузивший или `admin`; «это обычное слово» — `require_admin`.
- Прежние экраны и ответы не меняются, кроме пункта меню и блока на карточке объекта. Кэш сцен этапа ведомости не сбрасывают.
- Коды отказов, правила, состояния и имена настроек — дословно из спеки.
- `gca_dev` — только чтение. Тесты — `gca_test`, `pytest -n 0`:
  `TEST_DATABASE_URL="postgresql+psycopg://postgres@localhost:5459/gca_test"`. Стенд фичи — копия базы (задача 7).
- **Репозиторий публичный**: в тестах и фикстурах — вымышленные ведомости, объекты, компании и адреса. Файлы замера и числа по
  ним проверяются локально, скрипты и выгрузки — в `tasks/`, вне гита.
- **Платных запросов нет ни в одной задаче**, кроме одного запроса задачи 7 по отдельному слову пользователя. Тесты — с
  подменённым клиентом.
- Компоненты — только shadcn/ui; лоадер — `RecalcOverlay`. Фронтовые тесты запускать из `C:\…` (заглавная буква диска).
- **Исполнение**: исполнители — Sonnet 5.5, гоняют только наборы своей «Проверки»; полный `just ci` — GitHub Actions.
- **Проверки по риску** (решения пользователя 28.10 и 10.11.2026, отступление от `docs/process/implementation.md`): ревью Opus, не
  больше 7 снятий на задачу, — задачи 1, 3, 4, 5. Задача 2 — ревью по изменённому. Задачи 6, 7 — приёмка оркестратором: тесты,
  `tsc`, `eslint`, снимок рядом с макетом. Итоговое ревью — Codex.

## Review Focus

1. Имя, адрес или реквизит в теле запроса: через заголовок части, через неподтверждённую часть, через сущность, заведённую после
   подтверждения.
2. Прежний ответ, применённый к другому числу, другой строке или к расчётной ячейке.
3. Два захвата на один остаток бюджета; расход, исчезнувший вместе с удалённой ведомостью.
4. Окно показало одно, а ушло другое: два пути сборки текста.
5. Ориентир: частичная сумма под именем полной; прогноз и факт по разным статьям; номинал вместо приведённой цены.

## Замеры для плана

- Наборы, которых касается фича, сейчас выбирают: unit — `test_stage_cache.py` 10, `test_stage_cache_guard.py` 2,
  `test_config_env_file.py` 5; integration — `test_stage_cache_tracking.py` 40, `test_schema_constraints.py` 130,
  `test_maintenance.py` 18, `test_semantic_queue_cost.py` 34, `test_section_volume_queue.py` 64,
  `test_semantic_queue_runner.py` 27, `test_provider_budget_pause.py` 60, `test_comparison_rollup.py` 8,
  `test_comparison_inflation.py` 58, `test_object_card_api.py` 26.
- Фронт (вызовы `it` и `test` в файле): `TopNav.test.tsx` 13, `ObjectCardPage.test.tsx` 27, `App.test.tsx` 5.
- На живой ведомости 1 181 строка, на второй — 1 520; точечная правка файла в 2,7 МБ XML — 0,2 с.

## Структура файлов

Бэкенд (`backend/`):

- Create: `services/sheet_parse.py`, `sheet_rules.py`, `sheet_answer.py`, `sheet_decisions.py`, `sheet_file.py`, `sheet_view.py`,
  `sheet_request.py`, `sheet_outgoing.py`, `sheet_check_runner.py`, `sheet_estimate.py`; `crud/sheets.py`, `crud/sheet_words.py`,
  `crud/sheet_estimate.py`; `routers/sheets.py`; `alembic/versions/2026_12_29_0044-sheet_checks.py`.
- Edit: `models.py`, `config.py`, `.env.example`, `main.py`, `services/maintenance.py`, `services/semantic_cost.py`,
  `services/stage_cache.py`.
- Test: `tests/sheet_files.py` (сборка вымышленных книг); unit — `test_sheet_parse.py`, `test_sheet_rules.py`,
  `test_sheet_answer.py`, `test_sheet_decisions.py`, `test_sheet_file.py`, `test_sheet_request.py`, `test_sheet_estimate.py`;
  integration — `test_sheet_schema.py`, `test_sheets_api.py`, `test_sheet_outgoing_api.py`, `test_sheet_queue.py`,
  `test_sheet_estimate_api.py`.

Фронт (`frontend/src/`):

- Create: `pages/sheets/` — `SheetsPage.tsx`, `SheetCheckPage.tsx`, `SheetEstimatePage.tsx`, `SheetUploadForm.tsx`, `SheetsTable.tsx`,
  `FindingsSummary.tsx`, `FindingsList.tsx`, `FindingPanel.tsx`, `SheetTargetDialog.tsx`, `ModelStrip.tsx`, `OutgoingDialog.tsx`,
  `findingsModel.ts`, `modelStripModel.ts`, `sheetCopy.ts` и тесты; `services/api/sheets.ts`; `types/sheets.ts`;
  `pages/objects/ObjectSheetsSection.tsx`.
- Edit: `App.tsx`, `components/layout/TopNav.tsx`, `lib/pageWidth.ts`, `pages/objects/ObjectCardPage.tsx`, `services/queries.ts`,
  `services/queryKeys.ts`, `test/handlers.ts`, `test/fixtures.ts`.

Документы — задача 7: `AGENTS.md`, `docs/AGENTS-revisions.md`, `docs/reference/schema.md`, `screens.md`, `money-axes.md`,
`README.md`, `docs/product-roadmap.md`, `docs/devlog/2026-12-29-tender-sheet-check.md`.

## Решения плана, которых нет в спеке

1. **Порядок**: чистое ядро → таблицы и адреса → отправляемый текст и окно → очередь → ориентир → экраны проверки → окно, ориентир и
   приёмка. До задачи 4 приложение не может обратиться к модели: кода вызова ещё нет.
2. **Замечания собирает один модуль `sheet_view.py`.** Экран, список, карточка объекта и скачивание берут замечания с решениями из
   одной функции; второго пути счёта нет. Кэш результата — в нём же, под отпечатком входов §1.
3. **Группа на экране** — замечания с одним правилом, графой, фрагментом, заменой, пояснением и названием строки. Отпечаток группы
   — её `id` в ответе; сервер принимает `items` — ключи отдельных строк, как в §6. Счётчики экрана и списка считают **группы**, рядом
   отдаётся число строк.
4. **Вопрос модели с готовой заменой** (`now` не пуст) принимается `accept`, как опечатка, но в массовое «принять» не входит:
   массово принимаются только опечатки и статьи. Одно решение по вопросу вправе нести ключи всех строк своей группы;
   `question_needs_answer` — когда ключи относятся к двум разным группам.
5. **Кэш сцен**: в `stage_cache.py` заводится второй закрытый список `UNRELATED_TABLES` — пять таблиц фичи. Они
   вычитаются из набора записанных таблиц, и к остатку применяются прежние правила `is_dirty` и сброса, вместе с пометкой решения по
   КП. Остаток пуст — ни сброса, ни «грязной» транзакции.
6. **Чтение формул** — `openpyxl` в режиме чтения, двумя проходами: значения и формулы. Запись — правкой XML, без `openpyxl`: он
   пересохранил бы всю книгу. Новых зависимостей нет.
7. **Одна строка запроса на отпечаток.** Подтверждение `outdated` возвращает ту же строку в `pending` с новым `confirmed_by`, а
   не создаёт вторую. Две части ведомости с одинаковым телом делят одну запись: оплачены один раз, в счётчиках состояния — две части, в
   цене — одна, ответ ложится на строки каждой.
8. **`waiting_budget` не хранится**, а выводится для ждущих частей: действует пауза каталога по деньгам; или остатка суточного
   бюджета не хватает на резерв; или последний вызов очереди закончился отказом по деньгам, и срок ещё не вышел. Ожидание после
   временной ошибки — `queued`. Время освобождения считает `budget_frees_at` рядом с `spent_last_24h`. Резерв больше всего бюджета —
   времени нет, экран говорит «не хватает суточного бюджета».
9. **Четыре одинаковых потока**, каждый захватывает и исполняет сам. Диспетчер не нужен: захваты и так идут по одному под замком.
10. **Запись исхода своя**, а не общая с главным объёмом: там удаление запроса уносит попытку, здесь попытка обязана пережить
    запрос. Общими остаются клиент, `_retry_delay`, `_lock_worker_state`, `spent_last_24h`, словарь.
11. **`AGENTS.md` правится один раз, следующей ревизией в задаче 7**, до первого настоящего вызова модели. До мержа в `main` действует
    прежняя редакция, поэтому код и ревизия приходят вместе.
12. **Отправляемость части решает одна функция** `sendable_part`: часть есть в нынешней сборке, отпечаток совпал, последняя проверка
    тела её не задержала. Её зовут подтверждение, повтор и захват. Захват отдаёт клиенту тело из этой же сборки, а не сохранённое в
    запросе. Отказ при подтверждении и повторе — 409 `text_changed`: окно перечитывает текст и показывает, что задержано.
13. **Сборка для показа ответов.** Чтобы приложить ответы к строкам, экран собирает нынешние части. У ведомости без единого ответа
    сборки нет. В отпечаток кэша `sheet_view.py` входят ещё словарь приватности, разрешения, скрытые слова и убранные строки.
14. **Длинные списки** — приём `LongLinesTable`: пачки с `content-visibility`, без новой библиотеки.
15. **Состояние экрана в адресе**: вид, раздел и открытое замечание; ряд индексов — в адресе ориентира.

## Перед задачей 1

`main` влит в ветку; голова миграций — 0043. Если `main` ушёл, оркестратор вливает его снова и ждёт зелёный CI.

**Числа «ПОСЛЕ»** в разделах «Проверка» — нижняя граница по перечисленным случаям. Меньше — часть утверждений не проверена. Точное
число исполнитель пишет в отчёт задачи.

## Задачи

### Task 1: чистое ядро — разбор, правила, решения, файл

**Files**
- Create: `backend/services/sheet_parse.py`, `sheet_rules.py`, `sheet_answer.py`, `sheet_decisions.py`, `sheet_file.py`,
  `backend/tests/sheet_files.py`
- Test: `backend/tests/unit/test_sheet_parse.py`, `test_sheet_rules.py`, `test_sheet_answer.py`, `test_sheet_decisions.py`,
  `test_sheet_file.py`

**Interfaces**
- Потребляет: `normalize_unit_key`, `ALIASES_SEED` (`crud/units.py`), `AnswerShapeError` (`services/section_volume_request.py`).
- Производит:

```python
# services/sheet_parse.py
Column = Literal["number", "article", "title", "unit", "quantity", "offered_quantity", "comment"]

class SheetFileError(Exception):
    code: Literal["not_xlsx", "too_large", "sheet_choice", "column_missing"]
    details: dict                      # список листов либо название графы

@dataclass(frozen=True)
class SheetCell:
    ref: str                           # адрес левой верхней ячейки
    value: str | None                  # исходный текст; у количества — каноническая запись числа
    is_formula: bool                   # расчёт; константа — False

@dataclass(frozen=True)
class SheetRow: ...                    # поля §2 и cells: Mapping[Column, SheetCell]

@dataclass(frozen=True)
class ParsedSheet:
    sheet_name: str
    layout: dict                       # графы, строка «Лот №…», looks_like_offer
    rows: tuple[SheetRow, ...]

def parse_sheet(data: bytes, sheet_name: str | None) -> ParsedSheet
def rows_to_json(rows: Sequence[SheetRow]) -> list[dict]
def rows_from_json(data: Sequence[dict]) -> tuple[SheetRow, ...]

# services/sheet_rules.py
RULES_VERSION: int = 1

@dataclass(frozen=True)
class Article:
    code: str
    title: str

@dataclass(frozen=True)
class Finding:
    rule: str                          # правило §3.1, `typo` или `question`
    kind: Literal["article", "typo", "question"]
    important: bool
    row_no: int
    column: Column
    fragment: str | None
    replacement: str | None
    why: str | None
    inputs: tuple[str, ...]            # остальные входы правила, §3.3

def run_rules(rows: Sequence[SheetRow], *, articles: Sequence[Article], card_area: Decimal | None) -> tuple[Finding, ...]
def is_place(title: str) -> bool

# services/sheet_answer.py
MASKS: tuple[str, ...]                 # [объект], [адрес], [заказчик], [скрыто]
def parse_answer(content: str, *, row_count: int) -> tuple[dict, ...]          # AnswerShapeError — не по схеме
def accepted_findings(answer: Sequence[dict], part_rows: Sequence[SheetRow], program: Sequence[Finding]) -> tuple[Finding, ...]

# services/sheet_decisions.py
class DecisionError(Exception):
    code: Literal["overlapping_edit", "cell_answered", "value_invalid", "cell_is_formula", "question_needs_answer"]

@dataclass(frozen=True)
class Decision:
    item_key: str
    action: Literal["accept", "keep", "answer"]
    value: str | None

@dataclass(frozen=True)
class CellEdit:
    row_no: int
    column: Column
    ref: str
    before: str | None
    after: str
    note: Literal["offered_is_formula"] | None

def item_keys(findings: Sequence[Finding], rows: Sequence[SheetRow], *, revision: int) -> tuple[str, ...]
def check_decision(new: Decision, finding: Finding, row: SheetRow, existing: Sequence[tuple[Finding, Decision]],
                   *, articles: Sequence[Article]) -> str | None               # нормализованное значение
def build_edits(decided: Sequence[tuple[Finding, Decision]], rows: Sequence[SheetRow]) -> tuple[CellEdit, ...]

# services/sheet_file.py
def is_editable(row: SheetRow, column: Column) -> bool
def apply_edits(data: bytes, sheet_name: str, edits: Sequence[CellEdit]) -> bytes
def changes_book(edits: Sequence[CellEdit], authors: Mapping[tuple[int, Column], tuple[str, datetime]]) -> bytes
```

Основание утверждений: §2, §3, §9 пп. 1–5.

**Утверждения**
- *Разбор.* Файл с двумя частями, с разделами верхнего уровня и без разделов — свой случай; у первого у каждой строки названа часть, у
  остальных `part` пуст. Шапка на строку ниже читается. «Комментарий участника» перед «Комментарием» графой не становится.
  «Предлагаемое количество» во второй строке шапки найдено; без этой графы файл принят.
- *Отказы разбора.* Два подходящих листа — `sheet_choice` со списком, с названным листом разбор проходит; нет «Ед. изм» —
  `column_missing` с её названием; не архив — `not_xlsx`; распаковка больше 200 МБ и 20 001 строка — `too_large` без чтения листа.
- *Дерево.* При повторе номера раздела строка относится к последнему такому разделу выше. «Материалы» и пустые строки пропущены,
  «Лот №…» — в `layout`, а не раздел. Девять цен больше нуля — не КП, десять — `looks_like_offer`.
- *Формулы.* `=2493.8` — значение без признака расчёта; `=A1`, `=2*3`, общая и массивная формулы — расчёт.
- *Правила.* По одному срабатыванию и одному молчанию на каждую строку таблицы §3.1, причём молчание отличается ровно одним
  условием. Отдельно: `quantity_one` при 1 у 50 % измеримых строк работает, при 51 % молчит целиком; «100 г/м²» не объём, «50 м²» —
  объём; «Корпус 2» и «Стилобат» — места, «Подземная часть» — нет; расхождение площади 1 % — тихо, 1,01 % — вопрос.
- *Статья.* Одна подстатья с тем же названием без учёта регистра и знаков — предложена кодом и названием; две или ни одной —
  замены нет.
- *Ответ модели.* По случаю на каждый пункт §3.2. «4 м» → «4 мм» — вопрос, а не опечатка; замечание со словом-заменой выброшено; из
  трёх строк, где фрагмента нет в одной, остаются две; номер строки вне части и лишнее поле — `AnswerShapeError`; пустой список —
  успех.
- *Ключ.* Вставка строки выше ключи не меняет. Для каждого входа §3.3, взятого отдельно, его изменение меняет ключ именно тех
  замечаний, у которых он назван: количество меняет ключ `quantity_in_title`, но не опечатки той же строки. Число стало расчётом с
  тем же значением — ключ другой.
- *Одинаковые строки.* У двух одинаковых строк ключи разные и меняются с `revision`; у однозначной строки `revision` ключ не
  меняет.
- *Запись решения.* Пересекающиеся замены — `overlapping_edit`; две непересекающиеся в одной ячейке применяются к исходному тексту,
  порядок принятия не важен; ответ поверх ответа — `cell_answered`; количество 0, NaN, 7 знаков после запятой, статья глубже х.х.х
  или вне классификатора, пустой текст, 2 001 знак — `value_invalid`; `accept` и `answer` для расчёта — `cell_is_formula`, `keep`
  проходит.
- *Правки.* «Предлагаемое количество» меняется вместе с объёмом, если оно число и равно прежнему; другое число не тронуто; расчёт не
  тронут и назван пометкой. Решение на расчётную ячейку, попавшее в набор в обход записи, правки не даёт.
- *Файл.* После правки меняются только названные ячейки; каждая прочая часть архива равна исходной побайтно, а `workbook.xml` — кроме
  `calcPr` и только при правке объёма. Книга без `calcPr` получает его на месте по схеме. `<`, `&`, кавычки, перевод строки и пробелы
  по краям читаются обратно без потерь; стиль ячейки прежний. Лист определяется по связям книги, а не по имени `sheet1.xml`.
- *Свойство.* Для случайных наборов непересекающихся правок по случайным ячейкам книги: повторный разбор исправленного файла отличается от
  исходного ровно этими ячейками.

**Имена**
- Заводятся этой задачей: всё перечисленное в «Производит».
- Существуют, проверено `grep`-ом: `normalize_unit_key`, `ALIASES_SEED`, `AnswerShapeError`. Модулей `sheet_*` в `services/` нет.

**Проверка**
- `cd backend && uv run pytest tests/unit/test_sheet_parse.py tests/unit/test_sheet_rules.py tests/unit/test_sheet_answer.py
  tests/unit/test_sheet_decisions.py tests/unit/test_sheet_file.py` — ДО 0, ПОСЛЕ ≥ 95.
- Локально, вне гита, на трёх файлах замера, строками: «1» без пояснения — 16, 0, 0; разделы без статьи — 19, 35, 2; статья по
  названию — 11, 12, 0; повторы номеров — 3, 8, 6. Отличие объясняется в отчёте. Разбор каждого файла — до 5 с. Исправленный файл Excel
  открывает без восстановления и пересчитывает зависимый итог.

### Task 2: таблицы, загрузка, решения, скачивание

**Files**
- Create: `backend/alembic/versions/2026_12_29_0044-sheet_checks.py`, `backend/crud/sheets.py`, `backend/services/sheet_view.py`,
  `backend/routers/sheets.py`
- Edit: `backend/models.py`, `backend/main.py`, `backend/services/stage_cache.py`
- Test: `backend/tests/integration/test_sheet_schema.py`, `test_sheets_api.py`

**Interfaces**
- Потребляет: задача 1; `Storage`, `get_storage`, `purge_files_best_effort`, `get_current_user`, `_read_within_limit`.
- Производит:

```python
# models.py: SheetCheck, SheetDecision, SheetModelRequest, SheetModelAttempt, SheetDictionaryRelease — поля §1

# services/stage_cache.py
UNRELATED_TABLES: frozenset[str]

# services/sheet_view.py
@dataclass(frozen=True)
class FindingGroup:
    id: str
    findings: tuple[Finding, ...]
    keys: tuple[str, ...]
    decisions: tuple[Decision | None, ...]
    editable: tuple[bool, ...]

@dataclass(frozen=True)
class SheetCounts:
    questions: int
    typos: int
    articles: int
    open: int

@dataclass(frozen=True)
class SheetView:
    groups: tuple[FindingGroup, ...]
    counts: SheetCounts

def load_view(db: Session, check: SheetCheck) -> SheetView
def load_counts(db: Session, checks: Sequence[SheetCheck]) -> Mapping[int, SheetCounts]
def edits_of(view: SheetView, check: SheetCheck) -> tuple[CellEdit, ...]

# crud/sheets.py
class SheetError(Exception):
    status: int
    code: str

@dataclass(frozen=True)
class ReplaceReport:
    kept: int
    dropped: int

def create_check(db: Session, storage: Storage, *, data: bytes, filename: str, sheet_name: str | None,
                 object_id: int | None, area: Decimal | None, user: User) -> SheetCheck
def replace_file(db: Session, storage: Storage, check_id: int, *, data: bytes, filename: str, sheet_name: str | None,
                 revision: int, user: User) -> ReplaceReport
def set_target(db: Session, check_id: int, *, object_id: int | None, area: Decimal | None) -> SheetCheck
def delete_check(db: Session, storage: Storage, check_id: int, *, user: User) -> None
def write_decisions(db: Session, check_id: int, *, items: Sequence[str], action: str, value: str | None, revision: int,
                    user: User) -> None
def undo_decisions(db: Session, check_id: int, *, items: Sequence[str], revision: int) -> None
```

Адреса — строки §6 до `GET /{id}/file` и `GET /{id}/changes` включительно. Вилку в списке добавляет задача 5, состояние модели —
задача 4.

**Утверждения**
- `upgrade` 0043 → 0044 и `downgrade` проходят на пустой и заполненной базе; модели и схема совпадают.
- База отклоняет: объект вместе с вписанной площадью; площадь 0; второе решение с тем же ключом; `keep` со значением и `accept` без
  него; `answer` без `done` и `done` без `answer`; второй запрос с тем же отпечатком в одной проверке. Тот же отпечаток в другой
  проверке принимается.
- Удаление проверки уносит решения, запросы и разрешения, а попытки остаются с пустым `request_id`. Удаление объекта оставляет
  ведомость без объекта.
- Загрузка: 413 на превышении предела; каждый отказ разбора — 422 со своим кодом, строки в базе и файла в хранилище нет.
- **Решение видно сразу везде:** принято — счётчики списка, проверки и `?object_id=` совпадают; возвращено — прежние.
- **Замена файла** — случаи §9 п. 4 целиком, до скачанного файла: 50 вместо 100 и новое число 120; то же, но 100 стало расчётом; тот же
  файл повторно; вставленная строка; исправленная в файле опечатка. `kept` и `dropped` совпадают с тем, что показывает проверка.
- Устаревшая `revision` — 409 `sheet_changed` на записи решения, возврате и замене; ни одно решение не записано.
- Набор ключей пишется целиком или никак: один неверный ключ среди десяти — отказ, записей нет.
- Два одновременных «Исправить» на одну ячейку — одно записано, второй получает 409 (барьер после чтения).
- Массовое принятие опечаток проходит. Один вопрос с шестью ключами своей группы проходит; ключи двух вопросов — 422
  `question_needs_answer`, записей нет.
- Удаляет загрузивший и `admin`; другой `member` — 403, `can_delete` у него ложно. Без входа — 401 на каждом адресе.
- Старый файл удаляется из хранилища после коммита; откат оставляет прежний файл доступным, а новый убирает.
- Удалён объект, изменена его площадь, переименована статья — список и проверка отвечают одинаково без записи в саму ведомость.
- *Кэш сцен.* Запись только в таблицы фичи поколение не меняет и транзакцию «грязной» не делает. Вместе с помеченной записью в
  `kp_line_comments` — не меняет, как и без них; вместе с той же записью без пометки или с записью в `contracts` — меняет.
- Скачанный файл носит прежнее имя; список правок называет строку, графу, было, стало, автора и время, а при расчёте во второй графе —
  пометку.
- **Скорость** на вымышленной ведомости в 1 500 строк: загрузка до 5 с, проверка до 1 с, скачивание до 3 с; список из 50 проверок
  без кэша до 4 с, повторно до 0,5 с, число запросов к базе от числа проверок не зависит.

**Имена**
- Заводятся этой задачей: модели, функции и `UNRELATED_TABLES` выше.
- Существуют, проверено `grep`-ом: `DECISION_TABLES`, `is_dirty`, `purge_files_best_effort`, `get_storage`, `pause_after`,
  `in_thread` (`tests/race_helpers.py`).

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_sheet_schema.py tests/integration/test_sheets_api.py` — ДО 0, ПОСЛЕ ≥ 60.
- `cd backend && uv run pytest -n 0 tests/integration/test_stage_cache_tracking.py tests/unit/test_stage_cache.py
  tests/unit/test_stage_cache_guard.py` — ДО 52, ПОСЛЕ ≥ 55.
- `cd backend && uv run pytest -n 0 tests/test_auth_coverage.py` — ДО 245, ПОСЛЕ 255: десять новых
  пар «метод, путь».

### Task 3: отправляемый текст и окно

**Files**
- Create: `backend/services/sheet_request.py`, `backend/services/sheet_outgoing.py`, `backend/crud/sheet_words.py`
- Edit: `backend/config.py`, `backend/.env.example`, `backend/crud/sheets.py`, `backend/routers/sheets.py`
- Test: `backend/tests/unit/test_sheet_request.py`, `backend/tests/integration/test_sheet_outgoing_api.py`

**Interfaces**
- Потребляет: задачи 1, 2; `build_privacy_dictionary`, `scan_texts`, `Settings`.
- Производит:

```python
# config.py: SHEET_CHECK_MODEL, SHEET_CHECK_REASONING_EFFORT, SHEET_CHECK_MAX_TOKENS, SHEET_CHECK_PRICE_INPUT_PER_M,
#            SHEET_CHECK_PRICE_OUTPUT_PER_M, SHEET_CHECK_CUSTOMER_NAMES

# services/sheet_request.py
PROMPT_VERSION: int = 1

@dataclass(frozen=True)
class OutgoingRow:
    row_no: int
    kind: Literal["section", "work"]
    number: str | None
    title: str | None                  # None — строка задержана или убрана: текста в ней нет вовсе
    unit: str | None
    quantity: str | None
    comment: str | None
    sent: bool
    level: int                         # структура для нарезки и заголовков: числа и признаки, без текста файла
    parent: int | None
    starts_part: bool

@dataclass(frozen=True)
class SheetPart:
    request_hash: str
    body: dict
    header: str                        # окно показывает ровно эти заголовок и строки, из них же собрано тело
    lines: tuple[str, ...]
    row_nos: tuple[int, ...]           # строка файла по номеру строки запроса
    reserve_usd: Decimal

def split_parts(rows: Sequence[OutgoingRow]) -> tuple[tuple[int, ...], ...]
def build_parts(rows: Sequence[OutgoingRow], *, settings: Settings) -> tuple[SheetPart, ...]

# services/sheet_outgoing.py
@dataclass(frozen=True)
class Held:
    row_no: int
    reason: Literal["mark", "dictionary", "skipped"]
    detail: str
    entry: tuple[str, str] | None      # вид и текст записи словаря

@dataclass(frozen=True)
class Outgoing:
    rows: tuple[OutgoingRow, ...]
    parts: tuple[SheetPart, ...]
    held: tuple[Held, ...]
    hidden: Mapping[str, tuple[int, ...]]
    blocked_parts: frozenset[str]      # не прошли последнюю проверку тела

def build_outgoing(db: Session, check: SheetCheck, *, settings: Settings) -> Outgoing
def sendable_part(outgoing: Outgoing, request_hash: str) -> SheetPart | None      # None — отправлять нельзя
def find_marks(text: str) -> tuple[str, ...]
def unfamiliar_words(rows: Sequence[OutgoingRow], known: frozenset[str]) -> Mapping[str, tuple[int, ...]]

# crud/sheet_words.py
def known_words(db: Session, *, exclude_objects: frozenset[int], now: datetime) -> frozenset[str]
```

Адреса: `GET` и `PUT /{id}/outgoing`, `POST /{id}/outgoing/release`.

**Утверждения**
- *Нарезка.* Часть начинается с раздела первого уровня; 260 строк — одна часть, 261 — делится по подразделам; без подразделов — по
  200; мелкие соседние соединяются до 200 и не больше. Каждая строка ровно в одной части.
- *Отпечаток.* Меняют по отдельности: текст, количество, комментарий, порядок строк, заголовок части, модель, версия. Не меняют:
  принятая опечатка, номер строки в файле, строка, вставленная в другую часть.
- *Закрытый список.* Ведомость с метками во всех графах, в «Лот №…», имени файла, карточке объекта, ценах: в телах есть только метки
  разрешённых полей.
- *Замены.* Имя объекта, адрес, заказчик из строки лота и из настройки, слово человека — каждое отдельно, без учёта регистра, целым
  словом. «Берег» внутри «Береговая» не заменяется. «Москва» из адреса не заменяется.
- *Признаки.* По случаю и по близкому невиновному на каждую позицию таблицы дизайна §7: почта, телефон, ссылка, ИНН, ОГРН, счёт,
  адрес, организация по форме, сумма в рублях, «000-ТУ». Марка с цифрами, ГОСТ и размер телефоном и ИНН не считаются.
- *Заголовок части.* Родительский раздел на границе двух частей задержан словарём, задержан признаком, убран человеком, содержит
  скрытое слово — в каждом случае ни в одном теле нет исходного текста, номер раздела остаётся.
- *Последняя проверка.* Имя, разорванное между соседними полями одной строки, строитель строк пропускает, а проверка тела ловит: часть
  в `blocked_parts`.
- *Сборка не видит исходного текста.* `build_parts` принимает только `OutgoingRow`; у задержанной и убранной строки в нём нет ни
  названия, ни комментария.
- *Окно равно запросу.* Тело каждой части посимвольно равно инструкции, показанному заголовку и показанным строкам, без остатка. Случай
  с заголовком, в котором скрыто слово.
- *Отправляемость.* `sendable_part` возвращает часть только при трёх условиях сразу; по случаю на нарушение каждого, в том числе:
  отпечаток прежний, а новая запись словаря задержала тело на последней проверке.
- *Незнакомые слова.* Слово из сметы другого объекта — знакомое; только из сметы своего объекта — незнакомое; то же, когда объект не
  выбран, но назван в строке лота. Латиница любой длины от трёх букв входит, русское слово с маленькой буквы — нет. Повтор в течение
  часа базу не читает.
- *Скрыть и вернуть.* Слово скрывается во всех строках и заголовках; возврат восстанавливает прежние отпечатки; убранная строка
  остаётся убранной после вставки строки выше и после замены файла.
- *Разрешение.* Отпускает все показанные строки записи; изменённая строка снова задержана; новая строка с той же записью задерживает
  все; тот же файл заменой — снова задержаны; в другой ведомости не действует; `member` — 403; строки изменились с показа — 409
  `text_changed`.
- *Скорость:* окно на 1 500 строк при пустом наборе знакомых слов — до 3 с.

**Имена**
- Заводятся этой задачей: всё перечисленное в «Производит».
- Существуют, проверено `grep`-ом: `build_privacy_dictionary`, `scan_texts`, `PrivacyEntry`, `PositionItem.comment_organizer`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/unit/test_sheet_request.py tests/integration/test_sheet_outgoing_api.py` — ДО 0,
  ПОСЛЕ ≥ 60.
- `tests/test_auth_coverage.py` — ДО 255, ПОСЛЕ 258.
- Локально на трёх файлах замера: признаки находят те же две строки, незнакомых слов — 128, 155, 8. Отличие объясняется в отчёте.

### Task 4: подтверждение, очередь и состояние модели

**Files**
- Create: `backend/services/sheet_check_runner.py`
- Edit: `backend/services/semantic_cost.py`, `backend/services/maintenance.py`, `backend/main.py`, `backend/config.py`,
  `backend/.env.example`, `backend/crud/sheets.py`, `backend/services/sheet_view.py`, `backend/routers/sheets.py`
- Test: `backend/tests/integration/test_sheet_queue.py`

**Interfaces**
- Потребляет: задачи 1–3; `ModelClient`, `ModelResponse`, `ProviderBudgetError`, `PermanentModelError`, `TransientModelError`,
  `_lock_worker_state`, `_retry_delay`, `BUDGET_PAUSE_FLOOR`, `REFUSAL_DELAY`.
- Производит:

```python
# config.py: RUN_SHEET_CHECK_WORKER (False), SHEET_CHECK_CONCURRENCY (4)

# services/semantic_cost.py
def budget_frees_at(db: Session, *, reserve: Decimal, budget: Decimal, now: datetime) -> datetime | None

# crud/sheets.py
def confirm_parts(db: Session, check_id: int, *, hashes: Sequence[str], settings: Settings, user: User) -> int
def retry_parts(db: Session, check_id: int, *, hashes: Sequence[str], settings: Settings) -> int
def outdate_requests(db: Session, check: SheetCheck, *, settings: Settings) -> int

@dataclass(frozen=True)
class ModelState:
    total: int
    done: int
    running: int
    queued: int
    waiting_budget: int
    budget_frees_at: datetime | None
    needs_confirm: int
    never_sent: bool
    failed: int
    failed_hashes: tuple[str, ...]
    price_usd: Decimal
    retry_price_usd: Decimal
    worker_on: bool

def model_state(db: Session, check: SheetCheck, *, settings: Settings, now: datetime) -> ModelState

# services/sheet_view.py
def model_findings(parts: Sequence[SheetPart], answers: Mapping[str, Sequence[dict]], rows: Sequence[SheetRow],
                   program: Sequence[Finding]) -> tuple[Finding, ...]            # строки — по row_nos нынешних частей

# services/sheet_check_runner.py
@dataclass(frozen=True)
class SheetClaim:
    request_id: int
    attempt_id: int
    body: dict

def claim_sheet_request(db: Session, *, settings: Settings, now: datetime) -> SheetClaim | None
def process_sheet_request(session_factory, client: ModelClient, *, settings: Settings, now: datetime,
                          clock: Callable[[], datetime] | None = None) -> bool
def recover_sheet_requests(db: Session, *, now: datetime) -> int

class SheetCheckRunner:
    def start(self) -> None
    def stop(self, *, timeout_s: float) -> None
```

Адреса: `POST /{id}/model`, `POST /{id}/model/retry`; в `GET /{id}` и `GET /{id}/outgoing` — состояния частей.

**Утверждения**
- *Подтверждение.* Слово скрыто между окном и отправкой — 409 `text_changed`, запросов нет. Повтор подтверждения частей `pending`,
  `running`, `done` ничего не ставит. `outdated` возвращается в `pending` той же строкой. Задержанная последней
  проверкой часть — 409 `text_changed`, запросов нет. Поток
  выключен — части ставятся и ждут; ручной прогон — спека §4.5.
- *Перед отправкой.* После подтверждения заведён подрядчик из текста строки; переименован объект; удалено разрешение — в каждом
  случае `outdated`, клиент не вызван, попытки нет.
- *Отпечаток прежний, тело задержано.* Новая запись словаря находится только последней проверкой: подтверждение и повтор — 409, захват
  — `outdated`; клиент не вызван, попытки и резерва нет. Клиент получает ровно тело, собранное при захвате.
- *Ответ и строки файла.* Проверена часть, затем в файл выше неё вставлена строка: отпечаток прежний, нового запроса и подтверждения
  нет, замечание стоит у нового номера строки, прежнее решение на месте, в скачанном файле исправлена новая ячейка, а ячейка со
  старым адресом цела.
- *Две одинаковые части.* Один запрос, одна попытка и одна цена; замечания — у строк обеих частей, решения по ним раздельные.
- *Скорость §9 п. 14* для открытия проверки и списка держится и на ведомостях с ответами модели.
- *Замена файла.* Ждущие и неудавшиеся части с пропавшим отпечатком — `outdated` в той же транзакции; `done` остаётся и снова виден,
  когда прежний текст вернулся; ответ, пришедший после замены, на новом файле не показан.
- *Бюджет, два соединения.* Остатка ровно на один резерв: ведомость и каталог, ведомость и главный объём, оба порядка — ровно одна
  попытка. Остаток меньше резерва — попыток нет.
- *Расход.* Удалённая ведомость суточный расход не меняет; таймаут без цены считается резервом и после завершения; отказ по деньгам —
  ноль.
- *Чужие очереди.* При `claim_paused` ведомость проверяется. Отказ провайдера по деньгам откладывает ждущие части ведомостей, не
  считается попыткой и не меняет `semantic_worker_state`, `semantic_jobs` и `section_volume_requests`.
- *Исходы.* Временная ошибка и ответ не по схеме — повтор до `SEMANTIC_MAX_ATTEMPTS`, затем `failed`; постоянная — `failed` сразу;
  `running` прошлого процесса после старта — снова `pending`, попытка закрыта.
- *Удаление во время вызова.* Попытка закрыта с ценой, ответа нет, поток продолжает работу.
- *Повтор.* Готовая, неудавшаяся, изменённая и ждущая денег части: `retry` ставит только неудавшуюся, счётчик попыток с нуля,
  `confirmed_by` прежний; отпечаток готовой — 409 `wrong_status`; изменившийся текст — 409 `text_changed`.
- *Состояние.* Сумма всех счётчиков равна `total`. Каждая из трёх причин ожидания денег даёт `waiting_budget`, пауза после временной
  ошибки — `queued`. `budget_frees_at` — первый момент, когда захват возможен.
  Граница окна в `spent_last_24h` включительная и не меняется: ровно через 24 часа после начала попытки её расход ещё считается, и
  захвата нет; в `budget_frees_at`, сразу после этой границы, он есть. Резерв больше бюджета — `None`.
- *Поток.* Четыре вызова идут одновременно, пятый ждёт; остановка новых захватов не делает; упавшая запись исхода не убивает поток и
  не оставляет часть `running`.
- *Старт.* Включённый флаг без ключа и без обслуживания — ошибка старта; выключенный — прежнее поведение.
- *Замечания.* Ответ части виден в проверке, списке и счётчиках; две части с одной опечаткой — одна группа со всеми строками.

**Имена**
- Заводятся этой задачей: всё перечисленное в «Производит».
- Существуют, проверено `grep`-ом: `spent_last_24h`, `_lock_worker_state`, `_retry_delay`, `BUDGET_PAUSE_FLOOR`, `REFUSAL_DELAY`,
  `recover_section_requests`, `run_startup_maintenance`, `_make_semantic_client`.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/integration/test_sheet_queue.py` — ДО 0, ПОСЛЕ ≥ 50.
- `tests/test_auth_coverage.py` — ДО 258, ПОСЛЕ 260.
- В конце, одной командой: `cd backend && uv run pytest -n 0
  tests/integration/test_semantic_queue_cost.py tests/integration/test_section_volume_queue.py tests/integration/test_maintenance.py
  tests/integration/test_semantic_queue_runner.py` — ДО 143, ПОСЛЕ ≥ 146.

### Task 5: ориентир стоимости

**Files**
- Create: `backend/services/sheet_estimate.py`, `backend/crud/sheet_estimate.py`
- Edit: `backend/config.py`, `backend/.env.example`, `backend/routers/sheets.py`, `backend/crud/sheets.py`
- Test: `backend/tests/unit/test_sheet_estimate.py`, `backend/tests/integration/test_sheet_estimate_api.py`

**Interfaces**
- Потребляет: `load_rollups`, `_estimate_period`, `EstimateRollup` (`crud/comparison.py`); `YearMonth`, `year_exponents`,
  `required_years`, `coefficient`, `adjust_amount`; строки и `target` проверки.
- Производит:

```python
# config.py: SHEET_ESTIMATE_WORK_TYPE ("Генеральный подряд"), SHEET_ESTIMATE_VAT (22)

# services/sheet_estimate.py
EXCLUDED_ARTICLES: frozenset[str]          # 2, 14, 15, 20
MIN_CONTRACTS: int = 3
MIN_COVERAGE: Decimal = Decimal("0.8")

@dataclass(frozen=True)
class ContractRates:
    contract_id: int
    label: str
    per_sqm: Mapping[str, Decimal]         # код статьи первого уровня → приведённое нетто за м²

@dataclass(frozen=True)
class SkippedContract:
    contract_id: int
    label: str
    reason: Literal["no_area", "no_vat_base", "no_date", "no_index"]

@dataclass(frozen=True)
class ArticleEstimate:
    code: str
    title: str
    median: Decimal | None
    contracts: int
    reason: Literal["excluded", "few_contracts"] | None
    rates: Mapping[int, Decimal]           # договор → нетто за м²: точки строки разбивки

@dataclass(frozen=True)
class Backtest:
    contract_id: int
    error: Decimal | None                  # None — сопоставить нельзя
    coverage: Decimal

@dataclass(frozen=True)
class ContractPoint:                       # точка общей шкалы
    contract_id: int
    per_sqm: Decimal                       # сумма ставок договора по посчитанным статьям ведомости
    missing: tuple[str, ...]               # посчитанные статьи, которых у договора нет

@dataclass(frozen=True)
class SheetEstimate:
    articles: tuple[ArticleEstimate, ...]
    sections_without_article: int
    middle_net: Decimal | None
    low_net: Decimal | None
    high_net: Decimal | None
    is_full: bool
    points: tuple[ContractPoint, ...]
    backtests: tuple[Backtest, ...]

def estimate(articles: Sequence[Article], sections_without_article: int, rates: Sequence[ContractRates],
             area: Decimal) -> SheetEstimate
def backtest(codes: Sequence[str], rates: Sequence[ContractRates]) -> tuple[Backtest, ...]

# crud/sheet_estimate.py
def load_rates(db: Session, *, series_id: int, target: YearMonth, exclude_object_id: int | None
               ) -> tuple[tuple[ContractRates, ...], tuple[SkippedContract, ...]]
def default_series_id(db: Session) -> int | None
```

Адрес: `GET /{id}/estimate?series_id=`; в `GET /` — вилка с подписью.

**Утверждения**
- *Порог.* Статья у двух договоров — «мало договоров: 2», у трёх посчитана. Статьи 2, 14, 15, 20 и «Прочее» не считаются и при
  десяти договорах. Подпись: все посчитаны и нет разделов без статьи — `is_full`; одно из условий нарушено — нет; ни одной — суммы
  нет.
- *Порядок денег.* Договор с базой НДС 20 % и допсоглашением другого года и базы: сумма равна посчитанной вручную по §5; перестановка
  «сложить, потом привести» дала бы другое число. Допсоглашение приводится от своей даты, а не от даты договора.
- *Дыры.* Договор без индекса, без площади, без базы НДС, с недатированным допсоглашением — каждый назван своей причиной, остальные
  считаются; номинал нигде не подставлен. Статья с нулевой, отрицательной или нечисловой суммой не участвует, договор остаётся.
- *Точность.* Статья ровно у трёх договоров при проверке любого из них выпадает из прогноза и из факта, покрытие меньше единицы.
  Покрытие 79 % — `error` пуст и договор вне «N из M», 80 % — входит. На наборе, где все цены пропорциональны, ошибка ноль.
- *Свойство.* Для случайных наборов ставок статьи прогноза и факта в каждой проверке совпадают, а порядок договоров результата не
  меняет.
- *Выборка.* Договоры выбранного объекта исключены; при вписанной площади участвуют все. Нет вида работ или рядов — 200 с причиной, а
  не ошибка. Ряд по умолчанию — активный с наименьшим `id`, архивный не предлагается.
- *Месяц* — месяц загрузки по часовому поясу приложения. Замена файла его обновляет.
- *Точки.* Точка договора — сумма его ставок по тем же статьям, что вошли в середину: непосчитанная и исключённая статья не входит ни
  туда, ни туда. Середина — сумма медиан, поэтому с точкой договора она совпадать не обязана. У договора без одной из этих статей
  `missing` её называет. Медиана `rates` статьи равна её `median`; статья с двумя договорами отдаёт обе ставки и пустую середину.
- *Состав денег.* Точки, ставки, середина и вилка в ответе — в одном составе, `{net, shown}`, с одной ставкой показа; ряд и месяц у них
  общие. Точка с пустым `error` проверки точности остаётся в ответе.
- *Показ.* Нетто × 1,22, ставка, ряд, месяц и причины исключения — в ответе; вилка списка равна вилке экрана; ставки на 50 ведомостей
  считаются один раз на сочетание «ряд, месяц, объект».
- Ответы сравнения договоров не изменились.

**Имена**
- Заводятся этой задачей: всё перечисленное в «Производит».
- Существуют, проверено `grep`-ом: `load_rollups`, `_estimate_period`, `resolve_inflation`, `year_exponents`, `required_years`,
  `coefficient`, `adjust_amount`, `current_period`. `resolve_inflation` здесь не подходит: при первой дыре отказывает всей выборке.

**Проверка**
- `cd backend && uv run pytest -n 0 tests/unit/test_sheet_estimate.py tests/integration/test_sheet_estimate_api.py` — ДО 0,
  ПОСЛЕ ≥ 44.
- `tests/test_auth_coverage.py` — ДО 260, ПОСЛЕ 261.
- `cd backend && uv run pytest -n 0 tests/integration/test_comparison_rollup.py tests/integration/test_comparison_inflation.py` —
  66 и 66.
- Локально, чтением `gca_dev`: без объекта — 11 договоров; ИПЦ — 9 из 11, наибольшие ошибки −36 и −26 %; фактическая — 9 из 11, +29 и
  −28 %; покрытие 90–100 %.

### Task 6: список, проверка, карточка объекта

**Files**
- Create: `frontend/src/types/sheets.ts`, `services/api/sheets.ts`, `pages/sheets/SheetsPage.tsx`, `SheetsTable.tsx`,
  `SheetUploadForm.tsx`, `SheetCheckPage.tsx`, `FindingsSummary.tsx`, `FindingsList.tsx`, `FindingPanel.tsx`, `SheetTargetDialog.tsx`,
  `findingsModel.ts`, `sheetCopy.ts`, `pages/objects/ObjectSheetsSection.tsx`
- Edit: `App.tsx`, `components/layout/TopNav.tsx`, `lib/pageWidth.ts`, `pages/objects/ObjectCardPage.tsx`, `services/queries.ts`,
  `services/queryKeys.ts`, `test/handlers.ts`, `test/fixtures.ts`
- Test: `SheetsPage.test.tsx`, `SheetCheckPage.test.tsx`, `findingsModel.test.ts`, `ObjectSheetsSection.test.tsx`,
  `TopNav.test.tsx`, `ObjectCardPage.test.tsx`

**Interfaces**
- Потребляет: ответы задач 2 и 5.
- Производит:

```ts
export const SHEETS_ROUTE = "/sheets"                                    // lib/pageWidth.ts
export type FindingKind = "article" | "typo" | "question"
export interface FindingsFilter { kind: FindingKind | null; section: string | null }
export function visibleFindings(groups: SheetFindingGroup[], filter: FindingsFilter): SheetFindingGroup[]
export function sectionCounts(groups: SheetFindingGroup[], sections: SheetSection[]): SheetSectionCount[]
export function nextOpen(groups: SheetFindingGroup[], currentId: string): string | null
```

**Утверждения**
- «Ведомости» стоит в меню после «Цены работ», видна обеим ролям, раздел подсвечен в списке и на проверке; обе страницы широкие.
- Загрузка: файл с объектом, с площадью, без них; `sheet_choice` показывает выбор листа и повторяет загрузку тем же файлом; каждый код
  отказа — своя фраза, форма и файл остаются. `looks_like_offer` — предупреждение, а не отказ.
- Список: счётчики, вилка с подписью, кто и когда; отбор «Не разобраны»; кнопка удаления только при `can_delete`, с подтверждением.
- Проверка: виды части, разделы верхнего уровня и файл без разделов — три раскладки макета; порядок замечаний —
  вопросы, статьи, опечатки; у вопросов сверху группа важных, как в макете; внутри группы — по порядку строк файла.
- «Принять», «Исправить», «Оставить», «Вернуть» меняют экран по ответу сервера; отказ возвращает прежний вид и показывает причину;
  409 `sheet_changed` перечитывает проверку. Набранный ответ при отказе не теряется.
- Расчётная ячейка: «Принять» и «Исправить» недоступны, подпись по §3.4, «Оставить» работает.
- «Принять все» есть только при отборе опечаток или статей, число на кнопке равно числу групп и отправляет ключи только показанных.
- *Скачать* можно в любой момент. Остались вопросы — окно называет их число и предлагает скачать или вернуться; вопросов нет — файл
  скачивается сразу, даже если остались опечатки и статьи. Список правок скачивается отдельно. Отказ сервера виден на экране.
- Замена файла сообщает, сколько решений перешло и сколько принять заново.
- Замечания на 400 групп: список рисуется пачками, переход по «Дальше» прокручивает к замечанию и переносит фокус.
- Обновление страницы сохраняет вид, раздел и открытое замечание.
- Карточка объекта: блок между данными объекта и работами; загрузка оттуда привязывает объект; пусто — приглашение загрузить; прежние
  части карточки не изменились.
- Во время пересчёта прежние данные видны под серым слоем. Названий правил и кодов на экране нет.

**Имена**
- Заводятся этой задачей: всё перечисленное в «Производит».
- Существуют, проверено `grep`-ом: `WORK_PRICES_ROUTE`, `isWidePagePath`, `MAIN_NAV`, `ObjectWorksSection`, `RecalcOverlay`,
  `LongLinesTable`.

**Проверка**
- Из `C:\…\frontend`: `npx vitest --run src/pages/sheets src/pages/objects src/components/layout/TopNav.test.tsx` — новые файлы ДО 0,
  ПОСЛЕ ≥ 48; `TopNav` и `ObjectCardPage` — 40 и больше.
- `npx tsc -b`, `npm run lint`.
- Снимки экранов рядом с макетом: 1 440 и 390 точек, обе темы.

### Task 7: окно отправки, полоса модели, экран ориентира, документы, приёмка

**Files**
- Create: `frontend/src/pages/sheets/ModelStrip.tsx`, `OutgoingDialog.tsx`, `modelStripModel.ts`, `SheetEstimatePage.tsx`,
  `docs/devlog/2026-12-29-tender-sheet-check.md`
- Edit: `frontend/src/pages/sheets/SheetCheckPage.tsx`, `sheetCopy.ts`, `App.tsx`, `services/queries.ts`, `services/api/sheets.ts`,
  `test/handlers.ts`, `test/fixtures.ts`; `AGENTS.md`, `docs/AGENTS-revisions.md`, `docs/reference/schema.md`,
  `docs/reference/screens.md`, `docs/reference/money-axes.md`, `README.md`, `docs/product-roadmap.md`;
  `backend/scripts/check_agents_index.py` (ожидаемый якорь раздела 11)
- Test: `ModelStrip.test.tsx`, `OutgoingDialog.test.tsx`, `modelStripModel.test.ts`, `SheetEstimatePage.test.tsx`

**Interfaces**
- Потребляет: ответы задач 3–5.
- Производит:

```ts
export type StripAction = "send" | "review" | "retry"
export interface StripLine { title: string; hint: string | null; action: StripAction | null; disabledReason: string | null }
export function stripLines(state: SheetModelState): StripLine[]          // пусто — полосы нет
export function pollInterval(state: SheetModelState): number | false     // 3000, 60000 или false
```

**Утверждения**
- *Полоса.* По случаю на каждую строку таблицы §4.4; четыре состояния сразу — заголовок по порядку таблицы, остальные ниже, у каждого
  своя кнопка. Поток выключен — кнопки работают, ждущие части подписаны «Ждёт запуска», опроса нет.
- *Ручной прогон.* `backend/scripts/sheet_relay.py`: `dump` пишет тела ждущих частей, `apply` проводит ответы; изменившийся текст —
  `outdated`, ответ не по схеме — отказ с причиной до записи, расход суток прежний.
- *Опрос.* 3 с при `running` или `queued`, 60 с при одном `waiting_budget`, иначе нет; возврат на вкладку — один запрос. Экран,
  открытый на «Ждёт денег», доходит до готовности без перезагрузки.
- *Окно.* Четыре вкладки; скрыть слово, убрать строку, вернуть — сохраняются сразу, число строк, частей и цена обновляются. Отправляются
  отпечатки, полученные вместе с показанным текстом. 409 `text_changed` — окно остаётся и перечитывает текст.
- Повторное подтверждение показывает только изменившиеся части; переключатель открывает остальное.
- «Это обычное слово» видит только `admin`. «Весь текст» на 1 500 строк открывается и ищет без заметной задержки.
- «Повторить» показывает цену и окно не открывает. Замечания готовых частей видны при любом состоянии.
- *Маршрут* `/sheets/:sheetId/estimate`: «Ведомости» подсвечены, страница широкая, переключатель «Замечания» и «Ориентир» ведёт в обе
  стороны и сохраняет отбор замечаний.
- *Шкала и разбивка* собираются только из ответа задачи 5: точки договоров, середина и вилка на одной шкале; у статьи — точки ставок,
  разброс, середина и сумма на объект; выделенный договор подсвечен в каждой строке или подписан «нет в договоре». Точка с непустым
  `missing` полая и подписана «без N статей»; договор с покрытием ниже 80 % на шкале есть, а рядом с точностью — «сопоставить
  нельзя». Все договоры имеют одну точку — шкала не ломается.
- *Ориентир.* Полная и частичная подписи; список непосчитанных статей с причинами; разделы без статьи; названные договоры; «сопоставить
  нельзя» не входит в «N из M». Нет площади — форма здесь же. Смена ряда — в адресе, прежние числа под серым слоем.
- *Документы.* `AGENTS.md`, следующая ревизия: исключения §3 и §10 — текстом дизайна, роли, пункт 11 индекса §7; прежняя врезка — в архиве;
  `just check-agents-index` зелёный. Справочник, `README.md` и карта — по §8. Перечислены все новые настройки.
- *Обе темы, клавиатура, 390 точек* — все экраны и окно; ошибок в консоли нет.

**Имена**
- Заводятся этой задачей: всё перечисленное в «Производит».
- Существуют, проверено `grep`-ом: `useCurrentUser`, `Tabs`, `Dialog`, `RecalcOverlay`.

**Проверка**
- Из `C:\…\frontend`: `npx vitest --run src/pages/sheets` — ДО — число задачи 6, ПОСЛЕ — не меньше чем на 38 больше.
- `npx tsc -b`, `npm run lint`, `just check-agents-index`.
- **Стенд ветки** — копия `gca_dev` на своём порту, поток включён с подменённым клиентом: живая ведомость проходит путь «загрузить →
  разобрать → скрыть слово → подтвердить → принять ответы → скачать → заменить файл» в двух ролях и двух темах. Скачанный файл открыт
  в Excel. Скорость §9 п. 14.
- **Связка с моделью** — один запрос на вымышленной ведомости в 5–10 строк, около 0,01 $; согласие пользователя получено 30.12.2026. Без него пункт остаётся
  непроверенным и назван в devlog и PR.

## Команды проверки

- По задаче — в самой задаче.
- По фиче целиком — backend-tests и frontend-tests в CI на последнем коммите и прогон на стенде ветки. После этого — остановка: черновик
  снимается и PR мержится только по слову пользователя.
