**Когда читать:** сверяешься с устройством схемы БД: таблицы и FK, идентичность входного написания в каталоге, семантический контур (семьи и контексты), нормативы, служебные поля импорта, очередь семантических предложений, варианты работ и схемы параметров семей, решения по строкам КП и отправленные файлы, цепочки разделов, признак «можно отпустить» и цели строк.

## 1. Доменный контур

```
rate_classes                 # классы объектов (справочник)

objects                      # из tenders-go + rate_class_id bigint NULL → rate_classes
                             #   ON DELETE RESTRICT; ЕДИНСТВЕННОЕ место класса (с 0033/0034): у объекта
                             #   любого договора и тендера класс обязателен (держат команды, не колонка);
                             #   смена класса объекта меняет сравнения прошлых договоров
contractors                  # из tenders-go

contracts                    # договор ГП
  id, object_id NOT NULL → objects
  contractor_id NOT NULL → contractors
  # класса у договора нет (колонка удалена в 0034): класс — objects.rate_class_id через object_id
  contract_number, title, signer, signed_date date NOT NULL, total_amount numeric, notes
  # signed_date обязателен: это фолбэк даты сравнения с нормативом (AGENTS.md §4), обе даты
  # не могут быть NULL одновременно
  # total_amount — «Итого с НДС» базовой сметы (amendment_no IS NULL) по правилу единогласия, с
  #   пересчётом НДС сметы (до копеек только при пересчёте), пока смета даёт неотрицательный итог;
  #   пишут импорт базовой сметы и правка ставок НДС (crud/contract_amount.py), ручная правка — 409
  #   contract_amount_from_estimate. Нет сметы, нет итога или он отрицательный — сумма ручная
  #   (прежнее значение остаётся). С 0035 (данные) существующие договоры приведены к правилу.
  #   Спека «Сумма договора из сметы», разделы 2 и 3.
  UNIQUE (contract_number)
  tender_award_id bigint NULL          # с 0020: основание «по тендеру» (спека Б2 §2.2)
  UNIQUE (tender_award_id), UNIQUE (id, tender_award_id)
  FK (tender_award_id, object_id, contractor_id)
    → tender_awards(id, object_id, contractor_id)   # fk_contracts_tender_award; NO ACTION

estimates                    # смета (бывш. tenders); 1 договор : N смет
  id, contract_id NULL → contracts   # с 0015 (тендерный контур) — один из трёх
                                     #   владельцев, см. блок ниже: contract_id | offer_id | round_id
  amendment_no int NULL      # NULL = исходная смета, иначе номер доп. соглашения; только у contract_id
  title, data_prepared_on_date date
  import_job_id → import_jobs
  UNIQUE NULLS NOT DISTINCT (contract_id, amendment_no)   # PG16
  source_award_id bigint NULL          # с 0020: смета — копия КП отметки основания договора
  UNIQUE (id, offer_id)                # цель ключа отметки на КП
  CHECK ck_estimates_source_award: source_award_id IS NULL
    OR (contract_id IS NOT NULL AND amendment_no IS NULL)
  FK (contract_id, source_award_id) → contracts(id, tender_award_id)   # fk_estimates_source_award

tenders / tender_rounds / offer_packages / offers    # тендерный контур (спека 2026-08-26)
  # offers — ячейка решётки «раунд × участник»; составные FK с продублированным
  # tender_id держат раунд и участника в одном тендере структурно.
estimates: contract_id NULL | offer_id NULL | round_id NULL — РОВНО ОДИН (CHECK);
  # round_id на смете = baseline раунда. uq_estimates_contract_amendment — частичный.
proposals.contractor_id NULL у baseline (CHECK против is_baseline).
position_items.deviation_from_baseline_cost: у смет договора NULL; у offer-смет — из файла (§2.10).
estimate_raw_data — ПРОЕКЦИЯ разобранного JSON под смету; точный результат разбора файла —
  import_jobs.parsed_data + parser_version (три факта об одном файле, спека §2.3).
contractors.inn — канон, только ASCII-цифры (CHECK); одна canonicalize_inn().

tender_awards                # с 0020: отметки победителя; история не удаляется (спека Б2 §2.2)
  id bigint PK
  tender_id, object_id NOT NULL → tenders(id, object_id) ON DELETE CASCADE   # fk_tender_awards_tender
  offer_id, package_id NOT NULL → offers(id, tender_id, package_id)          # fk_tender_awards_offer
  contractor_id NOT NULL → offer_packages(id, contractor_id)    # fk_tender_awards_package
  estimate_id NOT NULL → estimates(id, offer_id)                # fk_tender_awards_kp_estimate: КП решения
  kp_inn text NOT NULL       # ИНН блока КП в файле этапа; CHECK kp_inn ~ '^[0-9]+$'
  awarded_at timestamptz NOT NULL DEFAULT now(), awarded_by integer NOT NULL → users RESTRICT
  not_concluded_on date, not_concluded_note text, not_concluded_by → users RESTRICT,
    not_concluded_at timestamptz      # «договор не заключён»: все NULL либо on/by/at заданы
                                      #   (ck_tender_awards_not_concluded); note — без пустой строки
  UNIQUE (id, object_id, contractor_id)
  UNIQUE INDEX uq_tender_awards_active (tender_id) WHERE not_concluded_on IS NULL
  # Ключи без явного ON DELETE — NO ACTION. uq_tenders_id_object (id, object_id),
  # uq_offer_packages_id_contractor (id, contractor_id), uq_offers_id_tender_package
  # (id, tender_id, package_id) — цели этих ключей. MATCH SIMPLE: при NULL в части
  # ключа он не проверяется, поэтому у source_award_id есть CHECK на contract_id.

estimate_raw_data
  estimate_id PK → estimates ON DELETE CASCADE
  raw_data jsonb NOT NULL    # проекция parsed_data под смету; точный результат разбора —
                             #   import_jobs.parsed_data + parser_version (см. выше)
  parser_version text NOT NULL
  created_at

lots / proposals / position_items
  # перенос из tenders-go. proposals — РОВНО ОДНО на лот (единственный подрядчик);
  # слой сохраняем: JSON парсера ложится 1:1, на proposal висят summary_lines и
  # additional_info. is_baseline — с 0015 опорное поле (не задел): у baseline-
  # proposal true и contractor_id NULL, у offer-proposal — наоборот
  # (CHECK ck_proposals_baseline_contractor), и тот же флаг ветвит импорт раунда.
  # position_items: quantity, suggested_quantity,
  #   unit_cost_{materials,works,indirect_costs,total}, total_cost_{...},
  #   is_chapter, chapter_ref_in_proposal, catalog_position_id NULL, unit_id,
  #   комментарии. deviation_from_baseline_cost — NULL у смет договора; у offer-смет — из файла.
```

## 2. Каталожный контур

```
catalog_positions
  standard_job_title text NOT NULL        # отображаемое название (человекочитаемое)
  normalized_job_title text NOT NULL      # НОВАЯ колонка: normalize(standard_job_title),
                                          # вычисляется в Python при insert/update
  unit_id NULL → units_of_measurement
  kind ('POSITION|HEADER|LOT_HEADER|TRASH|TO_REVIEW'), status,
  embedding vector(768) NULL, FTS по standard_job_title (из миграции 000002)
  # Нормализованная пара (normalized_job_title, unit_id) — с этой ревизии
  # идентичность ВХОДНОГО НАПИСАНИЯ и ключ каскада матчинга, а не идентичность
  # работы: она остаётся техническим носителем существующих матрицы и
  # нормативов (kind='POSITION') до фичи вариантов работ — идентичностью
  # СРАВНИМОЙ РАБОТЫ станет `work_variant.id`, но это принятое НАПРАВЛЕНИЕ, а
  # не факт этой ревизии, и таблица `work_variant` этой фичей не заводится.
  # Группировка вариантов одной работы идёт через контексты и семьи (раздел
  # «Семантический контур» ниже), а не через эту пару напрямую.
  # УНИКАЛЬНОСТЬ — по нормализованной паре, но в индексе от названия лежит
  # sha256 (миграция 0003, уточнение v6.3):
  #   UNIQUE (sha256(replace(normalized_job_title,'\','\\')::bytea),
  #           COALESCE(unit_id, -1))                                -- raw SQL
  # Причина: btree не индексирует значения длиннее 2704 байт, а в наименование
  # сметы попадают спецификации на килобайты (реальный файл — 5077 символов).
  # Идентичность написания по хэшу не изменилась: сравнение идёт по полному
  # тексту пары, каждая выборка по хэшу дополнена проверкой самой пары,
  # коллизия — явный отказ.
  # Обрезать название нельзя: две спецификации с общим началом — разные работы.
  # Обычного индекса по standard_job_title НЕТ: поиск в UI — ILIKE '%…%', его
  # btree не обслуживает (нужен был бы GIN pg_trgm, вне MVP).
  # Частичные индексы (WHERE kind = 'POSITION' и т.п.) — raw SQL через op.execute().
  # Матчинг и get-or-create TO_REVIEW работают по ТОЙ ЖЕ нормализованной паре,
  # что и matcher, — никаких вторых представлений строки.

matching_cache
  cache_key text PK           # sha256(norm_version || '|' || normalized_title || '|' || unit_norm)
                              # unit_norm = каноническое имя единицы после разрешения алиасов,
                              # '' если единицы нет. ЕДИНИЦА ОБЯЗАТЕЛЬНА В КЛЮЧЕ.
  norm_version smallint NOT NULL
  job_title_text text NOT NULL           # исходное название — нужно для перевыпуска ключей
  unit_text text                          # исходная единица — то же
  catalog_position_id NOT NULL → catalog_positions
  source text NOT NULL CHECK (source IN ('auto','manual'))
  expires_at timestamptz NULL
  # ПРАВИЛО TTL: source='auto' → expires_at = now()+30 дней, продлевается при hit;
  #             source='manual' (решение из Review) → expires_at = NULL, НЕ истекает.
  # Инкремент norm_version: миграция обязана перевыпустить ключи всех source='manual'
  # записей из (job_title_text, unit_text) новой нормализацией; 'auto' можно отбросить.

units_of_measurement          # слить с UnitOfMeasure + UnitAlias из udp-tenders;
                              # алиасы «м2»/«кв.м»/«м²» обязательны
```

## 3. Семантический контур

Шесть таблиц (`docs/superpowers/specs/2026-09-22-catalog-families-design.md`
§2.3): семьи работ, идемпотентная точка входа «строка × эффективная статья»,
устойчивый контекст с принятым семантическим решением, правила маршрутизации
корзины, явное членство позиции и журнал с ровно одним предметом.

```
work_families                 # семья: тип работы, объединяющий сравнимые варианты
  id, seed_key text NULL      # ключ строки seed; у ручных семей NULL
  title text NOT NULL, unit_id NULL → units_of_measurement
  definition text NULL        # обязательно для активации (CHECK)
  status ('draft|active|archived')
  created_by NULL → users     # NULL = заведено seed-командой (CHECK: автор ⟺ не seed)
  activated_by, activated_at, archived_at
  family_category_id NULL → family_categories ON DELETE RESTRICT   # 0021, раздел 8; CHECK-а «активна ⟹ категория» нет
  zone_required boolean NOT NULL DEFAULT false   # 0028: «зона обязательна» — подбор аналога держится зоны строки
  zone_required_changed_by NULL → users ON DELETE RESTRICT, zone_required_changed_at timestamptz NULL   # кто и когда сменил
  # CHECK ck_work_families_zone_required_author: автор задан ⟹ время задано; время без автора — запись стартового списка 0028
  # UNIQUE (seed_key) — NULL-ы различны, ручные семьи не сталкиваются
  # UNIQUE (lower(btrim(title)), COALESCE(unit_id,-1)) WHERE status='active' — raw SQL;
  #   имя семьи не ключ, но две АКТИВНЫЕ семьи с одним именем и единицей — ошибка оператора

context_buckets                # решений не несёт, только ключ группировки
  id, catalog_position_id NOT NULL → catalog_positions
  work_category_id NULL → work_categories
  # UNIQUE (catalog_position_id, COALESCE(work_category_id,-1)) — raw SQL;
  #   отсутствие статьи — своя корзина, одна на строку

catalog_contexts               # устойчивая группа с семантическим решением
  id, bucket_id NOT NULL → context_buckets, is_default boolean NOT NULL DEFAULT false
  work_family_id NULL → work_families, family_source ('manual|suggestion|auto_suggestion') NULL,
    family_by NULL → users, family_at NULL
    # происхождение семьи — ОДИН тотальный предикат из двух полных ветвей
    # (не пара равносильностей, `docs/pitfalls/db.md`); с 0019 источник `auto_suggestion`
    # (автопринятие) — без автора: `family_by IS NULL`
  # + колонки варианта и ожидающего назначения семьи (0019) — см. раздел 7 этого файла
  semantic_kind ('WORK|SYSTEM|UNKNOWN'), semantic_kind_source ('rule|manual'),
    semantic_kind_by NULL → users, semantic_kind_at NOT NULL
  name_role ('WORK|LOCATION_ONLY|GENERIC_WORK'), name_role_source ('rule|manual'),
    name_role_by NULL → users, name_role_at NOT NULL, place_dictionary_version smallint NOT NULL
  semantic_state ('SUGGESTED|CONFIRMED|NOT_APPLICABLE')   # РОВНО три значения
  comparability_reason ('insufficient_description') NULL, archived_at NULL
  # UNIQUE (bucket_id, id) — цель составных FK ниже
  # UNIQUE (bucket_id) WHERE is_default AND archived_at IS NULL — raw SQL;
  #   архивный контекст по умолчанию сосуществует с действующим

context_routing_rules          # упорядоченные правила корзины
  id, bucket_id NOT NULL → context_buckets ON DELETE CASCADE, ordinal int NOT NULL
  predicate jsonb NOT NULL, context_id bigint NOT NULL, created_by NOT NULL → users
  # составной FK (bucket_id, context_id) → catalog_contexts (bucket_id, id):
  #   правило не может указать на контекст чужой корзины
  # UNIQUE (bucket_id, ordinal)

context_members                # явное членство: позиция → контекст, ровно одно
  position_item_id PK → position_items ON DELETE CASCADE
  context_id, bucket_id (дубль под составной FK)
  membership_state ('CURRENT|STALE'), routed_by ('default|rule|manual')
  routing_rule_id NULL → context_routing_rules ON DELETE SET NULL
  conflict_at NULL, conflict_from_context_id NULL → catalog_contexts    # своя ось, не membership_state
  # составной FK (bucket_id, context_id) → catalog_contexts (bucket_id, id) ON DELETE RESTRICT
  # Index(context_id); частичные Index(context_id) WHERE membership_state='STALE'
  #   и WHERE conflict_at IS NOT NULL

semantic_events                 # журнал; предмет РОВНО ОДИН, состав закрыт
  id, context_id NULL → catalog_contexts, family_id NULL → work_families
  event_type text NOT NULL       # закрытый список: пятнадцать типов 0017 и шесть типов 0019 (раздел 7 этого файла)
  payload jsonb NOT NULL, actor_id NULL → users
  # CHECK num_nonnulls(context_id, family_id) = 1
  # CHECK предмет по ТИПУ — явное множество типов, а не префикс `family_%`
  # CHECK payload непуст
```

`ON DELETE RESTRICT` трижды подряд одной цепочкой
(`context_members.context_id` → `catalog_contexts.bucket_id` →
`context_buckets.catalog_position_id`) — снести принятое семантическое решение
мимоходом нельзя, слияние в Review обязано разобрать каждое звено явно.
`context_members.position_item_id` уходит `CASCADE` вместе со сметой; контекст
при этом не удаляется и не архивируется.

## 4. Нормативы

```
rate_standards
  id, catalog_position_id NOT NULL, rate_class_id NOT NULL
  standard_unit_rate numeric NOT NULL CHECK (standard_unit_rate > 0)
  valid_from date NOT NULL, valid_to date NULL      # период = [valid_from, valid_to)
  CHECK (valid_to IS NULL OR valid_to > valid_from)
  inflation_index numeric NULL, approved_by, approved_at, note
  # Запрет пересечений (btree_gist):
  #   EXCLUDE USING gist (catalog_position_id WITH =, rate_class_id WITH =,
  #                       daterange(valid_from, valid_to, '[)') WITH &&)
  #   NULL в valid_to даёт бесконечную верхнюю границу — COALESCE не нужен.
  # Переутверждение = UPDATE valid_to старой строки + INSERT новой. Историю не мутировать.
```

## 5. Служебное

```
import_jobs
  id, contract_id NULL, round_id NULL → tender_rounds   # с 0015 — два владельца
                                                         #   (CHECK: ровно один из двух)
  amendment_no int NULL      # только у contract_id; у round_id — NULL (CHECK)
  filename, file_key, file_sha256 text NOT NULL,
  status ('pending|parsing|importing|matching|done|error'), error_text,
  warnings jsonb NOT NULL DEFAULT '[]',
  counters (positions_total, matched_cache, matched_exact, matched_nonposition, to_review),
  parsed_data jsonb NULL, parser_version text NULL   # пара — вместе NULL либо вместе заданы (CHECK)
  estimates_created int NULL   # только у round_id; NULL либо > 0 (CHECK); число offer-смет
                                # этого job (AGENTS.md §5, «Для раунда тендера»)
  source_award_id bigint NULL → tender_awards ON DELETE SET NULL   # с 0020: задание — копия КП;
                                # CHECK: NULL либо contract_id NOT NULL и amendment_no NULL
  created_at, started_at, finished_at
  # Локи — два частичных уникальных индекса:
  #   uq_import_jobs_active_pair: UNIQUE (contract_id, COALESCE(amendment_no,-1))
  #     WHERE contract_id IS NOT NULL AND status NOT IN ('done','error')
  #   uq_import_jobs_active_round: UNIQUE (round_id)
  #     WHERE round_id IS NOT NULL AND status NOT IN ('done','error')
  # Блокируется одна ПАРА (contract_id, amendment_no) либо один round_id;
  # параллельный импорт РАЗНЫХ допсоглашений одного договора — разрешён.
```

## 6. Очередь семантических предложений

Пять таблиц (`docs/superpowers/specs/2026-09-28-semantic-suggestions-design.md`
§2.4), миграция `0018`: задание на семантическое предложение, попытка вызова
провайдера, само предложение, удержанная сверх потолка события пачка и
состояние исполнителя захвата (ровно одна строка). Миграция `0019` расширила
задание (вид, предмет, ключ), предложение (решения) и пачку (формат отпечатков):
строки ниже описывают форму после `0019`, детали новых колонок — в разделе 7 этого файла.

```
semantic_reconcile_batches     -- удержанная пачка сверх потолка события
  id, source ('import|operation|mass|unit_reask|config_reask')
  import_job_id NULL → import_jobs, unit_id NULL   # не FK — ось приоритезации
  held_fingerprints jsonb NOT NULL    # с 0019: [{kind, context_id, family_id, schema_id, request_hash}, …]
                                       #   (отсутствующий предмет — null), отсортирован по (kind, context_id or -1,
                                       #   family_id or -1, schema_id or -1, request_hash); до 0019 — пары
                                       #   [context_id, request_hash]. АУДИТ на момент удержания —
                                       #   исполнение сверки идёт по ТЕКУЩИМ отпечаткам, это поле не перезаписывается
  fingerprints_hash text NOT NULL, contexts_count int NOT NULL
  # fingerprints_hash — sha256(json.dumps(список, ensure_ascii=False, sort_keys=True,
  #   separators=(",", ":"))) отсортированного списка отпечатков; 0019 пересчитала хэши существующих пачек
  reserve_estimate_usd numeric NOT NULL, cached_estimate_usd numeric NOT NULL
  status ('held|approved|discarded'), decided_by NULL → users, decided_at NULL
  # CHECK (status='held') = (decided_by IS NULL); CHECK (status='held') = (decided_at IS NULL)
  # UNIQUE (fingerprints_hash) WHERE status='held' — raw SQL (RAW_SQL_INDEXES);
  #   тот же индекс — арбитр INSERT ... ON CONFLICT (fingerprints_hash) WHERE status='held'

semantic_jobs                   -- одно задание на (вид, предмет, тело запроса)
  id, context_id NULL → catalog_contexts ON DELETE RESTRICT, request_hash text NOT NULL
  # context_id NULL-able с 0019: пуст у вида `family_schema` (предмет — семья); вид и предмет — раздел 7 этого файла
  status ('pending|running|done|error|cancelled|privacy_hold')
  cancel_reason ('input_changed|not_applicable|privacy_declined|stale_hold') NULL
  retry_generation int NOT NULL DEFAULT 0, attempts_in_generation int NOT NULL DEFAULT 0
  next_attempt_at timestamptz NOT NULL DEFAULT now(), claim_token uuid NULL
  last_error_class text NULL
  result_suggestion_id NULL → family_suggestions ON DELETE SET NULL   # цикл FK, см. ниже
  privacy_matches jsonb NULL, privacy_released_matches jsonb NULL
  privacy_decided_by NULL → users, privacy_decided_at NULL
  unit_id NULL   # единица контекста, порядок захвата — не FK
  batch_id NULL → semantic_reconcile_batches ON DELETE SET NULL
  # Оси запроса для журнала, вне ключа, NOT NULL (задание всегда из отрендеренного запроса):
  prompt_version, model_requested, place_dictionary_version smallint,
  candidates_hash, prefix_hash, input_hash, response_schema_version, serialization_version
  created_at, updated_at
  # С 0019 ключ — raw SQL uq_semantic_jobs_subject_request_hash (раздел 7 этого файла); прежний
  #   UNIQUE (context_id, request_hash) снят. CHECK (status='cancelled') = (cancel_reason IS NOT NULL)
  # CHECK (status='running') = (claim_token IS NOT NULL)
  # CHECK status<>'privacy_hold' OR privacy_matches IS NOT NULL
  # INDEX (status, unit_id, next_attempt_at)

semantic_job_attempts            -- одна строка на вызов провайдера
  id, job_id NOT NULL → semantic_jobs ON DELETE CASCADE
  claim_token uuid NOT NULL, retry_generation int NOT NULL, started_at timestamptz NOT NULL
  # Известно ТОЛЬКО ПОСЛЕ завершения попытки — все NULL до этого момента:
  finished_at, outcome ('ok|transient_error|permanent_error|schema_error|lost_claim|budget_refused') NULL,
  #   budget_refused — 0026: провайдер отказал по деньгам (402/403), задание вернулось в pending
  #   без штрафа попытки; cost_usd — сумма выполненных порций (нет — 0, хоть одна неизвестна — NULL)
  error_class, error_text, raw_response, validation_error,
  actual_model, provider, prompt_tokens, completion_tokens, cache_write_tokens, cached_tokens
  reserve_usd numeric NOT NULL, cost_usd numeric NULL, reserve_exceeded bool NOT NULL DEFAULT false
  prefix_hash text NOT NULL, privacy_dictionary_hash text NOT NULL
  # INDEX (prefix_hash), INDEX (started_at)

family_suggestions               -- одна строка на каждый схемно-валидный ответ модели
  id, context_id NOT NULL → catalog_contexts ON DELETE RESTRICT
  job_id NOT NULL → semantic_jobs ON DELETE CASCADE, attempt_id NOT NULL → semantic_job_attempts
  request_hash text NOT NULL, candidates_hash text NOT NULL → family_candidate_snapshots ON DELETE RESTRICT
  #   fk_family_suggestions_snapshot (0038); столбец candidates_snapshot удалён — снимок хранится раз на отпечаток, раздел 19
  family_id NULL → work_families ON DELETE SET NULL     # NULL = «новая семья» (new_family_name заполнено)
  new_family_name NULL, confidence numeric NOT NULL, reason text NOT NULL
  is_published bool NOT NULL DEFAULT false
  unpublished_reason ('stale_fingerprint|lost_claim|context_not_applicable|rejected') NULL
  decision ('accepted|rejected|other_family|family_created|accepted_pending|auto_accepted|auto_pending|auto_superseded') NULL
  #   четыре последних решения — 0019, раздел 7 этого файла
  decided_by NULL → users, decided_at NULL, created_at
  # UNIQUE (context_id) WHERE is_published — raw SQL (RAW_SQL_INDEXES); не больше одного опубликованного на контекст
  # CHECK (decided_by IS NULL) = (decision IS NULL OR decision IN ('auto_accepted','auto_pending','auto_superseded'))
  #   — с 0019 у автоматических решений автора нет; CHECK (decision IS NULL) = (decided_at IS NULL)
  # CHECK NOT is_published OR unpublished_reason IS NULL

semantic_worker_state             -- РОВНО одна строка (id=1); флаг остановки захвата, не настройка
  id smallint PK CHECK (id=1), claim_paused bool NOT NULL DEFAULT false
  paused_reason NULL, paused_attempt_id NULL → semantic_job_attempts ON DELETE RESTRICT, paused_at NULL
  last_resumed_by NULL → users, last_resumed_at NULL
  # Пауза по времени до сброса лимита провайдера (0026):
  budget_paused_until timestamptz NULL, budget_pause_attempt_id NULL → semantic_job_attempts ON DELETE RESTRICT,
  budget_pause_source text NULL (limit_source отказа), budget_limit_usd numeric NULL, budget_spend_usd numeric NULL
  # CHECK срок, попытка и источник — все NULL или все заданы; CHECK суммы без срока не бывают.
  # Захват до срока не идёт; срок прошёл — поля обнуляет первый захват. Остановка (claim_paused)
  #   сильнее паузы: снимает её и не даёт её поставить. paused_reason — reserve_exceeded либо
  #   provider_credits | provider_budget_no_reset | provider_refusal_unknown (0026, отказ провайдера).
  # Остановлен ⟺ paused_reason/paused_attempt_id/paused_at заполнены ВСЕ три; идёт ⟺ все три пусты.
  # CHECK claim_paused = (paused_reason IS NOT NULL) — и так же для paused_attempt_id, paused_at
  # CHECK (last_resumed_by IS NULL) = (last_resumed_at IS NULL)
  # Миграция 0018 вставляет строку (id=1, claim_paused=false); tests/conftest.py
  #   пересоздаёт её после TRUNCATE доменных таблиц (_truncate_domain_tables) — без неё захват не работает.
```

**Цикл FK.** `semantic_jobs.result_suggestion_id` → `family_suggestions` и
`family_suggestions.job_id` → `semantic_jobs` ссылаются друг на друга; в
миграции обе таблицы создаются без первой FK, она добавляется отдельным
`op.create_foreign_key` после того, как обе таблицы существуют
(`use_alter=True` в `models.py`, чтобы не ловить `CircularDependencyError`
сортировки `Base.metadata`). `semantic_worker_state.paused_attempt_id` →
`semantic_job_attempts` цикла НЕ образует (`semantic_job_attempts` создана
раньше) и объявлена обычным inline FK, `ON DELETE RESTRICT` — `SET NULL`
здесь недостижим: единственный путь к NULL — `claim_paused=false`, где CHECK
уже требует его NULL, а при `claim_paused=true` CHECK запрещает NULL вовсе.

**Трёхзначная логика CHECK** (`docs/pitfalls/db.md`): каждая равносильность
выше безопасна, потому что колонки, стоящие голым равенством (`status`,
`claim_paused`, `is_published`), — `NOT NULL`; вторая сторона равносильности
всегда `IS [NOT] NULL` (булево, никогда `NULL`).

## 7. Варианты работ и схемы параметров семей

Шесть таблиц и расширение четырёх существующих (`docs/superpowers/specs/2026-10-02-catalog-variants-design.md`
§2.4), миграция `0019`. **Схема** семьи — параметры с закрытыми списками
значений (модель строит до трёх, человек держит до десяти активных), у схемы
есть версии; **вариант** — семья, версия схемы и набор значений; контекст
получает вариант и, отдельно, ожидающее назначение семьи. Миграция `0022`
(`docs/superpowers/specs/2026-10-19-catalog-parameters-design.md` §2.2) добавляет
к шести таблицам роль, вид значений, границы диапазона, значения не из списка,
частичный запрос и правку на месте — новые колонки помечены `0022` ниже.
**Ключ варианта** `values_key` строится только из активных главных параметров:
второстепенные и архивные параметры в него не входят.

```
family_parameter_schemas         -- версия схемы семьи
  id, family_id NOT NULL → work_families ON DELETE RESTRICT, version int NOT NULL
  status ('building|frozen|superseded|cancelled'), origin ('model|manual')
  job_id NULL → semantic_jobs ON DELETE SET NULL, frozen_by NULL → users ON DELETE RESTRICT
  created_at, frozen_at NULL, superseded_at NULL, cancelled_at NULL
  revision integer NOT NULL DEFAULT 0    # 0022: счётчик правок действующей версии на месте, +1 за каждую запись
  # UNIQUE (family_id, version); UNIQUE (id, family_id) — цель составного FK варианта
  # UNIQUE (family_id) WHERE status='frozen'   — raw SQL uq_family_parameter_schemas_frozen: одна текущая
  # UNIQUE (family_id) WHERE status='building' — raw SQL uq_family_parameter_schemas_building: одна пересборка
  # CHECK (status='cancelled') = (cancelled_at IS NOT NULL)
  # CHECK (status IN ('frozen','superseded')) = (frozen_at IS NOT NULL)   # supersede не стирает заморозку
  # CHECK (status='superseded') = (superseded_at IS NOT NULL)
  # CHECK (origin='manual') = (frozen_by IS NOT NULL)

family_parameters                -- параметр версии схемы
  id, schema_id NOT NULL → family_parameter_schemas ON DELETE CASCADE
  ordinal smallint NOT NULL, name text NOT NULL, name_norm text NOT NULL
  role text NOT NULL DEFAULT 'main'          # 0022: 'main|secondary'; вариант — только из активных главных
  value_kind text NOT NULL DEFAULT 'exact'   # 0022: 'exact|range'
  closed boolean NOT NULL DEFAULT false      # 0022: «только из списка»
  range_from numeric NULL, range_to numeric NULL, range_step numeric NULL   # 0022: границы и шаг диапазона
  origin text NOT NULL DEFAULT 'model'       # 0022: 'model|human' — чей параметр для пересборки
  archived_at timestamptz NULL               # 0022: убранный параметр архивируется, не удаляется
  # UNIQUE (schema_id, ordinal) — покрывает и архивные: номер в версии не используется повторно
  # CHECK ordinal BETWEEN 1 AND 100 (0022; предел «не больше 10 активных» держит сервис, не схема)
  # CHECK btrim(name) <> ''
  # CHECK role IN ('main','secondary'); CHECK value_kind IN ('exact','range'); CHECK origin IN ('model','human')
  # CK ck_family_parameters_range_shape — ОДИН тотальный предикат из двух полных ветвей: либо
  #   value_kind='exact' и три границы NULL, либо value_kind='range', три границы NOT NULL, range_step > 0,
  #   range_from < range_to, mod(range_to - range_from, range_step) = 0, (range_to - range_from) / range_step <= 28
  #   и closed. Ветвь range открывается атомом range_step IS NOT NULL: недостающая граница даёт false, не NULL
  # UNIQUE (id, schema_id) — цель составных FK значений варианта и контекста

family_parameter_values          -- значение закрытого списка; «не уточнено» — отсутствие значения, не пустая строка
  id, parameter_id NOT NULL → family_parameters ON DELETE CASCADE
  value text NOT NULL, value_norm text NOT NULL, origin ('schema|extension|manual')
  merged_into_id NULL, created_at
  range_lo numeric NULL, range_hi numeric NULL   # 0022: границы значения параметра-диапазона; lo пуст у «до …», hi — у «… и более»
  retired_at timestamptz NULL                    # 0022: ушло из списка без слияния; возвращается, а не заводится заново
  # CHECK range_lo IS NULL OR range_hi IS NULL OR range_lo < range_hi
  # CHECK retired_at IS NULL OR merged_into_id IS NULL
  # CHECK btrim(value) <> '' AND value_norm <> ''
  # UNIQUE (parameter_id, value_norm) — атомарное расширение списка
  # UNIQUE (id, parameter_id) — цель составных FK
  # FK (merged_into_id, parameter_id) → (id, parameter_id) ON DELETE RESTRICT — слияние только внутри параметра
  # CHECK merged_into_id IS NULL OR merged_into_id <> id

work_variants                    -- вариант: семья + версия схемы + набор значений
  id, family_id NOT NULL → work_families ON DELETE RESTRICT, schema_id NOT NULL
  values_key text NOT NULL       # «1=17|2=?|3=42» (ordinal=value_id, ? — пусто); для нулевой схемы — ''
  status ('active|archived'), merged_into_id NULL → work_variants ON DELETE RESTRICT
  created_at, archived_at NULL
  # FK (schema_id, family_id) → family_parameter_schemas (id, family_id)
  #   DEFERRABLE INITIALLY DEFERRED — отложен до commit (слияние семей меняет семью у вариантов и версий)
  # UNIQUE (schema_id, values_key) — одинаковый набор один вариант (и архивный тоже)
  # UNIQUE (id, family_id), UNIQUE (id, schema_id) — цели составных FK контекста и значений
  # CHECK (status='archived') = (archived_at IS NOT NULL); CHECK merged_into_id IS NULL OR status='archived'

work_variant_values              -- набор значений варианта построчно
  variant_id, schema_id, parameter_id NOT NULL, value_id NULL    # NULL = не уточнено
  # PK (variant_id, parameter_id)
  # FK (variant_id, schema_id) → work_variants (id, schema_id) ON DELETE CASCADE
  # FK (parameter_id, schema_id) → family_parameters (id, schema_id)       # параметр из схемы варианта
  # FK (value_id, parameter_id) → family_parameter_values (id, parameter_id)   # значение этого параметра

context_parameter_values         -- значения контекста по текущей версии схемы его семьи (состояние, не история)
  context_id NOT NULL → catalog_contexts ON DELETE RESTRICT, schema_id, parameter_id NOT NULL, value_id NULL
  source ('name|path|manual|path_conflict|none|off_list'), job_id NULL → semantic_jobs ON DELETE SET NULL, created_at
  off_list_text text NULL                  # 0022: текст значения не из списка (source = 'off_list')
  refresh_requested_at timestamptz NULL    # 0022: «уточняется» — значение ждёт перезапроса параметра
  # PK (context_id, parameter_id)
  # FK (parameter_id, schema_id) → family_parameters (id, schema_id)
  # FK (value_id, parameter_id) → family_parameter_values (id, parameter_id)
  # CHECK (value_id IS NULL) = (source IN ('path_conflict','none','off_list'))
  # CHECK (source = 'off_list') = (off_list_text IS NOT NULL)

catalog_contexts                 -- новые колонки (0019)
  work_variant_id NULL, variant_at NULL, variant_paths_hash NULL   # заголовок результата значений
  variant_split_hint ('path_conflict') NULL
  pending_family_id NULL → work_families ON DELETE RESTRICT
  pending_family_source ('manual|suggestion|auto_suggestion') NULL
  pending_suggestion_id NULL → family_suggestions ON DELETE RESTRICT, pending_by NULL → users ON DELETE RESTRICT
  pending_threshold numeric NULL, pending_at NULL
  # FK (work_variant_id, work_family_id) → work_variants (id, family_id) DEFERRABLE INITIALLY DEFERRED
  #   — семья варианта равна семье контекста; отложен до commit
  # CHECK work_variant_id IS NULL OR work_family_id IS NOT NULL   — закрывает MATCH SIMPLE: пара проверяется целиком
  # CHECK (work_variant_id IS NULL) = (variant_at IS NULL); то же для variant_paths_hash
  # CHECK variant_split_hint IS NULL OR work_variant_id IS NOT NULL
  # CK_CONTEXT_PENDING — ОДИН тотальный предикат из двух полных ветвей: либо все шесть pending_* пусты,
  #   либо заполнены family/source/at и (source='manual') = (by IS NOT NULL),
  #   (source<>'manual') = (suggestion_id IS NOT NULL), (source='auto_suggestion') = (threshold IS NOT NULL)

semantic_jobs                    -- новые колонки и ключ (0019)
  kind ('family_suggestion|family_schema|context_values') NOT NULL   # у ORM Python-умолчание family_suggestion,
                                                                      #   серверного умолчания нет
  family_id NULL → work_families ON DELETE RESTRICT, schema_id NULL → family_parameter_schemas ON DELETE RESTRICT
  paths_hash text NULL, context_id — NULL-able
  requested_ordinals smallint[] NULL   # 0022: номера параметров частичного запроса значений; в уникальный индекс не входит
  # CHECK requested_ordinals IS NULL OR kind = 'context_values'
  # CHECK (kind='family_schema') = (context_id IS NULL AND family_id IS NOT NULL)
  # CHECK (kind<>'family_schema') = (context_id IS NOT NULL)
  # CHECK (kind<>'family_suggestion') = (schema_id IS NOT NULL)   # схема: версия building; значения: текущая версия
  # CHECK result_suggestion_id IS NULL OR kind='family_suggestion'
  # UNIQUE (kind, COALESCE(context_id,-1), COALESCE(family_id,-1), COALESCE(schema_id,-1), request_hash)
  #   — raw SQL uq_semantic_jobs_subject_request_hash, заменил uq_semantic_jobs_context_request_hash;
  #   версия схемы — часть предмета (пересборка без смены имён даёт тот же request_hash)

family_suggestions               -- расширение (0019): четыре новых решения
  decision += accepted_pending (человек подтвердил, смена отложена ожиданием; decided_by NOT NULL),
    auto_accepted, auto_pending, auto_superseded (автоматические; decided_by IS NULL)
  # CHECK (decided_by IS NULL) = (decision IS NULL OR decision IN ('auto_accepted','auto_pending','auto_superseded'))

semantic_events                  -- расширение (0019): шесть типов
  # предмет контекст: context_variant_assigned, context_family_pending, context_not_work
  # предмет семья:    family_schema_frozen, family_schema_value_added, family_variants_merged
  # CK_EVENT_SUBJECT_BY_TYPE — по-прежнему явное множество типов; в него вошли три семейных

semantic_events                  -- расширение (0022): тип family_schema_edited
  # предмет семья: family_schema_edited — правка схемы на месте; в CK_EVENT_SUBJECT_BY_TYPE девять семейных типов
  # обязательные ключи payload (services/semantic_events.py, EVENT_REQUIRED_KEYS): schema_id, revision, changes,
  #   variants_before, variants_after, jobs_enqueued

semantic_reconcile_batches       -- формат held_fingerprints и хэша — раздел 6 этого файла
```

**Отложенных FK ровно два** (оба `DEFERRABLE INITIALLY DEFERRED`): контекст →
вариант и вариант → версия схемы. Слияние семей меняет семью у контекста,
варианта и версии схемы в одной транзакции, и ни один порядок немедленных
проверок её не проходит; перед `commit` оно ставит `SET CONSTRAINTS` двух
отложенных FK по имени в `IMMEDIATE` и тут же обратно в `DEFERRED`, чтобы нарушение всплыло в своей транзакции. Закоммиченное
состояние инвариант выдерживает всегда. Все прочие FK проверяются немедленно.

**Цикл FK.** `family_parameter_schemas.job_id` → `semantic_jobs`,
`semantic_jobs.schema_id` → `family_parameter_schemas` и
`catalog_contexts.pending_suggestion_id` → `family_suggestions` замыкают циклы
с таблицами очереди и контекстов. В миграции `job_id` объявлен inline в
`create_table` (`semantic_jobs` уже существует), а `semantic_jobs.schema_id` и
`catalog_contexts.pending_suggestion_id` добавляются отдельными
`op.create_foreign_key` после создания целевых таблиц. В `models.py` все три
FK объявлены с `use_alter=True`, чтобы сортировка метаданных не ловила цикл.

**Ничего не удаляется:** ссылки `RESTRICT`, кроме каскада версия → параметры →
значения (версия удаляется только в тесте), вариант → его значения и
`job_id → SET NULL`. Варианты и значения архивируются. `context_parameter_values`
— текущее состояние контекста, а не история: набор заменяется целиком и
удаляется при снятии семьи, «не работа» и глобальной пометке.

**`downgrade` отказывает при данных** в любом из десяти носителей: варианты,
версии схем, значения контекстов, контексты с вариантом, контексты с
ожиданием, контексты с `family_source = 'auto_suggestion'`, задания новых видов, предложения с новыми решениями, события шести
новых типов, пачки с отпечатками не `family_suggestion`. На пустых носителях
откат возвращает прежний ключ `uq_semantic_jobs_context_request_hash` и
пачкам — пары `[context_id, request_hash]` с прежним хэшем.

**`downgrade` `0022` отказывает при данных** в любом из шести носителей:
параметр с ролью, видом, закрытым списком, происхождением, архивом или номером
больше 3; версия с `revision > 0`; значение с границами или `retired_at`; строка
контекста `off_list` или с `refresh_requested_at`; задание с `requested_ordinals`;
событие `family_schema_edited`. На пустых носителях откат возвращает прежние
`ordinal BETWEEN 1 AND 3`, пару «значение ⇔ источник», список источников и список
типов журнала. `upgrade` не меняет ни одной строки: значения по умолчанию колонок
(`'main'`, `'exact'`, `false`, `'model'`, `revision 0`) заполняют существующие
сами, ни один `request_hash` не пересчитывается.

**Что значат колонки `0022`** (спека 3в §2.2, §2.4–§2.7).
`family_parameter_schemas.revision` растёт на единицу при каждой записи правки
действующей версии на месте (`bump_revision`) и входит в хэш предпросмотра
пересборки. `semantic_jobs.requested_ordinals` — номера параметров, значения
которых запрошены у модели; `NULL` — все активные параметры на момент рендера. Строка контекста `source = 'off_list'` появляется, когда
модель назвала значение, которого нет в закрытом списке (`closed`), либо
не-число у параметра-диапазона: `value_id` пуст, текст в `off_list_text`;
человек сливает такие строки с существующим значением («Слить с…»), и они
становятся `manual`. `refresh_requested_at` — отметка «уточняется»: прежнее
значение остаётся до ответа модели. Событие `family_schema_edited` несёт
`schema_id`, `revision`, `changes` (по одной записи на параметр: `added`,
`renamed`, `role`, `closed`, `value_kind`, `range`, `values_added`,
`values_renamed`, `values_moved`, `values_retired`, `values_revived`,
`archived`; слияние «не из списка» пишет одну запись с `off_list_resolved`),
`variants_before`, `variants_after`, `jobs_enqueued`; обязательны только шесть
верхних ключей, состав `changes` держит код `services/schema_edit.py`.

**Трёхзначная логика CHECK** (`docs/pitfalls/db.md`): равносильности стоят
голым равенством только на NOT NULL стороне; `CK_CONTEXT_PENDING` и
`CK_CONTEXT_FAMILY_PROVENANCE` — один тотальный предикат из двух полных ветвей.

## 8. Открытие семей и категории

Четыре таблицы и расширение трёх существующих (`docs/superpowers/specs/2026-10-09-catalog-discovery-design.md`
§2.2), миграция `0021`. **Справочник категорий** семей (три строки заводит миграция),
**группа ответа открытия** единицы — новый черновик семьи, группа имён «в активную
семью» либо группа «не работа» — и её **члены**-контексты, **предложение категории**
активной семье. Открытие — четвёртый вид задания очереди: предмет — единица
(`semantic_jobs.unit_id`), контекста и семьи у него нет.

```
family_categories                    -- справочник категорий семей
  id, seed_key text NULL, title text NOT NULL, definition text NOT NULL   # определение видит модель
  created_by NULL → users ON DELETE RESTRICT, created_at, updated_at
  # UNIQUE (seed_key); UNIQUE (lower(btrim(title))) — raw SQL uq_family_categories_title
  # CHECK btrim(title) <> ''; CHECK btrim(definition) <> ''
  # CHECK (created_by IS NULL) = (seed_key IS NOT NULL)   # как у work_families
  # три строки миграцией: 'work' «Работа», 'engineering_system' «Инженерная система»,
  #   'costs_services' «Затраты и услуги»; в `_DOMAIN_TABLES` тестов, после очистки пересеваются

family_drafts                        -- группа ответа открытия
  id, job_id NOT NULL → semantic_jobs ON DELETE RESTRICT, unit_id NULL → units_of_measure ON DELETE RESTRICT
  ordinal int NOT NULL, grp ('new|existing|not_work')
  title NULL, definition NULL, family_category_id NULL → family_categories ON DELETE SET NULL
  existing_family_id NULL, similar_family_id NULL, activated_family_id NULL → work_families ON DELETE RESTRICT
  status ('open|activated|merged|discarded|superseded')
  merged_into_draft_id NULL, merged_into_family_id NULL → work_families ON DELETE RESTRICT
  edited_by NULL → users ON DELETE RESTRICT, edited_at NULL
  decided_by NULL → users ON DELETE RESTRICT, decided_at NULL, created_at
  # UNIQUE (job_id, ordinal); UNIQUE (id, job_id) — цель составных FK
  # UNIQUE (job_id) WHERE grp='not_work' — raw SQL uq_family_drafts_not_work_per_job: одна группа «не работа» на открытие
  # FK (merged_into_draft_id, job_id) → family_drafts (id, job_id) — слияние только внутри открытия
  # CK_DRAFT_SHAPE — ОДИН тотальный предикат из трёх полных ветвей по grp: у new имя и определение
  #   заполнены и не пусты (IS NOT NULL перед btrim — иначе ветвь NULL, а не FALSE), существующей семьи нет;
  #   у existing только existing_family_id; у not_work ничего
  # CHECK (status='activated') = (activated_family_id IS NOT NULL)
  # CHECK (status='merged') = (num_nonnulls(merged_into_draft_id, merged_into_family_id) = 1); число целей <= 1
  # CHECK merged_into_draft_id IS NULL OR merged_into_draft_id <> id
  # CHECK grp='new' OR status IN ('open','superseded')   — решения ставятся только новым черновикам
  # CHECK (status IN ('activated','merged','discarded')) = (decided_by IS NOT NULL)
  # CHECK (decided_by IS NULL) = (decided_at IS NULL); (edited_by IS NULL) = (edited_at IS NULL)

family_draft_members                 -- контексты за группой; пишутся один раз и не переносятся
  draft_id, job_id, context_id NOT NULL → catalog_contexts ON DELETE RESTRICT, name_index int NOT NULL
  # PK (draft_id, context_id)
  # FK (draft_id, job_id) → family_drafts (id, job_id) ON DELETE CASCADE — группа своего открытия
  # UNIQUE (job_id, context_id)   — контекст в одной группе открытия

family_category_proposals            -- предложение категории активной семье (временное)
  job_id NOT NULL → semantic_jobs ON DELETE RESTRICT, family_id NOT NULL → work_families ON DELETE RESTRICT
  family_category_id NOT NULL → family_categories ON DELETE CASCADE
  status ('open|applied|superseded'), decided_by NULL → users ON DELETE RESTRICT, decided_at NULL
  # PK (job_id, family_id)
  # CHECK (status='applied') = (decided_by IS NOT NULL); (decided_by IS NULL) = (decided_at IS NULL)

semantic_jobs                        -- четвёртый вид (0021)
  kind ('family_suggestion|family_schema|context_values|family_discovery')
  # ck_semantic_jobs_context_subject переписан: (kind IN ('family_suggestion','context_values')) = (context_id IS NOT NULL)
  # ck_semantic_jobs_schema_id_by_kind переписан: (kind IN ('family_schema','context_values')) = (schema_id IS NOT NULL)
  # ck_semantic_jobs_discovery_subject (новый): kind <> 'family_discovery' OR (context_id IS NULL AND family_id IS NULL)
  # UNIQUE (COALESCE(unit_id,-1)) WHERE kind='family_discovery' AND status IN ('pending','running','privacy_hold')
  #   — raw SQL uq_semantic_jobs_discovery_live: одно живое открытие на единицу; NULL-единица законна
  # ck_semantic_jobs_schema_subject и ck_semantic_jobs_result_suggestion_kind — без изменений;
  #   uq_semantic_jobs_subject_request_hash — без изменений (единица входит в тело, а значит в хэш)

semantic_events                      -- расширение (0021): тип context_reopened
  # предмет контекст; CK_EVENT_SUBJECT_BY_TYPE не меняется (тип не семейный)
```

**Порядок блокировок фичи** (решение 20 спеки): категории → черновики и предложения
категорий → строка каталога → семья → вариант → контекст → задание. Ссылающийся на
категорию берёт её `FOR SHARE` раньше своих строк; удаление категории снимает её с
черновиков и удаляет предложения само (`SET NULL` и `CASCADE` ключей — страховка).

**`downgrade` отказывает при данных** в любом из шести носителей: черновики открытия,
предложения категорий, задания `family_discovery`, семьи с `family_category_id`, события
`context_reopened`, категории без `seed_key`. На пустых носителях откат возвращает
прежние выражения CHECK заданий и список типов журнала.

**Трёхзначная логика CHECK** (`docs/pitfalls/db.md`): `CK_DRAFT_SHAPE` — один тотальный
предикат из трёх полных ветвей; остальные равносильности стоят голым равенством только
на NOT NULL стороне.

## 9. Решения по строкам КП и отправленные файлы

Пять таблиц, миграция `0023` (одна из них, `kp_line_rungs`, с `0024` удалена — см. ниже и раздел 10) ([спека 4б](../superpowers/specs/2026-10-27-contractor-file-design.md) §2.10, §2.13); существующие таблицы не меняются. Отсутствие решения — отсутствие строки, а не `NULL`. Все внешние ключи на пользователя — `RESTRICT`; на строку КП, смету, семью и оффер — `CASCADE`. Все пять — в `_DOMAIN_TABLES` тестов.

```
kp_line_agreements                   -- «Договорились» по строке КП, цена в нетто
  position_item_id PK → position_items ON DELETE CASCADE
  net_price numeric NOT NULL, set_by NOT NULL → users ON DELETE RESTRICT, set_at
  # CHECK net_price > 0 AND <> 'NaN' AND <> 'Infinity' — конечность названа явно (NaN больше любого числа)

kp_line_comments                     -- свой комментарий к строке
  position_item_id PK → position_items ON DELETE CASCADE
  text NOT NULL, set_by → users RESTRICT, set_at
  # CHECK char_length(text) <= 2000; пустая строка законна

kp_line_rungs                        -- УДАЛЕНА миграцией 0024 (раздел 10): ручной ступени у работы больше нет, её заменил kp_line_targets

kp_family_rungs                      -- ручная ступень системы для семьи в смете
  PK (estimate_id → estimates CASCADE, work_family_id → work_families CASCADE)
  level, scope (те же CHECK), first_main_parameter_id bigint NULL   # снимок family_parameters.id БЕЗ внешнего ключа
  set_by → users RESTRICT, set_at
  # CHECK (level = 'p') = (first_main_parameter_id IS NOT NULL) — обе стороны не NULL, равенство тотально
  # без ключа: версии схем удаляются каскадом, ступень не должна уходить с ними; новая версия — другой id → key_changed

kp_sent_files                        -- отправленный подрядчику файл
  id PK, offer_id NOT NULL → offers ON DELETE CASCADE
  file_key text NOT NULL UNIQUE (uq_kp_sent_files_file_key), filename, file_sha256, size_bytes bigint
  vat_rate numeric NOT NULL, level_label text NOT NULL   # ставка НДС файла и подпись ценового уровня
  created_by → users RESTRICT, created_at
```

Владелец отправленного файла — оффер: замена раунда офферы не трогает, файлы её переживают. Принадлежность («смета — смета оффера, строка — не глава») схемой не держится — её держат эндпоинт и тест.

**`downgrade` 0023 отказывает**, если есть строка в любой из пяти таблиц, и называет таблицу и счёт; `downgrade` 0024 возвращает `kp_line_rungs` пустой, с прежними ограничениями.

**Трёхзначная логика CHECK** (`docs/pitfalls/db.md`): CHECK цены стоит явными `<>`, равенство `kp_family_rungs` — на двух NOT NULL сторонах.

## 10. Цепочки разделов, признак «можно отпустить» и цели строк

Миграция `0024` ([спека лестницы аналогов](../superpowers/specs/2026-11-07-analog-ladder-design.md) §2.18); `section_chains`, `releasable_proposals` и `kp_line_targets` — в `_DOMAIN_TABLES` тестов, литералы CHECK — в паритетном тесте. Отсутствие решения — отсутствие строки или `NULL`, а не пустое значение.

```
section_chains                       -- цепочка названий глав от корня сметы до главы строки; зона принадлежит цепочке
  id PK, chain_key text NOT NULL     # нормализованная цепочка через " / " (нижний регистр, ё→е, пробелы схлопнуты)
  # уникальность — индекс по md5(chain_key), а не по самому ключу: ключ на стенде до 8 185 байт, предел btree ≈ 2 700
  titles text[] NOT NULL             # названия сверху вниз, как у первой встреченной строки
  zone text NULL                     # CHECK в четырёх кодах: underground|aboveground|territory|whole
  zone_source text NULL              # CHECK rule|model|human
  # CHECK (zone IS NULL) = (zone_source IS NULL)
  proposed_zone text NULL (те же коды и 'unknown'), proposed_confidence numeric NULL, proposed_reason text NULL
  # CHECK: предложение только при zone IS NULL
  decided_by NULL → users ON DELETE RESTRICT, decided_at NULL
  # CHECK (zone_source = 'human') = (decided_by IS NOT NULL)
  created_at

position_items.section_chain_id      -- bigint NULL → section_chains ON DELETE RESTRICT, индекс
  # CHECK NOT is_chapter OR section_chain_id IS NULL: у глав NULL; у строки до заполнения тоже NULL — зона не определена

family_parameters.releasable         -- boolean NULL: NULL — не размечен, false — обязателен, true — можно отпустить
  # CHECK releasable IS NULL OR role = 'main'; для сравнения NULL и false одинаковы (обязателен, пока не true)

releasable_proposals                 -- отложенное предложение модели по параметру
  parameter_id PK → family_parameters ON DELETE CASCADE
  releasable boolean, confidence numeric (CHECK 0..1), reason text, request_hash text, created_at — все NOT NULL
  # request_hash — отпечаток запроса, на который ответила модель; действующим предложение признаёт повторный рендер, а не эта строка

semantic_jobs                        -- пятый и шестой виды (0024)
  kind (+ 'section_zone', 'releasable_params'), section_chain_id bigint NULL → section_chains ON DELETE RESTRICT
  # CHECK предмета: section_zone — только section_chain_id; releasable_params — family_id и schema_id;
  #   у прочих видов section_chain_id IS NULL
  # уникальный ключ заданий — с COALESCE(section_chain_id, ...)

kp_line_targets                      -- выбор цели строки КП (только работа): «самая свежая» или конкретный аналог
  position_item_id PK → position_items ON DELETE CASCADE
  kind text NOT NULL                 # CHECK freshest|analog
  analog_position_item_id bigint NULL   # снимок строки договора БЕЗ внешнего ключа: она уходит с заменой сметы, тогда выбор не действует (analog_unavailable)
  # CHECK (kind = 'analog') = (analog_position_item_id IS NOT NULL)
  set_by NOT NULL → users ON DELETE RESTRICT, set_at

kp_line_rungs                        -- удалена (см. раздел 9)
```

**Миграция.** `upgrade` отказывает, если в `kp_line_rungs` есть строки: «есть ручные ступени работ: N — снимите их на экране 4б до обновления» (образец — отказ downgrade 0022). `downgrade` отказывает при решениях людей: строки `kp_line_targets`, цепочки с `zone_source = 'human'`, параметры с `releasable IS NOT NULL` и `origin = 'human'`; иначе удаляет новое и восстанавливает пустую `kp_line_rungs`.

**Что значит `releasable`.** Модель пишет признак, не меняя `origin` параметра и `revision` схемы; решение человека (очередь «Можно отпустить» или правка схемы) переводит параметр в `human` и повышает `revision` на 1. Правка схемы без поля `releasable` сохраняет текущий признак, явный `null` снимает его (тоже решение человека); смена роли `main → secondary` обнуляет признак. Параметры модели при пересборке не переносятся, человеческие переносятся вместе с признаком.

**Блокировки и уборка предложений.** Порядок замков: строка семьи `FOR SHARE`, затем версия схемы, затем её активные главные параметры, затем строка предложения или задания `FOR UPDATE`. Решение человека берёт версию `FOR NO KEY UPDATE` (оно повышает `revision`; два решения с `FOR SHARE` встретились бы на этом повышении и замкнулись в цикл). Предложения, ставшие недействующими, убирают `schema_edit`, `update_family`, `set_unit`, `merge_families`, `merge_parameter_values`, `apply_values` (новое значение) и заморозка версии; уборка — гигиена таблицы, защиту держит повторный рендер запроса.

## 11. Составные значения, решения человека и журнал ИИ

Миграция `0025` ([спека упрощения каталога](../superpowers/specs/2026-11-10-catalog-simplify-design.md) §2.3, §2.6, §2.7, §2.9, §2.13); новые таблицы — в `_DOMAIN_TABLES` тестов, литералы CHECK — в паритетном тесте (`test_simplify_schema.py::TestParityWithMigration`). Решения человека записаны **нормами текста, а не id**: id значений меняются с каждой версией схемы, нормы действующих значений — нет.

```
family_parameter_values              -- составное значение главного параметра (+2 колонки)
  composite_kind text NULL           # CHECK all|any: «вместе» | «или»
  composite_key text NULL            # «<вид>:<id,id,…>», id частей по возрастанию
  # CHECK (composite_kind IS NULL) = (composite_key IS NULL)
  # частичный UNIQUE (parameter_id, composite_key) WHERE composite_key IS NOT NULL AND merged_into_id IS NULL AND retired_at IS NULL (raw SQL, RAW_SQL_INDEXES)

family_value_parts                   -- части составного: простые действующие значения ТОГО ЖЕ параметра
  value_id, part_value_id, parameter_id   # PK (value_id, part_value_id)
  # составные FK (value_id, parameter_id) и (part_value_id, parameter_id) → family_parameter_values(id, parameter_id) ON DELETE CASCADE
  # CHECK value_id <> part_value_id

composite_vetoes                     -- вето состава: «этот состав не заводить»
  id PK, family_id → work_families ON DELETE RESTRICT, parameter_name_norm text, kind text (CHECK all|any), value_norm text
  set_by NOT NULL → users ON DELETE RESTRICT, set_at
composite_veto_parts                 -- нормы частей вето
  veto_id → composite_vetoes ON DELETE CASCADE, part_norm text   # PK (veto_id, part_norm)

value_not_duplicates                 -- «не дубль»: этот текст НЕ равен этому значению
  id PK, family_id → work_families ON DELETE RESTRICT, parameter_name_norm, text_norm, value_norm
  set_by NOT NULL → users ON DELETE RESTRICT, set_at
  # UNIQUE (family_id, parameter_name_norm, text_norm, value_norm)

catalog_contexts                     -- пометка «автоделение не трогает» (+2 колонки)
  auto_split_blocked_at NULL, auto_split_blocked_by NULL → users ON DELETE RESTRICT
  # CHECK (auto_split_blocked_at IS NULL) = (auto_split_blocked_by IS NULL)

catalog_auto_actions                 -- журнал ИИ: что система сделала сама
  id PK, kind text NOT NULL          # CHECK split|value_added|composite|equated
  family_id NOT NULL → work_families ON DELETE RESTRICT, context_id NULL → catalog_contexts ON DELETE RESTRICT
  parameter_id NULL → family_parameters ON DELETE SET NULL, value_id NULL → family_parameter_values ON DELETE SET NULL
  # перестройка схемы удаляет параметр и значение, запись журнала остаётся
  payload jsonb NOT NULL, created_at
  undone_at NULL, undone_by NULL → users ON DELETE RESTRICT, restored_at NULL
  # CHECK (undone_at IS NULL) = (undone_by IS NULL)

context_routing_rules.created_by     -- теперь NULL: правило заводит и автоделение (системного пользователя нет)

semantic_jobs                        -- седьмой вид (0025)
  kind (+ 'auto_split'), split_level int NULL
  # CHECK предмета: auto_split — предмет-контекст (context_id NOT NULL), как family_suggestion и context_values
  # CHECK split_level IS NULL OR (kind = 'auto_split' AND split_level >= 0)

kp_line_targets.kind                 -- + 'contractor' («с этим подрядчиком»); CHECK freshest|analog|contractor
  # CHECK (kind = 'analog') = (analog_position_item_id IS NOT NULL) — прежний, contractor под него не подпадает
```

**Что значит составное.** Составное значение — строка `family_parameter_values` с `composite_kind`, не меньше двух частей в `family_value_parts`, `origin = 'extension'`; текст и `value_norm` собираются из частей (« + » для `all`, « или » для `any`), одно составное на `(параметр, вид, состав)`. `context_parameter_values` не менялась: составное лежит в `value_id` как обычное значение. Решения человека разрешаются при каждой проверке по нормам действующих значений; слияние значения переписывает нормы решений на норму канонического (спека §2.6, §2.16).

**Запись журнала.** Payload и действия по видам — спека §2.7; `payload.undo_decision` называет решение человека, которое поставила отмена (`{veto_id}`, `{not_duplicate_id}` или `{blocked}`), и ровно его снимает «вернуть автоматику». Строки `catalog_auto_actions` ссылаются на семью с `RESTRICT`: семью с записями журнала не удалить.

**Миграция.** `upgrade` ничего не отказывает. `downgrade` отказывает, ничего не удалив, при восьми видах данных: части составных, составные значения, вето состава, «не дубль», пометка контекста, цель `contractor`, записи журнала, правила маршрутизации без автора; задания `auto_split` — очередь, откат их удаляет. Отклонения реализации от спеки — [§2.17 спеки](../superpowers/specs/2026-11-10-catalog-simplify-design.md).

## 12. Связи семей и справочные цели

Миграция `0027` ([спека справочных аналогов](../superpowers/specs/2026-11-15-reference-analogs-design.md) §2.6, §2.13, §2.17); `family_links` — в `_DOMAIN_TABLES` тестов, литералы CHECK продублированы константами в `models.py` и в миграции, паритет — `test_ref_analogs_schema.py::TestParityWithMigration`. Принадлежность параметра семье, действующая версия схемы и соответствие единиц виду — проверка сервиса (`services/family_links.py`), CHECK их не видит.

```
family_links                         -- связь пары семей с правилом пересчёта единиц
  id PK
  family_lo_id, family_hi_id NOT NULL → work_families ON DELETE RESTRICT
  # CHECK ck_family_links_order: family_lo_id < family_hi_id; UNIQUE uq_family_links_pair (family_lo_id, family_hi_id)
  unit_lo_id, unit_hi_id NOT NULL → units_of_measure ON DELETE RESTRICT   # единицы сторон на момент записи
  # CHECK ck_family_links_units_differ: unit_lo_id <> unit_hi_id
  kind text NOT NULL                 # CHECK ck_family_links_kind: thickness|width|density|constant
  param_lo_id, param_hi_id NULL → family_parameters ON DELETE RESTRICT    # параметр стороны (у видов с параметром)
  factor_from_id bigint NULL         # семья левой части равенства; БЕЗ внешнего ключа, но CHECK держит её равной lo или hi
  factor numeric NULL, basis text NULL
  # CHECK ck_family_links_shape: constant ⇔ factor > 0, basis не пусто, factor_from_id ∈ {lo, hi}, параметры пусты;
  #   иначе factor, basis, factor_from_id пусты и задан хотя бы один параметр
  created_by NOT NULL → users ON DELETE RESTRICT, created_at
  updated_by NOT NULL → users ON DELETE RESTRICT, updated_at

kp_line_targets                      -- (+7 колонок, 0027): цель-«справочная» и её снимок
  kind                               # CHECK freshest|analog|contractor|reference
  analog_position_item_id            # CHECK (kind IN ('analog','reference')) = (analog_position_item_id IS NOT NULL)
  ref_origin text NULL               # откуда выбрана: zone|link|search; CHECK ck_kp_line_targets_ref_origin
  ref_method text NULL               # link|manual; пусто без пересчёта; CHECK ck_kp_line_targets_ref_method
  ref_factor numeric NULL, ref_basis text NULL
  # CHECK ck_kp_line_targets_ref_conversion: либо все три (ref_method, ref_factor, ref_basis) пусты, либо заданы,
  #   ref_factor > 0 и ref_basis не пусто
  ref_link_id bigint NULL → family_links ON DELETE SET NULL
  # CHECK ck_kp_line_targets_ref_link: ref_link_id задан только при ref_method = 'link'; после удаления связи — пуст
  ref_without_analogs boolean NULL   # у строки КП в момент выбора не было своей ступени
  # CHECK ck_kp_line_targets_ref_origin_present и ..._ref_without_analogs_present: ref_origin и ref_without_analogs
  #   заданы ровно при kind = 'reference'
```

**Что значит снимок.** `ref_factor` и `ref_basis` — пересчёт, который человек видел при выборе цели; значение цели читается только из снимка, поэтому правка и удаление связи и новая разметка значения параметра цель не меняют. `ref_link_id` — лишь ссылка для подсказок карточки цели (`link_now`, `link_gone`). Строка договора хранится id без внешнего ключа, как у цели-аналога: она уходит с заменой сметы, тогда цель не действует (`reference_unavailable`). Схема допускает `ref_*` у не-`reference` видов цели; сервис обнуляет их при перезаписи.

**Направление множителя хранится, а не выводится.** `factor_from_id` — семья левой части равенства «1 [ед. этой семьи] = `factor` [ед. другой]»; `factor` пишется ровно так, как его ввёл человек, и при упорядочивании пары не обращается. Единицы сторон запоминаются: смена единицы семьи делает связь недействующей (`units_changed`), пока правка не перезапомнит их.

**Миграция.** `upgrade` ничего не отказывает. `downgrade` отказывает, ничего не удалив, если есть хоть одна связь или цель `reference` (`_downgrade_blockers`); на пустых таблицах снимает всё новое и возвращает прежние CHECK вида и аналога цели.

## 13. Флажок семьи «зона обязательна»

Миграция `0028` ([спека зоны как предпочтения](../superpowers/specs/2026-11-20-zone-as-preference-design.md), раздел 4): три колонки `work_families` — `zone_required` (`NOT NULL`, по умолчанию `false`), `zone_required_changed_by` (`users`, `RESTRICT`) и `zone_required_changed_at`; CHECK `ck_work_families_zone_required_author` — автор без времени не бывает, время без автора — запись стартового списка. Стартовый список — семь названий (`lower(btrim(title))`: двери, облицовка керамогранитом, покраска стен, вывоз и утилизация грунта, светильники, монтаж воздуховодов вентиляции, изоляция воздуховодов) у неархивных семей во всех единицах; не найденные названия миграция печатает в вывод. `downgrade` снимает три колонки и ограничение. Литерал CHECK продублирован константой в `models.py` и в миграции, паритет — `test_zone_required_schema.py::TestParityWithMigration`.

## 14. Поправки «комплект или ставка»

Миграция `0029` ([спека строк-сумм](../superpowers/specs/2026-11-22-lump-sum-lines-design.md), раздел 3): одна новая таблица, существующие не меняются. Отсутствие поправки — отсутствие строки («как решило правило»). Таблица — в `_DOMAIN_TABLES` тестов.

```
lump_sum_overrides                   -- решение администратора о строке сметы: комплект это или ставка
  position_item_id PK → position_items ON DELETE CASCADE
  verdict text NOT NULL, set_by NOT NULL → users ON DELETE RESTRICT, set_at timestamptz NOT NULL default now()
  # CHECK ck_lump_sum_overrides_verdict: verdict IN ('lump', 'rate')
```

Каскад по строке уносит поправку при замене и удалении сметы, договора, участника, раунда и тендера; замена сметы договора (`_replace_existing`) предупреждает о потерянных поправках. Автор — `RESTRICT`: пользователь с поправками не удаляется. Литерал CHECK продублирован константой `CK_LUMP_SUM_VERDICT` в `models.py` и в миграции, паритет — `test_lump_sum_load.py::TestParityWithMigration`. `downgrade` удаляет таблицу вместе с поправками.

## 15. Отметки «не аналог»

Миграция `0030` ([спека «Не аналог»](../superpowers/specs/2026-11-23-not-analog-design.md), раздел 1): две новые таблицы, существующие не меняются. Нет отметки — нет строки. Обе — в `_DOMAIN_TABLES` тестов.

```
price_error_marks                    -- «ошибка в цене»: строка договора выпадает из подбора и обычной ставки
  position_item_id PK → position_items ON DELETE CASCADE
  reason text NOT NULL, set_by NOT NULL → users ON DELETE RESTRICT, set_at timestamptz NOT NULL default now()
  # CHECK ck_price_error_marks_reason: char_length(reason) BETWEEN 1 AND 300

not_analog_marks                     -- «не аналог в этом тендере»: строка договора не аналог строкам КП с данным ключом формы
  id bigint PK (identity), tender_id NOT NULL → tenders ON DELETE CASCADE
  form_title text NOT NULL, form_unit_id NULL → units_of_measure ON DELETE RESTRICT   -- ключ формы
  position_item_id NOT NULL → position_items ON DELETE CASCADE                        -- строка договора
  reason text NOT NULL, set_by NOT NULL → users ON DELETE RESTRICT, set_at timestamptz NOT NULL default now()
  # CHECK ck_not_analog_marks_reason: char_length(reason) BETWEEN 1 AND 300
  # CHECK ck_not_analog_marks_form_title: form_title <> ''
  # UNIQUE NULLS NOT DISTINCT uq_not_analog_marks_key (tender_id, form_title, form_unit_id, position_item_id)
  # INDEX ix_not_analog_marks_tender_id (tender_id)
```

Ключ формы — `(normalize_title(job_title_in_proposal), position_items.unit_id)` строки КП (`KpLine.form_key`, `load_kp_lines`); `form_title` хранит уже нормализованный текст. `UNIQUE NULLS NOT DISTINCT` нужен, потому что единица формы бывает `NULL`: без него вторая такая же отметка прошла бы. Каскад по строке сметы уносит отметки при замене и удалении сметы и договора; каскад по тендеру — тендерные отметки. Автор и единица формы — `RESTRICT`. Загрузчики — `crud/not_analog.py` (`load_not_analog_marks` по тендеру, `load_price_error_marks` по идентификаторам); `WorkHistoryLine.price_error` читается в `load_work_history` тем же запросом; обычная ставка (`load_typical_rates`) строки с «ошибкой в цене» не берёт, тендерные отметки её не трогают. Литерал CHECK причины продублирован константой `CK_MARK_REASON` в `models.py` и в миграции, паритет — `test_not_analog_schema.py::TestParityWithMigration`. `downgrade` удаляет обе таблицы вместе с отметками.

Миграция `0031` ([спека «Подозрительные строки договоров»](../superpowers/specs/2026-11-24-suspicious-lines-design.md), раздел 1 п. 1): таблица решений «не ошибка», по строке на основание. Нет решения — нет строки. В `_DOMAIN_TABLES` тестов.

```
not_error_marks                      -- «не ошибка»: администратор проверил подозрительную строку договора по одному основанию
  id bigint PK (identity), position_item_id NOT NULL → position_items ON DELETE CASCADE   -- строка договора
  kind text NOT NULL ('outlier' | 'twin')
  family_id NULL → work_families ON DELETE CASCADE, unit_id NULL → units_of_measure ON DELETE RESTRICT,
  direction text NULL ('up' | 'down')                                  -- основание выброса
  neighbor_item_id NULL → position_items ON DELETE CASCADE             -- основание двойника
  reason text NOT NULL, set_by NOT NULL → users ON DELETE RESTRICT, set_at timestamptz NOT NULL default now()
  # CHECK ck_not_error_marks_kind, ck_not_error_marks_direction
  # CHECK ck_not_error_marks_shape: у outlier заданы family_id, unit_id, direction и пуст neighbor_item_id; у twin — наоборот
  # CHECK ck_not_error_marks_reason: char_length(reason) BETWEEN 1 AND 300
  # UNIQUE NULLS NOT DISTINCT uq_not_error_marks_key (position_item_id, kind, family_id, unit_id, direction, neighbor_item_id)
  # INDEX ix_not_error_marks_position_item_id (position_item_id)
```

`UNIQUE NULLS NOT DISTINCT` нужен, потому что у двойника поля выброса `NULL`: без него второй такой же ряд прошёл бы. Семья ушла (слияние, удаление) или сосед удалён — основание уходит каскадом, и строка при новом подозрении снова «не разобрана». Выражения CHECK и имя формы (`CK_NOT_ERROR_SHAPE`) продублированы в `models.py` и миграции, паритет — `test_suspicious_schema.py::TestParityWithMigration`. `downgrade` удаляет таблицу вместе с решениями.

## 16. Виды работ и библиотека картинок объектов

Миграция `0032` ([спека «Объект первым»](../superpowers/specs/2026-12-01-object-first-design.md), раздел 2): два справочника и три ссылки на них; существующие таблицы меняются только новыми `NULL`-колонками. Обе новые таблицы — в `_DOMAIN_TABLES` тестов. Имена ограничений и индексов в миграции — источник истины.

```
work_types                           -- справочник видов работ
  id bigint PK, title text NOT NULL, created_at, updated_at timestamptz NOT NULL default now()
  price_basis text NOT NULL default 'area'   -- миграция 0042: area — цена на м² здания и класс объекта,
                                       --   volume — вывод по объёмам, класс не учитывается; `volume` миграция даёт
                                       --   виду «Нулевой цикл», экраны справочника признак не показывают
  # CHECK ck_work_types_title_not_blank: btrim(title) <> ''
  # CHECK ck_work_types_price_basis: price_basis IN ('area', 'volume')
  # UNIQUE INDEX uq_work_types_title_ci ON (lower(btrim(title)))   -- сырой SQL, в RAW_SQL_INDEXES (alembic/env.py)
  # засев: Благоустройство, Генеральный подряд, Инженерные системы, Отделка, Фасады

tenders.work_type_id bigint NULL → work_types ON DELETE RESTRICT     -- fk_tenders_work_type
  # INDEX ix_tenders_work_type_id (work_type_id)
contracts.work_type_id bigint NULL → work_types ON DELETE RESTRICT   -- fk_contracts_work_type
  # INDEX ix_contracts_work_type_id (work_type_id)

object_images                        -- библиотека картинок объектов: одна запись — два файла в хранилище
  id bigint PK, title text NOT NULL
  cover_key text NOT NULL, preview_key text NOT NULL     -- непрозрачные ключи обложки (до 1600 px) и превью (до 800 px)
  width integer NOT NULL, height integer NOT NULL        -- размеры обложки
  cover_bytes integer NOT NULL, preview_bytes integer NOT NULL
  source_sha256 text NOT NULL                            -- отпечаток присланного файла
  uploaded_by integer NOT NULL → users ON DELETE RESTRICT   -- fk_object_images_uploaded_by
  created_at, updated_at timestamptz NOT NULL default now()
  # CHECK ck_object_images_title_not_blank: btrim(title) <> ''
  # CHECK ck_object_images_dims: width > 0 AND height > 0
  # UNIQUE uq_object_images_cover_key (cover_key), uq_object_images_preview_key (preview_key),
  #        uq_object_images_source_sha256 (source_sha256)

objects.image_id bigint NULL → object_images ON DELETE RESTRICT      -- fk_objects_image
  # INDEX ix_objects_image_id (image_id)
```

Вид работ у тендера и договора необязателен на уровне схемы (`NULL` у старых записей); обязательность при создании держит API. Равенство видов у договора и его тендера составным ключом не держится — это протокол замков строк в коде (спека, раздел 3.3). Разметка в той же миграции, после засева: тендер с «генподряд» или «генеральн… подряд» в названии — «Генеральный подряд»; привязанный договор — вид своего тендера; непривязанный договор с тем же условием на название — «Генеральный подряд»; остальное остаётся `NULL`. Картинка, на которую ссылается объект, не удаляется (`RESTRICT`); файлы стирает приложение после коммита удаления записи, откат миграции файлов не трогает. Паритет моделей и миграции — `test_object_first_schema.py`.

## 17. Закрепление семьи, запреты и семейные записи журнала ИИ

Миграция `0036` ([спека «Пересмотр семей волной»](../superpowers/specs/2026-12-04-reask-only-touched-design.md) §2.1, §2.2, §2.4, раздел 9) — часть 1 из 2; волны (`wave`) — часть 2. Литералы CHECK продублированы в `models.py` и миграции, паритет — `test_reask_schema.py`; новая таблица — в `_DOMAIN_TABLES` тестов.

```
catalog_contexts                     -- закрепление текущей семьи (+5 колонок)
  family_pinned_at timestamptz NULL
  family_pinned_by integer NULL → users ON DELETE RESTRICT            -- fk_catalog_contexts_family_pinned_by
  family_pin_reason text NULL        # manual|family_created|undo|button|migration
  family_pin_action_id bigint NULL → catalog_auto_actions ON DELETE RESTRICT   -- fk_catalog_contexts_family_pin_action
  pending_pin_action_id bigint NULL → catalog_auto_actions ON DELETE RESTRICT  -- fk_catalog_contexts_pending_pin_action
  # CHECK ck_catalog_contexts_family_pin: все четыре NULL, либо закрепление задано при work_family_id NOT NULL;
  #   автор пуст ровно у migration, ссылка на запись задана ровно у undo
  # CHECK ck_catalog_contexts_pending_pin: pending_pin_action_id только при pending_family_source = 'manual'

context_family_bans                  -- запрет семьи: «ИИ не назначит эту семью этому контексту»
  context_id → catalog_contexts ON DELETE CASCADE, family_id → work_families ON DELETE RESTRICT
  created_at timestamptz NOT NULL default now(), created_by NOT NULL → users ON DELETE RESTRICT
  action_id NULL → catalog_auto_actions ON DELETE SET NULL           # запись журнала, отмена которой поставила запрет
  # PK pk_context_family_bans (context_id, family_id)

family_suggestions                   -- неизменяемые семьи ответа (+2 колонки)
  answered_family_id bigint NULL → work_families ON DELETE RESTRICT  # семья, которую назвал ИИ; у старых := family_id
  context_family_id bigint NULL → work_families ON DELETE RESTRICT   # семья контекста в момент ответа; у старых NULL

catalog_auto_actions.kind            -- + family_assigned, family_changed (ck_catalog_auto_actions_kind пересоздан)
semantic_events.event_type           -- + context_family_pinned, context_family_ban_set, context_family_ban_removed
```

**Что значит закрепление.** Закрепление ставится там, где семья становится текущей (`assign_family`, `_switch_pending_family`), по правилу `pin_for(source, decision)`: ручное назначение — `manual`, отмена записи журнала — `undo`, «Создать семью» из подсказки — `family_created`, кнопка «Закрепить» — `button`; принятая подсказка и `auto_suggestion` не закрепляют. Любая смена текущей семьи снимает прежнее закрепление и ставит новое по тому же правилу; снятие семьи снимает закрепление. Пока ожидание человека не переключено, закрепление остаётся на прежней семье (спека §5.1).

**Запись журнала.** `family_assigned` (∅ → A) и `family_changed` (A → B, сразу или через ожидание); payload — спека, п. 7.1, в том числе `event_id` — id события `context_family_assigned`/`context_family_pending`, по которому журнал судит, заперта ли запись (`human`, `later_ai`, `state_changed`, п. 7.2). `payload.wave_id` — волна попытки ответа (раздел 18 ниже); `null`, если ответ дан вне поколения волны. Отмена `family_changed` возвращает прежнюю семью и закрепляет её (`undo`); отмена `family_assigned` снимает семью и ставит запрет.

**Миграция.** Контексты с семьёй закреплены причиной `migration`: `manual` — кроме назначений скриптами из `alembic/data/0036_script_assignments.csv` (совпадение по четырём полям), `suggestion` — кроме решений `accepted`/`accepted_pending`; `auto_suggestion` не закрепляется. Ожидания и источник назначения не трогаются, запреты не создаются. `downgrade` отказывает, ничего не тронув, если в журнале ИИ есть записи новых видов или в журнале семей — события закрепления и запретов; иначе удаляет таблицу и столбцы. Миграция `0040` ([спека](../superpowers/specs/2026-12-12-migration-pins-on-parts-design.md) §2.2, §2.3) — только данные: снимает закрепление `migration` у частей действующих делений, унаследовавших назначение источника, которое таблица `0036` не закрепляет (своих назначений у части нет, семья, происхождение и `family_at` те же, часть не в архиве), и пишет на каждую событие `context_family_pinned` без автора; до отбора берёт `LOCK TABLE … IN EXCLUSIVE MODE NOWAIT` четырёх таблиц и при живом писателе падает, ничего не записав. `downgrade` закрепления не возвращает.

## 18. Волны пересмотра семей

Миграция `0037` ([спека «Пересмотр семей волной»](../superpowers/specs/2026-12-04-reask-only-touched-design.md) §2.3, §2.4, разд. 6) — часть 2 из 2. Литералы CHECK продублированы в `models.py` и миграции, паритет — `test_waves_schema.py`; таблица — в `_DOMAIN_TABLES` тестов.

```
family_waves                         -- волна подсказок по единице после правок справочника
  id bigint PK (pk_family_waves)
  unit_id bigint NULL → units_of_measure ON DELETE RESTRICT          -- fk_family_waves_unit; NULL — контексты без единицы
  status text NOT NULL               # waiting|running|done|cancelled   -- ck_family_waves_status
  kind text NOT NULL                 # auto (правка справочника) | revision (ревизия по кнопке) -- ck_family_waves_kind
  created_at, last_edit_at timestamptz NOT NULL default now()
  due_at timestamptz NOT NULL        # last_edit_at + SEMANTIC_WAVE_QUIET_S; «Начать сейчас» — now()
  started_at, finished_at timestamptz NULL                            -- ck_family_waves_times
  edit_event_ids bigint[] NOT NULL default '{}'                       # события правок, по порядку
  policy_version smallint NOT NULL   # WAVE_POLICY_VERSION
  planned_count, asked_count, attached_count, pinned_count,
  skipped_answered, skipped_error, skipped_declined integer NULL
  # CHECK ck_family_waves_plan: семь исходов заданы ⇔ started_at задан; planned = asked + attached
  deferred_context_ids bigint[] NOT NULL default '{}'                 # контексты, отложенные запуском
  # UNIQUE uq_family_waves_unit_waiting ON (COALESCE(unit_id, -1)) WHERE status = 'waiting'  (сырой SQL, RAW_SQL_INDEXES)

semantic_jobs                        -- + волна, которой принадлежит задание
  wave_id bigint NULL → family_waves ON DELETE RESTRICT               -- fk_semantic_jobs_wave, idx_semantic_jobs_wave
  wave_generation integer NULL       # retry_generation, в котором задание взяла волна
  # CHECK ck_semantic_jobs_wave_generation: wave_generation задан ⇔ wave_id задан

semantic_job_attempts                -- + волна попытки (расход и ответы волны считаются по попыткам)
  wave_id bigint NULL → family_waves ON DELETE RESTRICT               -- fk_semantic_job_attempts_wave, idx_semantic_job_attempts_wave

semantic_reconcile_batches.source    -- + wave (ck_semantic_reconcile_batches_source пересоздан)
```

**Правило поколения.** Задание принадлежит волне, пока `retry_generation = wave_generation`. Захват пишет попытке `wave_id` задания только в этом поколении; «Повторить», «Вернуть в разбор» и оживление сверкой ведут задание в новое поколение, и его ответы волне уже не принадлежат, хотя `wave_id` задания не сбрасывается. Следующая волна, присоединившая задание, переписывает `wave_id` и `wave_generation`; законченные попытки остаются у прежней волны, открытая попытка присоединённого `running` переходит к новой.

**Жизнь волны.** Отметка (`mark_unit_edited`) — одним `INSERT … ON CONFLICT` по частичному уникальному индексу ждущей волны, `last_edit_at`/`due_at` через `GREATEST`. Тик переводит ждущую волну в `running` короткой транзакцией (план — в `deferred_context_ids`) и доисполняет список; волна `done`, когда список пуст, нет её заданий в `pending`/`running` и нет недоприменённых ответов. Строку волны все пути берут `FOR NO KEY UPDATE` (вставка попытки проверяет внешний ключ замком `KEY SHARE`). Ревизия создаётся сразу `running`; пустая ревизия строку не сохраняет. Волны не удаляются — `RESTRICT` бережёт историю расхода.

**Миграция.** Волн не создаёт (устаревшие единицы переспрашивает ревизия). `downgrade` отказывает, если есть пачки сверки с источником `wave`; иначе снимает столбцы, индексы и таблицу и возвращает прежний CHECK источника.

## 19. Охват волны

Миграция `0038` ([спека «Охват волны по смыслу правки»](../superpowers/specs/2026-12-10-wave-scope-design.md) разд. 2, 8, 9). Литералы CHECK продублированы в `models.py` и миграции, паритет — `test_wave_scope_schema.py`.

```
family_candidate_snapshots           -- снимок кандидатов один раз на отпечаток
  candidates_hash text PK (pk_family_candidate_snapshots)             # _sha256_hex(snapshot), тот же, что family_suggestions.candidates_hash
  snapshot jsonb NOT NULL            # [{id, title, unit_code, definition}, ...] по возрастанию id
  created_at timestamptz NOT NULL default now()

family_suggestions                   -- candidates_snapshot удалён
  candidates_hash → family_candidate_snapshots ON DELETE RESTRICT     -- fk_family_suggestions_snapshot; снимок, на который ссылается подсказка, не удаляется

family_wave_members                  -- состав волны: контекст, который волна рассмотрела при планировании или расширении
  wave_id bigint NOT NULL → family_waves ON DELETE CASCADE            -- fk_family_wave_members_wave
  context_id bigint NOT NULL         # БЕЗ внешнего ключа: вставка с ним берёт KEY SHARE на контексте и замыкает цикл замков со слиянием семей; фаза A замков контекстов не берёт
  role text NOT NULL                 # touched|search|control|full|expanded|kept   -- ck_family_wave_members_role
  request_hash text NULL             # отпечаток запроса строки на момент плана; только у kept
  edited_family_ids bigint[] NULL    # только у control: семьи, ответ в которые даёт расширение
  # PK pk_family_wave_members (wave_id, context_id)
  # INDEX ix_family_wave_members_context ON (context_id, wave_id DESC)
  # CHECK ck_family_wave_members_kept: (role = 'kept') = (request_hash IS NOT NULL)
  # CHECK ck_family_wave_members_control: (role = 'control') = (edited_family_ids IS NOT NULL)

family_waves                         -- + охват (все столбцы NULL/по умолчанию у ждущих волн)
  scope text NULL                    # narrow|full|expanded; NULL ⇔ started_at NULL   -- ck_family_waves_scope
  scope_reason text NULL             # revision|share|unit_change|forced|policy1; задан ⇔ scope = 'full'   -- ck_family_waves_scope_reason
  force_full boolean NOT NULL default false      # ждущая волна приняла остаток расширенной
  expanded_at timestamptz NULL, expansion_reason text NULL           # control|inherited; оба заданы ⇔ scope = 'expanded'   -- ck_family_waves_expansion
  expansion_suggestion_id bigint NULL → family_suggestions ON DELETE SET NULL   -- fk_family_waves_expansion_suggestion
  expansion_source_wave_id bigint NULL → family_waves ON DELETE SET NULL        -- fk_family_waves_expansion_source
  released_count integer NOT NULL default 0      # строки, отданные другой волне или снятые ревизией
  approved_hashes jsonb NULL         # {context_id: {"hash", "paid"}} — отложенные строки ревизии
  # CHECK ck_family_waves_approved: approved_hashes IS NULL OR kind = 'revision'
```

**Отметка «оставлена волной».** Последняя строка контекста в `family_wave_members` по порядку начала волны `(family_waves.started_at, family_waves.id)` с `role = 'kept'` и `request_hash`, равным нынешнему отпечатку запроса строки. Любая следующая волна, спросившая строку, пишет другую роль и снимает отметку; смена запроса делает её недействительной без записи. Волны `waiting` строк состава не имеют, волны до `0038` — тоже.

**Миграция.** Перед любым DDL проверяет: на один отпечаток не больше одного снимка и пересчитанный отпечаток равен хранимому, иначе `RuntimeError` с числом расхождений, схема не тронута. Снимки переносятся `DISTINCT ON (candidates_hash)`. Начатые до `0038` волны получают `scope = 'full'`, `scope_reason = 'revision'` у ревизий и `'policy1'` у авто-волн, `released_count = 0`. `downgrade` возвращает `candidates_snapshot` соединением со снимками, удаляет таблицы состава и снимков и новые столбцы волн; место на томе не возвращает (на стенде после миграции `VACUUM FULL family_suggestions`).

## 20. Делить по разделам

Миграция `0039` ([спека «Строка в разных разделах — делить, а не склеивать»](../superpowers/specs/2026-12-11-split-by-sections-design.md) §3.3, §3.4, разд. 11). Литералы CHECK продублированы из `models.py`, паритет — `test_split_sections_schema.py`.

```
catalog_contexts                     -- вторая подсказка и отметка сверки
  variant_split_hint ('path_conflict|path_suspect') NULL   -- ck_catalog_contexts_variant_split_hint пересоздан
  # path_conflict — группы ответили разными значениями; path_suspect — составное значение «из путей»
  #   похоже на склейку разделов (спека §3.1), ждёт сверки автоделением
  split_suspect_dismissed text NULL  # sha256 путей контекста и id подозрительных значений:
  #   сверка не подтвердила склейку; пока отпечаток тот же, подозрение не ставится снова (§3.2)

catalog_auto_actions                 -- вид и отмена автоматикой
  kind (+ 'merge_back')              -- ck_catalog_auto_actions_kind пересоздан: слияние частей в корень
  # CHECK ck_catalog_auto_actions_undone_pair (замена прежнего (undone_at IS NULL) = (undone_by IS NULL)):
  #   undone_at IS NULL AND undone_by IS NULL
  #   OR undone_at IS NOT NULL AND (undone_by IS NOT NULL
  #        OR payload->'undo_decision'->>'by' IS NOT DISTINCT FROM 'auto_resplit')
  #   — отменяет либо человек (время и автор), либо переделение (без автора, с маркером в payload)
```

**Payload записей.**

- `split`: `level`, `groups` (`context_id`, `title`, `value_ids`, `members`), `rule_ids`; новые поля `level_basis` (`nearest` — уровень от ближайшего раздела, `root` — от корня; у записей до 0039 поля нет, API читает его как `root`) и `replaces` (id записей родословной, которые эта запись отменила).
- `merge_back`: `replaces`, `value_ids` (значения корня после слияния), `members` (все строки родословной).
- Отменённая автоматикой запись: `undone_at` задан, `undone_by` пуст, `payload.undo_decision = {"by": "auto_resplit", "action_id": <новая split или merge_back>}`; «Вернуть автоматику» и «Поправить» на ней недоступны.

**Задание автоделения.** Ключ `semantic_jobs.request_hash` у `auto_split` — sha256 от причины запуска и отсортированных хэшей запросов групп (`services/split_lineage.auto_split_key`, версия 2); предмет — корень родословной, у задания «Поправить» (`split_level`) — контекст записи. Схема очереди не менялась.

**Миграция.** Данных не трогает. `downgrade` до любого DDL отказывает с числом записей, которые прежняя схема не выражает (`merge_back` и отменённые автоматикой); без них подсказка `path_suspect` становится `NULL`, возвращаются прежние CHECK, столбец удаляется. Репетиция вверх-вниз-вверх на копии рабочей базы — devlog фичи.

## 21. Главный объём статьи

Миграция `0041` ([спека](../superpowers/specs/2026-12-23-article-main-volume-design.md), раздел 1). Литералы CHECK продублированы из `models.py`, паритет — `test_section_kinds_schema.py`. Начальные виды (шесть, «Нулевой цикл») миграция не заводит: их заводит `python -m cli seed-section-kinds`, потому что семьи — данные стенда.

```
section_kinds                        -- вид раздела: за что делить сумму
  work_category_id FK, work_type_id FK, title   # UNIQUE(статья, вид работ, название)
  unit_id FK, unit_label             # единица главного объёма и её подпись («м² стены»)
  description                        # текст для модели, один на все сметы
  divisor ('none|thickness'), check_mode ('sum|max'), min_objects >= 1, sort_order
  volume_method ('model|rows')       # миграция 0043: объём по ответу модели или сумма объёмов строк
  version, updated_by, updated_at    # правка со старой version — 409 kind_changed

section_kind_families                -- PK(kind_id, family_id)
  role ('check|excluded')            # сверять по семье / вынести из цены раздела

section_volume_requests              -- запрос модели: одна статья одной сметы
  request_hash UNIQUE                # одинаковые сметы участников дают один запрос
  work_category_id FK, body jsonb, answer jsonb   # answer есть тогда и только тогда, когда status = 'done'
  status ('pending|running|done|failed|privacy_hold')
  attempts, next_attempt_at, privacy_matches, privacy_released_by, privacy_released_at, created_at, answered_at

section_volume_attempts              -- попытки и деньги; CASCADE от запроса
  reserve_usd, cost_usd, outcome, error_text, raw_response, actual_model, prompt_tokens, completion_tokens
  # расход за сутки складывается с попытками каталога; незакрытая попытка считается резервом

section_confirmations                -- решение администратора; UNIQUE(estimate_id, kind_id, subject)
  subject ('volume|price')
  volume, volume_source ('model|check|manual')    # обязательны у subject = 'volume'
  price_place ('inside|elsewhere')                # обязателен у subject = 'price'
  fingerprint, coverage jsonb        # отпечаток того, что подтверждали; изменилось — решение не действует
  confirmed_by, confirmed_at         # estimate_id — CASCADE, kind_id — RESTRICT
```

`downgrade` удаляет все пять таблиц вместе с данными.

**Способ объёма** — миграция `0043` ([спека](../superpowers/specs/2026-12-26-concrete-section-design.md), раздел 1). `model` — прежний; `rows` — объём складывается из строк семьи вида, запросов к модели у такой статьи нет, вынесенных семей у вида быть не может, единица и её подпись из окна не меняются. Два вида «Генерального подряда» (подземная и надземная части, м³ бетона) заводит та же команда `python -m cli seed-section-kinds`.

## 22. Проверка ведомости до рассылки

Миграция `0044` ([спека](../superpowers/specs/2026-12-29-tender-sheet-check-design.md), раздел 1). Литералы CHECK продублированы из `models.py`, паритет — `test_sheet_schema.py`. Замечаний и счётчиков в базе нет: они вычисляются при чтении из строк, классификатора, площади и ответов модели (`services/sheet_view.py`). Запись в эти таблицы кэш сцен этапа не сбрасывает (`UNRELATED_TABLES` в `services/stage_cache.py`).

```
sheet_checks                         -- ведомость: один последний файл
  object_id FK SET NULL, area_manual > 0    # заполнено не больше одного из двух; можно ни одного
  filename, file_key, file_sha256, size_bytes, sheet_name
  layout jsonb, rows jsonb           # раскладка граф и разобранные строки; файл читается заново только при скачивании
  revision                           # растёт при замене файла; запись со старой — 409 sheet_changed
  hidden_words jsonb, skipped_rows jsonb    # скрытое и убранное человеком в окне отправки
  parts_map jsonb                    # последняя сборка частей: отпечатки, номера строк, отпечаток входов
  uploaded_by FK, uploaded_at, created_at   # uploaded_by при замене файла не меняется: от него зависит право удаления

sheet_decisions                      -- PK(check_id, item_key); CASCADE от ведомости
  item_key                           # хэш замечания и строки: решение само переходит в новый файл, если они те же
  kind, row_no, cell, fragment
  action ('accept|keep|answer'), value      # value пуст только у 'keep'
  decided_by FK, decided_at

sheet_model_requests                 -- часть ведомости; UNIQUE(check_id, request_hash), CASCADE от ведомости
  body jsonb, answer jsonb           # answer есть тогда и только тогда, когда status = 'done'
  status ('pending|running|done|failed|outdated')    # outdated: текст изменился, нужно новое подтверждение
  attempts, next_attempt_at, confirmed_by FK, confirmed_at, answered_at, created_at

sheet_model_attempts                 -- попытки и деньги, как section_volume_attempts
  request_id FK SET NULL             # удалённая ведомость суточный расход не уменьшает

sheet_dictionary_releases            -- «это обычное слово»; PK(check_id, entry_kind, entry_text)
  revision, rows_hash                # действует на показанные строки этой ревизии; изменился текст — не действует
  released_by FK, released_at
```
