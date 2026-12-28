/** Картинка схемы торга: линии, суммы выделенной, имена выбывших и имена с местами по этапам справа. */
import { participantFillClass, participantStrokeClass } from "@/components/ui-domain/participantColors";
import { placeSign } from "@/components/ui-domain/stagePlace";
import { formatNumberInUnit, type MoneyUnit } from "@/lib/moneyUnit";
import { cn } from "@/lib/utils";
import type { TenderCard, TenderOurClass } from "@/types/domain";

import type { SchemeHover } from "./BiddingTable";
import { cellOf, orderedRows, pickView, placeOf, placeRounds, rankedRound, type VatView } from "./biddingModel";
import {
  CLASS_LABEL_ID,
  cutToWidth,
  exitLeader,
  layoutScheme,
  NAME_INSET,
  PLACE_WIDTH,
  placeExitNames,
  placeSums,
  schemeObstacles,
  type Obstacle,
  type SchemeStation,
} from "./schemeGeometry";
import * as copy from "./tenderCopy";
import { textWidth, useFontsReady } from "./useSchemeColumns";

export interface MeasuredScheme {
  width: number;
  stations: SchemeStation[];
}

export interface SchemeDrawingProps {
  card: TenderCard;
  our: TenderOurClass | undefined;
  view: VatView;
  unit: MoneyUnit;
  hover: SchemeHover;
  height: number;
  measured: MeasuredScheme;
  /** Вид «С НДС» при разных ставках: сумм на линии нет. */
  net: boolean;
}

const HALO = "stroke-surface [paint-order:stroke] [stroke-width:4px]";
const points = (list: { x: number; y: number }[]) => list.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");

const leaderPath = ([slope, shelf]: Obstacle[]) => `M${slope.x1} ${slope.y1}L${slope.x2} ${slope.y2}H${shelf.x2}`;

export function SchemeDrawing({ card, our, view, unit, hover, height, measured, net }: SchemeDrawingProps) {
  useFontsReady();
  const { width, stations } = measured;
  const layout = layoutScheme(card, our, stations, height);
  const final = rankedRound(card);
  const finalX = stations.find((s) => s.roundId === final?.id)?.x ?? 0;
  const namesX = Math.max(...stations.map((s) => s.x)) + 40;
  /** Начало первого столбца мест; `null` — справа только имена. */
  const placesX = hover.nameColumn === null ? null : namesX + NAME_INSET + hover.nameColumn + NAME_INSET;
  const rounds = placeRounds(card);

  const drawn = (id: number | null) => layout.lines.find((l) => l.packageId === id)?.packageId;
  const leader = card.award?.package_id ?? orderedRows(card).ranked[0]?.package_id;
  const hot = drawn(hover.packageId) ?? drawn(hover.pinned) ?? leader;

  const lineEnd = (id: number) => {
    const line = layout.lines.find((l) => l.packageId === id)!;
    return line.points[line.points.length - 1];
  };
  const hoverProps = (packageId: number) => ({
    "data-package": packageId,
    "data-hot": packageId === hot ? "true" : undefined,
    onMouseEnter: () => hover.onHover(packageId),
    onMouseLeave: () => hover.onHover(null),
    onClick: () => hover.onPin(packageId),
  });
  const title = (packageId: number) => card.participants.find((p) => p.package_id === packageId)?.title ?? "";

  const leaders = layout.labels.flatMap(({ packageId, y }) => {
    if (packageId === CLASS_LABEL_ID) {
      const at = layout.classLine?.find((p) => p.x === finalX);
      return at ? [{ packageId, from: at.y, to: y }] : [];
    }
    return [{ packageId, from: lineEnd(packageId).y, to: y }];
  });
  const obstacles = schemeObstacles(
    layout,
    hot,
    leaders.flatMap(({ from, to }) => [
      { x1: finalX + 10, y1: from, x2: namesX - 12, y2: to, radius: 1 },
      { x1: namesX - 12, y1: to, x2: namesX - 4, y2: to, radius: 1 },
    ]),
  );
  const exits = placeExitNames(layout.lines, stations, {
    width,
    height,
    obstacles,
    measure: (text) => textWidth(text),
    nameOf: title,
  });

  const hotLine = layout.lines.find((l) => l.packageId === hot);
  const sums =
    net || !hotLine
      ? []
      : placeSums(
          hotLine.points.flatMap((p) => {
            const total = cellOf(card, p.roundId, hotLine.packageId)?.kp_total;
            const value = total ? pickView(total, view) : null;
            if (value === null) return [];
            return [{ ...p, text: formatNumberInUnit(value, unit), final: p.roundId === final?.id }];
          }),
          { height, obstacles, taken: exits.taken, measure: (text) => textWidth(text, 16) },
        );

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
                data-testid="scheme-hit"
                points={points(line.points)}
                fill="none"
                stroke="transparent"
                strokeWidth={16}
                pointerEvents="stroke"
              />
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
            </g>
          );
        })}
      {sums.map((sum) => (
        <text
          key={sum.roundId}
          data-testid="scheme-sum"
          x={sum.x}
          y={sum.y}
          className={cn("fill-fg text-[16px] font-semibold", HALO)}
        >
          {sum.text}
        </text>
      ))}
      {exits.names
        .filter((name) => name.shifted)
        .map(({ packageId, end, x, y }) => (
          <path
            key={packageId}
            data-testid="scheme-exit-leader"
            d={leaderPath(exitLeader(end, x, y))}
            fill="none"
            strokeWidth={1.5}
            className={participantStrokeClass(layout.lines.find((l) => l.packageId === packageId)!.no)}
          />
        ))}
      {exits.names.map(({ packageId, text, x, y, end }) => (
        <g key={packageId} data-testid="scheme-gone" className="cursor-pointer" {...hoverProps(packageId)}>
          <title>{copy.exitTitle(title(packageId), card.rounds.find((r) => r.id === end.roundId)!.stage_no)}</title>
          <text x={x} y={y + 4.5} className={cn("fill-fg text-sm", packageId === hot && "font-semibold", HALO)}>
            {text}
          </text>
        </g>
      ))}
      {layout.labels.map(({ packageId, y }) => {
        if (packageId === CLASS_LABEL_ID) {
          return (
            <text
              key={packageId}
              data-testid="scheme-name"
              x={namesX + NAME_INSET}
              y={y + 5}
              className={cn("fill-key-fg text-sm font-semibold dark:fill-our", HALO)}
            >
              {copy.OUR_ROW}
            </text>
          );
        }
        const line = layout.lines.find((l) => l.packageId === packageId)!;
        const isHot = packageId === hot;
        const name =
          placesX === null
            ? cutToWidth(title(packageId), width - namesX - 40, (text) => textWidth(text))
            : title(packageId);
        const labelWidth =
          placesX === null
            ? NAME_INSET + textWidth(name) + 10
            : placesX + rounds.length * PLACE_WIDTH - namesX + 2;
        return (
          <g key={packageId} data-testid="scheme-name" className="cursor-pointer" {...hoverProps(packageId)}>
            <rect
              x={namesX - 2}
              y={y - 11}
              width={Math.max(0, Math.min(labelWidth, width - namesX - 4))}
              height={22}
              rx={3}
              className={isHot ? "fill-accent-soft" : "fill-transparent"}
            />
            <circle cx={namesX + 10} cy={y} r={9.5} className={participantFillClass(line.no)} />
            <text x={namesX + 10} y={y + 4.5} textAnchor="middle" className="fill-kp-on text-xs font-semibold">
              {placeSign(placeOf(card, packageId))}
            </text>
            <text x={namesX + NAME_INSET} y={y + 5} className={cn("fill-fg text-sm", isHot && "font-semibold")}>
              {name}
            </text>
            {placesX !== null &&
              rounds.map((round, i) => {
                const place = placeOf(card, packageId, round.id);
                return (
                  <text
                    key={round.id}
                    data-testid="scheme-place"
                    x={placesX + i * PLACE_WIDTH + PLACE_WIDTH / 2}
                    y={y + 5}
                    textAnchor="middle"
                    className={cn(
                      "text-sm",
                      place.rank === null && !place.hasOffer
                        ? "fill-fg-tertiary"
                        : round.id === final?.id
                          ? "fill-fg font-semibold"
                          : "fill-fg-secondary",
                    )}
                  >
                    {place.rank === null ? placeSign(place) : copy.placeOutOf(placeSign(place), place.ranked)}
                  </text>
                );
              })}
          </g>
        );
      })}
    </svg>
  );
}
