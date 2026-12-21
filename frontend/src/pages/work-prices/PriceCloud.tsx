import { logPosition, logRange, logTicks, outlierStep, tickLabel } from "@/lib/scaleGeometry";
import type {
  WorkPriceCloudPoint,
  WorkPriceContractRef,
  WorkPriceTypeKey,
  WorkPriceTypeStats,
} from "@/types/domain";

import { ringStyle, ringWidth } from "./outlierRing";
import { CLOUD_RING_ONE, CLOUD_RING_TWO, linesWord, outlierNote, worksWord } from "./workPricesCopy";
import { rub } from "./workPriceFormat";
import {
  CLOUD_BAND,
  CLOUD_BAND_FACET,
  CLOUD_DIM,
  CLOUD_BIGGER,
  CLOUD_HINT,
  CLOUD_LABEL,
  CLOUD_MEDIAN,
  CLOUD_TITLE,
  cloudFar,
  cloudOverflow,
} from "./workPricesCopy";
import type { CloudDot } from "./cloudLayout";
import { CLOUD_HEIGHT, groupCloud, layoutCloud, SWARM_LIMIT } from "./cloudLayout";
import { workTypeColor } from "./workTypeColor";

const W = 1000;
const H = CLOUD_HEIGHT;
const PAD = 34;
/** Подписываются крайние точки дальше этой кратности от обычной цены своего вида. */
const FAR_TIMES = 3;
const MAX_CALLOUTS = 2;

/**
 * Облако точек плиты (дизайн §6.3): точка — один договор в одном контексте, размер — число строк, цвет — вид
 * договора; полоса — средняя половина договоров вида, пунктир — обычная цена. Шкала логарифмическая, точки,
 * не поместившиеся в высоту, — «+N»; две самые далёкие от обычной цены подписаны выносками. Цены и отношения
 * к обычной цене приходят с сервера; здесь они только становятся положением и подписью. Нажатие по точке —
 * переход к её контексту в «Составе» (`onPick`).
 */
export function PriceCloud({
  points,
  types,
  refs,
  unit,
  typeOrder,
  onPick,
  facetOn = false,
}: {
  points: WorkPriceCloudPoint[];
  types: WorkPriceTypeStats[];
  refs: Record<string, WorkPriceContractRef>;
  unit: string | null;
  typeOrder: readonly WorkPriceTypeKey[];
  onPick: (point: WorkPriceCloudPoint) => void;
  /** Выбран хоть один фасет состава: легенда называет погасшие точки, полоса — «по фильтру». */
  facetOn?: boolean;
}) {
  const range = logRange(points.map((p) => Number(p.price)));
  const X = (value: number) => PAD + logPosition(value, range) * (W - 2 * PAD);
  const dots = groupCloud(points, rub);
  const { placed, overflow } = layoutCloud(dots, (d) => X(Number(d.point.price)));
  const cy = (H - 26) / 2 + 4;
  const withUsual = types.filter((t) => t.usual !== null && t.q1 !== null && t.q3 !== null);
  const legendTypes = types.filter((t) => points.some((p) => p.work_type_id === t.work_type_id));

  const far = placed
    .filter((p) => p.dot.point.ratio !== null && (Number(p.dot.point.ratio) > FAR_TIMES || Number(p.dot.point.ratio) < 1 / FAR_TIMES))
    .sort((a, b) => Math.abs(Math.log(Number(b.dot.point.ratio))) - Math.abs(Math.log(Number(a.dot.point.ratio))))
    .slice(0, MAX_CALLOUTS);

  const bins = new Map<number, number>();
  for (const item of overflow) {
    const bin = Math.round(item.x / 40);
    bins.set(bin, (bins.get(bin) ?? 0) + 1);
  }

  /** Ступень выброса яркой точки по готовому отношению к обычной цене вида; погасшие и без обычной цены — 0. */
  const stepOf = (dot: CloudDot): 0 | 1 | 2 =>
    dot.point.in_filter && dot.point.ratio !== null ? outlierStep(Number(dot.point.ratio)) : 0;
  const anyRing = placed.some((p) => stepOf(p.dot) > 0);

  const title = (dot: CloudDot): string => {
    const point = dot.point;
    const ref = refs[String(point.contract_id)];
    const who = ref === undefined ? "" : `${ref.object_title ?? ""} — ${ref.contractor_title ?? ""}`;
    const head = `${rub(point.price)} ₽${unit === null ? "" : `/${unit}`}`;
    const step = stepOf(dot);
    const ring = step === 0 ? "" : `\n${outlierNote(step, Number(point.ratio) > 1)}`;
    return dot.points.length > 1
      ? `${head} — одна цена на ${dot.points.length} ${worksWord(dot.points.length)}, ${dot.lines} ${linesWord(dot.lines)}\n${who}${point.in_filter ? "\nНажмите, чтобы открыть первую из них" : ""}${ring}`
      : `${head} · ${point.lines} ${linesWord(point.lines)}\n${who}${ring}`;
  };
  const flat = [...placed].filter((p) => p.dot.points.length >= 10).sort((a, b) => b.dot.points.length - a.dot.points.length)[0];

  return (
    <div className="min-w-0" data-testid="price-cloud">
      <div className="flex flex-col gap-y-1 text-xs text-fg-secondary">
        <span>
          {CLOUD_TITLE}. {CLOUD_HINT}
        </span>
        <span className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
          {legendTypes.map((t) => (
            <span key={String(t.work_type_id)}>
              <i
                className="mr-1.5 inline-block size-[9px] rounded-full align-[-1px]"
                style={{ background: workTypeColor(t.work_type_id, typeOrder) }}
              />
              {t.title.toLowerCase()}
            </span>
          ))}
          <span>
            <i className="mr-1.5 inline-block size-[9px] rounded-full border-[1.5px] border-fg-tertiary align-[-1px]" />
            {CLOUD_BIGGER}
          </span>
          {facetOn && (
            <span data-testid="cloud-legend-dim">
              <i className="mr-1.5 inline-block size-[9px] rounded-full align-[-1px]" style={{ background: "var(--work-deemph)" }} />
              {CLOUD_DIM}
            </span>
          )}
          {anyRing && (
            <span data-testid="cloud-legend-ring">
              {([1, 2] as const).map((step) => (
                <span key={step} className="mr-3.5 last:mr-0">
                  <i
                    className="mr-2.5 ml-1 inline-block size-[9px] rounded-full bg-fg-tertiary align-[-1px]"
                    style={ringStyle(step, "var(--outlier-ring-on-plate)")}
                  />
                  {step === 1 ? CLOUD_RING_ONE : CLOUD_RING_TWO}
                </span>
              ))}
            </span>
          )}
          {withUsual.length > 0 && (
            <>
              <span>
                <i className="mr-1.5 inline-block h-[11px] w-4 rounded-[3px] align-[-1px]" style={{ background: "var(--work-band)" }} />
                {facetOn ? CLOUD_BAND_FACET : CLOUD_BAND}
              </span>
              <span>
                <i className="mr-[7px] inline-block h-3 w-0 border-l-[1.5px] border-dashed border-fg align-[-1px]" />
                {CLOUD_MEDIAN}
              </span>
            </>
          )}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        height={H}
        role="img"
        aria-label={CLOUD_LABEL}
        className="block w-full overflow-visible"
      >
        <g>
          {logTicks(range).map((t) => (
            <g key={t}>
              <line x1={X(t)} x2={X(t)} y1={6} y2={H - 24} style={{ stroke: "var(--border-subtle)", strokeWidth: 1 }} />
              <text x={X(t)} y={H - 8} textAnchor="middle" style={{ fill: "var(--text-tertiary)", fontSize: 11 }}>
                {tickLabel(t)}
              </text>
            </g>
          ))}
        </g>
        {withUsual.map((t) => (
          <rect
            key={`band-${String(t.work_type_id)}`}
            data-testid="cloud-band"
            x={X(Number(t.q1))}
            y={10}
            width={Math.max(2, X(Number(t.q3)) - X(Number(t.q1)))}
            height={H - 40}
            rx={4}
            opacity={withUsual.length > 1 ? 0.55 : 1}
            style={{ fill: "var(--work-band)" }}
          />
        ))}
        {withUsual.map((t) => (
          <line
            key={`median-${String(t.work_type_id)}`}
            data-testid="cloud-median"
            x1={X(Number(t.usual))}
            x2={X(Number(t.usual))}
            y1={8}
            y2={H - 28}
            style={{ stroke: workTypeColor(t.work_type_id, typeOrder), strokeWidth: 1.5, strokeDasharray: "6 4" }}
          />
        ))}
        {[...placed]
          // погасшие рисуются под яркими, внутри — крупные под мелкими
          .sort((a, b) => Number(a.dot.point.in_filter) - Number(b.dot.point.in_filter) || b.r - a.r)
          .map(({ dot, x, y, r }) => {
            const point = dot.point;
            // погасшая точка — только подсказка: контекст вне фильтра скрыт, ссылаться на него нельзя
            const pickable = point.in_filter;
            return (
              <g key={`${point.context_id}-${point.contract_id}`}>
                <circle
                  data-testid="cloud-point"
                  data-context={point.context_id}
                  data-contract={point.contract_id}
                  data-variant={point.variant_id}
                  data-count={dot.points.length}
                  {...(pickable ? { role: "button" } : { role: "img" })}
                  aria-label={title(dot).replaceAll("\n", ", ")}
                  cx={x.toFixed(1)}
                  cy={(cy + y).toFixed(1)}
                  r={r.toFixed(1)}
                  onClick={pickable ? () => onPick(point) : undefined}
                  style={{
                    fill: point.in_filter ? workTypeColor(point.work_type_id, typeOrder) : "var(--work-deemph)",
                    stroke: "var(--bg-surface)",
                    strokeWidth: 2,
                    cursor: pickable ? "pointer" : "default",
                  }}
                >
                  <title>{title(dot)}</title>
                </circle>
                {stepOf(dot) > 0 && (
                  <circle
                    data-testid="cloud-ring"
                    data-ring={stepOf(dot)}
                    cx={x.toFixed(1)}
                    cy={(cy + y).toFixed(1)}
                    r={(r + 2 + ringWidth(stepOf(dot) as 1 | 2) / 2).toFixed(2)}
                    style={{
                      fill: "none",
                      stroke: "var(--outlier-ring-on-plate)",
                      strokeWidth: ringWidth(stepOf(dot) as 1 | 2),
                      pointerEvents: "none",
                    }}
                  />
                )}
                {dot.points.length >= 5 && (
                  <text
                    data-testid="cloud-count"
                    x={x.toFixed(1)}
                    y={(cy + y + 4).toFixed(1)}
                    textAnchor="middle"
                    style={{ fill: "#0F2318", fontSize: 11, fontWeight: 600, pointerEvents: "none" }}
                  >
                    {dot.points.length}
                  </text>
                )}
              </g>
            );
          })}
        {far.map(({ dot, x, y, r }, index) => {
          const point = dot.point;
          const ratio = Number(point.ratio);
          const times = Math.round(Math.max(ratio, 1 / ratio));
          const right = x > W * 0.6;
          const tx = right ? x - 14 : x + 14;
          const ty = 22 + index * 34;
          const ref = refs[String(point.contract_id)];
          return (
            <g key={`far-${point.context_id}-${point.contract_id}`} data-testid="cloud-callout">
              <line x1={x} y1={cy + y - r - 2} x2={x} y2={ty + 6} style={{ stroke: "var(--text-tertiary)" }} />
              <line x1={x} y1={ty + 6} x2={tx + (right ? 6 : -6)} y2={ty + 6} style={{ stroke: "var(--text-tertiary)" }} />
              <text x={tx} y={ty} textAnchor={right ? "end" : "start"} style={{ fill: "var(--text-primary)", fontSize: 12 }}>
                {cloudFar(rub(point.price), times, ratio > 1)}
              </text>
              {ref?.object_title != null && (
                <text
                  x={tx}
                  y={ty + 15}
                  textAnchor={right ? "end" : "start"}
                  style={{ fill: "var(--text-secondary)", fontSize: 11 }}
                >
                  «{ref.object_title}»
                </text>
              )}
            </g>
          );
        })}
        {flat !== undefined && (
          <g data-testid="cloud-flat">
            <text
              x={flat.x > W * 0.6 ? flat.x - 12 : flat.x + 12}
              y={H - 34}
              textAnchor={flat.x > W * 0.6 ? "end" : "start"}
              style={{ fill: "var(--text-primary)", fontSize: 12 }}
            >
              Одна цена на {flat.dot.points.length} {worksWord(flat.dot.points.length)} —{" "}
              {refs[String(flat.dot.point.contract_id)]?.object_title ?? ""}
            </text>
          </g>
        )}
        {[...bins].map(([bin, n]) => (
          <text
            key={`ovf-${bin}`}
            data-testid="cloud-overflow"
            x={bin * 40}
            y={cy - SWARM_LIMIT - 4}
            textAnchor="middle"
            style={{ fill: "var(--text-secondary)", fontSize: 11, fontWeight: 600 }}
          >
            <title>{cloudOverflow(n)}</title>+{n}
          </text>
        ))}
      </svg>
    </div>
  );
}
