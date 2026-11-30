import { useState } from "react";
import { Link } from "react-router-dom";

import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
  stripParts,
  stripShareMode,
  type BreakdownGroup,
  type BreakdownReason,
  type FamilyNode,
  type GroupKey,
  type ReasonKey,
  type ShareMode,
  type StripPart,
  type StripPartKey,
  type VariantNode,
} from "./breakdownModel";
import { LineParamsCell } from "./LineParamsCell";
import { formatMoney, formatQuantity, formatSigned, pick, type VatView } from "./money";
import { BREAKDOWN_COPY, linesCount } from "./ourPriceCopy";

export interface NotComparableBreakdownProps {
  offer: OurPriceOffer;
  vat: VatView;
  canOpenCatalog: boolean;
  onOpenLine: (positionItemId: number) => void;
}

/** Порог «Показать ещё» (спека А13 §4.4): семей и строк варианта или плоского списка. */
const FAMILY_PAGE = 30;
const LINE_PAGE = 50;

/** Цвета групп и частей полосы — токены проекта, как в макете. */
const GROUP_BG: Record<GroupKey, string> = {
  waiting: "bg-info",
  catalog: "bg-warning",
  contractor: "bg-mark-contractor",
  object: "bg-mark-freshest",
  no_analog: "bg-neutral-dot",
};
const HATCH_UNITS =
  "bg-[repeating-linear-gradient(45deg,var(--neutral-border),var(--neutral-border)_4px,var(--neutral-soft)_4px,var(--neutral-soft)_8px)]";
const HATCH_OUTSIDE =
  "bg-[repeating-linear-gradient(-45deg,var(--neutral-dot),var(--neutral-dot)_1px,var(--neutral-soft)_1px,var(--neutral-soft)_5px)]";

const ASK_REASONS: ReadonlySet<ReasonKey> = new Set<ReasonKey>(["lump_sum", "no_price", "unknown_vat_base"]);

/** Ширина сегмента в процентах: только конечное число из `[0, 100]`, `NaN` и минус в стиль не попадают. */
function widthPct(percent: number): string {
  const value = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
  return `${value}%`;
}

/** Нетто пары равно нулю точно. */
function isZero(pair: MoneyPair | null): boolean {
  return pair !== null && compareDecimalStrings(pair.net, "0") === 0;
}

function queueHref(zones: boolean): string {
  return zones ? "/families?tab=suggestions&queue=zones" : "/families?tab=suggestions";
}

function Dot({ className }: { className: string }) {
  return <i className={cn("inline-block size-2.5 shrink-0 rounded-[3px]", className)} aria-hidden />;
}

/**
 * Блок «Почему не с чем сравнить» (спека А13 §3, §4): полоса «что система сравнила и что нет», группы причин и
 * список строк выбранной причины. Состояние — выбранная причина и подсветка четырёх групп; смену фильтра и оффера
 * страница отдаёт ключом. Выбранная причина, которой нет в новых данных, снимается.
 */
export function NotComparableBreakdown({ offer, vat, canOpenCatalog, onOpenLine }: NotComparableBreakdownProps) {
  const [selected, setSelected] = useState<ReasonKey | null>(null);
  const [highlight, setHighlight] = useState(false);
  const totals = offer.participants[0].totals;
  if (totals === null) return null;

  const groups = breakdownGroups(totals);
  const present = selected !== null && groups.some((g) => g.reasons.some((r) => r.key === selected));
  if (selected !== null && !present) setSelected(null);
  const activeKey = present ? selected : null;
  const activeGroup = groups.find((g) => g.reasons.some((r) => r.key === activeKey)) ?? null;
  const activeReason = activeGroup?.reasons.find((r) => r.key === activeKey) ?? null;

  const kp = totals.kp_total;
  const parts = stripParts(totals, groups);
  const stripMode: ShareMode | null = kp === null ? null : stripShareMode(kp, parts, groups);
  const tile: MoneyPair = totals.not_comparable.total ?? { net: "0", shown: null };
  const groupMode = groupShareMode(tile, groups);

  const money = (pair: MoneyPair | null): string => formatMoney(pick(pair, vat));
  const signed = (pair: MoneyPair | null): string => {
    const value = pick(pair, vat);
    return value === null ? "—" : formatSigned(value);
  };

  const pickReason = (key: ReasonKey) => {
    setSelected((current) => (current === key ? null : key));
    setHighlight(false);
  };
  const pickAsk = () => {
    const ask = groups.find((g) => g.key === "contractor");
    if (ask !== undefined) setSelected(ask.reasons[0].key);
    setHighlight(false);
  };
  const toggleHighlight = () => setHighlight((value) => !value);

  const onPart = (key: StripPartKey): (() => void) | null =>
    key === "cannot" ? toggleHighlight : key === "ask" ? pickAsk : null;

  return (
    <div data-testid="breakdown" className="space-y-4">
      {kp !== null && stripMode !== null && (
        <StripCard
          kp={kp}
          parts={parts}
          groups={groups}
          mode={stripMode}
          highlight={highlight}
          money={money}
          signed={signed}
          onPart={onPart}
          totalText={BREAKDOWN_COPY.stripTotal(money(kp))}
        />
      )}
      <Card data-testid="breakdown-groups">
        <CardHeader>
          <CardTitle>{BREAKDOWN_COPY.groupsTitle}</CardTitle>
          {groupMode.kind === "list" && (
            <p
              data-testid="groups-plaque"
              className="rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-sm text-warning-text"
            >
              {/* `zero_total` у групп — плитка не положительна, а не сумма КП ноль. */}
              {groupMode.why === "zero_total" ? BREAKDOWN_COPY.plaque.tile : BREAKDOWN_COPY.plaque.negative}
            </p>
          )}
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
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
          {activeKey !== null && activeGroup !== null && activeReason !== null && (
            <ReasonList
              key={activeKey}
              reasonKey={activeKey}
              reason={activeReason}
              inCatalogGroup={activeGroup.key === "catalog"}
              lines={offer.lines}
              canOpenCatalog={canOpenCatalog}
              money={money}
              amountText={groupMode.kind === "shares" ? money(activeReason.amount) : signed(activeReason.amount)}
              onOpenLine={onOpenLine}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}

interface MoneyProps {
  money: (pair: MoneyPair | null) => string;
}

function StripCard({
  kp,
  parts,
  groups,
  mode,
  highlight,
  money,
  signed,
  onPart,
  totalText,
}: MoneyProps & {
  kp: MoneyPair;
  parts: StripPart[];
  groups: BreakdownGroup[];
  mode: ShareMode;
  highlight: boolean;
  signed: (pair: MoneyPair | null) => string;
  onPart: (key: StripPartKey) => (() => void) | null;
  totalText: string;
}) {
  const shares = mode.kind === "shares";
  const cannotGroups = groups.filter((g) => g.key !== "contractor");
  const cannot = parts.find((p) => p.key === "cannot");

  const segmentClass = (key: StripPartKey): string => {
    switch (key) {
      case "compared":
        return "bg-accent";
      case "ask":
        return "bg-mark-contractor";
      case "unit_mismatch":
        return HATCH_UNITS;
      case "outside":
        return HATCH_OUTSIDE;
      default:
        return "";
    }
  };

  return (
    <Card data-testid="breakdown-strip">
      <CardHeader>
        <CardTitle>{BREAKDOWN_COPY.stripTitle}</CardTitle>
        <p data-testid="strip-total" className="text-sm text-fg-secondary">
          {totalText}
        </p>
        {mode.kind === "list" && (
          <p
            data-testid="strip-plaque"
            className="rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-sm text-warning-text"
          >
            {BREAKDOWN_COPY.plaque[mode.why]}
          </p>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        {shares && (
          <div data-testid="strip-bar" className="flex h-5 gap-0.5 overflow-hidden rounded-lg bg-neutral-soft">
            {parts.map((part) => {
              const style = { width: widthPct(shareOf(part.amount, kp)) };
              // Сегмент нулевой ширины не виден — в порядок Tab не входит; действие остаётся у карточки части.
              const tabIndex = style.width === "0%" ? -1 : undefined;
              const handler = onPart(part.key);
              const label = BREAKDOWN_COPY.parts[part.key];
              if (part.key === "cannot") {
                return (
                  <button
                    key={part.key}
                    type="button"
                    data-testid="seg-cannot"
                    tabIndex={tabIndex}
                    aria-pressed={highlight}
                    aria-label={label}
                    title={label}
                    style={style}
                    onClick={handler ?? undefined}
                    className={cn("flex h-full min-w-0 gap-px", highlight && "outline-2 -outline-offset-2 outline-fg")}
                  >
                    {cannotGroups.map((group) => (
                      <i
                        key={group.key}
                        data-testid={`sub-${group.key}`}
                        title={BREAKDOWN_COPY.groups[group.key]}
                        style={{ width: widthPct(cannot === undefined ? 0 : shareOf(group.amount, cannot.amount)) }}
                        className={cn("block h-full", GROUP_BG[group.key])}
                      />
                    ))}
                  </button>
                );
              }
              if (handler !== null) {
                return (
                  <button
                    key={part.key}
                    type="button"
                    data-testid={`seg-${part.key}`}
                    tabIndex={tabIndex}
                    aria-label={label}
                    title={label}
                    style={style}
                    onClick={handler}
                    className={cn("h-full min-w-0", segmentClass(part.key))}
                  />
                );
              }
              return (
                <span
                  key={part.key}
                  data-testid={`seg-${part.key}`}
                  title={label}
                  style={style}
                  className={cn("block h-full min-w-0", segmentClass(part.key))}
                />
              );
            })}
          </div>
        )}
        <div
          className={cn("grid gap-2 sm:grid-cols-2", parts.length >= 5 ? "lg:grid-cols-5" : "lg:grid-cols-4")}
        >
          {parts.map((part) => {
            const handler = shares ? null : onPart(part.key);
            const body = (
              <>
                <span className="flex items-center gap-1.5 text-xs text-fg-secondary">
                  {part.key === "compared" && <Dot className="bg-accent" />}
                  {part.key === "ask" && <Dot className="bg-mark-contractor" />}
                  {BREAKDOWN_COPY.parts[part.key]}
                </span>
                <span className="block font-mono text-base tabular-nums">
                  {shares ? money(part.amount) : signed(part.amount)}
                </span>
                {shares && (
                  <span className="block text-xs text-fg-secondary">{BREAKDOWN_COPY.shareOfKp(shareOf(part.amount, kp))}</span>
                )}
                {part.lines !== null && <span className="block text-xs text-fg-secondary">{linesCount(part.lines)}</span>}
                {part.key === "cannot" && cannotGroups.length > 0 && (
                  <span data-testid="cannot-caption" className="mt-1 block text-2xs text-fg-tertiary">
                    {BREAKDOWN_COPY.caption.prefix}
                    {cannotGroups.map((group, index) => (
                      <span key={group.key}>
                        {index > 0 && BREAKDOWN_COPY.caption.join}
                        <Dot className={GROUP_BG[group.key]} /> {BREAKDOWN_COPY.groupsShort[group.key]}
                      </span>
                    ))}
                  </span>
                )}
              </>
            );
            const base = "rounded-lg border border-border-subtle bg-surface-hover p-2.5 text-left text-sm";
            return handler === null ? (
              <div key={part.key} data-testid={`part-${part.key}`} className={base}>
                {body}
              </div>
            ) : (
              <button
                key={part.key}
                type="button"
                data-testid={`part-${part.key}`}
                aria-pressed={part.key === "cannot" ? highlight : undefined}
                onClick={handler}
                className={cn(base, "transition-colors hover:bg-surface-sunken")}
              >
                {body}
              </button>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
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
}: MoneyProps & {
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
        "flex flex-col gap-1.5 rounded-lg border border-border-subtle bg-surface-hover p-2.5",
        highlighted && "border-fg ring-1 ring-fg"
      )}
    >
      <div className="flex items-center gap-1.5 text-sm font-semibold">
        <Dot className={GROUP_BG[group.key]} />
        {BREAKDOWN_COPY.groups[group.key]}
      </div>
      <div className="text-xs text-fg-secondary">{BREAKDOWN_COPY.mover[group.key]}</div>
      <div className="font-mono text-lg tabular-nums">{amount}</div>
      {shares && (
        <div className="h-1.5 overflow-hidden rounded-sm bg-neutral-soft">
          <i
            data-testid={`group-bar-${group.key}`}
            style={{ width: widthPct(shareOf(group.amount, tile)) }}
            className={cn("block h-full", GROUP_BG[group.key])}
          />
        </div>
      )}
      <div className="flex justify-between gap-2 text-xs text-fg-secondary">
        <span>
          {shares
            ? isZero(group.amount)
              ? BREAKDOWN_COPY.noShare
              : BREAKDOWN_COPY.shareOfTile(shareOf(group.amount, tile))
            : ""}
        </span>
        <span>{linesCount(group.lines)}</span>
      </div>
      {group.key === "waiting" && canOpenCatalog && (
        <Link
          data-testid="link-queue-waiting"
          to={queueHref(false)}
          className={cn(buttonVariants({ variant: "outline", size: "xs" }), "self-start")}
        >
          {BREAKDOWN_COPY.actions.openQueue}
        </Link>
      )}
      {group.key === "contractor" && (
        <span className="text-xs text-fg-tertiary">{BREAKDOWN_COPY.actions.contractorComment}</span>
      )}
      {group.key === "object" && <span className="text-xs text-fg-tertiary">{BREAKDOWN_COPY.actions.fillArea}</span>}
      <div className="mt-1 flex flex-col gap-1 border-t border-border-subtle pt-1.5">
        {group.reasons.map((reason) => (
          <div key={reason.key} className="space-y-1">
            <button
              type="button"
              data-testid={`reason-${reason.key}`}
              aria-pressed={selected === reason.key}
              onClick={() => onReason(reason.key)}
              className={cn(
                "block w-full rounded-lg border border-border-subtle bg-surface px-2 py-1.5 text-left transition-colors hover:bg-surface-sunken",
                selected === reason.key && "border-fg bg-surface-sunken ring-1 ring-fg"
              )}
            >
              <span className="block text-sm">{breakdownReasonLabel(reason.key)}</span>
              <span className="mt-0.5 flex justify-between gap-2 text-xs text-fg-secondary">
                <span className="font-mono text-fg">{shares ? money(reason.amount) : signed(reason.amount)}</span>
                <span>
                  {shares && reason.amount !== null
                    ? `${isZero(reason.amount) ? BREAKDOWN_COPY.noShare : BREAKDOWN_COPY.shareOfTile(shareOf(reason.amount, tile))} · `
                    : ""}
                  {linesCount(reason.lines)}
                </span>
              </span>
              <span className="mt-0.5 block text-xs text-fg-secondary">{BREAKDOWN_COPY.todo[reason.key]}</span>
            </button>
            {reason.key === "no_zone" && canOpenCatalog && (
              <Link
                data-testid="link-queue-no_zone"
                to={queueHref(true)}
                className={buttonVariants({ variant: "outline", size: "xs" })}
              >
                {BREAKDOWN_COPY.actions.openQueue}
              </Link>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Строка списка: нажатие открывает панель строки; ячейка параметров — только у строки, чьи главные параметры расходятся с подписью варианта. */
function LineRow({
  line,
  variant,
  money,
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
      <span className="text-right font-mono tabular-nums">
        {line.quantity === null ? "—" : formatQuantity(line.quantity)}
      </span>
      <span className="text-right font-mono tabular-nums">{line.kp.total === null ? "—" : money(line.kp.total)}</span>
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
        {amountText} · {linesCount(reason.lines)} · {BREAKDOWN_COPY.todo[reasonKey]}
      </p>
      <p className="mt-2 text-xs text-fg-secondary">{BREAKDOWN_COPY.listHint}</p>
    </div>
  );

  if (flat) {
    const rows = flatLines(lines, reasonKey);
    const limit = limitOf("flat");
    return (
      <div data-testid="reason-list" className="space-y-1 rounded-lg border border-border-subtle p-3">
        {header}
        <LineHeader />
        {rows.slice(0, limit).map((line) => (
          <LineRow key={line.position_item_id} line={line} variant={null} money={money} onOpenLine={onOpenLine} />
        ))}
        {rows.length > limit && <MoreButton testId="more-lines" onClick={() => more("flat")} />}
      </div>
    );
  }

  const tree = familyTree(lines, reasonKey);
  return (
    <div data-testid="reason-list" className="space-y-1.5 rounded-lg border border-border-subtle p-3">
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
        <span className="text-right font-mono tabular-nums">{money(family.amount)}</span>
        <span className="text-right text-xs text-fg-secondary">{linesCount(family.lines)}</span>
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
                    <span className="text-right font-mono tabular-nums">{money(variant.amount)}</span>
                    <span className="text-right text-xs text-fg-secondary">{linesCount(variant.rows.length)}</span>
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
