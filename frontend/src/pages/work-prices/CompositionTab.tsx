import { Fragment, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { logRange } from "@/lib/scaleGeometry";
import type { WorkPriceCardParams, WorkPriceFamilyResponse, WorkPriceTypeKey } from "@/types/domain";

import { ContextRows } from "./ContextRows";
import { FacetBar } from "./FacetBar";
import type { SessionChanges as Session } from "./sessionState";
import { SessionChanges } from "./SessionChanges";
import { type Expansion, type PoolGuard } from "./useWorkPricesCard";
import { sortVariants, type VariantSort } from "./variantModel";
import { ScaleHead, VariantRow } from "./VariantRow";
import {
  GROUP_UNSPECIFIED,
  SCALE_HEAD_BASIS,
  SCALE_HEAD_VARIANT,
  SINGLES_COLLAPSE,
  singlesMore,
  VANISHED_NOTE,
  VARIANTS_EMPTY,
} from "./workPricesCopy";

/** Прокрутка к контексту, выбранному в облаке: строка ищется, пока раскрытие догружается; вспыхивает фоном. */
function useScrollToContext(target: { contextId: number; n: number } | null) {
  useEffect(() => {
    if (target === null) return;
    let frame = 0;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seek = () => {
      const row = document.querySelector<HTMLElement>(`[data-testid="context-row"][data-context="${target.contextId}"]`);
      if (row === null) {
        tries += 1;
        if (tries < 180) frame = requestAnimationFrame(seek);
        return;
      }
      row.scrollIntoView?.({ block: "center", behavior: "smooth" });
      row.dataset.flash = "true";
      timer = setTimeout(() => delete row.dataset.flash, 1500);
    };
    frame = requestAnimationFrame(seek);
    return () => {
      cancelAnimationFrame(frame);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [target]);
}

const FOLD_BUTTON =
  "h-auto w-full justify-start rounded-none border-0 border-b border-border-subtle bg-surface-sunken py-3 pr-6 pl-[46px] text-left text-[13px] font-normal whitespace-normal text-fg-secondary hover:bg-surface-sunken hover:text-fg";

/** Строка «Ещё N вариантов — у каждого один договор» и обратная «Свернуть»; своя у основной группы и у неуточнённой. */
function SinglesFold({
  idPrefix,
  hidden,
  expanded,
  canCollapse,
  onChange,
}: {
  idPrefix: string;
  hidden: number;
  expanded: boolean;
  canCollapse: boolean;
  onChange: (expanded: boolean) => void;
}) {
  const more = singlesMore(hidden);
  return (
    <>
      {hidden > 0 && (
        <Button type="button" variant="ghost" data-testid={`${idPrefix}-more`} onClick={() => onChange(true)} className={FOLD_BUTTON}>
          <span>
            {more.before}
            <b className="font-medium text-fg">{more.bold}</b>
            {more.after}
          </span>
        </Button>
      )}
      {expanded && canCollapse && (
        <Button type="button" variant="ghost" data-testid={`${idPrefix}-less`} onClick={() => onChange(false)} className={FOLD_BUTTON}>
          {SINGLES_COLLAPSE}
        </Button>
      )}
    </>
  );
}

/**
 * Вкладка «Состав семьи» (дизайн §6.4): фасеты по главным параметрам, варианты с мини-шкалой и ценой, три
 * ступени раскрытия — вариант, контексты, строки смет. Варианты с одним договором свёрнуты строкой «Ещё N
 * вариантов…», варианты с неуточнёнными главными параметрами — отдельной группой ниже. Раскрытия грузятся по
 * требованию; раскрытие, чьего варианта или контекста в новом ответе нет, сворачивается с пометкой.
 */
export function CompositionTab({
  familyId,
  card,
  cardSettled,
  params,
  guard,
  expansion,
  typeOrder,
  values,
  onValues,
  sort,
  reveal,
  session,
}: {
  familyId: number;
  card: WorkPriceFamilyResponse;
  /** Запрос карточки дозагружен: исчезнувшие варианты можно сворачивать. */
  cardSettled: boolean;
  params: WorkPriceCardParams;
  guard: PoolGuard;
  expansion: Expansion;
  typeOrder: readonly WorkPriceTypeKey[];
  values: string | null;
  onValues: (values: string | null) => void;
  sort: VariantSort;
  /** Контекст, выбранный в облаке: к нему прокручивается список. */
  reveal: { contextId: number; n: number } | null;
  /** Правки состава этой сессии (меню «⋯» и список внизу). */
  session: Session;
}) {
  const [showSingles, setShowSingles] = useState(false);
  const [showUnspecSingles, setShowUnspecSingles] = useState(false);
  const { variants: openVariants, vanishVariant } = expansion;
  const unit = card.family.unit;

  useEffect(() => {
    if (!cardSettled) return;
    const present = new Set(card.variants.map((v) => v.variant_id));
    for (const variantId of openVariants) {
      if (!present.has(variantId)) vanishVariant(variantId);
    }
  }, [cardSettled, card.variants, openVariants, vanishVariant]);
  useScrollToContext(reveal);

  const axis = useMemo(() => logRange(card.cloud.map((p) => Number(p.price)), { trim: true }), [card.cloud]);
  const regularAll = sortVariants(
    card.variants.filter((v) => !v.unspecified),
    sort
  );
  const unspecified = sortVariants(
    card.variants.filter((v) => v.unspecified),
    sort
  );
  const regular = showSingles ? regularAll : regularAll.filter((v) => !v.single_contract || openVariants.has(v.variant_id));
  const hiddenSingles = regularAll.length - regular.length;
  const unspecifiedShown = showUnspecSingles
    ? unspecified
    : unspecified.filter((v) => !v.single_contract || openVariants.has(v.variant_id));
  const hiddenUnspecified = unspecified.length - unspecifiedShown.length;

  const renderVariant = (variant: WorkPriceFamilyResponse["variants"][number]) => {
    const open = openVariants.has(variant.variant_id);
    const controlsId = `variant-${variant.variant_id}-contexts`;
    return (
      <Fragment key={variant.variant_id}>
        <VariantRow
          variant={variant}
          axis={axis}
          typeOrder={typeOrder}
          open={open}
          onToggle={() => expansion.toggleVariant(variant.variant_id)}
          controlsId={controlsId}
        />
        {open && (
          <ContextRows
            id={controlsId}
            familyId={familyId}
            variantId={variant.variant_id}
            params={params}
            guard={guard}
            expansion={expansion}
            unit={unit}
            typeOrder={typeOrder}
            family={card.family}
            session={session}
          />
        )}
      </Fragment>
    );
  };

  return (
    <div data-testid="composition-tab">
      {expansion.vanished && (
        <p role="status" data-testid="vanished-note" className="border-b border-border-subtle bg-info-soft px-6 py-2 text-[13px] text-info-text">
          {VANISHED_NOTE}
        </p>
      )}
      <FacetBar facets={card.filters.facets} values={values} onChange={onValues} />
      {card.variants.length === 0 ? (
        <div className="px-6 py-3.5 text-[13px] text-fg-secondary bg-surface-sunken">{VARIANTS_EMPTY}</div>
      ) : (
        <>
          <ScaleHead axis={axis} unit={unit} left={SCALE_HEAD_VARIANT} basis={SCALE_HEAD_BASIS} />
          {regular.map(renderVariant)}
          <SinglesFold
            idPrefix="singles"
            hidden={hiddenSingles}
            expanded={showSingles}
            canCollapse={regularAll.some((v) => v.single_contract)}
            onChange={setShowSingles}
          />
          {unspecified.length > 0 && (
            <>
              <div
                data-testid="group-unspecified"
                className="border-b border-border-subtle bg-surface-sunken px-6 pt-3.5 pb-1.5 text-xs text-fg-secondary"
              >
                {GROUP_UNSPECIFIED}
              </div>
              {unspecifiedShown.map(renderVariant)}
              <SinglesFold
                idPrefix="unspecified-singles"
                hidden={hiddenUnspecified}
                expanded={showUnspecSingles}
                canCollapse={unspecified.some((v) => v.single_contract)}
                onChange={setShowUnspecSingles}
              />
            </>
          )}
        </>
      )}
      <SessionChanges session={session} />
    </div>
  );
}
