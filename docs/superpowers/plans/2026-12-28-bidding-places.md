# План: место по цене и правая часть схемы торга

**Спека:** [`docs/superpowers/specs/2026-12-28-bidding-places-design.md`](../specs/2026-12-28-bidding-places-design.md)
**Ветка:** `feat/bidding-places`

## Global Constraints

- Места считает только сервер. Прежние поля ответов не меняются, миграций нет, права ролей не меняются.
- Ни одна функция «Хода торга» не теряется: меню этапов и участников, метки, выбор для свода, вид НДС.
- Компоненты — shadcn/ui, новых токенов цвета нет, обе темы.
- Репозиторий публичный: в тестах — вымышленные данные. Снимки стенда — только в `tasks/`.
- Проверки по риску (решение пользователя 28.10.2026, отступление от `docs/process/implementation.md`): снятия — только
  у правила места; фронт принимается тестами и снимком рядом с макетом. Полный набор — CI.

## Структура файлов

- Сервер: `services/price_rank.py` (новый), `services/tender_card.py`, `crud/our_price.py`.
- Фронт: `ui-domain/{ParticipantBadge,AnalogRail,ContractLine}.tsx`, `components/tenders/{BiddingTable,BiddingScheme,
  TenderVerdict,AwardDialog}.tsx`, `ui-domain/stagePlace.ts` (новый), `components/tenders/{schemeGeometry,biddingModel,tenderCopy}.ts`,
  `pages/tenders/our-price/{OurPriceOfferPage,ArticlesMatrix,ParticipantsTable,VerdictCard,LineSheet}.tsx`,
  `pages/tenders/summary/SummaryPicker.tsx`, `types/domain.ts`, `test/fixtures.ts`.

## Решения плана, которых нет в спеке

- `ParticipantBadge` получает `no` (цвет) и `place` (`StagePlace`); `as="ring"` знака не печатает.
- Задачи 1 и 2 идут одновременно: файлы не пересекаются, общий контракт — типы и кружок — заводится до них.

## Задачи

### Task 1: место на сервере и экраны «против нашей цены»

**Files**
- Create: `backend/services/price_rank.py`
- Edit: `backend/services/tender_card.py`, `backend/crud/our_price.py`, экраны `our-price/`, `AnalogRail`, `ContractLine`
- Test: `backend/tests/unit/test_price_rank.py`, `backend/tests/unit/test_tender_card.py`,
  `backend/tests/integration/test_tender_card_money.py`, тесты тронутых экранов

**Interfaces**

```python
def price_ranks(nets: Mapping[K, Decimal | None]) -> dict[K, int]
```

До обеих задач заводится общее — `ui-domain/stagePlace.ts`:

```ts
interface StagePlace { stageNo: number; ranked: number; rank: number | null; hasOffer: boolean }
function placeSign(place: StagePlace): string
function placeText(place: StagePlace): string
```

**Утверждения**
- равные до копейки суммы получают одно место, следующее место пропускается; разница в копейку места разводит;
- `None` места не имеет и чужих мест не сдвигает;
- `cells[].rank` есть на каждом этапе; на последнем этапе с КП он равен `final.rank`;
- место КП на карточке, экране этапа и в разборе совпадает на одном наборе данных;
- кольцо на шкалах договоров знака не печатает.

**Имена**
- Заводятся: `price_ranks`. Существуют: `money_pair`, `compute_tender_card`, `_round_offer_view`, `_participant_view`.

**Проверка**
`pytest tests/unit/test_price_rank.py tests/unit/test_tender_card.py tests/integration/test_tender_card_money.py`;
Vitest по `our-price` и `ui-domain`. До задачи файла `test_price_rank.py` нет, остальные зелёные.

### Task 2: схема и таблица «Хода торга»

**Files**
- Edit: `components/tenders/` из списка выше, `SummaryPicker.tsx`
- Test: `BiddingScheme.test.tsx`, `BiddingTable.test.tsx`, `schemeGeometry.test.ts`, `biddingModel.test.ts`,
  `TenderVerdict.test.tsx`, `AwardDialog.test.tsx`, `SummaryPicker.test.tsx`

**Interfaces**

```ts
function placeOf(card: TenderCard, packageId: number, roundId?: number): StagePlace
```

**Утверждения**
- со схемой заголовки итогов стоят под ней и названы один раз; без схемы — в шапке;
- у имени справа места по всем этапам до последнего с КП; на узкой таблице их нет, имена остаются;
- этап без файла столбика мест не даёт и место в кружке не меняет;
- выбывший подписан именем; имена и суммы не пересекаются друг с другом, сумма — и с чужими линиями;
- щелчок закрепляет выделение, второй снимает; фокус в строке выделяет линию.

**Имена**
- Заводится: `placeOf`. Существуют: `rankedRound`, `layoutScheme`, `schemeHeight`, `SchemeHover`.

**Проверка**
Vitest по `src/components/tenders` и `src/pages/tenders/summary`, `tsc`, снимки стенда рядом с макетом: пять тендеров,
обе темы, ширины 390, 900, 1280, 1700, 1920.
