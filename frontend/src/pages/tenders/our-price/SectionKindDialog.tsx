import { useState, type ReactNode } from "react";
import { X } from "lucide-react";

import { EntityCombobox } from "@/components/domain/EntityCombobox";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatDate, formatUsd } from "@/lib/format";
import {
  apiErrorCode,
  apiErrorDetail,
  useConfirmSection,
  usePreviewSectionKind,
  useSectionKindEstimates,
  useUnits,
  useUpdateSectionKind,
  useWithdrawSection,
  useWorkFamilies,
} from "@/services/queries";
import type {
  Decimal,
  SectionConfirmationView,
  SectionConfirmSubject,
  SectionEstimateView,
  SectionKindChanges,
  SectionKindDef,
  SectionKindFamilyRef,
  SectionKindPreview,
  SectionKindWindow,
} from "@/types/domain";

import { manualVolume } from "./confirmVolumeInput";
import { formatQuantity } from "./money";
import {
  SECTION_KIND_COPY as COPY,
  SECTION_REQUEST_BUTTON,
  SECTION_ROWS_COPY as ROWS,
  SECTION_VOLUME_REASON_LABEL,
  sectionRequestLabel,
  sectionVolumeUnit,
  unitCodeLabel,
} from "./ourPriceCopy";
import { SectionRequestDialog } from "./SectionRequestDialog";

const DASH = "—";
/** Единицы, на которые делят разделы; `м² здания` — не единица каталога и здесь не предлагается. */
const DIVIDE_UNITS = ["M3", "M2", "M", "TON", "MON"];
const FIELD_LABEL = "text-xs font-medium text-fg-secondary";
const HEAD = "h-auto px-2 py-1.5 text-xs font-medium text-fg-secondary";
const CELL = "px-2 py-1.5 align-top text-[13px] whitespace-normal";
const NUMBER_CELL = `${CELL} text-right tabular-nums whitespace-nowrap`;

function divideLabel(code: string): string {
  return code === "MON" ? "месяц" : unitCodeLabel(code);
}

/** Несохранённые правки; `version` — версия вида на момент первой правки. */
interface Draft {
  changes: SectionKindChanges;
  version: number | null;
}

const EMPTY_DRAFT: Draft = { changes: {}, version: null };

const sameIds = (a: number[], b: number[]) => a.length === b.length && a.every((id) => b.includes(id));

/** Только то, что отличается от сохранённого: не тронутые поля не отправляются. */
function changedFields(kind: SectionKindDef, draft: SectionKindChanges): SectionKindChanges {
  const result: SectionKindChanges = {};
  if (draft.description !== undefined && draft.description !== kind.description) result.description = draft.description;
  if (draft.unit_id !== undefined && draft.unit_id !== kind.unit_id) result.unit_id = draft.unit_id;
  if (draft.unit_label !== undefined && draft.unit_label !== kind.unit_label) result.unit_label = draft.unit_label;
  if (draft.check_families !== undefined && !sameIds(draft.check_families, kind.check_families.map((f) => f.id)))
    result.check_families = draft.check_families;
  if (
    draft.excluded_families !== undefined &&
    !sameIds(draft.excluded_families, kind.excluded_families.map((f) => f.id))
  )
    result.excluded_families = draft.excluded_families;
  return result;
}

function Chips({
  label,
  testId,
  families,
  onRemove,
  picker,
}: {
  label: string;
  testId: string;
  families: SectionKindFamilyRef[];
  onRemove?: (id: number) => void;
  picker?: ReactNode;
}) {
  return (
    <div data-testid={testId} role="group" aria-label={label} className="flex flex-col gap-1.5">
      <span className={FIELD_LABEL}>{label}</span>
      <div className="flex flex-wrap items-center gap-1.5">
        {families.length === 0 && onRemove === undefined && (
          <span className="text-[13px] text-fg-tertiary">{COPY.noFamilies}</span>
        )}
        {families.map((family) => (
          <span
            key={family.id}
            className="inline-flex max-w-full items-center gap-1 rounded-md border border-border-subtle bg-surface-sunken py-1 pr-1.5 pl-2 text-xs [overflow-wrap:anywhere]"
          >
            {family.title}
            {onRemove !== undefined && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="size-4"
                aria-label={COPY.removeFamily(family.title)}
                onClick={() => onRemove(family.id)}
              >
                <X className="size-3" aria-hidden />
              </Button>
            )}
          </span>
        ))}
        {picker}
      </div>
    </div>
  );
}

/** Правка описания, единицы и семей: сначала число запросов и резерв, потом запись. */
function KindForm({
  data,
  onClose,
  children,
}: {
  data: SectionKindWindow;
  onClose: () => void;
  /** Таблица смет: по макету она между полями и кнопками. */
  children: ReactNode;
}) {
  const { kind } = data;
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [preview, setPreview] = useState<{ key: string; result: SectionKindPreview } | null>(null);
  const [saved, setSaved] = useState(false);
  const units = useUnits();
  const families = useWorkFamilies("active");
  const previewing = usePreviewSectionKind(kind.id);
  const update = useUpdateSectionKind(kind.id);

  const values = draft.changes;
  const changes = changedFields(kind, values);
  const key = JSON.stringify(changes);
  const dirty = key !== "{}";
  const description = values.description ?? kind.description;
  const unitId = values.unit_id ?? kind.unit_id;
  const unitLabel = values.unit_label ?? kind.unit_label;
  const unitCode = units.data?.find((unit) => unit.id === unitId)?.code ?? kind.unit_code;
  const fresh = preview !== null && preview.key === key ? preview.result : null;
  // У суммы строк меняются только описание и семьи, и модель не спрашивается.
  const rows = kind.volume_method === "rows";

  function edit(patch: SectionKindChanges) {
    setSaved(false);
    update.reset();
    previewing.reset();
    setDraft((prev) => ({ changes: { ...prev.changes, ...patch }, version: prev.version ?? kind.version }));
  }

  function familyRefs(ids: number[] | undefined, current: SectionKindFamilyRef[]): SectionKindFamilyRef[] {
    if (ids === undefined) return current;
    const known = [...kind.check_families, ...kind.excluded_families];
    return ids.map((id) => {
      const listed = families.data?.find((family) => family.id === id);
      const before = known.find((family) => family.id === id);
      return before ?? { id, title: listed?.title ?? String(id), unit_code: listed?.unit_code ?? null };
    });
  }
  const check = familyRefs(values.check_families, kind.check_families);
  const excluded = familyRefs(values.excluded_families, kind.excluded_families);
  const taken = new Set([...check, ...excluded].map((family) => family.id));
  const free = (families.data ?? []).filter((family) => !taken.has(family.id));
  // У деления на толщину сверка складывает кубы, в чём бы ни измерялся сам вид.
  const checkUnit = kind.divisor === "thickness" ? "M3" : unitCode;

  function picker(role: "check_families" | "excluded_families", current: SectionKindFamilyRef[]) {
    const items = role === "check_families" ? free.filter((family) => family.unit_code === checkUnit) : free;
    return (
      <div className="w-56">
        <EntityCombobox
          items={items}
          value={null}
          onChange={(family) => {
            if (family !== null) edit({ [role]: [...current.map((item) => item.id), family.id] });
          }}
          getLabel={(family) => family.title}
          getHint={(family) => unitCodeLabel(family.unit_code)}
          placeholder={COPY.addFamily}
          searchPlaceholder={COPY.searchFamily}
          emptyText={COPY.noFamilyFound}
          loading={families.isFetching}
        />
      </div>
    );
  }

  // Объём, делённый на толщину, — всегда площадь.
  const divideUnits = kind.divisor === "thickness" ? ["M2"] : DIVIDE_UNITS;
  const shownUnits = (units.data ?? []).filter(
    (unit) => divideUnits.includes(unit.code) || unit.id === kind.unit_id
  );
  shownUnits.sort((a, b) => DIVIDE_UNITS.indexOf(a.code) - DIVIDE_UNITS.indexOf(b.code));

  function submit() {
    setSaved(false);
    if (!rows && fresh === null) {
      update.reset();
      previewing.mutate(changes, { onSuccess: (result) => setPreview({ key, result }) });
      return;
    }
    update.mutate(
      { ...changes, version: draft.version ?? kind.version },
      {
        onSuccess: () => {
          setDraft(EMPTY_DRAFT);
          setPreview(null);
          setSaved(true);
        },
        onError: (error) => {
          // Вид перечитывается; правки остаются, а версию следующая запись возьмёт новую.
          if (apiErrorCode(error) !== "kind_changed") return;
          setDraft((prev) => ({ ...prev, version: null }));
          setPreview(null);
        },
      }
    );
  }

  const failure = update.error ?? previewing.error;
  return (
    <>
      {rows ? (
        <div className="flex flex-col gap-1">
          <span className={FIELD_LABEL}>{COPY.unit}</span>
          <p className="text-[13px]">{kind.unit_label}</p>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          <span className={FIELD_LABEL}>{COPY.unit}</span>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <ToggleGroup
              variant="outline"
              size="sm"
              spacing={0}
              aria-label={COPY.unit}
              value={[String(unitId)]}
              onValueChange={(value) => {
                const next = shownUnits.find((unit) => String(unit.id) === value[0]);
                // Нажатая кнопка не снимается; подпись единицы следует за выбором.
                if (next === undefined) return;
                edit({
                  unit_id: next.id,
                  unit_label: next.id === kind.unit_id ? kind.unit_label : divideLabel(next.code),
                });
              }}
            >
              {shownUnits.map((unit) => (
                <ToggleGroupItem
                  key={unit.id}
                  value={String(unit.id)}
                  className="aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                >
                  {divideLabel(unit.code)}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <span className="flex items-center gap-2">
              <Label htmlFor="section-unit-label" className={FIELD_LABEL}>
                {COPY.unitLabel}
              </Label>
              <Input
                id="section-unit-label"
                className="h-8 w-36"
                value={unitLabel}
                onChange={(event) => edit({ unit_label: event.target.value })}
              />
            </span>
          </div>
          {kind.divisor === "thickness" && <p className="text-xs text-fg-tertiary">{COPY.thicknessNote}</p>}
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="section-description" className={FIELD_LABEL}>
          {COPY.description}
        </Label>
        <Textarea
          id="section-description"
          rows={4}
          value={description}
          onChange={(event) => edit({ description: event.target.value })}
        />
      </div>
      <Chips
        label={rows ? ROWS.families : COPY.checkFamilies}
        testId="section-check-families"
        families={check}
        onRemove={(id) => edit({ check_families: check.filter((f) => f.id !== id).map((f) => f.id) })}
        picker={picker("check_families", check)}
      />
      {!rows && (
        <Chips
          label={COPY.excludedFamilies}
          testId="section-excluded-families"
          families={excluded}
          onRemove={(id) => edit({ excluded_families: excluded.filter((f) => f.id !== id).map((f) => f.id) })}
          picker={picker("excluded_families", excluded)}
        />
      )}
      {children}
      <div className="flex flex-col items-end gap-2">
        {fresh !== null && dirty && (
          <p data-testid="section-preview" role="status" className="text-[13px]">
            {COPY.preview(fresh.requests, formatUsd(fresh.reserve_usd))}
            {!data.worker_on && <span className="block text-xs text-fg-secondary">{COPY.workerOff}</span>}
          </p>
        )}
        {failure !== null && (
          <p role="alert" className="self-stretch text-[13px] text-danger-text">
            {apiErrorCode(failure) === "kind_changed"
              ? COPY.kindChanged
              : (apiErrorDetail(failure) ?? COPY.writeFailed)}
          </p>
        )}
        {saved && (
          <p role="status" className="text-[13px] text-fg-secondary">
            {COPY.saved}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            {dirty ? COPY.cancel : COPY.close}
          </Button>
          <Button
            type="button"
            disabled={
              !dirty ||
              description.trim() === "" ||
              unitLabel.trim() === "" ||
              previewing.isPending ||
              update.isPending
            }
            onClick={submit}
          >
            {rows || fresh === null ? COPY.save : COPY.saveConfirm}
          </Button>
        </div>
      </div>
    </>
  );
}

/** То же окно без кнопок записи. */
function KindReading({ kind }: { kind: SectionKindDef }) {
  return (
    <>
      <div className="flex flex-col gap-1">
        <span className={FIELD_LABEL}>{COPY.unit}</span>
        <p className="text-[13px]">{kind.unit_label}</p>
      </div>
      <div className="flex flex-col gap-1">
        <span className={FIELD_LABEL}>{COPY.description}</span>
        <p data-testid="section-description-text" className="text-[13px] leading-normal [overflow-wrap:anywhere]">
          {kind.description}
        </p>
      </div>
      <Chips
        label={kind.volume_method === "rows" ? ROWS.families : COPY.checkFamilies}
        testId="section-check-families"
        families={kind.check_families}
      />
      {kind.volume_method !== "rows" && (
        <Chips label={COPY.excludedFamilies} testId="section-excluded-families" families={kind.excluded_families} />
      )}
    </>
  );
}

function confirmationText(record: SectionConfirmationView, unit: string, rows: boolean): string {
  if (record.subject === "price") {
    return record.price_place === null ? "" : COPY.confirmedPrice[record.price_place];
  }
  const volume = record.volume === null ? DASH : `${formatQuantity(record.volume)} ${unit}`;
  return record.volume_source === null
    ? volume
    : COPY.confirmedVolume(
        volume,
        rows && record.volume_source === "check" ? ROWS.confirmedSum : COPY.confirmedSource[record.volume_source]
      );
}

interface Panel {
  estimateId: number;
  subject: SectionConfirmSubject;
}

/** Выбор источника объёма или места цены. Отпечаток — тот, что на экране сейчас. */
function ConfirmPanel({
  estimate,
  subject,
  unit,
  rows,
  busy,
  onVolume,
  onPrice,
  onCancel,
}: {
  estimate: SectionEstimateView;
  subject: SectionConfirmSubject;
  unit: string;
  rows: boolean;
  busy: boolean;
  onVolume: (source: "model" | "check" | "manual", volume?: Decimal) => void;
  onPrice: (place: "inside" | "elsewhere") => void;
  onCancel: () => void;
}) {
  const [source, setSource] = useState<"model" | "check" | "manual">(
    estimate.model_volume !== null ? "model" : estimate.check_volume !== null ? "check" : "manual"
  );
  const [text, setText] = useState("");
  const manual = manualVolume(text);
  const cancel = (
    <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
      {COPY.cancel}
    </Button>
  );

  if (subject === "price") {
    const excluded = estimate.unpriced.some((row) => row.excluded);
    // Потерянная сумма своей строки местом цены не объясняется — ни тем, ни другим.
    const totalMissing = estimate.unpriced.some((row) => row.reason === "no_total" && !row.excluded);
    return (
      <div data-testid="confirm-price" className="flex flex-col gap-2">
        <p className="text-xs text-fg-secondary">
          {COPY.unpriced(
            (rows ? estimate.unpriced.slice(0, 3) : estimate.unpriced).map((row) => `„${row.title}“`).join(", ")
          )}
          {rows && estimate.unpriced.length > 3 && ROWS.andMore(estimate.unpriced.length - 3)}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || excluded || totalMissing}
            onClick={() => onPrice("inside")}
          >
            {COPY.inside}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || totalMissing}
            onClick={() => onPrice("elsewhere")}
          >
            {COPY.elsewhere}
          </Button>
          {cancel}
        </div>
        {(totalMissing || excluded) && (
          <p className="text-xs text-warning-text dark:text-warning">
            {totalMissing ? COPY.totalMissing : COPY.insideExcluded}
          </p>
        )}
      </div>
    );
  }

  const sources = [
    ...(rows ? [] : [{ key: "model" as const, value: estimate.model_volume }]),
    { key: "check" as const, value: estimate.check_volume },
    { key: "manual" as const, value: null },
  ];
  return (
    <div data-testid="confirm-volume" className="flex flex-col gap-2">
      <ToggleGroup
        variant="outline"
        size="sm"
        spacing={0}
        aria-label={COPY.confirmVolume}
        value={[source]}
        onValueChange={(value) => {
          if (value.length > 0) setSource(value[0] as typeof source);
        }}
      >
        {sources.map((item) => (
          <ToggleGroupItem
            key={item.key}
            value={item.key}
            disabled={item.key !== "manual" && item.value === null}
            className="aria-pressed:bg-primary aria-pressed:text-primary-foreground"
          >
            {rows && item.key === "check" ? ROWS.sumColumn : COPY.volumeSource[item.key]}
            {item.value !== null && ` ${formatQuantity(item.value)} ${unit}`}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {source === "manual" && (
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor={`section-volume-${estimate.estimate_id}`} className={FIELD_LABEL}>
            {`${COPY.manualVolume}, ${unit}`}
          </Label>
          <Input
            id={`section-volume-${estimate.estimate_id}`}
            inputMode="decimal"
            className="h-8 w-36"
            value={text}
            aria-invalid={text !== "" && manual === null}
            onChange={(event) => setText(event.target.value)}
          />
          {text !== "" && manual === null && <span className="text-xs text-danger-text">{COPY.manualInvalid}</span>}
        </div>
      )}
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy || (source === "manual" && manual === null)}
          onClick={() => onVolume(source, source === "manual" ? (manual ?? undefined) : undefined)}
        >
          {COPY.confirm}
        </Button>
        {cancel}
      </div>
    </div>
  );
}

/** Сметы вида: участники этапа и договоры истории с двумя объёмами и подтверждениями. */
function Estimates({
  data,
  canEdit,
  fetching,
}: {
  data: SectionKindWindow;
  canEdit: boolean;
  fetching: boolean;
}) {
  const { kind } = data;
  const unit = sectionVolumeUnit(kind.unit_label);
  const rows = kind.volume_method === "rows";
  const confirm = useConfirmSection(kind.id);
  const withdraw = useWithdrawSection(kind.id);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [requestId, setRequestId] = useState<number | null>(null);
  const busy = fetching || confirm.isPending || withdraw.isPending;
  const failure = confirm.error ?? withdraw.error;

  function open(next: Panel) {
    confirm.reset();
    withdraw.reset();
    setPanel(next);
  }

  function stateText(estimate: SectionEstimateView): string {
    if (!estimate.has_rows) return COPY.noRows;
    if (estimate.request_status !== null) return sectionRequestLabel(estimate.request_status, data.worker_on);
    const parts: string[] = [];
    if (estimate.volume_state !== null) {
      const reasons = estimate.volume_reasons.map((reason) => SECTION_VOLUME_REASON_LABEL[reason]).join("; ");
      const state = COPY.state[estimate.volume_state];
      parts.push(reasons === "" ? state : `${state}: ${reasons}`);
    }
    const price = estimate.price_state === null ? null : COPY.priceState[estimate.price_state];
    if (price !== null) parts.push(price);
    if (rows) {
      const bare = estimate.unpriced.filter((row) => row.reason === "no_rate").length;
      parts.push(ROWS.unpricedCount(bare, estimate.rows_count ?? 0));
    }
    return parts.length === 0 ? DASH : parts.join("; ");
  }

  const quantity = (value: Decimal | null) => (value === null ? DASH : `${formatQuantity(value)} ${unit}`);
  // У суммы строк место цены спрашивается, когда его примет сервер: сумма не потеряна, недостача известна.
  const priceable = (estimate: SectionEstimateView) =>
    !rows ||
    (estimate.missing_volume != null && !estimate.unpriced.some((row) => row.reason === "no_total"));

  return (
    <div className="min-w-0 border-t border-border-subtle pt-3">
      <Table data-testid="section-estimates">
        <TableHeader>
          <TableRow className="bg-section-header hover:bg-section-header">
            <TableHead className={HEAD}>{COPY.head.estimate}</TableHead>
            {!rows && <TableHead className={`${HEAD} text-right`}>{COPY.head.model}</TableHead>}
            <TableHead className={`${HEAD} text-right`}>{rows ? ROWS.sumColumn : COPY.head.check}</TableHead>
            <TableHead className={HEAD}>{COPY.head.state}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.estimates.map((estimate) => {
            const id = estimate.estimate_id;
            const held = estimate.request_status === "privacy_hold" || estimate.request_status === "failed";
            return (
              <TableRow key={id} data-testid={`section-estimate-${id}`}>
                <TableCell className={`${CELL} min-w-40`}>
                  {estimate.number === null ? estimate.title : COPY.contract(estimate.number, estimate.title)}
                </TableCell>
                {!rows && <TableCell className={NUMBER_CELL}>{quantity(estimate.model_volume)}</TableCell>}
                <TableCell className={NUMBER_CELL}>{quantity(estimate.check_volume)}</TableCell>
                <TableCell className={`${CELL} min-w-56`}>
                  <span data-testid="estimate-state">{stateText(estimate)}</span>
                  {estimate.confirmations.map((record) => (
                    <span key={record.subject} className="mt-1 block text-xs text-fg-secondary">
                      {confirmationText(record, unit, rows)}
                      {` · ${record.confirmed_by.email}, ${formatDate(record.confirmed_at)}`}
                      {!record.active && (
                        <span className="block text-warning-text dark:text-warning">
                          {COPY.withdrawn(record.changed.map((name) => COPY.changed[name] ?? name).join(", "))}
                        </span>
                      )}
                      {canEdit && (
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          className="ml-1 h-auto p-0 text-xs"
                          aria-label={`${COPY.withdraw}: ${confirmationText(record, unit, rows)}`}
                          disabled={busy}
                          onClick={() => {
                            confirm.reset();
                            withdraw.mutate({ estimateId: id, subject: record.subject });
                          }}
                        >
                          {COPY.withdraw}
                        </Button>
                      )}
                    </span>
                  ))}
                  {canEdit && (
                    <span className="mt-1 flex flex-wrap gap-x-3">
                      {estimate.fingerprint !== null && estimate.price_state !== "none" && (
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          className="h-auto p-0 text-xs"
                          onClick={() => open({ estimateId: id, subject: "volume" })}
                        >
                          {estimate.volume_state === "confirmed" ? COPY.changeVolume : COPY.confirmVolume}
                        </Button>
                      )}
                      {estimate.fingerprint !== null && estimate.unpriced.length > 0 && priceable(estimate) && (
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          className="h-auto p-0 text-xs"
                          onClick={() => open({ estimateId: id, subject: "price" })}
                        >
                          {COPY.confirmPrice}
                        </Button>
                      )}
                      {held && estimate.request_id !== null && (
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          className="h-auto p-0 text-xs"
                          onClick={() => setRequestId(estimate.request_id)}
                        >
                          {SECTION_REQUEST_BUTTON}
                        </Button>
                      )}
                    </span>
                  )}
                  {canEdit && panel?.estimateId === id && estimate.fingerprint !== null && (
                    <div className="mt-2">
                      <ConfirmPanel
                        key={panel.subject}
                        estimate={estimate}
                        subject={panel.subject}
                        unit={unit}
                        rows={rows}
                        busy={busy}
                        onCancel={() => setPanel(null)}
                        onVolume={(source, volume) =>
                          confirm.mutate(
                            {
                              subject: "volume",
                              estimateId: id,
                              source,
                              volume,
                              fingerprint: estimate.fingerprint!.volume,
                            },
                            { onSuccess: () => setPanel(null) }
                          )
                        }
                        onPrice={(place) =>
                          confirm.mutate(
                            { subject: "price", estimateId: id, place, fingerprint: estimate.fingerprint!.price },
                            { onSuccess: () => setPanel(null) }
                          )
                        }
                      />
                    </div>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {failure !== null && (
        <p role="alert" className="mt-2 text-[13px] text-danger-text">
          {apiErrorCode(failure) === "coverage_changed"
            ? COPY.coverageChanged
            : apiErrorCode(failure) === "volume_first"
              ? ROWS.volumeFirst
              : (apiErrorDetail(failure) ?? COPY.writeFailed)}
        </p>
      )}
      {canEdit && <SectionRequestDialog requestId={requestId} onClose={() => setRequestId(null)} />}
    </div>
  );
}

function KindBody({
  kindId,
  tenderId,
  roundId,
  canEdit,
  onClose,
}: {
  kindId: number;
  tenderId: number;
  roundId: number;
  canEdit: boolean;
  onClose: () => void;
}) {
  const query = useSectionKindEstimates(kindId, tenderId, roundId);
  const data = query.data;
  if (data === undefined) {
    return (
      <DialogHeader>
        <DialogTitle>{COPY.view}</DialogTitle>
        <DialogDescription>
          {query.isError ? (apiErrorDetail(query.error) ?? COPY.loadFailed) : COPY.loading}
        </DialogDescription>
      </DialogHeader>
    );
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>{COPY.title(data.kind.title)}</DialogTitle>
        <DialogDescription>{COPY.subtitle(data.kind.code)}</DialogDescription>
      </DialogHeader>
      {canEdit ? (
        <KindForm data={data} onClose={onClose}>
          <Estimates data={data} canEdit fetching={query.isFetching} />
        </KindForm>
      ) : (
        <>
          <KindReading kind={data.kind} />
          <Estimates data={data} canEdit={false} fetching={query.isFetching} />
        </>
      )}
      {!canEdit && (
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {COPY.close}
          </Button>
        </DialogFooter>
      )}
    </>
  );
}

export interface SectionKindDialogProps {
  /** Вид, чьё окно открыто; `null` — окно закрыто. */
  kindId: number | null;
  tenderId: number;
  roundId: number;
  /** Администратор правит; остальные видят то же окно без кнопок записи. */
  canEdit: boolean;
  onClose: () => void;
}

/**
 * Окно вида раздела: единица, описание главного объёма, семьи сверки и вынесенные, сметы с объёмами и
 * подтверждениями. Объёмы, состояния и отпечатки — из ответа; денег окно не показывает.
 */
export function SectionKindDialog({ kindId, onClose, ...props }: SectionKindDialogProps) {
  // Последний открытый вид держится, пока окно закрывается: иначе тело пустеет на глазах.
  const [shown, setShown] = useState(kindId);
  if (kindId !== null && kindId !== shown) setShown(kindId);
  return (
    <Dialog
      open={kindId !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[calc(100vh-3rem)] grid-cols-[minmax(0,1fr)] gap-3.5 overflow-y-auto p-5 sm:max-w-[680px]">
        {shown !== null && <KindBody key={shown} kindId={shown} onClose={onClose} {...props} />}
      </DialogContent>
    </Dialog>
  );
}
