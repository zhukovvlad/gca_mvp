import { WORK_PRICES_ROUTE } from "@/lib/pageWidth";
import type { SectionZone, WorkTypeRef } from "@/types/domain";

import { KEY_WORK_TYPES, KEY_ZONE } from "./useWorkPricesCard";

/**
 * Адрес карточки семьи «Цен работ» из панели строки «Против нашей цены» (спека §8.5): показ цен — как
 * на экране (`carried`), зона строки и вид договора тендера — выбором карточки. Тендер без вида — вид `none`.
 */
export function familyHistoryHref(
  familyId: number,
  opts: { zone: SectionZone | null; workType: WorkTypeRef | null; carried: URLSearchParams }
): string {
  const next = new URLSearchParams(opts.carried);
  next.set(KEY_WORK_TYPES, opts.workType === null ? "none" : String(opts.workType.id));
  if (opts.zone !== null) next.set(KEY_ZONE, opts.zone);
  return `${WORK_PRICES_ROUTE}/${familyId}?${next.toString()}`;
}
