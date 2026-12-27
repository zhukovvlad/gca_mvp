import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { roundDecimal } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { SectionKindView, SectionPartSide, SectionPartView } from "@/types/domain";

import { formatMoney, formatQuantity, pick, type VatView } from "./money";
import {
  ROWS_DETAILS_NOT_COMPARED,
  ROWS_DETAILS_NOTE,
  ROWS_SUM_BASIS,
  rowsAllLinesToggle,
  rowsUnpricedToggle,
  SECTION_EXCLUDED_NOTE,
  SECTION_MAIN_VOLUME,
  SECTION_MISSING_TITLE,
  SECTION_NO_FAMILY,
  SECTION_NO_VOLUME,
  SECTION_PART_VOLUME_REASON,
  SECTION_PART_ZERO,
  SECTION_PARTS_HEAD,
  SECTION_REFERENCE_NOTE,
  SECTION_SIDE_LABEL,
  SECTION_VOLUME_STATE_NOTE,
  sectionBasisRows,
  sectionExcludedTitle,
  sectionLinesToggle,
  sectionMissingNote,
  sectionPeersVolume,
  sectionPriceUnit,
  sectionThickness,
  sectionUnpricedComment,
  sectionVolumeUnit,
  sectionWithExcluded,
  unitCodeLabel,
} from "./ourPriceCopy";
import { RowsStructures, RowsUnpriced } from "./RowsStructures";
import { WideRow } from "./offerTableUi";
import { isRowsSection, sectionPrice } from "./sectionModel";
import { formatCompact } from "./verdictModel";

const DASH = "—";

/** Цвет части по месту в составе; пятая по счёту после четырёх семей и «остальное» — разные тона. */
const PART_COLORS = [
  "bg-(--part-1)",
  "bg-(--part-2)",
  "bg-(--part-3)",
  "bg-(--part-4)",
  "bg-(--part-5)",
  "bg-(--part-6)",
];

const shareText = (share: string | null) => (share === null ? DASH : `${roundDecimal(share, 0)} %`);
const isZero = (share: string | null) => share !== null && /^-?0(\.0+)?$/.test(share);

function partTitle(part: SectionPartView): string {
  return part.title === "" ? SECTION_NO_FAMILY : part.title;
}

/** Основание главного объёма: сам объём, сложенные строки и толщина. */
function basisText(row: SectionKindView): string {
  const unit = sectionVolumeUnit(row.unit_label);
  const note = SECTION_VOLUME_STATE_NOTE[row.volume_state];
  const volume =
    row.volume === null
      ? [SECTION_NO_VOLUME, note].filter((part) => part !== null).join(" — ")
      : `${formatQuantity(row.volume)} ${unit}`;
  const rows = row.basis.map(
    (source) =>
      `«${source.title}»${source.volume === null ? "" : `, ${formatQuantity(source.volume)} ${unitCodeLabel(source.unit_code)}`}`
  );
  const thickness = new Map(
    row.basis.flatMap((source) =>
      source.thickness_mm === null ? [] : [[source.thickness_mm, source.thickness_from] as const]
    )
  );
  const parts = [...rows, ...[...thickness].map(([mm, from]) => sectionThickness(mm, from))];
  return [
    volume,
    parts.length === 0 ? null : sectionBasisRows(parts.join("; ")),
    row.peers_median_volume === null
      ? null
      : sectionPeersVolume(`${formatQuantity(row.peers_median_volume)} ${unit}`),
  ]
    .filter((part): part is string => part !== null)
    .join(". ");
}

/** Три полосы состава: ширина — доля части из ответа. */
function ShareBars({ row, parts }: { row: SectionKindView; parts: SectionPartView[] }) {
  const sides: Array<{ key: "kp" | "peers" | "contracts"; label: string }> = [
    { key: "kp", label: SECTION_SIDE_LABEL.kp },
    { key: "peers", label: SECTION_SIDE_LABEL.peers },
    {
      key: "contracts",
      label:
        row.history?.scope === "any"
          ? SECTION_SIDE_LABEL.contractsAnyClass
          : row.history?.scope === "other_class"
            ? SECTION_SIDE_LABEL.contractsOtherClass
            : SECTION_SIDE_LABEL.contracts,
    },
  ];
  return (
    <div className="flex flex-col gap-[14px]">
      <div className="grid max-w-[900px] grid-cols-[230px_1fr] items-center gap-x-3.5 gap-y-[7px]">
        {sides.map((side) => (
          <div key={side.key} className="contents">
            <span
              className={cn("text-[12.5px]", side.key === "kp" ? "font-semibold text-fg" : "text-fg-secondary")}
            >
              {side.label}
            </span>
            <div
              data-testid={`section-bar-${side.key}`}
              role="img"
              aria-label={`${side.label}: ${parts.map((part) => `${partTitle(part)} ${shareText(part[side.key].share)}`).join(", ")}`}
              className="flex h-3.5 overflow-hidden rounded-[3px] bg-track"
            >
              {parts.map((part, index) => {
                const { share } = part[side.key];
                return share === null || isZero(share) ? null : (
                  <i
                    key={index}
                    title={`${partTitle(part)}: ${shareText(share)}`}
                    style={{ width: `${share}%` }}
                    className={cn(
                      "block h-full [&+i]:shadow-[inset_1px_0_0_var(--bg-surface)]",
                      PART_COLORS[index]
                    )}
                  />
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div data-testid="section-legend" className="ml-[244px] flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-fg-secondary">
        {parts.map((part, index) => (
          <span key={index} className="inline-flex items-center gap-1.5">
            <i aria-hidden="true" className={cn("size-2.5 rounded-[2px]", PART_COLORS[index])} />
            {partTitle(part)}
            {isZero(part.kp.share) && part.missing && (
              <span className="font-medium text-warning-text dark:text-warning">{SECTION_PART_ZERO}</span>
            )}
          </span>
        ))}
      </div>
    </div>
  );
}

const CALLOUT =
  "max-w-[900px] rounded-md border border-warning-border bg-warning-soft px-3.5 py-2.5 text-[13px] leading-normal text-fg";

/** Плашка «нет части» и вынесенные из цены раздела работы. */
function Callouts({ row, vat }: { row: SectionKindView; vat: VatView }) {
  const missing = (row.parts ?? []).flatMap((part) =>
    !part.missing ? [] : part.missing_titles.length > 0 ? part.missing_titles : [partTitle(part)]
  );
  const excluded = row.excluded;
  const excludedSum = excluded === null ? null : pick(excluded.net_total, vat);
  const withExcluded = pick(row.with_excluded_unit_price, vat);
  return (
    <>
      {missing.length > 0 && (
        <div role="note" data-testid="section-missing" className={CALLOUT}>
          <b className="font-semibold">{SECTION_MISSING_TITLE}</b> {sectionMissingNote(missing)}
        </div>
      )}
      {excluded !== null && (
        <div role="note" data-testid="section-excluded" className={CALLOUT}>
          {excludedSum !== null && <b className="font-semibold">{sectionExcludedTitle(formatCompact(excludedSum))}</b>}{" "}
          {excluded.families
            .map((family) => {
              const sum = pick(family.net_total, vat);
              return `${family.title ?? SECTION_NO_FAMILY} — ${sum === null ? DASH : formatCompact(sum)}`;
            })
            .join(", ")}
          . {SECTION_EXCLUDED_NOTE}
          {withExcluded !== null && (
            <> {sectionWithExcluded(sectionPrice(withExcluded), sectionPriceUnit(row.unit_label))}</>
          )}
        </div>
      )}
    </>
  );
}

const HEAD = "h-auto border-b border-border-default px-2.5 py-1.5 align-bottom text-xs font-medium text-fg-secondary";
const CELL = "px-2.5 py-2 align-top text-[13px] tabular-nums";

function PartsTable({ parts, vat }: { parts: SectionPartView[]; vat: VatView }) {
  const amount = (side: SectionPartSide) => {
    const value = pick(side.amount, vat);
    return value === null ? DASH : formatCompact(value);
  };
  return (
    <div className="max-w-[1080px]">
      <Table data-testid="section-parts">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {Object.entries(SECTION_PARTS_HEAD).map(([key, label]) => (
              <TableHead key={key} className={cn(HEAD, key !== "title" && "text-right")}>
                {label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {parts.map((part, index) => {
            const unitPrice = pick(part.unit_price, vat);
            const zero = part.missing && isZero(part.kp.share);
            const zeroTone = zero && "font-semibold text-warning-text dark:text-warning";
            return (
              <TableRow key={index} data-testid={`section-part-${index}`}>
                <TableCell className={cn(CELL, "whitespace-normal")}>
                  <i aria-hidden="true" className={cn("mr-2 inline-block size-2.5 rounded-[2px]", PART_COLORS[index])} />
                  {partTitle(part)}
                </TableCell>
                <TableCell className={cn(CELL, "text-right")}>
                  {part.volume === null ? DASH : `${formatQuantity(part.volume)} ${unitCodeLabel(part.unit_code)}`}
                  {part.volume_reason !== null && (
                    <span className="block text-[11.5px] text-fg-tertiary">
                      {SECTION_PART_VOLUME_REASON[part.volume_reason]}
                    </span>
                  )}
                </TableCell>
                <TableCell className={cn(CELL, "text-right", zeroTone)}>
                  {unitPrice === null ? DASH : formatMoney(unitPrice, "")}
                </TableCell>
                <TableCell className={cn(CELL, "text-right", zeroTone)}>{amount(part.kp)}</TableCell>
                <TableCell className={cn(CELL, "text-right", zeroTone)}>{shareText(part.kp.share)}</TableCell>
                <TableCell className={cn(CELL, "text-right text-fg-secondary")}>{shareText(part.peers.share)}</TableCell>
                <TableCell className={cn(CELL, "text-right text-fg-secondary")}>
                  {shareText(part.contracts.share)}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

function Toggle(props: { testId: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  const Chevron = props.open ? ChevronUp : ChevronDown;
  return (
    <button
      type="button"
      data-testid={props.testId}
      aria-expanded={props.open}
      onClick={props.onToggle}
      className="inline-flex cursor-pointer items-center gap-1 self-start rounded-sm border-0 bg-transparent p-0 text-[13px] font-medium text-accent-text hover:underline dark:text-accent"
    >
      {props.children}
      <Chevron className="size-3" aria-hidden />
    </button>
  );
}

export interface SectionDetailsProps {
  row: SectionKindView;
  vat: VatView;
  /** Описание вида: чем считается главный объём; пока не загружено — не показывается. */
  description?: string;
  /** Действия справа от основания (кнопки вида раздела). */
  actions?: ReactNode;
  /** Строки раздела — дерево строк; монтируется только раскрытым. */
  lines: ReactNode;
  /** Внутри таблицы статей: содержимое — строкой на всю ширину, строки раздела — в тех же колонках. */
  embedded?: boolean;
  /** Раскрытие строк, когда его держит таблица; без него — своё. */
  linesOpen?: boolean;
  onToggleLines?: () => void;
}

/** Раскрытие раздела: главный объём и основание, состав по семьям, вынесенное и строки. */
export function SectionDetails({
  row,
  vat,
  description,
  actions,
  lines,
  embedded = false,
  linesOpen: heldOpen,
  onToggleLines,
}: SectionDetailsProps) {
  const [ownLinesOpen, setLinesOpen] = useState(true);
  const linesOpen = heldOpen ?? ownLinesOpen;
  const [unpricedOpen, setUnpricedOpen] = useState(false);
  const rows = isRowsSection(row);
  // У суммы строк объём уже стоит под названием раздела: здесь — только чем он считается.
  const basis = rows
    ? (description ?? ROWS_SUM_BASIS).replace(/„([^“]*)“/g, "«$1»")
    : description === undefined
      ? basisText(row)
      : `${description.replace(/\.\s*$/, "")}. ${basisText(row)}`;
  const comments = (rows ? [] : row.unpriced).flatMap((item) =>
    item.comment === null ? [] : [{ id: item.position_item_id, text: sectionUnpricedComment(item.title, item.comment) }]
  );
  const body = (
    <div data-testid={`section-details-${row.key}`} className="flex flex-col gap-3.5 px-[18px] pt-3.5 pb-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1.5 text-[13px]">
        <span className="text-fg-secondary">{SECTION_MAIN_VOLUME}</span>
        <span data-testid="section-basis" className="min-w-[16rem] flex-1 [overflow-wrap:anywhere]">
          {basis}
        </span>
        {actions}
      </div>
      {rows && <p className="text-xs text-fg-secondary">{row.compared ? ROWS_DETAILS_NOTE : ROWS_DETAILS_NOT_COMPARED}</p>}
      {rows && row.structures !== undefined && row.structures.length > 0 && (
        <RowsStructures structures={row.structures} vat={vat} />
      )}
      {!rows && row.parts !== null && <ShareBars row={row} parts={row.parts} />}
      <Callouts row={row} vat={vat} />
      {comments.map((comment) => (
        <p key={comment.id} className="text-xs text-fg-secondary">
          {comment.text}
        </p>
      ))}
      {!rows && row.parts !== null && <PartsTable parts={row.parts} vat={vat} />}
      <div className="flex flex-wrap gap-x-7 gap-y-2">
        <Toggle testId="section-lines-toggle" open={linesOpen} onToggle={onToggleLines ?? (() => setLinesOpen((open) => !open))}>
          {rows ? rowsAllLinesToggle(row.line_ids.length) : sectionLinesToggle(row.line_ids.length)}
        </Toggle>
        {rows && row.unpriced.length > 0 && (
          <Toggle testId="section-unpriced-toggle" open={unpricedOpen} onToggle={() => setUnpricedOpen((open) => !open)}>
            {rowsUnpricedToggle(row.unpriced.length)}
          </Toggle>
        )}
      </div>
      {unpricedOpen && rows && row.unpriced.length > 0 && <RowsUnpriced unpriced={row.unpriced} />}
      {linesOpen && (
        <>
          {row.compared && !rows && <p className="text-xs text-fg-secondary">{SECTION_REFERENCE_NOTE}</p>}
          {!embedded && lines}
        </>
      )}
    </div>
  );
  if (!embedded) return body;
  return (
    <>
      <WideRow className="bg-surface-sunken">
        <div className="ml-[22px] bg-surface">{body}</div>
      </WideRow>
      {linesOpen && lines}
    </>
  );
}
