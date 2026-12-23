import { useSearchParams } from "react-router-dom";

import { parseId } from "@/lib/urlParams";
import { useInflationSeries } from "@/services/queries";
import type { ComparisonVatMode, InflationSeries } from "@/types/domain";

/**
 * Показ цен «Цен работ»: НДС и приведение к ценам месяца в адресе (спека work-prices §8.2). Ключи те же,
 * что у `useTenderPriceUrl` (`vat_mode`, `single_rate`, `series`, `inflation=adjust`), плюс `target_month`:
 * у тендера месяц берётся из этапа, у раздела этапа нет, месяц выбирает человек. Выбор общий для списка и
 * карточки; остальные ключи адреса (фильтры, вкладка) хук не трогает.
 */
export const KEY_VAT_MODE = "vat_mode";
export const KEY_SINGLE_RATE = "single_rate";
export const KEY_SERIES = "series";
export const KEY_INFLATION = "inflation";
export const KEY_TARGET_MONTH = "target_month";
const ADJUST = "adjust";

/** Ключи показа в порядке, в котором они едут в соседний экран. */
const CARRIED_KEYS = [KEY_VAT_MODE, KEY_SINGLE_RATE, KEY_SERIES, KEY_INFLATION, KEY_TARGET_MONTH] as const;

const RATE_RE = /^\d+(\.\d+)?$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function vatModeOf(raw: string | null): ComparisonVatMode {
  return raw === "own" || raw === "single" ? raw : "net";
}

function firstActiveSeriesId(list: InflationSeries[]): number | null {
  return list.find((row) => row.is_active)?.id ?? null;
}

/** Положение показа: действующие значения (ряд — ключ адреса или первый активный). */
export interface PricePosition {
  vatMode: ComparisonVatMode;
  singleRate: string | null;
  seriesId: number | null;
  adjust: boolean;
}

/** Параметры запроса показа: подставляются в запрос раздела как есть. */
export interface PriceDisplayRequest {
  vat_mode: ComparisonVatMode;
  single_rate?: string;
  inflation_series_id?: number;
  target_month?: string;
}

export function usePriceDisplayUrl() {
  const [searchParams, setSearchParams] = useSearchParams();
  const seriesQ = useInflationSeries(true);

  const vatMode = vatModeOf(searchParams.get(KEY_VAT_MODE));
  const rawRate = searchParams.get(KEY_SINGLE_RATE);
  const singleRate = rawRate !== null && RATE_RE.test(rawRate) ? rawRate : null;
  const rawMonth = searchParams.get(KEY_TARGET_MONTH);
  const targetMonth = rawMonth !== null && MONTH_RE.test(rawMonth) ? rawMonth : null;
  const adjust = searchParams.get(KEY_INFLATION) === ADJUST;
  const seriesKey = parseId(searchParams.get(KEY_SERIES));

  const list = seriesQ.data ?? [];
  // «Привести» без ключа ряда берёт первый активный; пока список рядов не пришёл, запрос ждёт.
  const pending = adjust && seriesKey === null && seriesQ.isPending;
  const selectedSeriesId = seriesKey ?? (seriesQ.isPending ? null : firstActiveSeriesId(list));
  const adjustOn = adjust && selectedSeriesId !== null;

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

  /** Ряд хранится и в «Номинале». Снять ряд нельзя: без ключа берётся первый активный. */
  function setSeries(id: number) {
    update((p) => p.set(KEY_SERIES, String(id)));
  }

  function setAdjust(adjustOn: boolean) {
    update((p) => (adjustOn ? p.set(KEY_INFLATION, ADJUST) : p.delete(KEY_INFLATION)));
  }

  /** Месяц приведения; пустая строка снимает ключ (месяц разрешит сервер). */
  function setTargetMonth(month: string) {
    update((p) => (MONTH_RE.test(month) ? p.set(KEY_TARGET_MONTH, month) : p.delete(KEY_TARGET_MONTH)));
  }

  /**
   * Копирует ключи показа в адрес перехода как есть. `appliedRate` — единая ставка, с которой посчитан
   * показанный ответ (`single_rate` ответа): при режиме «Единая» она едет в адрес, даже когда в адресе
   * списка ключа нет и ставку выбрал сервер. Умолчание ставки у карточки считается по её выборке и могло
   * бы развести медиану списка и карточки.
   */
  function carry(next: URLSearchParams, appliedRate: string | null = null): URLSearchParams {
    for (const key of CARRIED_KEYS) {
      const value = searchParams.get(key);
      if (value !== null) next.set(key, value);
    }
    if (vatMode === "single" && appliedRate !== null) next.set(KEY_SINGLE_RATE, appliedRate);
    return next;
  }

  const position: PricePosition = { vatMode, singleRate, seriesId: selectedSeriesId, adjust: adjustOn };

  /** Показ запроса: ставка — только при «Единой», ряд и месяц — только при «Привести». */
  const request: PriceDisplayRequest = {
    vat_mode: vatMode,
    ...(vatMode === "single" && singleRate !== null ? { single_rate: singleRate } : {}),
    ...(adjustOn && selectedSeriesId !== null ? { inflation_series_id: selectedSeriesId } : {}),
    ...(adjustOn && targetMonth !== null ? { target_month: targetMonth } : {}),
  };

  return {
    searchParams,
    setSearchParams,
    position,
    /** Месяц из адреса; `null` — ключа нет (сервер берёт текущий). */
    targetMonth,
    request,
    /** Запрос ещё нельзя слать: ряд приведения нужен, а список рядов не пришёл. */
    pending,
    series: { list, failed: seriesQ.isError },
    setVatMode,
    setSingleRate,
    setSeries,
    setAdjust,
    setTargetMonth,
    carry,
  };
}

export type PriceDisplayUrl = ReturnType<typeof usePriceDisplayUrl>;
