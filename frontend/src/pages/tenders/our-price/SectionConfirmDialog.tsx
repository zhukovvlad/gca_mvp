import { useState, type KeyboardEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { compareDecimalStrings, multiplyDecimalStrings } from "@/lib/decimal";
import { roundDecimal } from "@/lib/format";
import { cn } from "@/lib/utils";
import { apiErrorCode, apiErrorDetail, useConfirmSection, useSectionKindEstimates } from "@/services/queries";
import { qk } from "@/services/queryKeys";
import type {
  Decimal,
  MoneyPair,
  SectionConfirmSubject,
  SectionEstimateBasisRow,
  SectionEstimateView,
  SectionKindDef,
  SectionKindView,
} from "@/types/domain";

import { manualVolume } from "./confirmVolumeInput";
import { formatQuantity, pick, type VatView } from "./money";
import {
  SECTION_CONFIRM_COPY as COPY,
  SECTION_KIND_COPY,
  SECTION_ROWS_COPY as ROWS,
  sectionUnpricedComment,
  sectionVolumeUnit,
  unitCodeLabel,
} from "./ourPriceCopy";
import { sectionPrice } from "./sectionModel";
import { formatCompact } from "./verdictModel";

type Choice = "model" | "check" | "manual" | "inside" | "elsewhere";

export interface SectionConfirmDialogProps {
  kindId: number;
  estimateId: number;
  subject: SectionConfirmSubject;
  tenderId: number;
  roundId: number;
  /** Номер этапа в подзаголовке. */
  stageNo: number;
  vat: VatView;
  singleRate: Decimal | null;
  /**
   * Ставка НДС КП и месяц приведения (`null` — приведения нет) для подписи цен у суммы строк;
   * без них названа только ставка показа.
   */
  priceBasis?: { vatRate: Decimal | null; targetMonth: string | null };
  /** Ориентиры из строки разбора. */
  hints: { peersMedianVolume: Decimal | null; contractsMedian: MoneyPair | null };
  /** Числа и состояния раздела на странице: если окно покажет другие, закрытие без записи перечитает разбор. */
  shownRow?: Pick<
    SectionKindView,
    | "volume"
    | "volume_state"
    | "volume_reasons"
    | "model_volume"
    | "check_volume"
    | "net_total"
    | "price_state"
    | "price_place"
    | "unpriced"
    | "missing_volume"
  >;
  onClose: () => void;
}

const sameNumber = (a: Decimal | null, b: Decimal | null) =>
  a === null || b === null ? a === b : compareDecimalStrings(a, b) === 0;

/** Раздел, объём которого складывается из строк: без модели, с недостающими кубами. */
const byRows = (estimate: SectionEstimateView) => estimate.volume_method === "rows";

/** Порог тот же, что у состояний: не больше десятой части суммы строк. */
function fewMissing(missing: Decimal, sum: Decimal): boolean {
  return compareDecimalStrings(multiplyDecimalStrings(missing, "10") ?? "", sum) !== 1;
}

const positive = (value: Decimal | null | undefined): value is Decimal =>
  value != null && compareDecimalStrings(value, "0") === 1;

function differs(row: NonNullable<SectionConfirmDialogProps["shownRow"]>, estimate: SectionEstimateView): boolean {
  const lines = (rows: SectionEstimateView["unpriced"]) =>
    rows
      .map((item) => `${item.position_item_id}:${item.reason}:${item.excluded}`)
      .sort()
      .join();
  const place = estimate.confirmations.find((item) => item.subject === "price" && item.active)?.price_place ?? null;
  return !(
    row.volume_state === estimate.volume_state &&
    [...row.volume_reasons].sort().join() === [...estimate.volume_reasons].sort().join() &&
    row.price_state === estimate.price_state &&
    row.price_place === place &&
    sameNumber(row.volume, estimate.volume) &&
    sameNumber(row.model_volume, estimate.model_volume) &&
    sameNumber(row.check_volume, estimate.check_volume) &&
    sameNumber(row.net_total?.net ?? null, estimate.net_total?.net ?? null) &&
    sameNumber(row.missing_volume ?? null, estimate.missing_volume ?? null) &&
    lines(row.unpriced) === lines(estimate.unpriced)
  );
}

/** Выбор действующего подтверждения; `null` — подтверждения нет или оно снято. */
function confirmed(estimate: SectionEstimateView, subject: SectionConfirmSubject): { choice: Choice | null; text: string } {
  const record = estimate.confirmations.find((item) => item.subject === subject && item.active);
  if (record === undefined) return { choice: null, text: "" };
  if (subject === "price") return { choice: record.price_place, text: "" };
  const manual = record.volume_source === "manual" && record.volume !== null;
  return {
    choice: record.volume_source,
    // Хвостовые нули убираются строкой: число не округляется.
    text: manual ? record.volume!.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "").replace(".", ",") : "",
  };
}

/** Вариант выбора карточкой: щелчок по карточке выбирает, клавиатура — через переключатель. */
function Option({
  value,
  title,
  selected,
  disabled = false,
  onPick,
  children,
}: {
  value: Choice;
  title: string;
  selected: boolean;
  disabled?: boolean;
  onPick: (value: Choice) => void;
  children: ReactNode;
}) {
  const titleId = `section-option-${value}`;
  const textId = `${titleId}-text`;
  return (
    <div
      data-testid={titleId}
      className={cn(
        "grid grid-cols-[18px_minmax(0,1fr)] gap-x-2.5 gap-y-0.5 rounded-md border px-3.5 py-3",
        selected ? "border-primary bg-accent-soft" : "border-border",
        disabled ? "opacity-60" : "cursor-pointer",
        !disabled && !selected && "hover:bg-surface-hover"
      )}
      onClick={() => {
        if (!disabled) onPick(value);
      }}
    >
      <RadioGroupItem
        value={value}
        disabled={disabled}
        aria-labelledby={titleId + "-title"}
        aria-describedby={textId}
        className="mt-0.5 border-border-strong"
      />
      <span id={titleId + "-title"} className="text-sm font-semibold">
        {title}
      </span>
      <div id={textId} className="col-start-2 text-[12.5px] leading-[1.45] text-fg-secondary">
        {children}
      </div>
    </div>
  );
}

function BasisRows({ rows }: { rows: SectionEstimateBasisRow[] }) {
  return rows.map((row) => (
    <span key={row.position_item_id} className="flex justify-between gap-3">
      <span className="min-w-0 [overflow-wrap:anywhere]">{row.title}</span>
      <span className="whitespace-nowrap tabular-nums">
        {rowVolume(row)}
        {row.thickness_mm !== null && ` ÷ ${formatQuantity(String(row.thickness_mm))} мм`}
      </span>
    </span>
  ));
}

function rowVolume(row: SectionEstimateBasisRow): string {
  return row.volume === null ? "—" : `${formatQuantity(row.volume)} ${unitCodeLabel(row.unit_code)}`;
}

/** Строки сверки, которых нет у модели, — только когда модель взяла часть сверки и не больше. */
function missed(estimate: SectionEstimateView): SectionEstimateBasisRow[] {
  const checked = new Set(estimate.check_basis.map((row) => row.position_item_id));
  if (!estimate.model_basis.every((row) => checked.has(row.position_item_id))) return [];
  const taken = new Set(estimate.model_basis.map((row) => row.position_item_id));
  return estimate.model_basis.length === 0 ? [] : estimate.check_basis.filter((row) => !taken.has(row.position_item_id));
}

interface BodyProps {
  kind: SectionKindDef;
  estimate: SectionEstimateView;
  vat: VatView;
  choice: Choice | null;
  onPick: (value: Choice) => void;
}

function VolumeOptions({
  kind,
  estimate,
  vat,
  choice,
  onPick,
  hints,
  text,
  onText,
  onSubmit,
}: BodyProps & {
  hints: SectionConfirmDialogProps["hints"];
  text: string;
  onText: (value: string) => void;
  onSubmit: () => void;
}) {
  const unit = sectionVolumeUnit(kind.unit_label);
  const quantity = (value: Decimal) => `${formatQuantity(value)} ${unit}`;
  const unitPrice = (pair: MoneyPair | null) => {
    const value = pick(pair, vat);
    return value === null ? null : (
      <span className="block">{COPY.sectionPrice(`${sectionPrice(value)} ₽/${unit}`)}</span>
    );
  };
  const rows = byRows(estimate);
  const facts = estimate.volume_facts ?? null;
  const percent = (share: string) => `${roundDecimal(share, 0)} %`;
  const missing = estimate.missing_volume ?? null;
  const priceAsked =
    estimate.price_state === "check" &&
    !estimate.confirmations.some((item) => item.subject === "price" && item.active);

  /** Подпись под суммой строк: цена за куб, пока недостача мала, иначе — что прибавится. */
  function sumNote() {
    if (lostTotal(estimate) || missing === null || estimate.check_volume === null) return null;
    if (fewMissing(missing, estimate.check_volume)) return unitPrice(estimate.check_unit_price);
    return <span className="block">{ROWS.sumWillAdd(quantity(missing))}</span>;
  }

  const rest = missed(estimate);
  const total = pick(estimate.net_total, vat);
  const median = pick(hints.contractsMedian, vat);
  const invalid = text !== "" && manualVolume(text) === null;

  function keys(event: KeyboardEvent<HTMLInputElement>) {
    // Стрелки в поле двигают курсор, а не выбор вариантов.
    if (event.key.startsWith("Arrow") || event.key === "Home" || event.key === "End") event.stopPropagation();
    if (event.key === "Enter") onSubmit();
  }

  return (
    <>
      <p className="text-[12.5px] leading-[1.45] text-fg-secondary">
        {rows
          ? ROWS.volumeIntro(
              estimate.volume_reasons,
              facts === null
                ? null
                : {
                    lumpShare: percent(facts.lump_share),
                    noVolumeShare: percent(facts.no_volume_share),
                    otherVolume: quantity(facts.other_volume),
                  },
              estimate.check_volume !== null,
              total === null ? null : formatCompact(total)
            )
          : COPY.volumeIntro(estimate.volume_reasons, total === null ? null : formatCompact(total))}
      </p>
      <RadioGroup aria-label={COPY.volumeGroup} value={choice} onValueChange={(value) => onPick(value as Choice)} className="gap-3.5">
        {estimate.model_volume !== null && (
          <Option value="model" title={COPY.model(quantity(estimate.model_volume))} selected={choice === "model"} onPick={onPick}>
            <BasisRows rows={estimate.model_basis} />
            {rest.length > 0 && (
              <span className="block">{COPY.missed(rest.map((row) => `${row.title}, ${rowVolume(row)}`).join("; "))}</span>
            )}
            {unitPrice(estimate.model_unit_price)}
          </Option>
        )}
        {estimate.check_volume !== null && (
          <Option
            value="check"
            title={(rows ? ROWS.sum : COPY.check)(quantity(estimate.check_volume))}
            selected={choice === "check"}
            onPick={onPick}
          >
            {rows ? (
              <>
                <span className="block">{ROWS.sumRows(kind.check_families.map((family) => family.title))}</span>
                {sumNote()}
              </>
            ) : (
              <>
                <BasisRows rows={estimate.check_basis} />
                {unitPrice(estimate.check_unit_price)}
              </>
            )}
          </Option>
        )}
        <Option value="manual" title={SECTION_KIND_COPY.volumeSource.manual} selected={choice === "manual"} onPick={onPick}>
          <span className="flex flex-wrap items-center gap-2">
            <Input
              inputMode="decimal"
              className="h-8 w-32 bg-surface text-fg"
              aria-label={COPY.manualLabel(unit)}
              aria-invalid={invalid}
              placeholder={SECTION_KIND_COPY.manualVolume}
              value={text}
              onFocus={() => onPick("manual")}
              onChange={(event) => onText(event.target.value)}
              onKeyDown={keys}
            />
            <span>{unit}</span>
          </span>
          {invalid && <span className="block text-danger-text">{SECTION_KIND_COPY.manualInvalid}</span>}
        </Option>
      </RadioGroup>
      <p className="text-[12.5px] leading-[1.45] text-fg-secondary">
        {hints.peersMedianVolume !== null && `${COPY.peers(quantity(hints.peersMedianVolume))} `}
        {hints.contractsMedian === null
          ? COPY.noContracts
          : median !== null && COPY.contracts(`${sectionPrice(median)} ₽/${unit}`)}
      </p>
      {rows && priceAsked && <p className="text-[12.5px] leading-[1.45] text-fg-secondary">{ROWS.priceLater}</p>}
    </>
  );
}

/** Сколько строк без цены видно до раскрытия. */
const UNPRICED_SHOWN = 3;

/** Строки без цены с примечаниями участника: первые три и «ещё N». */
function UnpricedList({ unpriced }: { unpriced: SectionEstimateView["unpriced"] }) {
  const [all, setAll] = useState(false);
  const hidden = unpriced.length - UNPRICED_SHOWN;
  return (
    <div className="flex flex-col items-start gap-1">
      <ul aria-label={ROWS.unpricedList} className="flex w-full flex-col gap-1 text-[12.5px] leading-[1.45]">
        {(all ? unpriced : unpriced.slice(0, UNPRICED_SHOWN)).map((row) => (
          <li key={row.position_item_id} className="[overflow-wrap:anywhere]">
            <span className="line-clamp-2" title={row.title}>
              {row.title}
            </span>
            {row.comment !== null && <span className="block text-fg-secondary">{COPY.comment(row.comment)}</span>}
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto p-0 text-xs"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? ROWS.less : ROWS.more(hidden)}
        </Button>
      )}
    </div>
  );
}

function PriceOptions({ kind, estimate, choice, onPick }: Omit<BodyProps, "vat">) {
  const { unpriced } = estimate;
  const excluded = unpriced.some((row) => row.excluded);
  const totalMissing = lostTotal(estimate);
  const rows = byRows(estimate);
  const noVolume = !totalMissing && volumeFirst(estimate);
  const unit = sectionVolumeUnit(kind.unit_label);
  const quantity = (value: Decimal) => `${formatQuantity(value)} ${unit}`;
  const missing = positive(estimate.missing_volume) ? quantity(estimate.missing_volume) : null;
  const listed = rows && unpriced.length > 1;

  function insideText(): string {
    if (!rows) return COPY.insideText;
    const own = estimate.volume_source === "manual" && estimate.volume !== null;
    if (totalMissing || noVolume) return `${ROWS.insideLead}.`;
    if (own) return ROWS.insideLead + ROWS.insideOwn(quantity(estimate.volume!));
    if (missing === null || estimate.check_volume === null) return `${ROWS.insideLead}.`;
    return ROWS.insideLead + ROWS.insideAdded(quantity(estimate.check_volume), missing);
  }

  return (
    <>
      <p className="text-[12.5px] leading-[1.45] text-fg-secondary">
        {rows ? ROWS.priceIntro(unpriced, totalMissing ? null : missing) : COPY.priceIntro(unpriced)}
      </p>
      {listed && <UnpricedList unpriced={unpriced} />}
      <RadioGroup aria-label={COPY.priceGroup} value={choice} onValueChange={(value) => onPick(value as Choice)} className="gap-3.5">
        <Option
          value="inside"
          title={SECTION_KIND_COPY.inside}
          selected={choice === "inside"}
          disabled={excluded || totalMissing || noVolume}
          onPick={onPick}
        >
          {insideText()}
        </Option>
        <Option
          value="elsewhere"
          title={SECTION_KIND_COPY.elsewhere}
          selected={choice === "elsewhere"}
          disabled={totalMissing || noVolume}
          onPick={onPick}
        >
          {COPY.elsewhereText}
        </Option>
      </RadioGroup>
      {(totalMissing || excluded || noVolume) && (
        <p className="text-[12.5px] text-warning-text dark:text-warning">
          {totalMissing
            ? SECTION_KIND_COPY.totalMissing
            : noVolume
              ? ROWS.volumeFirst
              : SECTION_KIND_COPY.insideExcluded}
        </p>
      )}
      {(listed ? [] : unpriced).map(
        (row) =>
          row.comment !== null && (
            <p key={row.position_item_id} className="text-[12.5px] text-fg-secondary">
              {unpriced.length === 1 ? COPY.comment(row.comment) : sectionUnpricedComment(row.title, row.comment)}
            </p>
          )
      )}
    </>
  );
}

/** Потерянная сумма своей строки местом цены не объясняется — ни тем, ни другим. */
function lostTotal(estimate: SectionEstimateView): boolean {
  return estimate.unpriced.some((row) => row.reason === "no_total" && !row.excluded);
}

/** Недостача неизвестна, пока объём не подтверждён: место цены спрашивать рано. */
function volumeFirst(estimate: SectionEstimateView): boolean {
  return byRows(estimate) && estimate.missing_volume == null;
}

/** Почему по свежей смете подтверждать нечего; `null` — есть что. */
function refusal(estimate: SectionEstimateView, subject: SectionConfirmSubject): string | null {
  if (estimate.fingerprint === null) return byRows(estimate) ? ROWS.noRows : COPY.nothing;
  if (subject === "price") return estimate.unpriced.length === 0 ? COPY.allPriced : null;
  return estimate.price_state === "none" ? COPY.notPriced : null;
}

function allowed(estimate: SectionEstimateView, subject: SectionConfirmSubject, choice: Choice, text: string): boolean {
  if (refusal(estimate, subject) !== null) return false;
  if (subject === "price") {
    if (lostTotal(estimate) || volumeFirst(estimate)) return false;
    if (choice === "elsewhere") return true;
    return choice === "inside" && !estimate.unpriced.some((row) => row.excluded);
  }
  if (choice === "model") return estimate.model_volume !== null;
  if (choice === "check") return estimate.check_volume !== null;
  return choice === "manual" && manualVolume(text) !== null;
}

/**
 * Окно проверки раздела одной сметы: объём или место цены. Числа, строки и отпечаток — только из
 * ответа, пришедшего в открытое окно; сменился отпечаток — выбор снимается.
 */
export function SectionConfirmDialog({
  kindId,
  estimateId,
  subject,
  tenderId,
  roundId,
  stageNo,
  vat,
  singleRate,
  priceBasis,
  hints,
  shownRow,
  onClose,
}: SectionConfirmDialogProps) {
  const qc = useQueryClient();
  // Прежний ответ убирается из кэша до подписки: выбирать по нему нельзя.
  useState(() =>
    qc.removeQueries({ queryKey: qk.sectionKinds.window(kindId, tenderId, roundId, singleRate), exact: true })
  );
  const query = useSectionKindEstimates(kindId, tenderId, roundId, singleRate);
  const confirm = useConfirmSection(kindId);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [text, setText] = useState("");
  /** Отпечаток показанного ответа; `undefined` — ответа ещё не было. */
  const [seen, setSeen] = useState<string | null>();
  const [changed, setChanged] = useState(false);

  const data = query.data;
  const estimate = data?.estimates.find((item) => item.estimate_id === estimateId);
  const mark = estimate?.fingerprint?.[subject] ?? null;

  // Пока идёт своя запись, ответ меняется из-за неё самой.
  if (estimate !== undefined && mark !== seen && !confirm.isPending && !confirm.isSuccess) {
    setSeen(mark);
    const next = seen === undefined ? confirmed(estimate, subject) : { choice: null, text: "" };
    setChoice(next.choice);
    setText(next.text);
    if (seen !== undefined) setChanged(true);
  }

  const refused = estimate === undefined ? null : refusal(estimate, subject);
  const ready = data !== undefined && estimate !== undefined && refused === null;
  // Не удалось перечитать — в запросе остался прежний ответ: записывать по нему нельзя.
  const submittable =
    ready && !query.isError && !query.isFetching && !confirm.isPending && choice !== null && allowed(estimate, subject, choice, text);

  function pickChoice(value: Choice) {
    setChoice(value);
    setChanged(false);
  }

  function submit() {
    if (!submittable || mark === null) return;
    const input =
      choice === "inside" || choice === "elsewhere"
        ? { subject: "price" as const, place: choice }
        : {
            subject: "volume" as const,
            source: choice!,
            volume: choice === "manual" ? (manualVolume(text) ?? undefined) : undefined,
          };
    confirm.mutate(
      { ...input, estimateId, fingerprint: mark },
      {
        onSuccess: onClose,
        onError: (error) => {
          if (apiErrorCode(error) !== "coverage_changed") return;
          setChoice(null);
          setText("");
          setChanged(true);
        },
      }
    );
  }

  function close() {
    if (!confirm.isSuccess && shownRow !== undefined && estimate !== undefined && differs(shownRow, estimate)) {
      void qc.invalidateQueries({ queryKey: qk.tenders.ourPriceAll });
    }
    onClose();
  }

  const failure = confirm.error !== null && apiErrorCode(confirm.error) !== "coverage_changed" ? confirm.error : null;
  const kindName = data?.kind.title ?? null;
  const pricesNote = [
    ROWS.prices(singleRate ?? priceBasis?.vatRate ?? null, vat === "net"),
    priceBasis === undefined ? null : ROWS.inflation(priceBasis.targetMonth),
  ]
    .filter((part) => part !== null)
    .join(", ");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="max-h-[calc(100vh-3rem)] grid-cols-[minmax(0,1fr)] gap-3.5 overflow-y-auto p-5 sm:max-w-[640px]"
      >
        <div className="flex flex-col gap-1">
          <DialogTitle className="text-base font-semibold">
            {subject === "volume" ? COPY.volumeTitle(kindName) : COPY.priceTitle(kindName)}
          </DialogTitle>
          <DialogDescription className="text-[13px] text-fg-secondary">
            {estimate === undefined
              ? query.isError
                ? (apiErrorDetail(query.error) ?? SECTION_KIND_COPY.loadFailed)
                : SECTION_KIND_COPY.loading
              : COPY.subtitle(estimate.title, stageNo)}
          </DialogDescription>
        </div>
        {changed && !query.isError && (
          <p role="status" className="text-[13px] text-warning-text dark:text-warning">
            {COPY.changed}
          </p>
        )}
        {estimate !== undefined && query.isError && (
          <p role="alert" className="text-[13px] text-danger-text">
            {apiErrorDetail(query.error) ?? SECTION_KIND_COPY.loadFailed}
          </p>
        )}
        {refused !== null && <p className="text-[13px]">{refused}</p>}
        {ready &&
          (subject === "volume" ? (
            <VolumeOptions
              kind={data.kind}
              estimate={estimate}
              vat={vat}
              // у суммы строк медиана участников приходит вместе с самой сметой
              hints={
                byRows(estimate) ? { ...hints, peersMedianVolume: estimate.peers_median_volume ?? null } : hints
              }
              choice={choice}
              onPick={pickChoice}
              text={text}
              onText={setText}
              onSubmit={submit}
            />
          ) : (
            <PriceOptions kind={data.kind} estimate={estimate} choice={choice} onPick={pickChoice} />
          ))}
        {ready && byRows(estimate) && <p className="text-[12.5px] leading-[1.45] text-fg-secondary">{pricesNote}.</p>}
        {failure !== null && (
          <p role="alert" className="text-[13px] text-danger-text">
            {apiErrorCode(failure) === "volume_first"
              ? ROWS.volumeFirst
              : (apiErrorDetail(failure) ?? SECTION_KIND_COPY.writeFailed)}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <span className="min-w-0 flex-1 basis-24 text-xs text-fg-secondary">{COPY.footer}</span>
          <Button type="button" variant="outline" onClick={close}>
            {SECTION_KIND_COPY.cancel}
          </Button>
          <Button type="button" disabled={!submittable} onClick={submit}>
            {SECTION_KIND_COPY.confirm}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
