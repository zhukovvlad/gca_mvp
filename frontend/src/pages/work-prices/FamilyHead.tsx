import { Link } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { WIDE_PAGE_ROUTE } from "@/lib/pageWidth";
import type { WorkPriceFamilyResponse } from "@/types/domain";

import { periodLabel } from "./workPriceFormat";
import { contractorsWord, contractsWord, CRUMB_ROOT, objectsWord, OPEN_IN_FAMILIES } from "./workPricesCopy";

/**
 * Шапка карточки (дизайн §6.3): хлебные крошки, название семьи и строка «₽ за м³ · N договоров на M объектах,
 * K подрядчиков · цены с – по». Счётчики и период — по выборке карточки (`contract_refs`: договоры облака и
 * цен видов). Кнопка «Открыть в «Семьях и контекстах»» — только при `can_edit` (ведёт на страницу «Семьи»).
 */
export function FamilyHead({ card, listHref }: { card: WorkPriceFamilyResponse; listHref: string }) {
  const refs = Object.values(card.contract_refs);
  const objects = new Set(refs.map((ref) => ref.object_id ?? `t:${ref.object_title}`)).size;
  const contractors = new Set(refs.map((ref) => ref.contractor_id ?? `t:${ref.contractor_title}`)).size;
  const months = refs.map((ref) => ref.month).filter((month): month is string => month !== null).sort();
  const unit = card.family.unit;
  return (
    <div className="flex flex-col gap-1.5">
      <nav aria-label="Путь" className="flex gap-1.5 text-xs text-fg-secondary">
        <Link to={listHref} className="hover:text-fg hover:underline">
          {CRUMB_ROOT}
        </Link>
        {card.family.category !== null && (
          <>
            <span aria-hidden>›</span>
            <span>{card.family.category}</span>
          </>
        )}
      </nav>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-serif text-[40px] leading-[1.1] font-medium tracking-[-0.005em] text-fg">{card.family.title}</h1>
          <p data-testid="family-sub" className="mt-1.5 text-[13px] text-fg-secondary">
            {unit !== null && <>₽ за {unit} · </>}
            {refs.length} {contractsWord(refs.length)} на {objects} {objectsWord(objects)}, {contractors}{" "}
            {contractorsWord(contractors)} · цены{" "}
            {periodLabel({ from: months[0] ?? null, to: months[months.length - 1] ?? null })}
          </p>
        </div>
        {card.family.can_edit && (
          <Button variant="outline" nativeButton={false} render={<Link to={WIDE_PAGE_ROUTE} />}>
            {OPEN_IN_FAMILIES}
          </Button>
        )}
      </div>
    </div>
  );
}

