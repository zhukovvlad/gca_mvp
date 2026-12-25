import type { ReactNode } from "react";
import { Ban, Clock, MessageSquare, Ruler, SlidersHorizontal } from "lucide-react";
import { Link } from "react-router-dom";

import type { OurPriceLine } from "@/types/domain";

import { PricePosition, ReasonTag, type ReasonTone } from "./OfferMarks";
import { isWaitingAdminLine, zoneQueueHref } from "./ourPriceCopy";

interface LineStateTextProps {
  line: OurPriceLine;
  /** Подпись состояния строки (`lineStateLabel`). */
  label: string;
  /** Решает администратор: подпись «ждёт решения» ведёт на карточку контекста. */
  canResolve: boolean;
}

/**
 * Адрес решения на странице «Семьи» (спека 4а §2.11): при открытом предложении
 * семьи — очередь «Предложения» (`list` или `new`), где оно лежит, с единицей строки и
 * самим контекстом; иначе
 * (задание в ошибке, удержание, пауза) — карточка контекста.
 */
function resolveHref(line: OurPriceLine, contextId: number): string {
  if (line.suggestion_queue === null) return `/families?context=${contextId}`;
  return `/families?tab=suggestions&queue=${line.suggestion_queue}&unit=${line.unit_id ?? "none"}&context=${contextId}`;
}

/** Адрес решения для «ждёт решения администратора»: у остальных состояний и без контекста его нет. */
function stateHref(line: OurPriceLine, canResolve: boolean): string | null {
  if (!canResolve || !isWaitingAdminLine(line)) return null;
  // `no_zone` ведёт в очередь «Зоны» с цепочкой разделов строки (спека лестницы аналогов §2.10).
  if (line.state === "no_zone") return line.section_chain_id === null ? null : zoneQueueHref(line.section_chain_id);
  return line.context_id === null ? null : resolveHref(line, line.context_id);
}

/**
 * Подпись состояния строки. «Ждёт решения администратора» у `admin` — ссылка на
 * место решения на странице «Семьи» ({@link resolveHref}); у остальных и у строки
 * без контекста — тот же текст. Щелчок по ссылке не открывает панель строки.
 */
export function LineStateText({ line, label, canResolve }: LineStateTextProps) {
  const href = stateHref(line, canResolve);
  if (href === null) return <>{label}</>;
  return (
    <Link
      to={href}
      className="underline underline-offset-2 hover:text-fg"
      onClick={(event) => event.stopPropagation()}
    >
      {label}
    </Link>
  );
}

const ICON = "size-3";

/** Тон и значок причины строки — тон группы разбора «Почему не с чем сравнить» (дизайн §4.2). */
function reasonLook(line: OurPriceLine): { tone: ReasonTone; icon: ReactNode } {
  switch (line.state) {
    case "in_progress":
    case "no_variant":
    case "no_zone":
      return { tone: "wait", icon: <Clock className={ICON} /> };
    case "no_history": {
      const reason = line.no_history_reason;
      return reason === "no_params" || reason === "composite" || reason === "path_conflict"
        ? { tone: "cat", icon: <SlidersHorizontal className={ICON} /> }
        : { tone: "none", icon: <Ban className={ICON} /> };
    }
    case "lump_sum":
    case "no_price":
    case "unknown_vat_base":
      return { tone: "con", icon: <MessageSquare className={ICON} /> };
    case "not_by_area":
      return { tone: "none", icon: <Ban className={ICON} /> };
    case "no_area":
      return { tone: "obj", icon: <Ruler className={ICON} /> };
    default:
      return { tone: "none", icon: <Ruler className={ICON} /> };
  }
}

/**
 * Состояние строки меткой: у сопоставимой — положение цены знаком и цветом разницы, у остальных — плашка в тоне
 * группы разбора; «ждёт решения» у администратора — нажимаемая плашка со ссылкой.
 */
export function LineStateMark({ line, label, canResolve }: LineStateTextProps) {
  if (line.state === "comparable") {
    if (line.position === null) return null;
    return <PricePosition position={line.position === "in" ? "inside" : line.position} label={label} />;
  }
  const { tone, icon } = reasonLook(line);
  return <ReasonTag tone={tone} icon={icon} text={label} href={stateHref(line, canResolve) ?? undefined} />;
}
