# План: карточка тендера и «Свод по этапам» в облике «Схема метро»

**Спека:** [`docs/superpowers/specs/2026-12-27-tender-card-design.md`](../specs/2026-12-27-tender-card-design.md)
(гейт 2 одобрен пользователем 28.12.2026)
**Дизайн:** [`docs/superpowers/design/2026-12-27-tender-card.md`](../design/2026-12-27-tender-card.md) и папка макета
рядом
**Ветка:** `feat/tender-card-redesign`, черновой PR #160
**Гейт 3 одобрен пользователем 28.12.2026** после трёх кругов ревью Codex (открытых замечаний нет).

**Редакция 2, 28.12.2026** — по ревью Codex редакции 1: полнота замечаний проверяется по потоку, а не по списку файлов
(решение 8, задача 4); правила единиц — отдельными функциями (решение 13, задача 5); создание договора из отметки и
остальные сценарии удаляемых тестов переносятся обязательно (задачи 5 и 7); вид «С НДС» в своде определяет ответ свода
(решение 14, задача 7).

**Редакция 3, 28.12.2026** — по ревью Codex редакции 2: проверка полноты замечаний начинается от записи в
`ImportJob.warnings`, а не от накопления списков (решение 8, задача 4). Найден третий путь записи — ретенция файлов.

## Global Constraints

- **Ни одна функция стенда не теряется.** Сверка — таблица дизайна §7 и `docs/reference/screens.md` §8.
- **Миграций нет. Права ролей и проверки сервера не меняются.**
- **Прежние поля ответа карточки** остаются с прежними значениями. Форма ответа свода и раскрытия меняется (спека
  §4.1), поэтому сервер, типы и нынешний экран переводятся одной задачей.
- **Деньги, проценты и места считает только сервер.** На клиенте — выбор поля пары и форматирование строки;
  `Number()` — только для порядка, выбора единицы и координат схемы.
- **Книга «Изменения КП» не меняется:** её тесты проходят без правки ожиданий.
- **Компоненты — shadcn/ui; новых токенов цвета нет.** Обе темы.
- **Лоадер** — на сером слое, старые цифры видны.
- **Репозиторий публичный:** в тестах — вымышленные объекты, подрядчики и цены. Снимки стенда — только в `tasks/`.
- **Стенд рабочий.** Папка отдаёт фронт 5175, сервер 8260 — на `main`. Новые поля проверяются на отдельном порту с
  копией базы; записи в базу стенда нет.
- **Окружение.** Vitest — из `C:/Users/zhukov_v/Projects/GCA_MVP/frontend` (заглавная `C:`). Тестовая база —
  `TEST_DATABASE_URL=postgresql+psycopg://postgres@localhost:5459/gca_test`; параллельные части — на разных базах.
- **Исполнители — Sonnet, коммитит оркестратор.** Исполнитель гоняет «Проверку» своей задачи, `tsc` и линтер по
  тронутым файлам. Полный набор — CI после пуша; `just ci` перед пушем не запускается (решение пользователя
  07.10.2026, отступление от §9.3 называется в devlog).
- **Ревью по риску** (решение пользователя 28.10.2026): агентом Opus, не больше 7 снятий на задачу, — задачи 1, 2, 3.
  Задачи 4–7 принимает оркестратор тестами и снимками стенда рядом с макетом.

## Структура файлов

**Сервер**
- Create: `services/tender_card.py`, `services/import_warnings.py`, `crud/tender_participants.py`,
  `crud/tender_card_money.py`, `crud/our_class.py`
- Edit: `crud/{tenders,tender_awards,our_price,our_price_load,stage_summary,position_drilldown}.py`,
  `services/{stage_summary,position_drilldown}.py`, `routers/tenders.py`; источники предупреждений, известные сейчас
  (полноту списка проверяет тест, решение 8): `parser/{estimate,layout,summary_block,vat_rate}.py`,
  `services/{additional_works,category_resolution,estimate_import,import_pipeline,maintenance,matching,round_import,unit_resolution}.py`
- Test, новые: `tests/unit/{test_tender_card,test_import_warnings}.py`,
  `tests/integration/{test_tender_card_money,test_our_class_api}.py`

**Фронт, общее**
- Create: `src/lib/moneyUnit.ts`
- Edit: `src/lib/pageWidth.ts`, `src/services/{queries,queryKeys}.ts`, `src/services/api/domain.ts`,
  `src/types/domain.ts`, `src/test/fixtures.ts`

**Карточка** — `src/components/tenders/`
- Create: `{TenderHeader,TenderVerdict,BiddingTable,BiddingScheme,RoundFile,AwardDialog}.tsx`,
  `{tenderLocks,biddingModel,schemeGeometry,tenderCopy}.ts`
- Edit: `pages/tenders/TenderCardPage.tsx`, `LinkContractDialog.tsx`, `RoundUploadPanel.tsx`
- Delete: `OfferGrid.tsx`, `WinnerBanner.tsx`, `BaselineStatus.tsx` с тестами

**Свод** — `src/pages/tenders/summary/`
- Create: `SummaryPicker.tsx`, `SummaryOutcome.tsx`, `summaryModel.ts`
- Edit: `StageSummaryPage`, `StageSummaryTable`, `SummaryCell`, `PositionCell`, `PositionDrilldown` (`.tsx`),
  `cellCopy`, `cellLayout` (`.ts`)
- Delete: `StageSummaryTrack.tsx` с тестом

**Против нашей цены** — Edit: `our-price/{ParticipantsTable,ArticlesMatrix}.tsx`

**Документы** — Edit: `docs/reference/{money-axes,screens}.md`, `docs/TECH_DEBT.md`; Create:
`docs/devlog/2026-12-27-tender-card.md`

## Решения плана, которых нет в спеке

1. **Порядок задач отличается от §6 спеки.** Номер и отметки объединены с деньгами карточки: это один ответ. Экран
   карточки разделён: сначала шапка, вывод и таблица (задача 5), потом схема и «Файл этапа» (задача 6). Между ними
   прежняя панель загрузки остаётся на странице, поэтому функции не пропадают ни в одном коммите.
2. **`participant_numbers` — в своём модуле** `crud/tender_participants.py`: её зовут карточка, этап и свод, а
   импортировать друг друга им незачем.
3. **Чтение и арифметика разделены.** `crud/tender_card_money.py` только читает, `services/tender_card.py` только
   считает и базы не знает.
4. **Медиану класса считает одна функция.** Тело `_ours_class_view` выделяется в функцию от сумм, договоров класса,
   площади и ставки; её зовут этап и `our-class`.
5. **Свод считается двумя проходами одного ядра,** нетто и брутто, а пары собирает слой `crud`. Виды изменений,
   проценты и направления берутся из прохода нетто.
6. **Раскладка раскрытия выбирается один раз,** в проходе нетто, и передаётся во второй. Иначе при равных вкладах два
   прохода могли бы показать разные работы.
7. **Остаток считает ядро** в каждом проходе из изменений строк без вклада, а не вычитанием в `crud`.
8. **Полноту групп замечаний держит разбор кода от записи в историю.** Точка входа — любая запись в столбец
   `ImportJob.warnings` во всём коде сервера, кроме тестов и миграций. Сейчас их три: `StatusWriter.add_warnings` и
   `finalize_done` (обе через `_warnings_concat`) и присваивание `job.warnings` в ретенции `services/maintenance.py`.
   - **Записи тест ищет сам:** присваивание атрибута `warnings` заданию, ключ `"warnings"` в значениях `UPDATE` и
     `INSERT` этой таблицы, вызов `_warnings_concat`. Список найденных путей сверяется с тремя известными: четвёртый
     валит тест, пока его не разобрали.
   - **От записи тест идёт назад до текста:** через аргументы вызовов, позиционные и именованные, литералы списков,
     сложение, `append` и `extend` локального списка, списки, отданные другой функции, возврат функций и поля
     `.warnings` их результатов. Место вызова не обязано заводить свой список.
   - **Текст найден** — у него должно быть правило с группой, отличной от `other`. Тексты, которые начинаются с
     переменной («Объект в файле…», «позиция «…»: значение…»), опознаются по закрытому списку подписей.
   - **Выражение разобрать не удалось** — тест падает и называет файл и строку. Единственное чтение, которое он
     пропускает, — прежнее значение того же столбца. Списки, которые в историю не попадают (объединение статей
     каталога, картинки объектов), от записи не достижимы, поэтому исключений для них не нужно.
9. **Группы для текстов, которых нет в таблице спеки §4.2:** неизвестный код статьи, строки вне структуры, статья на
   строке-не-разделе, непригодные и противоречивые числа, пустые денежные колонки, неоднозначные и пустые «Сведения» —
   `money`; снятая поправка НДС — `vat`; ИНН не совпал с карточкой — `card`; позиции без наименования, лишний блок
   расчётной стоимости в смете ГП, пометка «копия КП», исходный файл удалён по ретенции — `file`; не найден блок
   итогов — `money`; ставка НДС не получена или разная в шапке — `vat`.
10. **Константы начала текста лежат рядом с источником,** `services/import_warnings.py` их импортирует. Обратной
    зависимости нет.
11. **Геометрия схемы — чистый модуль** `schemeGeometry.ts`; компонент только измеряет заголовки и рисует. В jsdom
    ширины нет, поэтому числа проверяются на модуле, а совпадение станций со столбцами — на стенде.
12. **Помощник сброса кэша** называется `invalidateContractPool`; прежние вызовы сброса в этих мутациях остаются.
13. **Единицу выбирают три функции, форматирует одна.** У карточки, строки свода и разницы разные правила (дизайн
    §5.1 и макет), поэтому назначение видно в имени, а не угадывается по суммам.

    | Функция | от 1 млрд | от 100 млн | от 1 млн | от 1 тыс. | меньше |
    |---|---|---|---|---|---|
    | `cardUnit` — тендер целиком | млрд, 2 знака | млн, 1 | млн, 2 | млн, 2 | млн, 2 |
    | `rowUnit` — строка свода | млрд, 2 | млн, 1 | млн, 2 | тыс., 1 | ₽, 2 |
    | `deltaUnit` — одна разница | млрд, 2 | млн | млн | тыс., 0 | ₽, 0 |

    `deltaUnit` переходит к миллиардам с 999,5 млн, чтобы не писать «1 000 млн». Знаки у миллионов: на карточке в
    миллиардах — 0, на карточке в миллионах — как у карточки, в своде — 0 от 100 млн и 1 ниже.
14. **Карточка даёт своду выбор, ответ свода — ось.** Из карточки экран берёт участников, этапы и суммы невыбранных
    этапов. Доступность «С НДС» и подпись о ставках — только из `display` ответа, то есть по выбранным КП. Без `vat` в
    адресе свод открывается «С НДС», если `shown_available`, иначе «Без НДС».

## Задачи

### Task 1: номер участника, отметки и деньги карточки

**Files**
- Create: `backend/services/tender_card.py`, `backend/crud/tender_participants.py`,
  `backend/crud/tender_card_money.py`, `backend/tests/unit/test_tender_card.py`,
  `backend/tests/integration/test_tender_card_money.py`
- Edit: `backend/crud/{tenders,tender_awards,our_price,stage_summary}.py`, `backend/services/stage_summary.py`,
  `frontend/src/types/domain.ts`, `frontend/src/test/fixtures.ts`,
  `frontend/src/pages/tenders/our-price/{ParticipantsTable,ArticlesMatrix}.tsx`
- Test: `test_tenders_api.py`, `test_tender_award_api.py`, `test_our_price_round_api.py`,
  `test_our_price_offer_api.py`, `test_stage_cache_api.py`, `test_stage_summary_api.py`,
  `unit/test_stage_summary.py`; `ParticipantsTable.test.tsx`, `ArticlesMatrix.test.tsx`

**Interfaces**
- Потребляет: `category_rows`, `category_tree`, `kp_vat_bases`, `net_by_root`, `estimate_net_total`, `money_pair`,
  `estimate_totals_including_vat`, `percent_change`, `pct_str`, `Convergence`, `award_card_fragment`,
  `get_tender_card`, `_load_participants`, `_round_offer_view`, `_participant_view` (существуют).
- Производит:

```python
# crud/tender_participants.py
def participant_numbers(db: Session, tender_id: int) -> dict[int, int]        # package_id -> no

# crud/tender_card_money.py
def load_card_money(db: Session, estimate_ids: Sequence[int]) -> dict[int, EstimateMoney]

# services/stage_summary.py
def file_convergence(gross: Decimal, file_total: Decimal | None) -> Convergence

# services/tender_card.py
@dataclass(frozen=True)
class EstimateMoney:
    net: Decimal | None
    base: Decimal | None
    gross: Decimal
    file_total: Decimal | None

@dataclass(frozen=True)
class CardRound:
    round_id: int
    stage_no: int
    baseline: EstimateMoney | None

@dataclass(frozen=True)
class CardParticipant:
    package_id: int
    no: int

def compute_tender_card(
    rounds: Sequence[CardRound], participants: Sequence[CardParticipant],
    money: Mapping[tuple[int, int], EstimateMoney],      # (round_id, package_id)
    awarded: tuple[int, int] | None,
) -> CardResult
```

```ts
interface FileCheck {
  state: "converged" | "diverged" | "unavailable"; delta: Decimal | null; reason: "file_total_unavailable" | null
}
interface MoneyChange { pct: string | null; amount: MoneyPair | null }
interface TenderCell {
  kp_total: MoneyPair | null; vat_rate: Decimal | null; file_check: FileCheck | null
  change: (MoneyChange & { from_round_id: number }) | null
}
interface TenderParticipant {
  no: number
  bargain: (MoneyChange & {
    from_round_id: number | null; to_round_id: number | null; reason: "single_offer" | "unknown_vat_base" | null
  }) | null
  final: { rank: number; to_lowest: MoneyChange } | null
}
interface TenderVerdict {
  kind: "winner" | "lowest" | "undetermined"; round_id: number; package_id: number | null
  ranked: number; unranked: number; second: (MoneyChange & { package_id: number; rank: number }) | null
}
interface TenderCard { verdict: TenderVerdict | null }
interface TenderRoundRow { baseline_total: MoneyPair | null }
interface TenderAwardEvent { round_id: number; stage_no: number }
interface OurPriceParticipant { no: number }
```

**Утверждения**
- все пункты спеки §8 «Карточка, сервер», «Номер» и «Отметки»;
- деньги: `kp_total.net` 100,01 у точных 100,005 и 100,014; место одно; `amount.net` 0,00, `amount.shown` 0,01 при 22 %;
- при ставках 20 и 22 % и одинаковом нетто 100 млн место одно, `amount.shown` пуст;
- нетто 100 млн при 22 % и 101 млн при 20 %: второй дороже, `pct` 1.0, `amount.shown` пуст, хотя с НДС его сумма
  меньше;
- прежняя сумма 0 и −5: `pct` пуст, `amount.net` есть;
- КП без ставки между двумя известными: `change` третьего считается от первого, `from_round_id` — первый этап;
- последнее КП участника без ставки: `bargain.reason = unknown_vat_base`, числа пусты; одно КП — `single_offer`;
- новый этап без файла не сдвигает `verdict.round_id`;
- победитель дороже всех: `kind = winner`, `second` пуст; при месте 1 `second` — следующий по `(rank, no)`;
- ставка неизвестна, итог файла 120: дерево 120 — `converged`, 110 — `diverged`, `delta` −10;
- итог файла пуст — `unavailable`; свод на тех же сметах даёт то же состояние и ту же разницу;
- число запросов `load_card_money` одинаково при 2 и 7 участниках и при 1 и 4 этапах; всего ответа — при 2 и 7
  участниках;
- `no` участника одинаков на карточке, этапе, в `round_offers` и в своде, когда он пропустил этап; на этапе номера
  идут с пропуском, порядок строк прежний;
- удалён средний участник: следующий за ним получает меньший номер и на прогретом кэше сцены;
- обе отметки на одном этапе: у каждого события свои `round_id` и `stage_no`;
- `total_including_vat` и `baseline_total_including_vat` прежние.

**Имена**
- Заводятся: `participant_numbers`, `load_card_money`, `file_convergence`, `EstimateMoney`, `CardRound`,
  `CardParticipant`, `CardResult`, `compute_tender_card`, `FileCheck`, `MoneyChange`, `TenderVerdict`, поля выше.
- Существуют, проверено `grep`-ом: всё из «Потребляет», `TenderCell`, `TenderParticipant`, `TenderCard`,
  `TenderRoundRow`, `TenderAwardEvent`, `OurPriceParticipant`, `MoneyPair`.

**Проверка**
- `pytest` по семи прежним и двум новым файлам, тремя параллельными частями: до — 548
  (25 + 87 + 104 + 198 + 25 + 42 + 67), после — не меньше 593.
- `npx vitest --run` по `ParticipantsTable`, `ArticlesMatrix`: до — 106 (49 + 57), после — не меньше 108.
- `ruff`, `tsc`. Ревью Opus.

### Task 2: «Наш договор класса» и сброс кэша браузера

**Files**
- Create: `backend/crud/our_class.py`, `backend/tests/integration/test_our_class_api.py`
- Edit: `backend/crud/{our_price,our_price_load}.py`, `backend/routers/tenders.py`,
  `frontend/src/services/{queries,queryKeys}.ts`, `frontend/src/services/api/domain.ts`, `frontend/src/types/domain.ts`
- Test: `test_our_price_load.py`, `test_our_price_round_api.py`, `backend/tests/test_auth_coverage.py`;
  `queries.tenders.test.tsx`, `queries.ourPrice.test.tsx`, `queries.test.tsx`

**Interfaces**
- Потребляет: `load_card_money`, `EstimateMoney` (задача 1); `load_history`, `contracts_of_types`, `_history_sums`,
  `_ours_class_view`, `history_shown_rate`, `pct_to_median`, `HistoryContract`, `invalidateTender`,
  `useSetOfferVatBase`, `useSetEstimateVat`, `useImportJob`, `useCreateContract`, `useCreateContractFromAward`,
  `useUpdateContract`, `useDeleteContract`, `useUpdateObject`, `qk.tenders.ourPriceAll`,
  `qk.tenders.kpFilePreviewsAll` (существуют).
- Производит: `GET /v1/tenders/{tender_id}/our-class`.

```python
def load_history_contracts(db: Session, *, exclude_object_id: int | None) -> list[HistoryContract]
def ours_class_view(totals: Mapping[int, Decimal], class_contracts: set[int],
                    area: Decimal | None, rate: Decimal | None) -> dict | None
def build_our_class(db: Session, tender_id: int) -> dict
```

```ts
interface TenderOurClass {
  reason: "by_volume" | "no_contracts" | "no_area" | null
  contracts: number; area: Decimal | null
  rounds: { round_id: number; whole: MoneyPair }[]
  cells: { offer_id: number; pct: string | null }[]
}
export function useTenderOurClass(tenderId: number | undefined): UseQueryResult<TenderOurClass>
// queryKeys.ts: tenders.ourClass(tenderId) = ["tenders", "our-price", "our-class", tenderId]
// queries.ts:   invalidateContractPool(qc)
```

**Утверждения**
- все пункты спеки §8 «Наш договор»;
- `whole` и `pct` равны `ours_class.whole` и `class_median_pct` ответа этапа строка в строку: одна ставка, две ставки,
  неизвестная ставка у одного участника;
- причины проверяются по порядку: у тендера нулевого цикла без площади — `by_volume`; при любой причине `rounds` и
  `cells` пусты;
- строки, семьи, разделы и решения не читаются: запросов к `position_items` в обход `v_category_totals` нет;
- `load_history` после выделения выборки отдаёт то же самое, прежние тесты проходят без правки;
- тендера нет — 404; доступ — как у карточки;
- карточка и `our-class` прогреты настоящими хуками; после `useSetOfferVatBase` заново запрошены карточка,
  `our-class`, свод и раскрытия этого тендера;
- каждая мутация таблицы спеки §5.4 перечитывает прогретый `our-class` и разбор этапа;
- импорт договора на `done` делает это при любом владельце экрана; на `error` и до завершения — нет;
- правка названия объекта и правка площади идут одной мутацией, сброс есть в обоих случаях; смена класса по-прежнему
  сбрасывает всё.

**Имена**
- Заводятся: `load_history_contracts`, `ours_class_view`, `build_our_class`, `TenderOurClass`, `useTenderOurClass`,
  `qk.tenders.ourClass`, `invalidateContractPool`.
- Существуют, проверено `grep`-ом: всё из «Потребляет».

**Проверка**
- `pytest` по `test_our_class_api.py`, `test_our_price_load.py`, `test_our_price_round_api.py`,
  `test_auth_coverage.py`: до — не меньше 260 (0 + 156 + 104 и `test_auth_coverage`) плюс добавленное задачей 1,
  после — не меньше чем на 14 больше.
- `npx vitest --run src/services/queries`: до — 209, после — не меньше 219.
- Замер на копии базы: ответ `our-class` каждого тендера; ориентир спеки — десятые доли секунды.
- `ruff`, `tsc`. Ревью Opus.

### Task 3: свод парами

**Files**
- Edit: `backend/services/{stage_summary,position_drilldown}.py`, `backend/crud/{stage_summary,position_drilldown}.py`,
  `frontend/src/types/domain.ts`, `frontend/src/test/fixtures.ts`,
  `frontend/src/pages/tenders/summary/{StageSummaryPage,StageSummaryTable,SummaryCell,PositionCell,PositionDrilldown}.tsx`,
  `cellCopy.ts`
- Delete: `StageSummaryTrack.tsx`, `StageSummaryTrack.test.tsx`
- Test: `unit/test_stage_summary.py`, `unit/test_position_drilldown.py`, `test_stage_summary_api.py`,
  `test_position_drilldown_api.py`, `test_changes_export_api.py`, `test_changes_export_sql.py`; тесты папки `summary`,
  `test/fixtures.test.ts`

**Interfaces**
- Потребляет: `pick_tax_basis`, `to_shown`, `TaxBasis`, `Change`, `Contribution`, `contribution_between`,
  `compute_summary`, `compute_drilldown`, `money_str`, `change_json`, `build_stage_summary`,
  `build_position_drilldown` (существуют).
- Производит:

```python
def compute_summary(columns, categories, *, basis: TaxBasis | None = None) -> SummaryResult
def compute_drilldown(columns, groups, *, basis: TaxBasis | None = None,
                      layout: DrillLayout | None = None) -> DrilldownResult

@dataclass(frozen=True)
class Remainder:
    amount: Decimal
    unallocated: Decimal | None

@dataclass(frozen=True)
class DrillLayout:              # индексы групп: показаны, свёрнуты, прочие
    shown: tuple[int, ...]
    folded: tuple[int, ...]
    rest: tuple[int, ...]
# SummaryResult.remainder: Remainder | None; DrilldownResult.layout: DrillLayout | None
```

```ts
interface StageSummaryChange {
  kind: ChangeKind; pct: string | null; amount: MoneyPair | null
  direction: "up" | "down" | "flat" | null; reason: StageSummaryReasonCode | null
}
interface StageSummary {
  display: {
    shown_available: boolean; reason: "single_rate" | "mixed_rates" | "no_known_rates"
    rates_by_column: (Decimal | null)[]; price_level: "nominal"
  }
  remainder: { amount: MoneyPair; unallocated: MoneyPair | null } | null
}
// amount, additional_works_amount, contribution.value, article_amount, shown_sum: MoneyPair | null
```

**Утверждения**
- все пункты спеки §8 «Свод»;
- вызов без `basis` даёт прежний результат: прежние тесты ядра проходят, меняются только ожидания удалённых `track` и
  `bar_height_pct`;
- одна ставка: `shown` каждой ячейки, вклада и итога равен прежнему `amount` на тех же данных;
- 20 %, три статьи с 1 до 2 ₽: вклады 0,83, изменение «Итого» 2,50, `remainder.amount` 0,00;
- статья появилась на 5 ₽ и «Без статьи» исчезла с 3 ₽: `remainder.amount` 2, `unallocated` −3;
- ставка на одном из крайних этапов неизвестна: `remainder` пуст;
- ставки 22 %, неизвестная, 22 %: `shown` у крайних есть, средняя колонка пуста, `rates_by_column` — `[22, null, 22]`,
  сверка средней колонки с файлом есть;
- изменение с базой 0 и −5 — `abs_only`: `pct` пуст, `amount` — пара;
- раскрытие: состав и порядок работ в двух видах один; «прочие» в каждом виде дополняют показанные до суммы статьи;
  при неизвестной ставке колонки `article_amount`, `shown_sum`, `converged` пусты, причина есть;
- число запросов свода и раскрытия прежнее;
- книга «Изменения КП»: тесты проходят без правки;
- нынешний экран показывает `shown`, а без него `net`, с прежними подписями: по содержанию экран не изменился, кроме
  снятых столбиков; суммы этапов стоят в «Итого».

**Имена**
- Заводятся: `Remainder`, `DrillLayout`, параметры `basis` и `layout`, поля выше.
- Удаляются: `Track`, `TRACK_NO_COMPARABLE`, `TRACK_NON_POSITIVE`, `bar_height_pct`, `StageSummaryTrack`.
- Существуют, проверено `grep`-ом: всё из «Потребляет», `StageSummary`, `StageSummaryChange`, `ChangeKind`,
  `StageSummaryReasonCode`.

**Проверка**
- `pytest` по шести файлам сервера, двумя частями: до — 217 (67 + 27 + 42 + 32 + 11 + 38), после — не меньше 229.
- `npx vitest --run src/pages/tenders/summary src/test/fixtures.test.ts`: до — 147 в папке `summary`
  (28 + 72 + 5 + 17 + 13 + 9 + 3) плюс `fixtures`; после — не меньше прежнего за вычетом 5 тестов
  `StageSummaryTrack`.
- `ruff`, `tsc`. Ревью Opus.

### Task 4: группы замечаний файла

**Files**
- Create: `backend/services/import_warnings.py`, `backend/tests/unit/test_import_warnings.py`
- Edit: `backend/crud/tenders.py`, источники предупреждений из «Структуры», `frontend/src/types/domain.ts`,
  `frontend/src/test/fixtures.ts`
- Test: `test_tenders_api.py`, `test_round_import.py`, `test_kp_copy_warnings.py`

**Interfaces**
- Потребляет: `list_round_import_jobs`, `column_set_warning_block`, `is_contractor_count_warning`,
  `StatusWriter.add_warnings`, `finalize_done`, `_warnings_concat`, `ImportJob.warnings` (существуют).
- Производит:

```python
WarningGroup = Literal["money", "vat", "card", "names", "file", "other"]
WARNING_GROUPS: tuple[WarningGroup, ...]

@dataclass(frozen=True)
class WarningItem:
    text: str
    count: int

def group_of(text: str) -> WarningGroup
def grouped_warnings(texts: Sequence[str]) -> list[tuple[WarningGroup, list[WarningItem]]]
```

```ts
interface ImportWarningGroup {
  group: "money" | "vat" | "card" | "names" | "file" | "other"; items: { text: string; count: number }[]
}
interface RoundImportJob { warning_groups: ImportWarningGroup[] }
```

**Утверждения**
- все пункты спеки §8 «Замечания», таблица спеки §4.2 и решение 9;
- проверка решения 8 проходит на коде ветки; снятие любого правила валит её с именем файла и строки;
- пробы проверки на изменённых копиях исходников, без записи в рабочие файлы. Каждая валит проверку и называет место:
  - прямой вызов `status.add_warnings(["Новый текст"])` без локального списка;
  - `finalize_done` с литералом в `warnings`, поданным именованным аргументом; `_warnings_concat` с позиционным;
  - новый `warnings.append` в `parser/get_proposals.py` и в `parser/read_lots_and_boundaries.py`;
  - новый модуль, чей результат попадает в `round_import`; текст, собранный функцией;
  - новое место записи в столбец; выражение, которое разобрать нельзя;
- сами тексты предупреждений не изменились: прежние тесты импорта проходят без правки ожиданий;
- `group_of` смотрит на начало: наименование работы со словом «НДС» внутри чужого предупреждения группу не меняет;
- незнакомый текст — `other`; пустых групп нет, порядок групп — `WARNING_GROUPS`;
- одинаковые тексты — один с `count`; предупреждения о колонках двух подрядчиков с одним набором — один, с разными —
  два;
- перевод `comment_contractor`, «baseline-смета», «раунд» виден только в `warning_groups`; `warnings` и база прежние;
- перевод не трогает кавычек: объект с названием «Раунд» остаётся как в файле;
- ответ истории загрузок договора не изменился.

**Имена**
- Заводятся: проверка потока в `test_import_warnings.py`, `group_of`, `grouped_warnings`, `WarningGroup`, `WARNING_GROUPS`, `WarningItem`, `ImportWarningGroup`,
  `warning_groups`, константы начала текста рядом с источниками.
- Существуют, проверено `grep`-ом: всё из «Потребляет», `RoundImportJob`.

**Проверка**
- `pytest` по `test_import_warnings.py`, `test_tenders_api.py`, `test_round_import.py`, `test_kp_copy_warnings.py` и
  всем `tests/unit` модулей из списка источников: после — не меньше чем на 15 больше, чем до; оба числа исполнитель
  снимает `--collect-only` и пишет в отчёт.
- `ruff`, `tsc`.

### Task 5: карточка — шапка, вывод и таблица торга

**Files**
- Create: `frontend/src/lib/moneyUnit.ts`,
  `frontend/src/components/tenders/{TenderHeader,TenderVerdict,BiddingTable,AwardDialog}.tsx`,
  `{tenderLocks,biddingModel,tenderCopy}.ts`, по тесту на каждый, кроме `tenderCopy`
- Edit: `TenderCardPage.tsx`, `LinkContractDialog.tsx`, `src/lib/pageWidth.ts`
- Delete: `OfferGrid.tsx`, `WinnerBanner.tsx` с тестами
- Test: `TenderCardPage.test.tsx`, `LinkContractDialog.test.tsx`, `TopNav.test.tsx`

**Interfaces**
- Потребляет: поля задачи 1, `useTenderOurClass` (задача 2), `useTender`, `useAwardWinner`, `useTenderChangesExport`,
  `RoundDeleteDialog`, `ParticipantDeleteDialog`, `RemoveAwardDialog`, `NotConcludedDialog`, `LinkContractDialog`,
  `ContractFormDialog` с `fromAward` и `onCreated`, `UnallocatedSheet`, `TenderFormDialog`, `ParticipantBadge`, `roundDecimal`, `compareDecimalStrings`,
  `isWidePagePath` (существуют).
- Производит:

```ts
// lib/moneyUnit.ts
export type MoneyUnit = { suffix: "млрд ₽" | "млн ₽" | "тыс. ₽" | "₽"; digits: 0 | 1 | 2 }
export function cardUnit(amounts: readonly (Decimal | null)[]): MoneyUnit
export function rowUnit(amounts: readonly (Decimal | null)[]): MoneyUnit
export function deltaUnit(amount: Decimal, card: MoneyUnit | null): MoneyUnit      // null — разница в своде
export function formatInUnit(amount: Decimal, unit: MoneyUnit, opts?: { sign?: boolean }): string

// biddingModel.ts
export type VatView = "net" | "gross"
export function knownRates(card: TenderCard): Decimal[]
export function defaultVatView(card: TenderCard): VatView
export function orderedRows(card: TenderCard):
  { ranked: TenderParticipant[]; unknownVat: TenderParticipant[]; absent: TenderParticipant[] }
export function tieLabel(second: MoneyChange & { rank: number }, view: VatView): string | null

// tenderLocks.ts
export type TenderAction =
  "add_round" | "replace_file" | "delete_round" | "delete_participant" | "delete_tender" | "award"
export function lockReason(card: TenderCard, action: TenderAction,
  target?: { roundId?: number; packageId?: number }): string | null
```

**Утверждения**
- из спеки §8 «Экраны» всё, что относится к карточке, кроме схемы и файла; тексты и состояния — дизайн §3 и §5;
- таблица решения 13; один вход на разных поверхностях: 85 000 — `cardUnit` «0,09 млн ₽», `rowUnit` «85,0 тыс. ₽»,
  `deltaUnit` «+85 тыс. ₽»; 310 000 000 как разница: на карточке в миллиардах «+310 млн ₽», на карточке в миллионах с
  одним знаком «+310,0 млн ₽», в своде «+310 млн ₽»; 999 600 000 как разница — «+1,00 млрд ₽»;
- `cardUnit`: 99 999 999,99 — «млн» с двумя знаками, 100 000 000 — с одним, 999 999 999,99 — «млн», 1 000 000 000 —
  «млрд»; −1,2 млрд — «млрд» с минусом; тендер на 20 млн — «20,00 млн ₽»;
- 20 640 000 000 — «20,64 млрд ₽», а не «20 640 млн»; единица стоит у каждой суммы;
- переключатель НДС единицу не меняет; разница пишется в своей единице; точная сумма — при наведении и фокусе;
- `tieLabel`: вид «Без НДС» — «та же цена»; «С НДС» и `shown` 0,00 — «та же цена»; `shown` 0,01 и `null` — «та же цена
  без НДС»; `rank` больше 1 — `null`;
- одна известная ставка — «С НДС», две — «Без НДС»; `vat` из адреса сильнее;
- порядок строк: по месту, ниже КП без ставки, ниже «Нет КП на этапе N»;
- 0,0 % цвета не имеет; при базе ≤ 0 — рубли, при разных ставках в виде «С НДС» — «—» с причиной;
- `lockReason` — вся таблица дизайна §7 для обеих отметок и для двух сразу; для закрытой нет совета «снимите отметку»;
- у сотрудника действий администратора нет, остальное видно;
- «Отметить победителем» шлёт команду только после подтверждения; окно называет место, а без ставки — причину;
- окно привязки: сумма — `base_total_including_vat` договора, от КП не зависит; «итог недоступен»; нет подходящих;
- `our-class`: пока грузится — столбец на месте, таблица видна; отказ — «не удалось посчитать» и «Повторить»; причина —
  под таблицей, столбца нет;
- выбор для свода: флажок только у участника с двумя и более КП; имя отмечает все; другой участник начинает заново;
  после замены файла исчезнувшее КП уходит из выбора;
- `?round=` и `?unallocated=` работают как прежде; панель загрузки и история на странице;
- **создание договора из отметки:** `TenderVerdict` открывает `ContractFormDialog` с `fromAward`, где `objectId` и
  `workType` — из карточки тендера, а не из её класса; после `onCreated` открывается `/contracts/{id}`. Оба теста
  `WinnerBanner.test.tsx` об этом переносятся;
- **все сценарии удаляемых тестов переносятся до удаления файла:** 16 из `WinnerBanner.test.tsx` и 15 из
  `OfferGrid.test.tsx`. Поведение не меняется; ожидания вида и места меняются только у тех, что назвал дизайн: рамка
  «не заключён», подсказка без отметки, сумма плашки, выравнивание столбцов, место меню — у участника, а не в ячейке.
  Исполнитель прилагает таблицу «прежний тест → новый»; строки без нового теста задачу не закрывают;
- `/tenders/N` и `/tenders/N/summary` — широкие страницы, `/tenders` — обычная.

**Имена**
- Заводятся: всё из «Производит», `AwardDialog`, `TenderHeader`, `TenderVerdict` (компонент), `BiddingTable`.
- Существуют, проверено `grep`-ом: всё из «Потребляет».

**Проверка**
- `npx vitest --run src/components/tenders src/pages/tenders/TenderCardPage.test.tsx src/lib/moneyUnit.test.ts
  src/components/layout`: до — 150 (108 в `components/tenders`, 42 на странице) плюс `layout`, после — не меньше чем
  на 30 больше.
- `tsc`, линтер. Снимки рядом с макетом: 1280, 1440, 1920 px, обе темы.

### Task 6: карточка — схема и файл этапа

**Files**
- Create: `frontend/src/components/tenders/{BiddingScheme,RoundFile}.tsx`, `schemeGeometry.ts`, по тесту на каждый
- Edit: `BiddingTable.tsx`, `TenderCardPage.tsx`, `RoundUploadPanel.tsx`
- Delete: `BaselineStatus.tsx` с тестом
- Test: `RoundUploadPanel.test.tsx`, `TenderCardPage.test.tsx`

**Interfaces**
- Потребляет: `warning_groups` (задача 4), `useTenderOurClass`, `lockReason`, `ParticipantBadge`, `scaleRange`,
  `stackLevels`, `useRoundImportJobs`, `useImportJob` (существуют).
- Производит:

```ts
export interface SchemeStation { roundId: number; x: number }
export interface SchemeLine {
  packageId: number; no: number; points: { roundId: number; x: number; y: number }[]; endsEarly: boolean
}
export interface SchemeLayout {
  lines: SchemeLine[]; labels: { packageId: number; y: number }[]
  classLine: { x: number; y: number }[] | null
}
export function layoutScheme(card: TenderCard, ourClass: TenderOurClass | undefined,
  stations: readonly SchemeStation[], height: number): SchemeLayout
```

**Утверждения**
- выше — дороже; сравнение по нетто, переключатель НДС схему не меняет;
- КП без ставки точки не имеет; пропущенный этап линия проходит без станции; у выбывшего `endsEarly`;
- подписи имён не ближе наименьшего шага и стоят в порядке цен; все суммы равны — без `NaN`;
- один этап или `scheme=off` — схемы нет, таблица та же; отметка в адресе переживает перезагрузку;
- у схемы одно описание для чтения с экрана, линии в обход `Tab` не попадают;
- наведение на строку, линию и имя выделяет одного участника; без наведения — победитель или самый дешёвый;
- «Файл этапа»: группы в порядке ответа, «повторяется N раз» при `count` больше 1; без замечаний кнопки нет;
- четыре состояния расчётной стоимости, распознавание строк и история загрузок на месте; 4 сценария
  `BaselineStatus.test.tsx` проходят на `RoundFile`;
- первый файл загружает сотрудник, замену — администратор; при отметке причина запрета из `lockReason`;
- ход загрузки, отказ, повторный файл, «состав изменён» и вопрос о замене работают: 8 сценариев
  `RoundUploadPanel.test.tsx` проходят.

**Имена**
- Заводятся: всё из «Производит», `BiddingScheme`, `RoundFile`.
- Существуют, проверено `grep`-ом: всё из «Потребляет».

**Проверка**
- `npx vitest --run src/components/tenders src/pages/tenders/TenderCardPage.test.tsx`: после — не меньше чем на 18
  больше, чем после задачи 5.
- Стенд ветки: станция не дальше 1 px от середины своего столбца на 1280, 1440 и 1920 px и после смены ширины окна;
  таблица при появлении схемы не сдвигается.
- Нажаты все кнопки карточки в обеих ролях; снимки рядом с макетом, обе темы.

### Task 7: экран свода, документы, приёмка

**Files**
- Create: `frontend/src/pages/tenders/summary/{SummaryPicker,SummaryOutcome}.tsx`, `summaryModel.ts`, по тесту на
  каждый; `docs/devlog/2026-12-27-tender-card.md`
- Edit: `StageSummaryPage.tsx`, `StageSummaryTable.tsx`, `SummaryCell.tsx`, `PositionCell.tsx`,
  `PositionDrilldown.tsx`, `cellCopy.ts`, `cellLayout.ts`, `docs/reference/{money-axes,screens}.md`,
  `docs/TECH_DEBT.md`
- Test: тесты папки `summary`

**Interfaces**
- Потребляет: форма свода (задача 3), `VatView`, `rowUnit`, `deltaUnit`, `formatInUnit` (задача 5), `useTender`,
  `useStageSummary`, `useStagePositions`, `UnallocatedSheet` (существуют).
- Производит:

```ts
export function topContributions(summary: StageSummary): { down: StageSummaryRow[]; up: StageSummaryRow[] }
export function isChangedRow(row: StageSummaryRow): boolean
export function orderedArticles(summary: StageSummary, order: "catalog" | "contribution"): StageSummaryRow[]
```

**Утверждения**
- из спеки §8 «Экраны» всё, что относится к своду; тексты и состояния — дизайн §4;
- меньше двух КП в адресе — выбор и «Отметьте хотя бы два этапа», запроса свода нет;
- последний второй этап снять нельзя; невыбранный этап стоит на линии с суммой и «не в своде»;
- смена участника переписывает `offers` на все его КП со сметой; участник с одним КП недоступен с причиной;
- прежние данные под серым слоем до ответа; адрес меняется с `replace`;
- «С НДС» недоступно, когда `display.shown_available` ложно, причина — из `display.reason`; ставка неизвестного этапа в
  подписи не участвует;
- выбраны два этапа по 22 %, а у невыбранного этапа и у другого участника 20 %: «С НДС» доступно; после отметки этапа с
  20 % — недоступно, а `vat=gross` в адресе показывает «Без НДС» с причиной;
- `topContributions`: не больше трёх в каждую сторону, нулевых и непосчитанных нет; нажатие ведёт к строке;
- `isChangedRow`: 10 → 12 → 10 — да, хотя вклад нулевой; 10 → 10 → 10 — нет; «появилась», «вернулась», «снято», «нет в
  файле» — да;
- порядок по вкладу: по модулю, статьи без вклада внизу, «Без статьи» последняя в обоих порядках; `order` и `changed` в
  адресе;
- остаток под таблицей с причиной и суммой «Без статьи»; при `0.00` строки нет;
- сверка с файлом: три состояния, подпись «в суммах файла, с НДС» в любом виде;
- единица своя у каждой строки и общая на её этапы;
- 72 сценария `StageSummaryTable.test.tsx` и 28 `StageSummaryPage.test.tsx` остаются: меняются только ожидания вида,
  который назвал дизайн §4; таблица «прежний тест → новый» прилагается, строк без нового теста нет;
- 1100 px, три этапа: контейнер таблицы не прокручивается; пять этапов: прокручивается таблица с закреплённой первой
  колонкой, страница — нет;
- документы: `money-axes.md` §5–6 и `screens.md` §8 описывают новое состояние, долг №25 закрыт;
- приёмка дизайна §9 пройдена по пунктам, результат каждого — в devlog, непроверенное названо.

**Имена**
- Заводятся: всё из «Производит», `SummaryPicker`, `SummaryOutcome`.
- Существуют, проверено `grep`-ом: всё из «Потребляет», `StageSummaryRow`.

**Проверка**
- `npx vitest --run src/pages/tenders/summary`: до — не меньше 142, после — не меньше чем на 20 больше.
- `python scripts/check_agents_index.py`.
- Стенд ветки с копией базы: функции дизайна §7 нажаты по списку в обеих ролях и темах; снимки рядом с макетом на
  1280, 1440, 1920 и 1100 px. Числа карточки сверены с прежними на всех тендерах: где файл сходится со статьями, суммы
  равны; где нет, расхождение подписано.
- Весь CI зелёный на последнем коммите.

## Команды проверки

- По задаче — в самой задаче.
- По фиче целиком — backend-tests и frontend-tests в CI на последнем коммите и прогон на стенде ветки. После этого —
  остановка: черновик снимается и PR мержится только по слову пользователя.
