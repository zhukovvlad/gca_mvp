# Devlog: «Сумма договора из сметы» (п. 12а карты)

**Дизайн:** [`docs/superpowers/design/2026-12-03-contract-amount-from-estimate.md`](../superpowers/design/2026-12-03-contract-amount-from-estimate.md)
**Спека:** [`docs/superpowers/specs/2026-12-03-contract-amount-from-estimate-design.md`](../superpowers/specs/2026-12-03-contract-amount-from-estimate-design.md)
**План:** [`docs/superpowers/plans/2026-12-03-contract-amount-from-estimate.md`](../superpowers/plans/2026-12-03-contract-amount-from-estimate.md)
**Ветка:** `feat/contract-amount-from-estimate`, PR #121 · **Миграция `0035` (данные)** · **ревизия `AGENTS.md` §3**

## Что сделано

Сумма договора (`contracts.total_amount`) у договора с базовой сметой, дающей итог, равна «Итого с
НДС» сметы с пересчётом НДС. Её пишут импорт базовой сметы (и копии КП победителя) и правка ставок
НДС; ручная правка при итоге — `409`. Смета без итога или с отрицательным итогом оставляет сумму
ручной.

- **Правило** (задача 1). `crud/contract_amount.py`: `estimate_amount` — чтение по спеке §2.1
  (единогласие итогов, база — поправка или единогласная заявленная ставка, пересчёт до копеек
  `ROUND_HALF_UP` только при `RESTATED`, отрицательный — `negative_total`);
  `lock_contract_for_amount` — `FOR NO KEY UPDATE [NOWAIT]` с перечитыванием;
  `apply_estimate_amount` — замок, затем правило, запись при отличии. Функция `_vat_rate` паспорта
  переехала в `crud/estimate_totals.estimate_declared_vat_rate` без изменения тела. Карточка
  договора отдаёт `total_amount_source`.
- **Пути записи** (задача 2). Финал импорта базовой сметы договора зовёт `apply_estimate_amount`
  прямо перед `finalize_done`; `set_vat_rates` на базовой смете договора берёт договор `NOWAIT`, а
  при занятом договоре отвечает `409 contract_busy`, и ставки откатываются вместе с суммой;
  `update_contract` с `total_amount` берёт договор `FOR NO KEY UPDATE` и после замка отказывает
  `409 contract_amount_from_estimate`. Помощники гонок переехали в `tests/race_helpers.py`.
- **Миграция `0035`** (задача 3). Правило §2.1 повторено SQL и `Decimal` без импорта кода
  приложения; строка `WARNING` на каждое изменение и на пропуск отрицательного итога; `downgrade`
  пуст.
- **Фронт** (задача 4). При `state = estimate` поле «Сумма договора» в правке только для чтения, а
  `PATCH` ключа `total_amount` не несёт. Подписи спеки §5 стоят в форме и под суммой карточки
  (`contractAmountCopy.ts`). Правка НДС перечитывает договоры и карточки объектов, завершённый
  импорт задания с `contract_id` — договоры.
- **Документы.** `AGENTS.md` §3 и ревизия (прежняя врезка — в `docs/AGENTS-revisions.md`),
  `docs/reference/schema.md` (смысл `total_amount`), `docs/reference/screens.md` (форма и карточка),
  карта (п. 12 сделан, вопрос о классе снят, п. 12а), долг №77.

Тесты: `test_contract_amount_rule.py` — 25, `test_contract_amount_writes.py` — 23,
`test_contract_amount_race.py` — 10, `test_contract_amount_migration.py` — 4; фронт — форма 74
(было 65), карточка 61 (56), `queries.test.tsx` 36 (31), `contractAmountCopy.test.ts` 14.

## Критерий 14: миграция на копии стенда

`pg_dump gca_dev` → `gca_devcopy`, подъём `0034 → 0035`. Договоры названы буквами (репозиторий
публичный), суммы не приводятся.

| Договор | Было | Стало |
|---|---|---|
| А (смета 20 % → цель 22 %) | итог с пересчётом | без изменений, строки журнала нет |
| Б | ручная сумма на 8,3 % выше итога | итог сметы |
| В | ручная сумма на 2,0 % ниже итога | итог сметы |
| Г (из КП победителя) | суммы нет | итог сметы |
| Д | итог, округлённый до рубля (расхождение 0,28) | итог до копейки |
| Е | итог, округлённый до рубля (расхождение 0,04) | итог до копейки |
| ещё три | итог до копейки | без изменений |

Журнал: 5 строк `WARNING`, по одной на Б, В, Г, Д, Е. После подъёма все 9 договоров совпали с
`estimate_amount` приложения. Повторный подъём после отката прошёл без строк журнала.

**Отступление от ожидания.** Спека ждала изменения ровно у Б, В и Г. Договоры Д и Е тоже
изменились: ручная сумма там — итог сметы, округлённый до рубля. Дизайн считал их совпавшими
(«у одного — с точностью до копеек»). Миграция не менялась: правило §2.1/§7 («сумма = итог, где
отличается») обязывает. Если оставить рублёвую сумму при запертом поле, сумма будет не по правилу,
и первый же пересчёт НДС или импорт её всё равно перепишет. Критерий 14 спеки уточнён той же
веткой. Решение о выкатке — за пользователем.

## Снятия защит

Снятия делал оркестратор в копии дерева (`git archive` в рабочую папку сессии, база `gca_mut_test`).
Каждое снятие уронило названный тест.

| Снятие | Упал |
|---|---|
| `estimate_amount` без проверки знака | `test_negative_total_is_refused`, `test_apply_keeps_amount_without_usable_total[totals1]`; через импорт и НДС — `test_import_with_negative_total_…`, `test_vat_edit_on_a_negative_total_…` |
| пересчёт без `quantize_money` | `test_restate_from_fractional_base_is_rounded_to_kopecks` |
| округление и без пересчёта | `test_single_total_without_rates_is_taken_verbatim`, `test_override_base_without_target_keeps_file_total` |
| замок без `key_share` | `test_lock_compiles_to_for_no_key_update`; гонка критерия 11 `test_uncommitted_estimate_insert_does_not_block_the_manual_edit` |
| `lock_contract_for_amount` простым `select` / без `populate_existing` | `test_lock_executes_for_no_key_update[False/True]`, `test_lock_rereads_contract_changed_behind_identity_map` |
| `update_contract` проверяет итог до замка | `test_import_first_then_manual_edit_waits_and_is_refused` |
| `update_contract` с суммой без `lock_contract_for_amount` | `test_import_first_then_manual_edit_waits_and_is_refused` |
| `set_vat_rates` без `nowait` | `test_manual_edit_first_then_vat_edit_is_busy_at_once`, `test_delete_first_then_vat_edit_is_busy_at_once_and_delete_passes` |
| конвейер пишет сумму и для ДС | `test_amendment_import_does_not_touch_the_amount` (сцена 50 / 100 / 300) |
| `0035` без пропуска отрицательного итога | три теста миграции (подъём падает на `ck_contracts_total_amount_non_negative`) |
| `0035` складывает итоги вместо единогласия | `test_contracts_follow_the_rule_and_changes_are_logged` (два лота по 100) |
| `0035` с `ROUND_HALF_EVEN` / с округлением без пересчёта | `test_contracts_follow_the_rule_and_changes_are_logged` |
| `handleSubmit` кладёт `total_amount` при `estimate` | «estimate: правка подписанта уходит без ключа total_amount» |
| `useImportJob` инвалидирует по `ownerRef.contractId` | «done, у задания contract_id, ownerRef = { objectId }» |
| смена номера вместе с суммой без сильного замка (ревью Codex) | `test_manual_edit_with_new_number_waits_for_uncommitted_import_without_deadlock` — `DeadlockDetected` |
| запертое поле показывает значение формы (ревью Codex) | «правка открыта до импорта: договор перерисован со state estimate — поле показывает сумму сметы, черновик подписанта цел» |
| номер сверяется по чтению до замка (ревью zhukovvlad) | `test_manual_edit_with_number_renamed_in_window_before_the_lock_does_not_deadlock` |
| переход к сильному замку усилением, без отката точки сохранения | оба теста «новый номер» и «переименование в окне» |
| черновик суммы не следует за договором (ревью zhukovvlad) | «сумма сменилась под замком, потом замок снят: поле и тело запроса несут актуальную сумму, не открывшую» |

## Отступления от плана и найденное по ходу

- **CI на задаче 1 упал** на двух тестах тендерного контура, которые сверяют точный набор ключей
  карточки договора (`test_tender_award_api.py`, `test_tender_award_contract_side.py`). Новый ключ
  `total_amount_source` в план не попал. Тесты починены отдельным коммитом.
- **Ревью задач 1 и 3 дописало тесты.** Без этих тестов снятия округления не были бы видны:
  1. Итоги `1000.00` и `500.50` уже имели два знака, поэтому снятие «округлять всегда» ничего не
     роняло.
  2. Тест миграции сравнивал `Decimal` по числу, а журнал — по подстроке, поэтому не замечал
     округления и `HALF_EVEN`.

  Теперь суммы сравниваются строкой. Добавлены сцены «цель = база», «ставка 0 на границе .xx5»,
  `Infinity` и «смета без предложений».
- **Формула в спеке §7** записана в порядке `restate_gross` (`× 100 / (100 + база)`, затем
  `× (100 + цель) / 100`): на границе копейки порядок операций важен.
- **Итоговое ревью Codex** нашло два P2, оба подтвердились:
  1. **Deadlock при смене номера.** Ручная правка с суммой и новым номером договора брала
     `FOR NO KEY UPDATE`. `UPDATE` колонки уникального индекса `uq_contracts_contract_number`
     поднимает замок строки до `FOR UPDATE` и упирается в `FOR KEY SHARE` неоконченного импорта, а
     импорт ждёт замок правки — deadlock. Теперь при смене номера договор берётся `FOR UPDATE`
     сразу; спека §3.4 дополнена.
  2. **Устаревшая сумма в форме.** Запертое поле показывало сумму, скопированную при открытии
     формы, а не актуальную сумму договора.

  Ревью zhukovvlad на af8afb4 нашло ещё два P2:
  1. **Номер читался до замка.** Переименование в окне между этим чтением и замком возвращало тот
     же deadlock. Теперь договор берётся `FOR NO KEY UPDATE` в точке сохранения, и номер
     сверяется под замком. Если номер меняется, точка сохранения откатывается (слабый замок
     снимается) и берётся `FOR UPDATE`.
  2. **Устаревший черновик суммы.** При выходе из запертого режима форма возвращала сумму на момент
     открытия. Теперь черновик следует за суммой договора, пока поле заперто.

  Грабля «`UPDATE` колонки уникального индекса сам поднимает замок» — родственница пункта
  `docs/pitfalls/db.md` про неявный `FOR KEY SHARE`. Сама она дефекта в `main` не дала, поэтому
  отдельным пунктом не заводится.
- **Исполнители не коммитили** — коммитил оркестратор (слово пользователя в стартовом задании).

## Тронутые области и прочитанные грабли

Области: БД (замки, данные-миграция), бэкенд (деньги, `Decimal`), фронт (форма, карточка,
инвалидации). Прочитаны `docs/pitfalls/db.md` (`with_for_update(key_share=True)` — это `FOR NO KEY
UPDATE`; ожидание проверяется `pg_blocking_pids()` и текстом запроса), `docs/pitfalls/backend.md`,
`docs/pitfalls/frontend.md`.

## Отложено

Долг №77: «непосредственно перед `finalize_done`» держится ревью кода, а не тестом. Миграция читает
все предложения базы, а не только смет договоров. При равных итогах с разным масштабом берётся любой.
