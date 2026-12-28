/**
 * Схема торга — строка той же таблицы: станции стоят над столбцами этапов, линия — участник. Здесь измеряются
 * середины станций в шапке; картинку рисует `SchemeDrawing`, координаты считает `schemeGeometry`.
 */
import { useLayoutEffect, useRef, useState } from "react";

import { TableCell, TableRow } from "@/components/ui/table";
import type { MoneyUnit } from "@/lib/moneyUnit";
import { cn } from "@/lib/utils";
import type { TenderCard, TenderOurClass } from "@/types/domain";

import type { SchemeHover } from "./BiddingTable";
import { knownRates, type VatView } from "./biddingModel";
import { FIRST_COLUMN } from "./cardParts";
import { SchemeDrawing, type MeasuredScheme } from "./SchemeDrawing";
import { schemeHeight } from "./schemeGeometry";

export interface BiddingSchemeProps {
  card: TenderCard;
  our: TenderOurClass | undefined;
  view: VatView;
  unit: MoneyUnit;
  columns: number;
  hover: SchemeHover;
}

export function BiddingScheme({ card, our, view, unit, columns, hover }: BiddingSchemeProps) {
  const box = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<MeasuredScheme | null>(null);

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

  return (
    <TableRow data-testid="scheme-row" className="border-0 hover:bg-transparent">
      <TableCell className={cn("border-b border-border-subtle p-0", FIRST_COLUMN)} />
      <TableCell colSpan={columns} className="border-b border-border-subtle p-0 text-left leading-[0]">
        <div ref={box} data-testid="scheme-box" className="relative" style={{ height }}>
          {measured !== null && measured.width > 0 && measured.stations.length > 0 && (
            <SchemeDrawing
              card={card}
              our={our}
              view={view}
              unit={unit}
              hover={hover}
              height={height}
              measured={measured}
              net={view === "gross" && knownRates(card).length > 1}
            />
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}
