import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";

import { EmptyState } from "@/components/ui-domain/EmptyState";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useCurrentUser } from "@/hooks/useAuth";
import { cn } from "@/lib/utils";
import { pluralRu } from "@/pages/families/labels";
import { useSetSheetTarget, useSheet, useSheetEstimate } from "@/services/queries";
import { qk } from "@/services/queryKeys";
import { RecalcOverlay } from "@/pages/tenders/our-price/RecalcOverlay";
import type { SheetArticleEstimate, SheetCheck, SheetEstimate } from "@/types/sheets";

import { ContractScale } from "./ContractScale";
import { SheetHeader, SheetPlaceholder } from "./SheetHeader";
import { SheetTargetDialog } from "./SheetTargetDialog";
import { TargetFields } from "./TargetFields";
import { rowPosition } from "./estimateScale";
import {
  NO_ESTIMATE_REASON,
  SKIP_REASON,
  errorText,
  formatArea,
  formatRange,
  millions,
  missingIndexText,
  moneyText,
  monthDative,
  thousands,
} from "./sheetCopy";
import { EMPTY_TARGET, type TargetValue } from "./targetValue";
import { useReplaceFile } from "./useReplaceFile";

/** Нет площади — вводится здесь же. */
function AreaForm({ sheet }: { sheet: SheetCheck }) {
  const setTarget = useSetSheetTarget(sheet.id);
  const [value, setValue] = useState<TargetValue>(EMPTY_TARGET);
  const area = value.area.trim();
  return (
    <form
      className="grid justify-items-start gap-3 rounded-lg border border-border-subtle bg-surface px-5 py-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.object) setTarget.mutate({ object_id: value.object.id });
        else if (area) setTarget.mutate({ area });
      }}
    >
      <h2 className="text-lg font-semibold">Нет площади — оценить не по чему</h2>
      <p className="text-fg-secondary">
        Выберите объект с общей площадью или впишите площадь: по ней считается ориентир стоимости.
      </p>
      <TargetFields value={value} onChange={setValue} />
      <Button type="submit" disabled={!value.object && !area} loading={setTarget.isPending}>Посчитать</Button>
    </form>
  );
}

const articleReason = (a: SheetArticleEstimate) =>
  a.reason === "excluded" ? "не считаем по договорам" : `мало договоров: ${a.contracts}`;

const blockedByIndex = (estimate: SheetEstimate) => !estimate.low && estimate.missing_index_years.length > 0;

function Accuracy({ estimate }: { estimate: SheetEstimate }) {
  const accuracy = estimate.accuracy;
  if (!accuracy) return null;
  const limit = Number(accuracy.limit) * 100;
  const worst = accuracy.contracts
    .filter((c) => c.error !== null && Math.abs(Number(c.error)) > Number(accuracy.limit))
    .sort((a, b) => Math.abs(Number(b.error)) - Math.abs(Number(a.error)));
  const unmatched = accuracy.contracts.filter((c) => c.error === null);
  return (
    <div className="min-w-0 flex-[1_1_240px]">
      <h3 className="font-semibold">Насколько верить оценке</h3>
      <p className="text-fg-secondary">
        {accuracy.compared === 0
          ? "Проверить точность не на чем."
          : `Проверили на ${accuracy.compared} ${pluralRu(accuracy.compared, "договоре", "договорах", "договорах")}: в ${accuracy.within} ошибка была до ${limit} %.`}
        {worst.length > 0 &&
          ` Сильнее ошиблись на ${worst.map((c) => `${c.label} (${errorText(c.error!, accuracy.limit)})`).join(" и ")}.`}
        {unmatched.length > 0 && ` Сопоставить нельзя: ${unmatched.map((c) => c.label).join(", ")}.`}
      </p>
    </div>
  );
}

/** Год вносит администратор: ему — ссылка на справочник, остальным — к кому идти. */
function AddYear() {
  const admin = useCurrentUser().data?.role === "admin";
  return admin ? (
    <Link to="/standards?tab=inflation" className="text-fg underline focus-ring">Добавить год в справочник</Link>
  ) : (
    <>Год в справочник добавляет администратор.</>
  );
}

/** Расчёта нет, и виноват индекс: год назван вместо списка «мало договоров: 0». */
function NoIndex({ estimate }: { estimate: SheetEstimate }) {
  const count = estimate.skipped.filter((c) => c.reason === "no_index").length;
  const reason = missingIndexText(estimate.missing_index_years);
  return (
    <div className="max-w-[52ch]">
      <p className="text-lg font-semibold">{reason[0].toUpperCase() + reason.slice(1)}</p>
      <p className="text-fg-secondary">
        Поэтому вне расчёта {count} {pluralRu(count, "договор", "договора", "договоров")}: их цены не привести к{" "}
        {monthDative(estimate.month)}. Ряд «{estimate.series!.name}».
      </p>
      <p className="mt-1 text-fg-secondary"><AddYear /></p>
    </div>
  );
}

function Inside({ estimate, fromObject, onChange }: { estimate: SheetEstimate; fromObject: boolean; onChange: () => void }) {
  const noIndex = blockedByIndex(estimate);
  const uncounted = noIndex ? [] : estimate.articles.filter((a) => a.median === null);
  const skipped = noIndex ? estimate.skipped.filter((c) => c.reason !== "no_index") : estimate.skipped;
  const sections = estimate.sections_without_article;
  return (
    <div className="min-w-0 flex-[1_1_260px] text-sm text-fg-secondary">
      <h3 className="text-base font-semibold text-fg">Что внутри</h3>
      <p>
        Площадь {formatArea(estimate.area!)}, {fromObject ? "с карточки объекта" : "указана вручную"}.{" "}
        <Button variant="link" className="h-auto p-0 text-sm text-fg underline" onClick={onChange}>Изменить</Button>
      </p>
      {uncounted.length > 0 && (
        <>
          <p className="mt-1">Не посчитаны:</p>
          <ul>
            {uncounted.map((a) => (
              <li key={a.code}>
                {a.code} {a.title}: {articleReason(a)}
              </li>
            ))}
          </ul>
        </>
      )}
      {sections > 0 && (
        <p className="mt-1">
          {sections} {pluralRu(sections, "раздел", "раздела", "разделов")} без статьи — в сумму не вошли.
        </p>
      )}
      {skipped.length > 0 && (
        <>
          <p className="mt-1">{noIndex ? "Ещё вне расчёта:" : "Договоры вне расчёта:"}</p>
          <ul>
            {skipped.map((c) => (
              <li key={c.contract_id}>
                {c.label}: {c.years.length > 0 ? missingIndexText(c.years) : SKIP_REASON[c.reason]}
              </li>
            ))}
          </ul>
          {skipped.some((c) => c.reason === "no_index") && <p className="mt-1"><AddYear /></p>}
        </>
      )}
    </div>
  );
}

function Summary({
  estimate,
  fromObject,
  hot,
  onSeries,
  onArea,
}: {
  estimate: SheetEstimate;
  fromObject: boolean;
  hot: number | null;
  onSeries: (id: number) => void;
  onArea: () => void;
}) {
  const { low, high, middle, middle_per_sqm } = estimate;
  const range = low && high ? formatRange(low.shown, high.shown) : null;
  const unit = range?.slice(range.indexOf(" ") + 1);
  return (
    <section aria-label="Ориентир стоимости" className="rounded-lg border border-border-subtle bg-surface px-5 py-4">
      <div className="flex flex-wrap items-start gap-x-12 gap-y-4">
        <div className="min-w-0">
          {!blockedByIndex(estimate) && (
            <p className="text-fg-secondary">
              {estimate.is_full
                ? "Работы по ведомости"
                : `По ${estimate.counted} ${pluralRu(estimate.counted, "статье", "статьям", "статьям")} из ${estimate.total}`}
              , с НДС {estimate.vat_rate} %
            </p>
          )}
          {range ? (
            <>
              <p className="text-4xl leading-tight font-medium whitespace-nowrap">
                {range.slice(0, range.indexOf(" "))} <span className="text-lg">{unit}</span>
              </p>
              <p className="text-fg-secondary">
                середина {moneyText(middle!.shown)}, {thousands(middle_per_sqm!.shown, 0)} тыс. ₽/м²
              </p>
            </>
          ) : blockedByIndex(estimate) ? (
            <NoIndex estimate={estimate} />
          ) : (
            <p className="max-w-[36ch] text-lg font-semibold">Ни одну статью посчитать не по чему</p>
          )}
        </div>
        {!blockedByIndex(estimate) && <Accuracy estimate={estimate} />}
        <Inside estimate={estimate} fromObject={fromObject} onChange={onArea} />
        <div className="md:ml-auto">
          <p className="mb-1 text-sm text-fg-secondary">Цены договоров к {monthDative(estimate.month)}</p>
          <ToggleGroup
            aria-label="Пересчёт цен"
            variant="outline"
            spacing={0}
            className="flex-wrap"
            value={estimate.series ? [String(estimate.series.id)] : []}
            onValueChange={(v) => v[0] && onSeries(Number(v[0]))}
          >
            {estimate.series_options.map((s) => (
              <ToggleGroupItem
                key={s.id}
                value={String(s.id)}
                className="aria-pressed:bg-action aria-pressed:text-action-text"
              >
                {s.name}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      </div>
      {range && estimate.points.length > 0 && <ContractScale estimate={estimate} hot={hot} />}
    </section>
  );
}

const CELL = "px-3 py-2.5 whitespace-normal max-[700px]:block max-[700px]:px-0 max-[700px]:py-0.5";
const NARROW = "text-sm text-fg-secondary min-[701px]:hidden";

function Articles({ estimate, hot, onHot }: { estimate: SheetEstimate; hot: number | null; onHot: (id: number | null) => void }) {
  const counted = estimate.articles.filter((a) => a.median !== null);
  if (counted.length === 0) return null;
  const hotLabel = estimate.points.find((p) => p.contract_id === hot)?.label;
  const chips = [...estimate.points].sort((a, b) => Number(a.per_sqm.shown) - Number(b.per_sqm.shown));

  return (
    <>
      <h2 className="mt-6 text-lg font-semibold">По статьям</h2>
      <p className="text-fg-secondary">Кольцо — договор, черта — середина, она и взята в расчёт</p>
      <ToggleGroup
        aria-label="Выделить договор"
        variant="outline"
        className="my-3 w-full flex-wrap"
        value={hot === null ? [] : [String(hot)]}
        onValueChange={(v) => onHot(v[0] ? Number(v[0]) : null)}
      >
        {chips.map((c) => (
          <ToggleGroupItem
            key={c.contract_id}
            value={String(c.contract_id)}
            size="sm"
            className="rounded-full bg-surface aria-pressed:border-action aria-pressed:bg-action aria-pressed:text-action-text"
          >
            {c.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <div className="rounded-lg border border-border-subtle bg-surface">
        <Table aria-label="По статьям" className="max-[700px]:block">
          <TableHeader className="max-[700px]:hidden">
            <TableRow>
              <TableHead className="px-3">Статья</TableHead>
              <TableHead className="w-[42%] px-3 max-[1100px]:w-[30%]">Договоры, от дешёвого к дорогому</TableHead>
              <TableHead className="px-3 whitespace-normal">Разброс, <span className="whitespace-nowrap">тыс. ₽/м²</span></TableHead>
              <TableHead className="px-3 text-right whitespace-normal">Середина, <span className="whitespace-nowrap">тыс. ₽/м²</span></TableHead>
              <TableHead className="px-3 text-right whitespace-normal">На объект, млн&nbsp;₽</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="max-[700px]:block">
            {counted.map((a) => {
              const values = a.rates.map((r) => Number(r.per_sqm.shown));
              const max = Math.max(...values);
              const cheapest = a.rates.find((r) => Number(r.per_sqm.shown) === Math.min(...values))!;
              const dearest = a.rates.find((r) => Number(r.per_sqm.shown) === max)!;
              const own = a.rates.find((r) => r.contract_id === hot);
              return (
                <TableRow key={a.code} className="max-[700px]:block max-[700px]:px-4 max-[700px]:py-3">
                  <TableCell className={CELL}>
                    <span className="mr-3 text-sm text-fg-secondary">{a.code}</span>
                    {a.title}
                  </TableCell>
                  <TableCell className={cn(CELL, "max-[700px]:hidden")}>
                    <div className="relative h-6">
                      <span aria-hidden className="absolute inset-x-0 top-[11px] h-0.5 bg-border-default" />
                      {a.rates.map((r) => (
                        <span
                          key={r.contract_id}
                          data-rate
                          data-hot={hot === r.contract_id}
                          title={`${r.label}: ${thousands(r.per_sqm.shown)} тыс. ₽/м²`}
                          className={cn(
                            "absolute top-1.5 -ml-1.5 size-3 rounded-full border-[3px] border-our bg-surface",
                            hot === r.contract_id && "top-1 z-10 -ml-2 size-4 bg-our"
                          )}
                          style={{ left: `${rowPosition(Number(r.per_sqm.shown), max)}%` }}
                        />
                      ))}
                      <span
                        aria-hidden
                        className="absolute top-0.5 -ml-px h-5 w-0.5 bg-fg"
                        style={{ left: `${rowPosition(Number(a.median!.shown), max)}%` }}
                      />
                    </div>
                  </TableCell>
                  <TableCell className={CELL}>
                    <span className={NARROW}>Разброс, тыс. ₽/м²: </span>
                    <span className="whitespace-nowrap">
                      {thousands(cheapest.per_sqm.shown)}–{thousands(dearest.per_sqm.shown)}
                    </span>
                    {hot !== null && (
                      <span className="block text-sm whitespace-nowrap text-fg-secondary">
                        {own ? `${hotLabel}: ${thousands(own.per_sqm.shown)}` : "нет в договоре"}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className={cn(CELL, "text-right max-[700px]:text-left")}>
                    <span className={NARROW}>Середина, тыс. ₽/м²: </span>
                    {thousands(a.median!.shown)}
                  </TableCell>
                  <TableCell className={cn(CELL, "text-right font-semibold max-[700px]:text-left")}>
                    <span className={cn(NARROW, "font-normal")}>На объект, млн ₽: </span>
                    {millions(a.total!.shown)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
          <TableFooter className="max-[700px]:block">
            <TableRow className="font-semibold max-[700px]:block max-[700px]:px-4 max-[700px]:py-3">
              <TableCell className={CELL}>Вместе</TableCell>
              <TableCell className={cn(CELL, "max-[700px]:hidden")} />
              <TableCell className={cn(CELL, "max-[700px]:hidden")} />
              <TableCell className={cn(CELL, "text-right max-[700px]:text-left")}>
                <span className={NARROW}>Середина, тыс. ₽/м²: </span>
                {estimate.middle_per_sqm && thousands(estimate.middle_per_sqm.shown)}
              </TableCell>
              <TableCell className={cn(CELL, "text-right max-[700px]:text-left")}>
                <span className={NARROW}>На объект, млн ₽: </span>
                {estimate.middle && millions(estimate.middle.shown)}
              </TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </div>
      <p className="mt-3 text-sm text-fg-secondary">
        Эти суммы видны только у нас. В скачанную ведомость они не попадают.
      </p>
    </>
  );
}

/** Ориентир стоимости ведомости (спека §5, §7). Ряд инфляции — в адресе. */
export default function SheetEstimatePage() {
  const id = Number(useParams().sheetId);
  const [params, setParams] = useSearchParams();
  const series = Number(params.get("series")) || undefined;
  const sheet = useSheet(id);
  const replace = useReplaceFile(sheet.data, id);
  const query = useSheetEstimate(id, series, sheet.data !== undefined);
  const [hot, setHot] = useState<number | null>(null);
  const [aiming, setAiming] = useState(false);
  const stale = useQueryClient().getQueryState(qk.sheets.estimate(id, series))?.isInvalidated ?? false;

  if (!sheet.data) return <SheetPlaceholder id={id} pending={sheet.isPending} error={sheet.error} />;

  const estimate = query.data;
  const onSeries = (next: number) =>
    setParams(
      (previous) => {
        const changed = new URLSearchParams(previous);
        changed.set("series", String(next));
        return changed;
      },
      { replace: true }
    );

  let body;
  if (!estimate) {
    body = query.isError ? (
      <EmptyState title="Ошибка загрузки" description="Не удалось посчитать ориентир." />
    ) : (
      <Skeleton className="h-96" />
    );
  } else if (estimate.reason === "no_area") {
    body = <AreaForm sheet={sheet.data} />;
  } else if (estimate.reason) {
    body = <EmptyState title="Расчёта нет" description={NO_ESTIMATE_REASON[estimate.reason]} />;
  } else {
    body = (
      <>
        <Summary
          estimate={estimate}
          fromObject={sheet.data.object?.area != null}
          hot={hot}
          onSeries={onSeries}
          onArea={() => setAiming(true)}
        />
        <Articles estimate={estimate} hot={hot} onHot={setHot} />
      </>
    );
  }

  return (
    <div className="container-wide pt-3.5 pb-12">
      <SheetHeader sheet={sheet.data} replace={replace} />
      <RecalcOverlay
        active={query.isPlaceholderData || replace.pending || (query.isFetching && stale)}
        label="Пересчитываем ориентир…"
      >
        {body}
      </RecalcOverlay>
      <SheetTargetDialog sheet={aiming ? sheet.data : null} onClose={() => setAiming(false)} />
    </div>
  );
}
