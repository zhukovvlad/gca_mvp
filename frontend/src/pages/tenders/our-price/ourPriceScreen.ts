import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { UseQueryResult } from "@tanstack/react-query";

import { isInflationRefusal } from "@/components/inflation/refusalCodes";
import { compareDecimalStrings } from "@/lib/decimal";
import { parseId } from "@/lib/urlParams";
import { apiErrorCode, useInflationSeries, type Fetched } from "@/services/queries";
import type {
  ComparisonVatMode,
  Decimal,
  InflationSeries,
  OurPriceInflation,
  OurPriceParticipant,
  OurPriceRoundHead,
  OurPriceVatOptions,
} from "@/types/domain";

import type { VatView } from "./money";
import {
  PRICES_CAPTION_NET,
  PRICES_CAPTION_SHOWN_MIXED,
  pricesCaptionKp,
  pricesCaptionSingle,
  UNALLOCATED_ARTICLE,
  VAT_MIXED_RATES_LABEL,
  VAT_NET_LABEL,
  VAT_UNKNOWN_LABEL,
  vatShownLabel,
} from "./ourPriceCopy";

// ---------------------------------------------------------------------------
//  Адрес: четыре независимые величины (спека tender-controls §3.1)
// ---------------------------------------------------------------------------

/**
 * Выбранное положение блока управления. `singleRate` и `seriesId` — значения ключей адреса (`null`,
 * когда ключа нет): ставка «по умолчанию» — `vat_options.preselected`, ряд «по умолчанию» — первый
 * активный, их подставляет экран, когда они известны. `adjust` — «Привести».
 */
export interface Position {
  vatMode: ComparisonVatMode;
  singleRate: string | null;
  seriesId: number | null;
  adjust: boolean;
}

const RATE_RE = /^\d+(\.\d+)?$/;
const KEY_VAT_MODE = "vat_mode";
const KEY_SINGLE_RATE = "single_rate";
const KEY_SERIES = "series";
const KEY_INFLATION = "inflation";
const ADJUST = "adjust";
const KEY_UNIT = "unit";

/** Что показывает таблица статей этапа: ₽ на м² или сумму. В адресе — `unit=sum`. */
export type UnitMode = "sqm" | "sum";
/** Ключи положения в порядке, в котором они едут в соседние экраны. */
const CARRIED_KEYS = [KEY_VAT_MODE, KEY_SINGLE_RATE, KEY_SERIES, KEY_INFLATION, KEY_UNIT] as const;

function vatModeOf(raw: string | null): ComparisonVatMode {
  return raw === "own" || raw === "single" ? raw : "net";
}

/**
 * Положение блока живёт в адресе: `vat_mode` (`own` / `single` / `net`, нет ключа — «Без НДС»),
 * `single_rate`, `series`, `inflation=adjust` (нет ключа — «Номинал») и `unit=sum` (вид таблицы статей). Остальные ключи адреса
 * (`article`, `line`) положение не трогает. Старые ключи читаются как раньше и переписываются одним
 * `replace`: `vat=shown` — `vat_mode=own`, `inflation=<число>` — `series=<число>&inflation=adjust`.
 */
export function useTenderPriceUrl() {
  const [searchParams, setSearchParams] = useSearchParams();

  const legacyVat = searchParams.get("vat");
  const rawInflation = searchParams.get(KEY_INFLATION);
  const legacySeries = rawInflation === ADJUST ? null : parseId(rawInflation);
  const hasLegacy = legacyVat !== null || legacySeries !== null;

  const rawMode = searchParams.get(KEY_VAT_MODE);
  const vatMode: ComparisonVatMode =
    rawMode === null && legacyVat === "shown" ? "own" : vatModeOf(rawMode);
  const rawRate = searchParams.get(KEY_SINGLE_RATE);
  const singleRate = rawRate !== null && RATE_RE.test(rawRate) ? rawRate : null;
  const seriesKey = parseId(searchParams.get(KEY_SERIES));
  const seriesId = seriesKey ?? legacySeries;
  const adjust = rawInflation === ADJUST || legacySeries !== null;
  const unit: UnitMode = searchParams.get(KEY_UNIT) === "sum" ? "sum" : "sqm";

  // Старые ключи переписываются, как только замечены: новые ключи при этом не затираются.
  useEffect(() => {
    if (!hasLegacy) return;
    const next = new URLSearchParams(searchParams);
    next.delete("vat");
    if (legacyVat === "shown" && !searchParams.has(KEY_VAT_MODE)) next.set(KEY_VAT_MODE, "own");
    if (legacySeries !== null) {
      next.delete(KEY_INFLATION);
      if (!searchParams.has(KEY_SERIES)) next.set(KEY_SERIES, String(legacySeries));
      next.set(KEY_INFLATION, ADJUST);
    }
    setSearchParams(next, { replace: true });
  }, [hasLegacy, legacyVat, legacySeries, searchParams, setSearchParams]);

  function update(mutate: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(searchParams);
    mutate(next);
    setSearchParams(next, { replace: true });
  }

  /** Режим НДС. Выбранная единая ставка от режима не зависит и из адреса не уходит. */
  function setVatMode(mode: ComparisonVatMode) {
    update((p) => p.set(KEY_VAT_MODE, mode));
  }

  /** Выбор ставки в списке «Единая ставка» включает и режим «Единая». */
  function setSingleRate(rate: string) {
    update((p) => {
      p.set(KEY_VAT_MODE, "single");
      p.set(KEY_SINGLE_RATE, rate);
    });
  }

  /** Ряд хранится и в «Номинале». Снять ряд нельзя: без ключа экран берёт первый активный. */
  function setSeries(id: number) {
    update((p) => p.set(KEY_SERIES, String(id)));
  }

  function setAdjust(adjustOn: boolean) {
    update((p) => (adjustOn ? p.set(KEY_INFLATION, ADJUST) : p.delete(KEY_INFLATION)));
  }

  function setUnit(next: UnitMode) {
    update((p) => (next === "sum" ? p.set(KEY_UNIT, "sum") : p.delete(KEY_UNIT)));
  }

  /** Копирует ключи положения и вида таблицы в адрес перехода как есть (старые ключи — уже в новом виде). */
  function carry(next: URLSearchParams): URLSearchParams {
    const values: Record<(typeof CARRIED_KEYS)[number], string | null> = {
      [KEY_VAT_MODE]: searchParams.get(KEY_VAT_MODE) ?? (legacyVat === "shown" ? "own" : null),
      [KEY_SINGLE_RATE]: searchParams.get(KEY_SINGLE_RATE),
      [KEY_SERIES]: searchParams.get(KEY_SERIES) ?? (legacySeries === null ? null : String(legacySeries)),
      [KEY_INFLATION]: adjust ? ADJUST : null,
      [KEY_UNIT]: unit === "sum" ? "sum" : null,
    };
    for (const key of CARRIED_KEYS) {
      const value = values[key];
      if (value !== null) next.set(key, value);
    }
    return next;
  }

  const position: Position = { vatMode, singleRate, seriesId, adjust };
  return {
    searchParams,
    position,
    /** Ставка запроса по ключу адреса: только при `single`; без ключа ставку подставляет экран. */
    requestSingleRate: vatMode === "single" ? singleRate : null,
    /** Ряд запроса по ключу адреса: только при «Привести». */
    requestSeriesId: adjust ? seriesId : null,
    setVatMode,
    setSingleRate,
    setSeries,
    setAdjust,
    unit,
    setUnit,
    carry,
  };
}

export type TenderPriceUrl = ReturnType<typeof useTenderPriceUrl>;

// ---------------------------------------------------------------------------
//  Показанный кадр (ревью Codex гейта 3, P1)
// ---------------------------------------------------------------------------

/** Недоступные режимы: режим → подсказка в `title`. */
export type UnavailableModes = Partial<Record<ComparisonVatMode, string>>;

/** Как посчитаны и подписаны показанные цифры: выводится из показанного ответа, а не из адреса. */
export interface ShownPrices {
  /** В какой ставке цифры: `single` — единая `rate`, `own` — в ставке КП, `net` — без НДС. */
  view: "single" | "own" | "net";
  /** Единая ставка, с которой запрошен показанный ответ (эхо: `"20"`, `"16.5"`). */
  rate: string | null;
  /** Ряд, с которым запрошен показанный ответ; `null` — номинал. */
  seriesId: number | null;
  /** Метаданные приведения ответа; у панели и поиска их нет. */
  inflation: OurPriceInflation | null;
  /** Показан номинальный запрос из-за отказа приведения. */
  refused: boolean;
}

/** Поле пары денег: `shown` в единой ставке и в ставке КП, `net` — без НДС. */
export function vatViewOf(shown: ShownPrices): VatView {
  return shown.view === "net" ? "net" : "shown";
}

/**
 * Вид общей колонки наших договоров: `shown` при единой ставке или одной ставке участников, иначе нетто.
 */
export function commonView(historyRate: Decimal | null, view: VatView, singleRate: string | null): VatView {
  return view === "shown" && (singleRate !== null || historyRate !== null) ? "shown" : "net";
}

export function commonVatCaption(historyRate: Decimal | null, view: VatView, singleRate: string | null): string {
  if (view === "net") return VAT_NET_LABEL;
  const rate = singleRate ?? historyRate;
  return rate === null ? VAT_MIXED_RATES_LABEL : vatShownLabel(rate);
}

/**
 * Подпись ставки у сумм участника: без базы — «база НДС неизвестна» в любом режиме; при единой ставке —
 * она (эхо ответа), иначе ставка КП.
 */
export function participantVatCaption(
  participant: OurPriceParticipant,
  view: VatView,
  singleRate: string | null
): string {
  if (participant.vat_rate === null) return VAT_UNKNOWN_LABEL;
  if (view === "net") return VAT_NET_LABEL;
  return vatShownLabel(singleRate ?? participant.vat_rate);
}

/** Ответ этапа или разбора, как его видит кадр. */
export interface PricedResponse {
  tender: { id: number };
  round: OurPriceRoundHead;
  vat_options: OurPriceVatOptions;
  inflation?: OurPriceInflation;
  participants: OurPriceParticipant[];
}

export interface FrameInput<R> {
  fetched: Fetched<R>;
  /** Показан номинальный запрос при отказе основного. */
  refused: boolean;
}

export interface ShownFrame<R> {
  data: R;
  shown: ShownPrices;
  /** Режим НДС после недоступности: недоступный в адресе показывается как «Без НДС». */
  mode: ComparisonVatMode;
  unavailable: UnavailableModes;
}

function coerceMode(mode: ComparisonVatMode, unavailable: UnavailableModes): ComparisonVatMode {
  return unavailable[mode] === undefined ? mode : "net";
}

/**
 * Первое показанное должно отвечать тому, что просили: пока ничего не показано, ответ без ставки не
 * встаёт под «Единую», а номинал — под «Привести» (скелет до нужного ответа). Позже любой ответ
 * показывается вместе со своими подписями.
 */
function answersRequest<R>(
  input: FrameInput<R>,
  requested: Position,
  mode: ComparisonVatMode
): boolean {
  const { sent } = input.fetched;
  if ((sent.singleRate !== null) !== (mode === "single")) return false;
  if (mode === "single" && requested.singleRate !== null && sent.singleRate !== null) {
    if (compareDecimalStrings(sent.singleRate, requested.singleRate) !== 0) return false;
  }
  if (input.refused) return sent.seriesId === null;
  return sent.seriesId === (requested.adjust ? requested.seriesId : null);
}

/**
 * Цифры, которые экран показывал последними, вместе с положением, в котором они посчитаны: пока идёт
 * новый запрос (в том числе после отказа приведения, когда у упавшего запроса данных нет), они
 * остаются под серым слоем со своими подписями. Положение денег показанного ответа — `sent` ответа
 * (`Fetched`), а не адрес; `refused` кадр хранит вместе с ответом. `inScope` отсекает цифры чужого
 * этапа или участника. Ответ, пришедший не по порядку, кадром не становится: кадр следует за
 * текущим запросом, а не за последним пришедшим.
 */
export function useShownFrame<R extends object>(
  current: FrameInput<R> | undefined,
  requested: Position,
  inScope: (kept: R) => boolean,
  unavailable: (data: R) => UnavailableModes
): ShownFrame<R> | undefined {
  const [kept, setKept] = useState<FrameInput<R> | null>(null);
  const [plainView, setPlainView] = useState<"own" | "net">("net");

  let frame = kept;
  if (current !== undefined && (kept === null || current.fetched !== kept.fetched || current.refused !== kept.refused)) {
    const mode = coerceMode(requested.vatMode, unavailable(current.fetched.response));
    if (kept !== null || answersRequest(current, requested, mode)) {
      frame = { fetched: current.fetched, refused: current.refused };
      setKept(frame);
    }
  }
  // Ответ текущего запроса — своего этапа и участника по ключу; сохранённый кадр может быть чужим.
  const isCurrent = frame !== null && current !== undefined && frame.fetched === current.fetched;
  if (frame === null || (!isCurrent && !inScope(frame.fetched.response))) return undefined;

  const data = frame.fetched.response;
  const unavailableModes = unavailable(data);
  const mode = coerceMode(requested.vatMode, unavailableModes);
  // Режим без единой ставки запоминается при каждом показе: «Единая» без ответа на ставку называет цифры им.
  if (mode !== "single" && plainView !== mode) setPlainView(mode);
  const { sent } = frame.fetched;
  const view: ShownPrices["view"] = sent.singleRate !== null ? "single" : mode === "single" ? plainView : mode;
  return {
    data,
    mode,
    unavailable: unavailableModes,
    shown: {
      view,
      rate: sent.singleRate,
      seriesId: sent.seriesId,
      inflation: (data as { inflation?: OurPriceInflation }).inflation ?? null,
      refused: frame.refused,
    },
  };
}

/**
 * Недоступные режимы этапа и разбора (спека §3.2). Этап без известных баз: «Своя ставка» и «Единая»
 * недоступны. Разбор: то же, и при известных базах этапа — «Своя ставка» недоступна у участника без
 * своей базы.
 */
export function unavailableModesOf(
  data: { vat_options: OurPriceVatOptions; participants: OurPriceParticipant[] },
  scope: "round" | "offer",
  copy: { noBases: string; baseUnknown: string }
): UnavailableModes {
  if (data.vat_options.rates.length === 0) return { own: copy.noBases, single: copy.noBases };
  if (scope === "offer" && data.participants[0]?.vat_rate === null) return { own: copy.baseUnknown };
  return {};
}

// ---------------------------------------------------------------------------
//  Экран: ступени запросов, отказ приведения, кадр
// ---------------------------------------------------------------------------

/** Код отказа приведения из ошибки запроса; `undefined` — это не отказ приведения. */
export function inflationRefusalCode(error: unknown): string | undefined {
  const code = apiErrorCode(error);
  return isInflationRefusal(code) ? code : undefined;
}

/**
 * Откат к номиналу: при отказе приведения цифры берёт второй запрос без ряда, и его
 * же ошибка становится ошибкой экрана; без отказа — первый запрос.
 */
export function withNominalFallback<T>(
  refused: boolean,
  primary: { data: T | undefined; error: unknown; isError: boolean },
  nominal: { data: T | undefined; error: unknown; isError: boolean }
): { current: T | undefined; failure: unknown } {
  const source = refused ? nominal : primary;
  return { current: source.data, failure: source.isError ? source.error : null };
}

type Stage<R> = UseQueryResult<Fetched<R>>;

export interface TenderPriceScreenArgs<R extends PricedResponse> {
  /** Этап (и разбор в нём): варианты ставок известны на весь этап, при смене этапа они забываются. */
  scopeKey: string;
  url: TenderPriceUrl;
  /** Хук чтения экрана с ключом (ставка, ряд); вызывается одинаково при каждом рендере. */
  useStage: (singleRate: string | null, seriesId: number | null, opts: { enabled: boolean }) => Stage<R>;
  inScope: (kept: R) => boolean;
  unavailable: (data: R) => UnavailableModes;
}

function firstActiveSeriesId(series: InflationSeries[]): number | null {
  return series.filter((row) => row.is_active).sort((a, b) => a.id - b.id)[0]?.id ?? null;
}

/**
 * Ряд и режим приведения экрана: ряд — ключ `series` либо первый активный (список рядов, архивные
 * тоже: ряд из адреса может быть архивным), «Привести» без ряда невозможно. `pending` — ряда ещё
 * нет, а он нужен запросу: запрос ждёт список рядов.
 */
export function useTenderPriceSeries(url: TenderPriceUrl) {
  const seriesQ = useInflationSeries(true);
  const list = seriesQ.data ?? [];
  const pending = url.position.adjust && url.position.seriesId === null && seriesQ.isPending;
  const selectedSeriesId = url.position.seriesId ?? (seriesQ.isPending ? null : firstActiveSeriesId(list));
  const adjustOn = url.position.adjust && selectedSeriesId !== null;
  return {
    list,
    failed: seriesQ.isError,
    pending,
    selectedSeriesId,
    adjustOn,
    /** Ряд запроса: только при «Привести». */
    requestSeriesId: adjustOn ? selectedSeriesId : null,
  };
}

/**
 * Запросы и кадр экранов этапа и разбора (решение плана «Первое чтение по неполной ссылке»).
 * Действующие значения: ставка — ключ `single_rate` либо `preselected` ответа, ряд — ключ `series` либо
 * первый активный. Первым уходит запрос без ставки (варианты ставок берутся из него), запрос со
 * ставкой — когда варианты известны и `rates` не пуст, запрос с рядом — когда известен список рядов.
 * Отказ приведения у любого из запросов даёт номинальный запрос с той же ставкой.
 */
export function useTenderPriceScreen<R extends PricedResponse>(args: TenderPriceScreenArgs<R>) {
  const { scopeKey, url, useStage, inScope, unavailable } = args;
  const seriesState = useTenderPriceSeries(url);
  const { pending: seriesPending, selectedSeriesId, adjustOn, requestSeriesId: requestSeries } = seriesState;

  // Варианты ставок этапа: из самого свежего ответа этого этапа (`at` — время ответа, из которого они
  // взяты); живут в состоянии, чтобы решать, какие запросы идут. Старый ответ из кеша (например, ответ
  // без ставки, пока активен запрос со ставкой) их не откатывает.
  const [known, setKnown] = useState<{
    scopeKey: string;
    rates: Decimal[];
    preselected: Decimal | null;
    at: number;
  } | null>(null);
  const options = known !== null && known.scopeKey === scopeKey ? known : null;
  const wantsSingle = url.position.vatMode === "single";
  const effectiveRate = url.position.singleRate ?? options?.preselected ?? null;
  const singleReady = wantsSingle && options !== null && options.rates.length > 0 && effectiveRate !== null;

  const baseEnabled = !seriesPending && !singleReady;
  const base = useStage(null, requestSeries, { enabled: baseEnabled });
  const baseRefused = !singleReady && inflationRefusalCode(base.error) !== undefined;
  const baseNominal = useStage(null, null, { enabled: baseRefused });

  const singleEnabled = singleReady && !seriesPending;
  const single = useStage(effectiveRate, requestSeries, { enabled: singleEnabled });
  const singleRefused = singleReady && inflationRefusalCode(single.error) !== undefined;
  const singleNominal = useStage(effectiveRate, null, { enabled: singleRefused });

  const primary = singleReady ? single : base;
  const nominal = singleReady ? singleNominal : baseNominal;
  const refused = singleReady ? singleRefused : baseRefused;
  const refusalCode = inflationRefusalCode(primary.error);
  const { current, failure } = withNominalFallback(refused, primary, nominal);

  // Варианты ставок запоминаются из ответа своего этапа: по ним решается, идёт ли запрос со ставкой.
  // Принимается только ответ новее уже принятого (строго: две записи одного мгновения зациклили бы
  // экран); принятый новее записывается с его временем, даже если ставки те же.
  const answered = (current ?? base.data)?.response;
  const answeredAt = current !== undefined ? (refused ? nominal : primary).dataUpdatedAt : base.dataUpdatedAt;
  if (answered !== undefined && (options === null || answeredAt > options.at)) {
    setKnown({
      scopeKey,
      rates: answered.vat_options.rates,
      preselected: answered.vat_options.preselected,
      at: answeredAt,
    });
  }

  // Ответ источника старше принятых вариантов и с другими ставками (например, закешированный ответ без
  // ставки, пока свежий ответ со ставкой уже сказал, что вариантов нет): показывать его нельзя, он
  // перезапрашивается; пока он такой, на экране прежние цифры. Перезапрос — один раз на каждый
  // устаревший ответ источника: сам ответ (`current`) в зависимостях, иначе при смене ряда на другой
  // устаревший ответ (флаг и `refetch` наблюдателя те же) его перезапрос не ушёл бы.
  const sourceQuery = refused ? nominal : primary;
  const outdated =
    current !== undefined &&
    options !== null &&
    answeredAt < options.at &&
    (options.preselected !== current.response.vat_options.preselected ||
      options.rates.join() !== current.response.vat_options.rates.join());
  const refetchSource = sourceQuery.refetch;
  useEffect(() => {
    if (outdated) void refetchSource();
  }, [outdated, current, refetchSource]);

  const requested: Position = {
    vatMode: url.position.vatMode,
    singleRate: effectiveRate,
    seriesId: selectedSeriesId,
    adjust: adjustOn,
  };
  const source = refused ? nominal : primary;
  // Заглушка наблюдателя (`placeholderData`) — не ответ на текущий запрос: это может быть ответ давнего
  // положения этого же наблюдателя. Кадр её не принимает: под серым слоем остаётся то, что было на экране.
  const frame = useShownFrame<R>(
    current === undefined || source.isPlaceholderData || outdated ? undefined : { fetched: current, refused },
    requested,
    inScope,
    unavailable
  );

  return {
    frame,
    failure,
    refused,
    refusalCode,
    /** Запрос, чья ошибка — отказ приведения. */
    primary,
    /** Ряд запроса экрана (`null` — номинал): с ним же читает панель строки. */
    requestSeriesId: requestSeries,
    /** Серый слой: нужного ответа ещё нет, на экране — прежние цифры. */
    recalculating: current === undefined || source.isPlaceholderData || outdated,
    /** Положение для контролов: действующие ставка и ряд подставлены. */
    position: { ...requested, vatMode: frame?.mode ?? requested.vatMode },
    series: { list: seriesState.list, failed: seriesState.failed },
  };
}

// ---------------------------------------------------------------------------
//  Панель строки: свой запрос, откат на номинал, свой показанный кадр
// ---------------------------------------------------------------------------

/** Единая ставка запроса панели и поиска: только при «Единой» и только когда она известна. */
export function panelRequestRate(position: Position): string | null {
  return position.vatMode === "single" ? position.singleRate : null;
}

/** Ряд запроса панели и поиска: только при «Привести». */
export function panelRequestSeries(position: Position): number | null {
  return position.adjust ? position.seriesId : null;
}

/**
 * Положение панели для кадра: «Единая» без известной ставки запрашивается как «Без НДС» (запроса со
 * ставкой нет), иначе положение экрана как есть.
 */
export function panelRequestedPosition(position: Position): Position {
  return position.vatMode === "single" && position.singleRate === null ? { ...position, vatMode: "net" } : position;
}

/**
 * Чтение панели в положении экрана и его откат на номинал при отказе приведения (то же решение, что у
 * экранов этапа и разбора, но у панели свой запрос, свой отказ и свой кадр): запрос со ставкой и рядом;
 * отказ приведения у него даёт второй запрос с той же ставкой без ряда, его ошибка — ошибка панели.
 * Возвращает ответ источника (в том числе заглушку прошлого ключа), признак отказа и ошибку.
 */
export function usePanelRead<R>(
  position: Position,
  { useRead }: { useRead: (singleRate: string | null, seriesId: number | null, opts: { enabled: boolean }) => Stage<R> }
) {
  const rate = panelRequestRate(position);
  const series = panelRequestSeries(position);
  const primary = useRead(rate, series, { enabled: true });
  const refused = series !== null && inflationRefusalCode(primary.error) !== undefined;
  const nominal = useRead(rate, null, { enabled: refused });
  const source = refused ? nominal : primary;
  return {
    /** Ответ источника; заглушка прошлого ключа тоже. */
    data: source.data,
    /** Когда `data` получены. */
    dataUpdatedAt: source.dataUpdatedAt,
    refetch: source.refetch,
    isPlaceholderData: source.isPlaceholderData,
    isFetching: source.isFetching,
    refused,
    failure: source.isError ? source.error : null,
    /** Нужного ответа ещё нет: на экране прежние цифры. */
    recalculating: source.data === undefined || source.isPlaceholderData,
    /** Вход кадра: только настоящий ответ на текущий запрос, не заглушка. */
    frameInput: (source.data === undefined || source.isPlaceholderData ? undefined : { fetched: source.data, refused }) as
      | FrameInput<R>
      | undefined,
  };
}

// ---------------------------------------------------------------------------
//  Подписи и мелочи
// ---------------------------------------------------------------------------

/**
 * Прежние данные страницы без денежного положения (файл подрядчику): пока идёт новый запрос
 * (в том числе после отказа приведения, когда у упавшего запроса данных нет), они остаются под
 * серым слоем. `inScope` отсекает чужие данные.
 */
export function useKeptData<T>(current: T | undefined, inScope: (kept: T) => boolean): T | undefined {
  const [kept, setKept] = useState<T | null>(null);
  if (current !== undefined && current !== kept) setKept(current);
  const keptHere = kept !== null && inScope(kept) ? kept : undefined;
  return current ?? keptHere;
}

/**
 * Подпись цен показанного ответа (спека §3.3): «Цены без НДС» / «Цены с НДС N % — единая ставка» /
 * «Цены с НДС N % — ставка КП» / «Цены с НДС по ставке каждого КП» (этап с разными ставками).
 */
export function pricesCaption(
  shown: ShownPrices,
  own: { historyRate: Decimal | null; participantRate: Decimal | null; scope: "round" | "offer" }
): string {
  if (shown.view === "net") return PRICES_CAPTION_NET;
  if (shown.view === "single" && shown.rate !== null) return pricesCaptionSingle(shown.rate);
  const rate = own.scope === "offer" ? own.participantRate : own.historyRate;
  return rate === null ? PRICES_CAPTION_SHOWN_MIXED : pricesCaptionKp(rate);
}

/** Ключ статьи в адресе и в раскрытии: у «Нераспределённого» нет id. */
export function articleKey(id: number | null): string {
  return id === null ? UNALLOCATED_ARTICLE : String(id);
}

/**
 * Адрес «Открыть в смете» из панели строки КП: страница строки в смете договора аналога (спека
 * tender-controls §3.5). Два входа. `shown` — положение ПОКАЗАННЫХ цифр панели (режим, ставка и ряд
 * показанного ответа): по нему открывается страница строки: `own` — `single` по ставке КП `kpRate`
 * (строкой, как пришла: `16.50` остаётся `16.50`; ставки КП нет — `net`), `single` — по своей ставке,
 * `net` — без НДС; ряд при «Привести» идёт и в запрос страницы (`inflation_series_id`), и в «откуда
 * пришли». `position` — ВЫБРАННОЕ положение экрана (контролы): из него ключи возврата `panel_vat` /
 * `panel_rate` / `panel_series` / `panel_inflation` — после отказа ИПЦ или пока ответ не пришёл
 * «Вернуться к панели» несёт выбор пользователя, а не показанное. `panel_rate` — ключ адреса экрана
 * `savedSingleRate` в любом режиме (она хранится независимо от режима), без ключа — ставка «Единой».
 * `target_month` не передаётся: месяц разрешает сервер по этапу.
 */
export function contractLineHref(input: {
  contractId: number;
  analogId: number;
  kpLineId: number;
  shown: Position;
  position: Position;
  kpRate: Decimal | null;
  savedSingleRate: string | null;
}): string {
  const { contractId, analogId, kpLineId, shown, position, kpRate, savedSingleRate } = input;
  // Режим без своей ставки (нет базы КП, нет единой) — как «Без НДС».
  const effective = (p: Position) =>
    (p.vatMode === "own" && kpRate === null) || (p.vatMode === "single" && p.singleRate === null) ? "net" : p.vatMode;
  const pageVat = effective(shown);
  const pageRate = pageVat === "single" ? shown.singleRate : pageVat === "own" ? kpRate : null;
  const query: string[] = pageRate === null ? ["vat_mode=net"] : ["vat_mode=single", `single_rate=${pageRate}`];
  query.push(`panel_vat=${effective(position)}`);
  const panelRate = savedSingleRate ?? (position.vatMode === "single" ? position.singleRate : null);
  if (panelRate !== null) query.push(`panel_rate=${panelRate}`);
  if (shown.adjust && shown.seriesId !== null) query.push(`inflation_series_id=${shown.seriesId}`);
  if (position.seriesId !== null) query.push(`panel_series=${position.seriesId}`);
  if (position.adjust && position.seriesId !== null) query.push(`panel_inflation=${position.seriesId}`);
  query.push(`kp_line=${kpLineId}`);
  return `/contracts/${contractId}/lines/${analogId}?${query.join("&")}`;
}
