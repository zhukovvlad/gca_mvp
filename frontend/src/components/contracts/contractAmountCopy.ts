import type { ContractCard, Decimal } from "@/types/domain";

/**
 * Ставка НДС без хвостовых нулей, как в паспорте: `"22.00"` → `"22"`, `"16.50"` → `"16.5"`.
 * Строковая работа без `Number`: значение приходит строкой `Decimal` и обратно не округляется.
 */
export function formatVatPercent(value: Decimal): string {
  const text = value.trim();
  if (!text.includes(".")) return text;
  return text.replace(/0+$/, "").replace(/\.$/, "");
}

/**
 * Подпись под суммой договора по `total_amount_source` (спека «Сумма договора из сметы» §5).
 * `none` — подписи нет. Пересчёт НДС называется, только когда известны обе ставки.
 */
export function contractAmountCaption(source: ContractCard["total_amount_source"]): string | null {
  switch (source.state) {
    case "estimate":
      return source.vat_base !== null && source.vat_target !== null
        ? `Из сметы договора, с пересчётом НДС ${formatVatPercent(source.vat_base)} % → ${formatVatPercent(source.vat_target)} %`
        : "Из сметы договора";
    case "no_total":
      return "Смета не даёт итога «Итого с НДС» — сумма правится вручную";
    case "negative_total":
      return "Итог сметы отрицательный — сумма правится вручную";
    case "none":
      return null;
  }
}
