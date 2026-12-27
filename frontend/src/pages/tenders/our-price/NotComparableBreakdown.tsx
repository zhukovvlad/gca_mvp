import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { Button, buttonVariants } from "@/components/ui/button";
import { compareDecimalStrings } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import type { MoneyPair, OurPriceLine, OurPriceOffer } from "@/types/domain";

import {
  breakdownGroups,
  breakdownReasonLabel,
  familyTree,
  flatLines,
  groupShareMode,
  rowNeedsParams,
  shareOf,
  type BreakdownGroup,
  type BreakdownReason,
  type FamilyNode,
  type ReasonKey,
  type VariantNode,
} from "./breakdownModel";
import { ASK_REASONS, GROUP_BG, widthPct } from "./breakdownUi";
import { LineParamsCell } from "./LineParamsCell";
import { formatMoney, formatQuantity, formatShort, pick, type VatView } from "./money";
import { BREAKDOWN_COPY, rowsLabel, WHY_CLOSE_LABEL, WHY_PICK_HINT, whyLead } from "./ourPriceCopy";

/** Порог «Показать ещё» (спека А13 §4.4): семей и строк варианта или плоского списка. */
const FAMILY_PAGE = 30;
const LINE_PAGE = 50;

/** Нетто пары равно нулю точно. */
function isZero(pair: MoneyPair | null): boolean {
  return pair !== null && compareDecimalStrings(pair.net, "0") === 0;
}

const QUEUE_LINK = "font-medium text-fg underline underline-offset-2";

function queueHref(zones: boolean): string {
  return zones ? "/families?tab=suggestions&queue=zones" : "/families?tab=suggestions";
}

export function Dot({ className }: { className: string }) {
  return <i className={cn("inline-block size-2.5 shrink-0 rounded-[3px]", className)} aria-hidden />;
}

export interface NotComparableBreakdownProps {
  offer: OurPriceOffer;
  vat: VatView;
  canOpenCatalog: boolean;
  onOpenLine: (positionItemId: number) => void;
  selected: ReasonKey | null;
  highlight: boolean;
  onSelect: (key: ReasonKey | null) => void;
  onClose: () => void;
}

/**
 * Разбор «Почему не с чем сравнить» (спека А13 §3, §4; дизайн §4.3): группы причин и список строк выбранной
 * причины; полоса долей и части суммы КП теперь в блоке «Из чего состоит КП». Выбранная причина, которой нет в
 * новых данных, снимается. Смену фильтра и оффера страница отдаёт ключом.
 */
export function NotComparableBreakdown({
  offer,
  vat,
  canOpenCatalog,
  onOpenLine,
  selected,
  highlight,
  onSelect,
  onClose,
}: NotComparableBreakdownProps) {
  const totals = offer.participants[0].totals;
  const groups = totals === null ? [] : breakdownGroups(totals);
  const present = selected !== null && groups.some((g) => g.reasons.some((r) => r.key === selected));
  const stale = selected !== null && !present;
  useEffect(() => {
    if (stale) onSelect(null);
  }, [stale, onSelect]);
  if (totals === null) return null;

  const activeKey = present ? selected : null;
  const activeGroup = groups.find((g) => g.reasons.some((r) => r.key === activeKey)) ?? null;
  const activeReason = activeGroup?.reasons.find((r) => r.key === activeKey) ?? null;

  const tile: MoneyPair = totals.not_comparable.total ?? { net: "0", shown: null };
  const groupMode = groupShareMode(tile, groups);
  const tileLines = groups.reduce((sum, g) => sum + g.lines, 0);

  // Суммы — короткие, как в плитках; полная величина — в подсказке строки.
  const money = (pair: MoneyPair | null): string => {
    const value = pick(pair, vat);
    return value === null ? "—" : `${formatShort(value)} ₽`;
  };
  const signed = (pair: MoneyPair | null): string => {
    const value = pick(pair, vat);
    return value === null ? "—" : `${formatShort(value, { plus: true })} ₽`;
  };

  const full = (pair: MoneyPair | null): string => {
    const value = pick(pair, vat);
    return value === null ? "—" : formatMoney(value);
  };
  const pickReason = (key: ReasonKey) => onSelect(selected === key ? null : key);
  const covered = totals.covered_by_sections?.amount ?? null;
  const coveredValue = pick(covered, vat);

  return (
    <section
      id="why-block"
      data-testid="breakdown"
      aria-label={BREAKDOWN_COPY.groupsTitle}
      className="scroll-mt-3 space-y-3 rounded-md border border-border-subtle bg-surface px-5 py-[18px] max-sm:min-w-0 max-sm:overflow-x-auto max-sm:p-4"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">{BREAKDOWN_COPY.groupsTitle}</h2>
          <p data-testid="why-summary" className="text-fg-secondary">
            {whyLead(money(tile), tileLines)}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="why-close"
          onClick={onClose}
          className="bg-surface hover:bg-surface-hover dark:bg-surface dark:hover:bg-surface-hover"
        >
          {WHY_CLOSE_LABEL}
        </Button>
      </div>
      {covered !== null && coveredValue !== null && compareDecimalStrings(covered.net, "0") === 1 && (
        <p data-testid="why-covered" className="text-fg-secondary">
          {BREAKDOWN_COPY.coveredBySections(`${formatShort(coveredValue)} ₽`)}
        </p>
      )}
      {groupMode.kind === "list" && (
        <p
          data-testid="groups-plaque"
          className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning-text"
        >
          {/* `zero_total` у групп — плитка не положительна, а не сумма КП ноль. */}
          {groupMode.why === "zero_total" ? BREAKDOWN_COPY.plaque.tile : BREAKDOWN_COPY.plaque.negative}
        </p>
      )}
      <div className="grid grid-cols-1 items-start gap-8 pt-1.5 min-[1001px]:grid-cols-[minmax(330px,2fr)_minmax(0,3fr)]">
        <div data-testid="breakdown-groups" className="grid gap-5">
          {groups.map((group) => (
            <GroupCard
              key={group.key}
              group={group}
              tile={tile}
              shares={groupMode.kind === "shares"}
              highlighted={highlight && group.key !== "contractor"}
              selected={activeKey}
              canOpenCatalog={canOpenCatalog}
              money={money}
              signed={signed}
              onReason={pickReason}
            />
          ))}
        </div>
        {activeKey !== null && activeGroup !== null && activeReason !== null ? (
          <ReasonList
            key={activeKey}
            reasonKey={activeKey}
            reason={activeReason}
            inCatalogGroup={activeGroup.key === "catalog"}
            lines={offer.lines}
            canOpenCatalog={canOpenCatalog}
            money={money}
            full={full}
            amountText={groupMode.kind === "shares" ? money(activeReason.amount) : signed(activeReason.amount)}
            onOpenLine={onOpenLine}
          />
        ) : (
          <p className="text-fg-secondary">{WHY_PICK_HINT}</p>
        )}
      </div>
    </section>
  );
}

interface MoneyProps {
  /** Суммы групп, причин, семей и вариантов: «млн / млрд». */
  money: (pair: MoneyPair | null) => string;
  /** Сумма строки целиком, как в смете. */
  full: (pair: MoneyPair | null) => string;
}

function GroupCard({
  group,
  tile,
  shares,
  highlighted,
  selected,
  canOpenCatalog,
  money,
  signed,
  onReason,
}: Pick<MoneyProps, "money"> & {
  group: BreakdownGroup;
  tile: MoneyPair;
  shares: boolean;
  highlighted: boolean;
  selected: ReasonKey | null;
  canOpenCatalog: boolean;
  signed: (pair: MoneyPair | null) => string;
  onReason: (key: ReasonKey) => void;
}) {
  const amount = shares ? money(group.amount) : signed(group.amount);
  return (
    <div
      data-testid={`group-${group.key}`}
      data-highlighted={highlighted}
      className={cn(
        "flex min-w-0 flex-col gap-1.5",
        highlighted && "rounded-sm bg-surface-sunken outline-2 outline-offset-4 outline-fg"
      )}
    >
      <div className="flex items-baseline gap-2 font-semibold">
        <Dot className={GROUP_BG[group.key]} />
        <span className="min-w-0 flex-1">{BREAKDOWN_COPY.groups[group.key]}</span>
        <span className="flex-none whitespace-nowrap">{amount}</span>
      </div>
      {shares && (
        <div className="h-1 overflow-hidden rounded-sm bg-track">
          <i
            data-testid={`group-bar-${group.key}`}
            style={{ width: widthPct(shareOf(group.amount, tile)) }}
            className={cn("block h-full", GROUP_BG[group.key])}
          />
        </div>
      )}
      <div className="flex flex-wrap items-baseline gap-x-2 text-sm text-fg-secondary">
        <span>{BREAKDOWN_COPY.mover[group.key]}</span>
        {shares && (
          <span>
            {isZero(group.amount) ? BREAKDOWN_COPY.noShare : BREAKDOWN_COPY.shareOfTile(shareOf(group.amount, tile))}
          </span>
        )}
        <span>{rowsLabel(group.lines)}</span>
        {group.key === "waiting" && canOpenCatalog && (
          <Link data-testid="link-queue-waiting" to={queueHref(false)} className={QUEUE_LINK}>
            {BREAKDOWN_COPY.actions.openQueue}
          </Link>
        )}
        {group.key === "contractor" && <span>{BREAKDOWN_COPY.actions.contractorComment}</span>}
        {group.key === "object" && <span>{BREAKDOWN_COPY.actions.fillArea}</span>}
      </div>
      {group.reasons.map((reason) => {
        const share =
          shares && reason.amount !== null
            ? isZero(reason.amount)
              ? BREAKDOWN_COPY.noShare
              : BREAKDOWN_COPY.shareOfTile(shareOf(reason.amount, tile))
            : null;
        return (
          <div key={reason.key} className="space-y-1">
            <Button
              type="button"
              variant="outline"
              data-testid={`reason-${reason.key}`}
              aria-pressed={selected === reason.key}
              title={[share, BREAKDOWN_COPY.todo[reason.key]].filter((part) => part !== null).join(" · ")}
              onClick={() => onReason(reason.key)}
              className="flex h-auto w-full cursor-pointer justify-between gap-3 px-2.5 py-1.5 text-left text-base font-normal whitespace-normal aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:font-medium dark:aria-pressed:bg-accent-soft"
            >
              <span className="min-w-0">{breakdownReasonLabel(reason.key)}</span>
              <span className="flex-none whitespace-nowrap">
                {/* У причины без денег («в КП нет цены») — только число строк. */}
                {!isZero(reason.amount) && (
                  <>
                    <span>{shares ? money(reason.amount) : signed(reason.amount)}</span> ·{" "}
                  </>
                )}
                {rowsLabel(reason.lines)}
              </span>
              <span className="sr-only">
                {share} {BREAKDOWN_COPY.todo[reason.key]}
              </span>
            </Button>
            {reason.key === "no_zone" && canOpenCatalog && (
              <Link data-testid="link-queue-no_zone" to={queueHref(true)} className={cn(QUEUE_LINK, "text-sm")}>
                {BREAKDOWN_COPY.actions.openQueue}
              </Link>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Строка списка: нажатие открывает панель строки; ячейка параметров — только у строки, чьи главные параметры расходятся с подписью варианта. */
function LineRow({
  line,
  variant,
  money,
  full,
  onOpenLine,
}: MoneyProps & { line: OurPriceLine; variant: VariantNode | null; onOpenLine: (id: number) => void }) {
  return (
    <div
      data-testid={`bline-${line.position_item_id}`}
      className="relative grid grid-cols-[1fr_3.5rem_6rem_9rem] items-start gap-2 border-b border-border-subtle px-1.5 py-1.5 text-xs hover:bg-surface-hover"
    >
      <div className="min-w-0">
        {/* Кнопка растянута на всю строку; ячейка параметров лежит поверх, чтобы её «подробнее» работало само. */}
        <button
          type="button"
          data-testid={`open-line-${line.position_item_id}`}
          data-line-open={line.position_item_id}
          onClick={() => onOpenLine(line.position_item_id)}
          className="line-clamp-2 cursor-pointer text-left after:absolute after:inset-0 after:content-['']"
        >
          {line.title}
        </button>
        {variant !== null && rowNeedsParams(line, variant) && (
          <div className="relative z-10">
            <LineParamsCell family={null} params={line.params} basis={line.params_basis} />
          </div>
        )}
      </div>
      <span className="text-right">{line.unit ?? ""}</span>
      <span className="text-right tabular-nums">
        {line.quantity === null ? "—" : formatQuantity(line.quantity)}
      </span>
      <span className="text-right tabular-nums" title={line.kp.total === null ? undefined : full(line.kp.total)}>
        {line.kp.total === null ? "—" : money(line.kp.total)}
      </span>
    </div>
  );
}

function LineHeader() {
  return (
    <div className="grid grid-cols-[1fr_3.5rem_6rem_9rem] gap-2 px-1.5 py-1 text-2xs text-fg-tertiary">
      <span>{BREAKDOWN_COPY.columns.title}</span>
      <span className="text-right">{BREAKDOWN_COPY.columns.unit}</span>
      <span className="text-right">{BREAKDOWN_COPY.columns.quantity}</span>
      <span className="text-right">{BREAKDOWN_COPY.columns.total}</span>
    </div>
  );
}

function MoreButton({ testId, onClick }: { testId: string; onClick: () => void }) {
  return (
    <Button type="button" variant="outline" size="sm" data-testid={testId} onClick={onClick} className="mt-2">
      {BREAKDOWN_COPY.showMore}
    </Button>
  );
}

function variantLabel(variant: VariantNode) {
  if (variant.id === null) return BREAKDOWN_COPY.nodes.noVariant;
  if (variant.labelParts !== null) {
    return variant.labelParts.map((part, index) => (
      <span key={part.name}>
        {index > 0 && " · "}
        {part.name}: <span className={cn(part.warn && "text-warning")}>{part.text}</span>
      </span>
    ));
  }
  return variant.fallbackLabel ?? BREAKDOWN_COPY.noVariantLabel;
}

/** Список выбранной причины; пока причина выбрана, раскрытые узлы и «Показать ещё» живут здесь, смена причины — новое состояние. */
function ReasonList({
  reasonKey,
  reason,
  inCatalogGroup,
  lines,
  canOpenCatalog,
  money,
  full,
  amountText,
  onOpenLine,
}: MoneyProps & {
  reasonKey: ReasonKey;
  reason: BreakdownReason;
  /** Сумма причины в том же виде, что у карточки причины: со знаком, когда доли не показываются. */
  amountText: string;
  inCatalogGroup: boolean;
  lines: OurPriceLine[];
  canOpenCatalog: boolean;
  onOpenLine: (id: number) => void;
}) {
  const flat = ASK_REASONS.has(reasonKey);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [familyLimit, setFamilyLimit] = useState(FAMILY_PAGE);
  const [lineLimits, setLineLimits] = useState<Record<string, number>>({});
  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const limitOf = (id: string) => lineLimits[id] ?? LINE_PAGE;
  const more = (id: string) => setLineLimits((current) => ({ ...current, [id]: limitOf(id) + LINE_PAGE }));

  const header = (
    <div>
      <h3 className="text-base font-semibold">
        {breakdownReasonLabel(reasonKey)} · {flat ? BREAKDOWN_COPY.listSuffix.flat : BREAKDOWN_COPY.listSuffix.tree}
      </h3>
      <p className="text-xs text-fg-secondary">
        {isZero(reason.amount) ? "" : `${amountText} · `}{rowsLabel(reason.lines)} · {BREAKDOWN_COPY.todo[reasonKey]}
      </p>
      <p className="mt-2 text-xs text-fg-secondary">{BREAKDOWN_COPY.listHint}</p>
    </div>
  );

  if (flat) {
    const rows = flatLines(lines, reasonKey);
    const limit = limitOf("flat");
    return (
      <div data-testid="reason-list" className="min-w-0 space-y-1">
        {header}
        <LineHeader />
        {rows.slice(0, limit).map((line) => (
          <LineRow key={line.position_item_id} line={line} variant={null} money={money} full={full} onOpenLine={onOpenLine} />
        ))}
        {rows.length > limit && <MoreButton testId="more-lines" onClick={() => more("flat")} />}
      </div>
    );
  }

  const tree = familyTree(lines, reasonKey);
  return (
    <div data-testid="reason-list" className="min-w-0 space-y-1.5">
      {header}
      {tree.slice(0, familyLimit).map((family) => (
        <FamilyRow
          key={family.id ?? "none"}
          family={family}
          open={open}
          toggle={toggle}
          limitOf={limitOf}
          more={more}
          catalogLinks={canOpenCatalog && inCatalogGroup}
          money={money}
          full={full}
          onOpenLine={onOpenLine}
        />
      ))}
      {tree.length > familyLimit && (
        <MoreButton testId="more-families" onClick={() => setFamilyLimit((value) => value + FAMILY_PAGE)} />
      )}
    </div>
  );
}

const ROW_CLASS =
  "grid w-full grid-cols-[1.25rem_1fr_9rem_4.5rem] items-center gap-2 px-2.5 py-1.5 text-left text-sm hover:bg-surface-sunken";

function FamilyRow({
  family,
  open,
  toggle,
  limitOf,
  more,
  catalogLinks,
  money,
  full,
  onOpenLine,
}: MoneyProps & {
  family: FamilyNode;
  open: ReadonlySet<string>;
  toggle: (id: string) => void;
  limitOf: (id: string) => number;
  more: (id: string) => void;
  catalogLinks: boolean;
  onOpenLine: (id: number) => void;
}) {
  const familyKey = String(family.id ?? "none");
  const expanded = open.has(`f:${familyKey}`);
  return (
    <div className="rounded-lg border border-border-subtle bg-surface">
      <button
        type="button"
        data-testid={`family-${familyKey}`}
        aria-expanded={expanded}
        onClick={() => toggle(`f:${familyKey}`)}
        className={cn(ROW_CLASS, "font-semibold")}
      >
        <span className="text-2xs text-fg-tertiary">{expanded ? "▼" : "▶"}</span>
        <span>{family.title ?? BREAKDOWN_COPY.nodes.noFamily}</span>
        <span className="text-right tabular-nums">{money(family.amount)}</span>
        <span className="text-right text-xs text-fg-secondary">{rowsLabel(family.lines)}</span>
      </button>
      {expanded && (
        <div className="pb-1.5 pl-6">
          {family.variants.map((variant) => {
            const variantKey = `${familyKey}-${variant.id ?? "none"}`;
            const variantOpen = open.has(`v:${variantKey}`);
            const limit = limitOf(`v:${variantKey}`);
            return (
              <div key={variantKey}>
                <div className="flex items-center">
                  <button
                    type="button"
                    data-testid={`variant-${variantKey}`}
                    aria-expanded={variantOpen}
                    onClick={() => toggle(`v:${variantKey}`)}
                    className={cn(ROW_CLASS, "font-medium")}
                  >
                    <span className="text-2xs text-fg-tertiary">{variantOpen ? "▼" : "▶"}</span>
                    <span>{variantLabel(variant)}</span>
                    <span className="text-right tabular-nums">{money(variant.amount)}</span>
                    <span className="text-right text-xs text-fg-secondary">{rowsLabel(variant.rows.length)}</span>
                  </button>
                  {catalogLinks && variant.contextId !== null && (
                    <Link
                      data-testid={`link-catalog-${variantKey}`}
                      to={`/families?context=${variant.contextId}`}
                      className={cn(buttonVariants({ variant: "outline", size: "xs" }), "mr-2 shrink-0")}
                    >
                      {BREAKDOWN_COPY.actions.inCatalog}
                    </Link>
                  )}
                </div>
                {variantOpen && (
                  <div className="mx-2.5 mb-1.5 ml-6 border-t border-border-subtle">
                    <LineHeader />
                    {variant.rows.slice(0, limit).map((line) => (
                      <LineRow
                        key={line.position_item_id}
                        line={line}
                        variant={variant}
                        money={money}
                        full={full}
                        onOpenLine={onOpenLine}
                      />
                    ))}
                    {variant.rows.length > limit && (
                      <MoreButton testId="more-lines" onClick={() => more(`v:${variantKey}`)} />
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
