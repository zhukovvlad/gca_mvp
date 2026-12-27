import { cn } from "@/lib/utils";
import type { Decimal } from "@/types/domain";

import { formatMoney, formatShort } from "./money";
import { BIG_NUMBER } from "./offerTableModel";
import { OFFER_NO_SUM } from "./ourPriceCopy";

/** «95,97 млрд ₽»: число крупно, единица вдвое меньше; без суммы — «нет суммы». */
export function BigSum({ value, testId, tone, plus }: { value: Decimal | null; testId?: string; tone?: string; plus?: boolean }) {
  if (value === null) {
    return (
      <b data-testid={testId} className={cn(BIG_NUMBER, "text-fg-secondary")}>
        {OFFER_NO_SUM}
      </b>
    );
  }
  const [digits, unit] = formatShort(value, { sum: true, plus }).split("\u00A0");
  return (
    <b data-testid={testId} className={cn(BIG_NUMBER, tone)} title={formatMoney(value)}>
      {digits}{" "}
      <small className="text-[0.5em] font-medium tracking-normal">{unit === undefined ? "₽" : `${unit} ₽`}</small>
    </b>
  );
}
