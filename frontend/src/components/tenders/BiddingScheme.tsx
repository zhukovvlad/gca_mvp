/**
 * Схема торга — строка той же таблицы: станции стоят над столбцами этапов, линия — участник. Координаты
 * считает `schemeGeometry`; здесь измеряются середины станций в шапке и рисуется картинка.
 */
import { useLayoutEffect, useRef, useState } from "react";

import {
  participantFillClass,
  participantStrokeClass,
} from "@/components/ui-domain/participantColors";
import { TableCell, TableRow } from "@/components/ui/table";
import { formatNumberInUnit, type MoneyUnit } from "@/lib/moneyUnit";
import { cn } from "@/lib/utils";
import type { TenderCard, TenderOurClass } from "@/types/domain";

import type { SchemeHover } from "./BiddingTable";
import { cellOf, knownRates, orderedRows, pickView, rankedRound, type VatView } from "./biddingModel";
import { FIRST_COLUMN } from "./cardParts";
import {
  CLASS_LABEL_ID,
  layoutScheme,
  schemeHeight,
  type SchemeLine,
  type SchemeStation,
} from "./schemeGeometry";
import * as copy from "./tenderCopy";

export interface BiddingSchemeProps {
  card: TenderCard;
  our: TenderOurClass | undefined;
  view: VatView;
  unit: MoneyUnit;
  columns: number;
  hover: SchemeHover;
}

interface Measured {
  width: number;
  stations: SchemeStation[];
}

const HALO = "stroke-surface [paint-order:stroke] [stroke-width:4px]";
const points = (list: { x: number; y: number }[]) => list.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");

export function BiddingScheme({ card, our, view, unit, columns, hover }: BiddingSchemeProps) {
  const box = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<Measured | null>(null);

  useLayoutEffect(() => {
    const node = box.current;
    const table = node?.closest("table");
    if (!node || !table) return;
    const measure = () => {
      const frame = node.getBoundingClientRect();
      const stations = [...table.querySelectorAll<HTMLElement>("[data-station]")].map((station) => {
        const rect = station.getBoundingClientRect();
        return { roundId: Number(station.dataset.station), x: rect.left + rect.width / 2 - frame.left };
      });
      const next = { width: frame.width, stations };
      setMeasured((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
    };
    // Столбец может сместиться без смены ширины таблицы, поэтому под наблюдением и заголовки.
    const observer = new ResizeObserver(measure);
    [node, table, ...table.querySelectorAll("th")].forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [card, columns]);

  const height = schemeHeight(card);
  const net = view === "gross" && knownRates(card).length > 1;

  return (
    <TableRow data-testid="scheme-row" className="border-0 hover:bg-transparent">
      <TableCell
        className={cn(
          "border-b border-border-subtle px-2.5 pt-2 pb-0 align-top whitespace-normal max-[1340px]:px-[7px]",
          FIRST_COLUMN,
        )}
      >
        <b className="font-semibold">{copy.SCHEME_TITLE}</b>
        <span className="mt-[3px] block max-w-[34ch] text-sm text-fg-secondary">
          {copy.SCHEME_HINT}
          {our && our.reason === null && ` ${copy.SCHEME_OUR_HINT}`}
        </span>
        {net && (
          <span className="mt-[3px] block max-w-[34ch] text-sm text-fg-secondary">
            <b className="font-semibold">{copy.SCHEME_NET_LEAD}</b> {copy.SCHEME_NET_WHY}
          </span>
        )}
        <span className="mt-[3px] block max-w-[34ch] text-sm text-fg-secondary">{copy.SCHEME_HOVER_HINT}</span>
      </TableCell>
      <TableCell colSpan={columns} className="border-b border-border-subtle p-0 text-left leading-[0]">
        <div ref={box} data-testid="scheme-box" className="relative" style={{ height }}>
          {measured !== null && measured.width > 0 && measured.stations.length > 0 && (
            <Drawing
              card={card}
              our={our}
              view={view}
              unit={unit}
              hover={hover}
              height={height}
              measured={measured}
              net={net}
            />
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}

interface DrawingProps extends Omit<BiddingSchemeProps, "columns"> {
  height: number;
  measured: Measured;
  /** Вид «С НДС» при разных ставках: сумм на линии нет. */
  net: boolean;
}

function Drawing({ card, our, view, unit, hover, height, measured, net }: DrawingProps) {
  const { width, stations } = measured;
  const layout = layoutScheme(card, our, stations, height);
  const final = rankedRound(card);
  const finalX = stations.find((s) => s.roundId === final?.id)?.x ?? 0;
  const namesX = Math.max(...stations.map((s) => s.x)) + 40;
  const maxChars = Math.max(1, Math.floor((width - namesX - 40) / 8));

  const drawn = (id: number | null | undefined) => layout.lines.some((l) => l.packageId === id);
  const leader = card.award?.package_id ?? orderedRows(card).ranked[0]?.package_id;
  const hot = drawn(hover.packageId) ? hover.packageId : leader;

  const labelY = (packageId: number) => layout.labels.find((l) => l.packageId === packageId)!.y;
  const lineEnd = (line: SchemeLine) => line.points[line.points.length - 1];
  const hoverProps = (packageId: number) => ({
    "data-package": packageId,
    "data-hot": packageId === hot ? "true" : undefined,
    onMouseEnter: () => hover.onHover(packageId),
    onMouseLeave: () => hover.onHover(null),
  });
  const title = (packageId: number) => card.participants.find((p) => p.package_id === packageId)?.title ?? "";
  const short = (text: string) => (text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text);

  const leaders = layout.labels.flatMap(({ packageId, y }) => {
    if (packageId === CLASS_LABEL_ID) {
      const at = layout.classLine?.find((p) => p.x === finalX);
      return at ? [{ packageId, from: at.y, to: y }] : [];
    }
    const line = layout.lines.find((l) => l.packageId === packageId)!;
    return line.endsEarly ? [] : [{ packageId, from: lineEnd(line).y, to: y }];
  });

  return (
    <svg
      width={width}
      height={height}
      role="img"
      aria-label={copy.SCHEME_LABEL}
      className="absolute top-0 left-0 block overflow-visible"
    >
      {stations.map((s) => (
        <line key={s.roundId} x1={s.x} x2={s.x} y1={0} y2={height} strokeWidth={1.5} className="stroke-border-subtle" />
      ))}
      {layout.classLine && (
        <polyline
          data-testid="scheme-class-line"
          points={points(layout.classLine)}
          fill="none"
          strokeWidth={5}
          strokeDasharray="2 9"
          strokeLinecap="round"
          className="stroke-our"
        />
      )}
      {leaders.map(({ packageId, from, to }) => (
        <path
          key={packageId}
          d={`M${finalX + 10} ${from}L${namesX - 12} ${to}H${namesX - 4}`}
          fill="none"
          strokeWidth={1}
          className="stroke-border-default"
        />
      ))}
      {[...layout.lines]
        .sort((a, b) => Number(a.packageId === hot) - Number(b.packageId === hot))
        .map((line) => {
          const isHot = line.packageId === hot;
          return (
            <g key={line.packageId} data-testid="scheme-line" className="cursor-pointer" {...hoverProps(line.packageId)}>
              <polyline
                points={points(line.points)}
                fill="none"
                strokeWidth={isHot ? 8 : 4}
                opacity={isHot ? 1 : 0.75}
                strokeLinejoin="round"
                strokeLinecap="round"
                className={participantStrokeClass(line.no)}
              />
              {line.points.map((p) => (
                <circle
                  key={p.roundId}
                  cx={p.x}
                  cy={p.y}
                  r={isHot ? 7 : 4.5}
                  strokeWidth={isHot ? 5 : 3}
                  className={cn("fill-surface", participantStrokeClass(line.no))}
                />
              ))}
              {isHot &&
                !net &&
                line.points.map((p, i) => {
                  const total = cellOf(card, p.roundId, line.packageId)?.kp_total;
                  const value = total ? pickView(total, view) : null;
                  if (value === null) return null;
                  const below = i > 0 && line.points[i - 1].y < p.y - 4;
                  return (
                    <text
                      key={p.roundId}
                      data-testid="scheme-sum"
                      x={p.x - 13}
                      y={below ? Math.min(height - 4, p.y + 23) : Math.max(14, p.y - 11)}
                      textAnchor="end"
                      className={cn("fill-fg text-[16px] font-semibold", HALO)}
                    >
                      {formatNumberInUnit(value, unit)}
                    </text>
                  );
                })}
            </g>
          );
        })}
      {layout.lines
        .filter((line) => line.endsEarly)
        .map((line) => {
          const x = lineEnd(line).x + 19;
          const y = labelY(line.packageId);
          return (
            <g key={line.packageId} data-testid="scheme-tag" className="cursor-pointer" {...hoverProps(line.packageId)}>
              <circle cx={x} cy={y} r={8.5} className={participantFillClass(line.no)} />
              <text x={x} y={y + 4.5} textAnchor="middle" className="fill-kp-on text-xs font-semibold">
                {line.no}
              </text>
            </g>
          );
        })}
      {layout.labels.map(({ packageId, y }) => {
        if (packageId === CLASS_LABEL_ID) {
          return (
            <text
              key={packageId}
              data-testid="scheme-name"
              x={namesX + 26}
              y={y + 5}
              className={cn("fill-key-fg text-sm font-semibold dark:fill-our", HALO)}
            >
              {copy.OUR_ROW}
            </text>
          );
        }
        const line = layout.lines.find((l) => l.packageId === packageId)!;
        if (line.endsEarly) return null;
        const isHot = packageId === hot;
        return (
          <g key={packageId} data-testid="scheme-name" className="cursor-pointer" {...hoverProps(packageId)}>
            <rect
              x={namesX - 2}
              y={y - 11}
              width={Math.max(0, width - namesX - 6)}
              height={22}
              className={isHot ? "fill-accent-soft" : "fill-transparent"}
            />
            <circle cx={namesX + 10} cy={y} r={9.5} className={participantFillClass(line.no)} />
            <text x={namesX + 10} y={y + 4.5} textAnchor="middle" className="fill-kp-on text-xs font-semibold">
              {line.no}
            </text>
            <text x={namesX + 26} y={y + 5} className={cn("fill-fg text-sm", isHot && "font-semibold")}>
              {short(title(packageId))}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
