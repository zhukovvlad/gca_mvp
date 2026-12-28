import { Fragment, type ReactNode } from "react";

import { compareDecimalStrings } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import type { Decimal } from "@/types/domain";

import { ParticipantBadge } from "./ParticipantBadge";

export interface AnalogRailProps {
  /** Станции договоров; `target` — на эту станцию указывает цель. Равные цены остаются разными станциями. */
  stations: { id: number; net: Decimal; node: ReactNode; target?: boolean }[];
  /** КП на своём месте по цене; `no` — порядок участника, задаёт цвет кольца. */
  kp: { net: Decimal; node: ReactNode; no?: number } | null;
  text: string;
  /** Спрятанные станции: пунктирный участок линии на месте первой из них. */
  more?: { net: Decimal; node: ReactNode } | null;
}

type Item =
  | { kind: "station"; key: string; net: Decimal; node: ReactNode; target: boolean }
  | { kind: "kp"; key: string; net: Decimal; node: ReactNode; no: number }
  | { kind: "more"; key: string; net: Decimal; node: ReactNode };

const LINE = "before:absolute before:left-[9px] before:top-0 before:bottom-0 before:w-[5px] before:bg-our before:content-['']";
const DOT =
  "after:absolute after:left-1 after:top-[11px] after:size-[15px] after:rounded-full after:border-our after:bg-surface after:content-['']";

/** Вертикальная линия наших договоров по возрастанию цены, КП — кольцом участника на своём месте. */
export function AnalogRail({ stations, kp, text, more = null }: AnalogRailProps) {
  const items: Item[] = stations.map((s) => ({
    kind: "station",
    key: `s-${s.id}`,
    net: s.net,
    node: s.node,
    target: s.target === true,
  }));
  if (more !== null) items.push({ kind: "more", key: "more", net: more.net, node: more.node });
  if (kp !== null) items.push({ kind: "kp", key: "kp", net: kp.net, node: kp.node, no: kp.no ?? 1 });
  // Сортировка устойчивая: при равной цене договоры идут как пришли, КП — после них.
  items.sort((a, b) => compareDecimalStrings(a.net, b.net) ?? 0);

  return (
    <ol aria-label={text} className="m-0 mt-2 list-none p-0">
      {items.map((item, index) => (
        <Fragment key={item.key}>
          <li
            data-testid={`rail-${item.kind}`}
            data-target={item.kind === "station" && item.target ? "true" : undefined}
            className={cn(
              "relative pl-[30px]",
              LINE,
              index === 0 && "before:top-[18px]",
              index === items.length - 1 && "before:bottom-auto before:h-[18px]",
              item.kind === "station" && cn(DOT, item.target ? "after:border-[5px]" : "after:border-[3px]"),
              item.kind === "kp" && "pr-[34px]",
              item.kind === "more" &&
                "py-2 before:bg-transparent before:bg-[repeating-linear-gradient(var(--our)_0_4px,transparent_4px_8px)]"
            )}
          >
            {item.kind === "kp" && (
              <ParticipantBadge no={item.no} as="ring" className="absolute top-1.5 -left-px" />
            )}
            {item.node}
          </li>
        </Fragment>
      ))}
    </ol>
  );
}
