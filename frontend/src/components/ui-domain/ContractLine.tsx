import { placePoints, scaleRange } from "@/lib/scaleGeometry";
import { cn } from "@/lib/utils";
import type { Decimal } from "@/types/domain";

import { ParticipantBadge } from "./ParticipantBadge";
import { participantBgClass } from "./participantColors";

export interface ContractLineProps {
  /** Наши договоры; `same` — договор класса объекта, станция крупнее. */
  stations: { id: number; net: Decimal; label: string; same?: boolean }[];
  /** КП участников. Без колец линия — сплошная ось наших договоров. */
  rings: { no: number; net: Decimal; label: string }[];
  /** Общая ось всех участников, ₽/м² без НДС: место на линии не зависит от режима показа. */
  domain: { min: Decimal; max: Decimal };
  median: Decimal | null;
  text: string;
  /** Крупная линия вывода одного КП: ось наших договоров и отрезок до КП цветом разницы. */
  verdict?: { tone: "up" | "down" | null };
}

const STATION_CLASS = "absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-our bg-surface";
const SMALL_STATION = "size-3 border-[3px]";
const BIG_STATION = "size-[18px] border-[5px]";

export function ContractLine({ stations, rings, domain, median, text, verdict }: ContractLineProps) {
  const range = scaleRange([Number(domain.min), Number(domain.max)]);
  const at = (net: Decimal): number => {
    const x = placePoints([{ id: "p", value: Number(net) }], range)[0].x * 100;
    return Number.isFinite(x) ? Math.min(100, Math.max(0, x)) : 50;
  };
  const medianAt = median === null ? null : at(median);
  const own = rings.length === 0;

  return (
    <div role="img" aria-label={text} className="relative h-7 min-w-[190px] max-[1340px]:min-w-[130px]">
      {(own || verdict !== undefined) && (
        <span data-part="axis" className="absolute inset-x-0 top-1/2 -mt-[3px] h-1.5 rounded-[3px] bg-our" />
      )}
      {!own && verdict === undefined && medianAt !== null && (
        <span
          data-part="guide"
          className="absolute -top-3.5 -bottom-3.5 -ml-px w-0 border-l-2 border-dotted border-our opacity-55"
          style={{ left: `${medianAt}%` }}
        />
      )}
      {medianAt !== null &&
        rings.map((ring) => {
          const x = at(ring.net);
          return (
            <span
              key={ring.no}
              data-part="segment"
              className={cn(
                "absolute top-1/2 -mt-[3px] h-1.5 rounded-[3px]",
                verdict === undefined
                  ? participantBgClass(ring.no)
                  : verdict.tone === "up"
                    ? "bg-delta-up-bar"
                    : verdict.tone === "down"
                      ? "bg-delta-down-bar"
                      : "bg-our"
              )}
              style={{ left: `${Math.min(x, medianAt)}%`, width: `${Math.abs(x - medianAt)}%` }}
            />
          );
        })}
      {stations.map((station) => (
        <span
          key={station.id}
          data-part="station"
          data-same={station.same ? "true" : undefined}
          title={station.label}
          className={cn(STATION_CLASS, station.same ? BIG_STATION : SMALL_STATION)}
          style={{ left: `${at(station.net)}%` }}
        />
      ))}
      {!own && medianAt !== null && (
        <span data-part="median" className={cn(STATION_CLASS, BIG_STATION)} style={{ left: `${medianAt}%` }} />
      )}
      {rings.map((ring) => (
        <ParticipantBadge
          key={ring.no}
          no={ring.no}
          as="ring"
          title={ring.label}
          className={cn("absolute top-1/2 z-[2] -translate-x-1/2 -translate-y-1/2", verdict !== undefined && "size-8 border-[7px]")}
          style={{ left: `${at(ring.net)}%` }}
        />
      ))}
    </div>
  );
}
