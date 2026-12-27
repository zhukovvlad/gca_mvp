import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useIsMutating } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import { useCurrentUser } from "@/hooks/useAuth";
import { usePriceDisplayUrl } from "@/hooks/usePriceDisplayUrl";
import { familyHistoryHref } from "@/pages/work-prices/familyHref";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AnalogRail } from "@/components/ui-domain/AnalogRail";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Toggle } from "@/components/ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { roundDecimal } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  apiErrorDetail,
  kpDecisionMutationKey,
  useDeleteTarget,
  useOurPriceLine,
  usePutTarget,
  type WorkTypeKey,
} from "@/services/queries";
import type {
  Decimal,
  OtherTypeLadder,
  WorkTypeRef,
  LineRulePreview,
  OurPriceInflation,
  OurPriceLine,
  OurPriceLineView,
  RungLevel,
  RungScope,
  SectionRowView,
} from "@/types/domain";

import { AnalogsTable } from "./AnalogsTable";
import { ExcludedAnalogs } from "./ExcludedAnalogs";
import { movedOnText } from "./excludedModel";
import { LineWhere } from "./LineWhere";
import { FamilyLabel } from "./OfferMarks";
import { PanelVerdict } from "./PanelVerdict";
import { PartsReference } from "./PartsReference";
import { RailTag } from "./RailTag";
import { ReferencePanel } from "./ReferenceBlocks";
import { ReferenceTargetCard, TargetCards } from "./TargetCards";
import { targetAnalogId, type TargetStrategy } from "./targetSelection";
import {
  contractLineHref,
  panelRequestedPosition,
  usePanelRead,
  useShownFrame,
  vatViewOf,
  type Position,
  type ShownPrices,
} from "./ourPriceScreen";
import { PARAMS_COPY } from "./paramsCopy";
import { WorkParamsSection } from "./WorkParamsSection";

import {
  comparedKpPrice,
  comparedUnit,
  cellPriceTitle,
  formatCellPrice,
  formatMoney,
  formatQuantity,
  formatShort,
  formatUnitPrice,
  pick,
  priceUnitLabel,
  type VatView,
} from "./money";
import {
  ALL_CLASSES_LABEL,
  analogsInContracts,
  contractNumber,
  contractsShort,
  EXCLUDED_NO_COMPARE,
  EXPORT_LOAD_ERROR,
  EXPORT_RETRY_LABEL,
  CONTRACT_LOWER_BOUND,
  COMPOSITE_NO_TARGET,
  CONTRACT_WITH_CONTRACTOR,
  GROUP_OUTSIDE,
  GROUP_THIS_LINE,
  groupLinesCaption,
  groupMembership,
  lineStateLabel,
  LINE_STATE_LABEL,
  LUMP_COMPARISON_NOTE,
  lumpWhy,
  manualRungTag,
  NO_ZONE_COMPARE,
  NO_ZONE_COMPARE_ADMIN_TAIL,
  NO_ZONE_COMPARE_NO_CHAIN,
  PANEL_BASIS_LEAD,
  PANEL_PREVIEW_COMPACT,
  panelFootLine,
  KP_NOT_ADJUSTED_NOTE,
  NO_INFLATION_CAPTION,
  PREVIEW_NO_ANALOGS,
  PREVIEW_NO_ANALOGS_COMPOSITE,
  priceBasisLabel,
  RECALC_LABEL,
  ratioNote,
  RUNG_AUTO_TAG,
  RUNG_HINT,
  RUNG_LEVEL_LABEL,
  RUNG_RESET_LABEL,
  RUNG_SCOPE_LABEL,
  SAVING_LABEL,
  SHEET_DESCRIPTION,
  SHEET_ERROR_LABEL,
  SHEET_FIELD,
  CONTRACTS_RAIL_LABEL,
  PANEL_KP_STATION,
  PANEL_RUNG_LEAD,
  panelRungPreview,
  panelRungPreviewFile,
  SHEET_WHERE_FAMILY,
  SHEET_WHERE_ESTIMATE,
  FAMILY_HISTORY_LINK,
  SHEET_SECTION,
  SHEET_TITLE,
  UNIT_WARN_ALL_OUTLIERS,
  UNIT_WARN_TAIL,
  UNIT_WARN_TITLE,
  workRungLabel,
  zoneScopeMark,
  otherZonesWhy,
  ANY_ZONE_WHY,
  zoneRequiredNote,
  zoneRequiredNoZonePrefix,
  ZONE_CAPTION,
  unitWarnContracts,
  unitWarnKp,
  VAT_DROPPED_NOTE,
  markFormLabel,
  nearestWhy,
  OTHER_TYPES_COPY,
  otherTypeLabel,
  workRungLabel as rungLabelOf,
  sectionSheetNote,
} from "./ourPriceCopy";
import { ExportBlock } from "./ExportBlock";
import { LineStateText } from "./LineStateText";
import { LumpBlock } from "./LumpBlock";
import { LineZoneBlock, type PanelAnswer } from "./LineZoneBlock";
import { RecalcOverlay } from "./RecalcOverlay";
import { RungSaveBar } from "./RungSaveBar";
import type { LineDrafts } from "./useLineDrafts";

export interface LineSheetProps {
  tenderId: number;
  roundId: number;
  offerId: number;
  /** Строка, чья панель открыта; `null` — панель закрыта. */
  positionItemId: number | null;
  /**
   * Положение экрана (спека tender-controls §3.4): режим НДС, единая ставка и ряд. Панель сама читает свой
   * ответ в нём и показывает цифры по ПОКАЗАННОМУ кадру (`useShownFrame`), а не по положению.
   */
  position: Position;
  /** Единая ставка из адреса экрана (хранится независимо от режима): едет в «Вернуться к панели». */
  savedSingleRate?: string | null;
  /** Ставка КП участника: подпись «с НДС 22 %». `null` — база НДС неизвестна. */
  vatRate: Decimal | null;
  /** Подпись «ждёт решения администратора» — ссылка на карточку контекста (только `admin`). */
  canResolve?: boolean;
  onClose: () => void;
  /** Разделы разбора: по ним называется раздел сравнённой строки. */
  sectionRows?: SectionRowView[];
  /** Участник: номер и название его станции на линии договоров. */
  participant?: { no: number; title: string };
  /**
   * Куда вернуть фокус при закрытии: кнопка открытия строки, с которой панель открыта, либо ближайшая
   * показанная строка. Без него фокус возвращает сам Base UI.
   */
  returnFocus?: () => HTMLElement | null;
  /** Черновики и запись открытой строки: живут у страницы, переживают смену вида панели. */
  drafts: LineDrafts;
}

export type Rung = { level: RungLevel; scope: RungScope };

/**
 * Просмотр открытой строки: ступень, своё правило и подключённые виды. Живёт над вместилищем панели, поэтому
 * смена ширины его не сбрасывает; смена строки — сбрасывает.
 */
export interface LineViewState {
  rung: Rung | null;
  setRung: (rung: Rung | null) => void;
  /** Id снятых главных параметров; `null` - правило каталога. В адрес не пишется. */
  ignore: number[] | null;
  setIgnore: (ignore: number[] | null) => void;
  extraTypes: WorkTypeKey[];
  setExtraTypes: (types: WorkTypeKey[]) => void;
}

/** Название раздела вида среди строк разбора; `null` — разбор его не прислал. */
function sectionTitle(rows: SectionRowView[] | undefined, kindId: number): string | null {
  const row = rows?.find((item) => item.type === "kind" && item.kind_id === kindId);
  return row?.title ?? null;
}

const DASH = "—";

/** Шаг по ступеням лестницы от нажатой стрелки. */
const ARROW_STEP: Partial<Record<string, 1 | -1>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

const sameRung = (a: Rung | null, b: Rung | null) =>
  a !== null && b !== null && a.level === b.level && a.scope === b.scope;

const rungName = (r: Rung) => `${RUNG_LEVEL_LABEL[r.level]} · ${RUNG_SCOPE_LABEL[r.scope]}`;

/** Цена действующей цели из полей ответа — только для показа рядом с ценой КП. */
function targetPriceOf(data: OurPriceLineView, vat: VatView): Decimal | null {
  const { line, to_target: target } = data;
  if (target === null) return null;
  switch (target.kind) {
    case "lowest":
      return pick(line.lowest?.value ?? null, vat);
    case "freshest":
      return pick(line.freshest?.value ?? null, vat);
    case "contractor":
      return pick(line.contractor?.value ?? null, vat);
    case "analog":
      return pick(data.analogs.find((a) => a.analog_id === line.choice?.analog_id)?.price ?? null, vat);
    case "reference": {
      const row = line.choice?.reference ?? null;
      return row === null ? null : pick(row.kp_unit_price ?? row.price, vat);
    }
  }
}

export type LineBodyProps = Omit<LineSheetProps, "positionItemId" | "onClose" | "returnFocus"> & {
  positionItemId: number;
  view: LineViewState;
  /** Место в неподвижной шапке панели: тело пишет туда наименование и сжатый вывод. */
  headSlot: HTMLElement | null;
  /** Прокручиваемое вместилище: сжатый вывод появляется и при его прокрутке, и при прокрутке окна. */
  scrollRoot: HTMLElement | null;
  headingId: string;
};

/**
 * Содержимое панели строки КП: вывод, договоры и КП, цель, файл подрядчику, подбор, поиск шире и справка.
 * Выбор ступени и своё правило — предпросмотр: цифры страницы разбора он не трогает; сохранять ступень,
 * вписывать «Договорились» и комментарий может только `admin`, остальные видят те же значения без полей.
 * Сохранение идёт под серым слоем: старые цифры видны, пока не придут новые.
 */
export function LineBody({
  tenderId,
  roundId,
  offerId,
  positionItemId,
  position,
  savedSingleRate = null,
  vatRate,
  canResolve = false,
  sectionRows,
  participant,
  drafts,
  view,
  headSlot,
  scrollRoot,
  headingId,
}: LineBodyProps) {
  const { rung, setRung, ignore, setIgnore, extraTypes, setExtraTypes } = view;
  const { data: currentUser } = useCurrentUser();
  const canEdit = currentUser?.role === "admin";
  const saving =
    useIsMutating({
      mutationKey: kpDecisionMutationKey(tenderId, roundId, offerId),
    }) > 0;
  // Автоматическая ступень остаётся известной и при предпросмотре другой: это тот же запрос, пока выбора нет.
  // Запросы панели идут со ставкой и рядом экрана; при отказе приведения у них свой откат на номинал.
  const autoRead = usePanelRead(position, {
    useRead: (singleRate, seriesId, opts) =>
      useOurPriceLine(
        tenderId,
        roundId,
        offerId,
        positionItemId,
        null,
        seriesId,
        singleRate,
        null,
        opts,
      ),
  });
  // Ступень системы и правило пользователя сервер вместе не принимает: просмотр идёт без ступени.
  const query = usePanelRead(position, {
    useRead: (singleRate, seriesId, opts) =>
      useOurPriceLine(
        tenderId,
        roundId,
        offerId,
        positionItemId,
        ignore === null ? rung : null,
        seriesId,
        singleRate,
        ignore,
        { ...opts, extraWorkTypes: extraTypes },
      ),
  });
  // Свой показанный кадр панели (спека §3.1а): цифры и подписи — того ответа, что показан, пока новый не пришёл.
  const frame = useShownFrame<OurPriceLineView>(
    query.frameInput,
    panelRequestedPosition(position),
    () => true,
    () => ({}),
  );
  // Запрос нового ключа с ошибкой данных не оставляет (заглушка уходит): панель стоит на ошибке, а кадр хранится, но
  // не рисуется. Повторное чтение того же ключа с ошибкой данные сохраняет — их и показываем, кнопки закрыты.
  const data =
    query.data === undefined && query.failure !== null
      ? undefined
      : frame?.data;
  const shown = frame?.shown;
  const resetRule = () => setIgnore(null);
  const toggleParam = (parameterId: number, ignored: boolean) => {
    const rule = data?.rule ?? null;
    if (rule === null) return;
    const base = ignore ?? rule.catalog_ignored;
    const next = ignored
      ? [...new Set([...base, parameterId])]
      : base.filter((id) => id !== parameterId);
    const sameAsCatalog =
      next.length === rule.catalog_ignored.length &&
      rule.catalog_ignored.every((id) => next.includes(id));
    // Набор каталога - обычный запрос: ключ и ответ те же, что без правила.
    setIgnore(sameAsCatalog ? null : [...next].sort((a, b) => a - b));
  };
  // Ответ действующей ступени: у него ручная ступень, метка «авто» / «ручная» и то, что уйдёт в файл. Только того же
  // ряда и ставки, что показанные цифры; просмотр за него не выдаётся.
  const auto = autoRead.data;
  const effective =
    auto !== undefined &&
    shown !== undefined &&
    auto.sent.singleRate === shown.rate &&
    auto.sent.seriesId === shown.seriesId
      ? auto.response
      : null;
  const baseLine = effective?.line ?? null;

  // Сжатый вывод появляется, когда блок вывода ушёл из виду. Наблюдателей два: вместилище прокручивается само,
  // а колонка рядом с таблицей уходит ещё и вместе с окном.
  const slotRef = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  const hasData = data !== undefined && shown !== undefined;
  useEffect(() => {
    const slot = slotRef.current;
    if (!hasData || slot === null || typeof IntersectionObserver === "undefined") return;
    const above = new Set<Element | null>();
    const roots = scrollRoot === null ? [null] : [null, scrollRoot];
    const observers = roots.map((root) => {
      const observer = new IntersectionObserver(
        ([entry]) => {
          if (entry === undefined) return;
          if (!entry.isIntersecting && entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0)) above.add(root);
          else above.delete(root);
          setStuck(above.size > 0);
        },
        { root, rootMargin: "-64px 0px 0px 0px" }
      );
      observer.observe(slot);
      return observer;
    });
    return () => observers.forEach((observer) => observer.disconnect());
  }, [hasData, scrollRoot]);

  const preview = data?.rule?.preview ?? null;
  const vat = shown === undefined ? "net" : vatViewOf(shown);
  // Просмотр другой ступени: подпись идёт за числами показанного ответа, а не за нажатой кнопкой.
  const effectiveRung = baseLine?.rung ?? null;
  const shownRung = data?.line.rung ?? null;
  const rungPreview =
    ignore === null && effectiveRung !== null && shownRung !== null && !sameRung(shownRung, effectiveRung)
      ? { viewed: rungName(shownRung), effective: rungName(effectiveRung) }
      : null;
  let compact: ReactNode = null;
  if (data !== undefined) {
    compact =
      preview !== null || ignore !== null ? (
        PANEL_PREVIEW_COMPACT
      ) : (
        <>
          {rungPreview !== null && `${panelRungPreview(rungPreview.viewed)} · `}
          {data.to_target !== null ? (
            <PanelVerdict
              line={data.line}
              target={data.to_target}
              vat={vat}
              compact
              targetPrice={targetPriceOf(data, vat)}
            />
          ) : (
            lineStateLabel(data.line)
          )}
        </>
      );
  }
  const article = data?.line.article ?? null;

  return (
    <>
      {headSlot !== null &&
        createPortal(
          <div data-testid="sheet-stick" data-stuck={stuck || undefined}>
            <h2 id={headingId} className="text-lg leading-[1.25] font-semibold text-fg [overflow-wrap:anywhere]">
              {data === undefined ? SHEET_TITLE : data.line.title}
            </h2>
            {article !== null && (
              <span className="block text-sm text-fg-secondary">
                {article.code === null ? "" : `${article.code} `}
                {article.title}
              </span>
            )}
            {stuck && compact !== null && (
              <p data-testid="sheet-stick-verdict" aria-hidden="true" className="mt-1.5 text-sm text-fg-secondary">
                {compact}
              </p>
            )}
          </div>,
          headSlot
        )}
      {data === undefined && (
        <p className="px-[18px] py-3 text-sm leading-[1.45] text-fg-secondary">{SHEET_DESCRIPTION}</p>
      )}
      {data === undefined && query.failure !== null && ignore === null && (
        <div
          role="alert"
          className="mx-[18px] rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-sm text-warning-text"
        >
          {SHEET_ERROR_LABEL}
        </div>
      )}
      {data === undefined && query.failure !== null && ignore !== null && (
        // Отказ или сбой запроса с правилом: без кнопки возврата панель осталась бы без выхода.
        <div
          role="alert"
          data-testid="rule-refusal"
          className="mx-[18px] space-y-2 rounded-lg border border-border-subtle bg-surface-sunken px-3 py-2 text-sm leading-normal text-fg"
        >
          <p>{apiErrorDetail(query.failure) ?? SHEET_ERROR_LABEL}</p>
          <Button type="button" variant="outline" size="sm" onClick={resetRule}>
            {PARAMS_COPY.rule.reset}
          </Button>
        </div>
      )}
      {data === undefined && query.failure === null && (
        <div className="space-y-2 px-[18px] pb-4">
          <Skeleton className="h-4 w-[80%]" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-[60%]" />
        </div>
      )}
      {data !== undefined && shown !== undefined && (
        <RecalcOverlay
          active={query.recalculating || saving}
          label={saving ? SAVING_LABEL : RECALC_LABEL}
        >
          {data.line.section?.compared && (
            <p
              role="note"
              data-testid="sheet-section-note"
              className="mx-[18px] mt-3 rounded-lg border border-border-subtle bg-surface-sunken px-3 py-2 text-sm leading-normal text-fg-secondary"
            >
              {sectionSheetNote(sectionTitle(sectionRows, data.line.section.kind_id))}
            </p>
          )}
          <PanelContent
            tenderId={tenderId}
            roundId={roundId}
            offerId={offerId}
            data={data}
            effective={effective}
            effectiveAt={autoRead.dataUpdatedAt}
            effectiveFailed={autoRead.failure !== null}
            onRetryEffective={() => void autoRead.refetch()}
            rungPreview={rungPreview}
            participant={participant}
            shown={shown}
            position={position}
            savedSingleRate={savedSingleRate}
            vatRate={vatRate}
            canResolve={canResolve}
            canEdit={canEdit}
            answer={{
              failed: query.failure !== null,
              fetching: query.isFetching || query.recalculating,
            }}
            rung={rung}
            onRung={setRung}
            ignored={ignore}
            onToggleParam={toggleParam}
            onResetRule={resetRule}
            extraTypes={extraTypes}
            onExtraTypes={setExtraTypes}
            slotRef={slotRef}
            drafts={drafts}
          />
        </RecalcOverlay>
      )}
    </>
  );
}

/** Плашка просмотра правила пользователя: нейтральная, не предупреждение; стоит вместо вывода и пока ответ идёт. */
function RulePreviewBanner({
  preview,
  onReset,
}: {
  preview: LineRulePreview | null;
  onReset: () => void;
}) {
  return (
    <div
      role="note"
      data-testid="rule-preview-banner"
      className="grid min-h-[124px] gap-1.5 rounded-lg border border-dashed border-border-strong bg-surface-sunken px-[18px] py-3.5 text-sm"
    >
      <p className="text-md font-semibold">
        {PARAMS_COPY.rule.previewTitle}
      </p>
      {preview !== null && preview.ignored.length > 0 && (
        <p>{PARAMS_COPY.rule.ignoredLine(preview.ignored)}</p>
      )}
      {preview !== null && preview.required_by_user.length > 0 && (
        <p>{PARAMS_COPY.rule.requiredLine(preview.required_by_user)}</p>
      )}
      <p className="text-fg-secondary">{PARAMS_COPY.rule.previewTail}</p>
      <div className="pt-1">
        <Button type="button" variant="outline" size="sm" onClick={onReset}>
          {PARAMS_COPY.rule.reset}
        </Button>
      </div>
    </div>
  );
}

interface PanelContentProps {
  tenderId: number;
  roundId: number;
  offerId: number;
  data: OurPriceLineView;
  rungPreview: { viewed: string; effective: string } | null;
  participant: { no: number; title: string } | undefined;
  /** Ответ действующей ступени; `null`, пока его нет. */
  effective: OurPriceLineView | null;
  effectiveAt: number;
  effectiveFailed: boolean;
  onRetryEffective: () => void;
  /** Показанные цифры: режим, единая ставка и ряд ответа, чьи цифры на экране (подписи и ссылки — по ним). */
  shown: ShownPrices;
  /** Положение экрана: из него берётся выбранный ряд для возврата из сметы. */
  position: Position;
  savedSingleRate: string | null;
  /** Ставка КП участника. */
  vatRate: Decimal | null;
  canResolve: boolean;
  canEdit: boolean;
  /** Состояние запроса панели: блок зоны открывает кнопки только на подтверждённом ответе. */
  answer: PanelAnswer;
  rung: Rung | null;
  onRung: (rung: Rung | null) => void;
  /** Правило пользователя из состояния панели; `null` - правило каталога. */
  ignored: number[] | null;
  onToggleParam: (parameterId: number, ignored: boolean) => void;
  onResetRule: () => void;
  /** Подключённые виды договоров из состояния панели. */
  extraTypes: WorkTypeKey[];
  onExtraTypes: (types: WorkTypeKey[]) => void;
  /** Блок вывода: за ним следит наблюдатель закреплённой шапки. */
  slotRef: RefObject<HTMLDivElement | null>;
  drafts: LineDrafts;
}

function PanelContent({
  tenderId,
  roundId,
  offerId,
  data,
  rungPreview,
  participant,
  effective,
  effectiveAt,
  effectiveFailed,
  onRetryEffective,
  shown,
  position,
  savedSingleRate,
  vatRate,
  canResolve,
  canEdit,
  answer,
  rung,
  onRung,
  ignored,
  onToggleParam,
  onResetRule,
  extraTypes,
  onExtraTypes,
  slotRef,
  drafts,
}: PanelContentProps) {
  const { line } = data;
  const baseLine = effective?.line ?? null;
  const display = usePriceDisplayUrl();
  // Цифры панели — в поле пары показанного кадра; ряд цели и поиска — ряд показанного ответа (при отказе — номинал).
  const vat = vatViewOf(shown);
  const seriesId = shown.seriesId;
  // Единая ставка в подписи цен; без неё — ставка КП участника.
  const labelRate = shown.rate ?? vatRate;
  // «Открыть в смете» у аналогов: страница строки договора получает положение ПОКАЗАННЫХ цифр — режим, ставку и ряд
  // видимого ответа; для возврата — выбранный ряд и ставка адреса экрана.
  const shownPosition: Position = {
    vatMode: shown.view,
    singleRate: shown.rate,
    seriesId: shown.seriesId,
    adjust: shown.seriesId !== null,
  };
  const openHref = (contractId: number, analogId: number) =>
    contractLineHref({
      contractId,
      analogId,
      kpLineId: line.position_item_id,
      shown: shownPosition,
      position,
      kpRate: vatRate,
      savedSingleRate,
    });
  const stateText = lineStateLabel(line);
  // Просмотр правила пользователя (спека А12 §5 п. 4, 6): ничего не пишет, решений строки не показывает.
  const preview = data.rule?.preview ?? null;
  const previewing = preview !== null;
  // Режим правила пользователя: просмотр пришёл или правило выбрано, а ответ ещё грузится (placeholderData
  // держит обычный ответ). Запись в этом режиме закрыта, иначе клавиатура обходит серый слой (спека А12: цель не меняется).
  const ruleMode = previewing || ignored !== null;
  const canAct = canEdit && !ruleMode;
  const noAnalogsInPreview =
    previewing &&
    line.kind === "work" &&
    line.state === "no_history" &&
    line.work_rung === null &&
    line.no_history_reason !== "excluded" &&
    line.no_history_reason !== "composite";
  // Место КП среди договоров видно на линии: у сравнимой строки подпись положения не повторяет его, а под
  // плашкой правила читалась бы как вывод.
  const positionOnly = line.state === "comparable" && (ruleMode || data.to_target !== null);
  const stateNode =
    stateText !== null && line.state !== "lump_sum" && !positionOnly ? (
      <span data-testid="sheet-state">
        <LineStateText line={line} label={stateText} canResolve={canResolve} />
      </span>
    ) : undefined;
  const inflation = shown.inflation;
  // «Вся история семьи» (спека «Цены работ» §8.5): только у строки с семьёй, не в просмотре правила.
  const historyHref =
    line.kind === "work" && line.family_id !== null && !ruleMode
      ? familyHistoryHref(line.family_id, {
          zone: line.zone,
          workType: data.tender_work_type,
          carried: display.carry(new URLSearchParams(), shown.rate),
        })
      : null;
  const kpNet = comparedKpPrice(line, "net");
  const kpPrice = comparedKpPrice(line, vat);
  const kpStation =
    kpNet === null || kpPrice === null
      ? null
      : {
          net: kpNet,
          no: participant?.no,
          node: (
            <div
              data-testid="rail-kp-row"
              className="ml-1 flex items-start justify-between gap-2.5 rounded-sm bg-key px-1.5 py-2 font-semibold"
            >
              <span className="min-w-0">{PANEL_KP_STATION(participant?.title ?? null)}</span>
              <b className="flex-none whitespace-nowrap tabular-nums" title={cellPriceTitle(kpPrice)}>
                {formatCellPrice(kpPrice)}
              </b>
            </div>
          ),
        };
  const showWhere =
    line.kind === "work" || (line.article ?? null) !== null || line.chapter_path.length > 0;
  return (
    <div>
      <header data-testid="sheet-head" className="grid gap-3.5 px-[18px] py-[15px]">
        <div ref={slotRef} data-testid="panel-verdict-slot" className="grid gap-3">
          {rungPreview !== null && !ruleMode && (
            <div data-testid="panel-rung-preview" role="note" className="text-sm text-fg-secondary">
              <b className="block font-semibold text-fg">{panelRungPreview(rungPreview.viewed)}</b>
              {panelRungPreviewFile(rungPreview.effective)}
            </div>
          )}
          {ruleMode ? (
            <>
              <RulePreviewBanner preview={preview} onReset={onResetRule} />
              {stateNode !== undefined && <p className="text-sm text-fg-secondary">{stateNode}</p>}
            </>
          ) : line.state === "lump_sum" ? null : (
            <PanelVerdict line={line} target={data.to_target} vat={vat} compact={false} state={stateNode} />
          )}
        </div>
        <Figures line={line} vat={vat} />
      </header>
      {line.kind === "work" &&
        line.no_history_reason === "no_zone_match" &&
        line.family !== null && (
          <div className="px-[18px] pb-4">
            <p
              data-testid="zone-required-note"
              className="rounded-md border border-border-subtle bg-surface-sunken px-3 py-2 text-sm leading-normal text-fg"
            >
              {zoneRequiredNote(line.family)}
            </p>
          </div>
        )}
      <UnitWarn line={line} vat={vat} />
      <Comparison
        tenderId={tenderId}
        roundId={roundId}
        offerId={offerId}
        seriesId={seriesId}
        data={data}
        vat={vat}
        vatRate={labelRate}
        single={shown.view === "single"}
        inflation={inflation}
        canEdit={canEdit}
        ruleMode={ruleMode}
        previewing={previewing}
        noAnalogsInPreview={noAnalogsInPreview}
        openHref={openHref}
        kpStation={kpStation}
      />
      {!ruleMode && (
        <Section title={SHEET_SECTION.export} testId="sheet-export">
          {effective !== null ? (
            <ExportBlock
              tenderId={tenderId}
              roundId={roundId}
              offerId={offerId}
              line={effective.line}
              comment={effective.comment}
              readAt={effectiveAt}
              canEdit={canEdit}
              vatView={vat}
              vatRate={vatRate}
              drafts={drafts}
            />
          ) : effectiveFailed ? (
            <div role="alert" className="grid justify-items-start gap-2 text-sm text-warning-text">
              <p>{EXPORT_LOAD_ERROR}</p>
              <Button type="button" variant="outline" size="sm" onClick={onRetryEffective}>
                {EXPORT_RETRY_LABEL}
              </Button>
            </div>
          ) : (
            <div data-testid="export-loading" className="space-y-2">
              <Skeleton className="h-4 w-[80%]" />
              <Skeleton className="h-9 w-full" />
            </div>
          )}
        </Section>
      )}
      {line.rungs.length > 0 && (
        <Ladder
          line={line}
          rung={rung}
          effective={baseLine}
          onRung={onRung}
          footer={
            baseLine === null ? null : (
              <RungSaveBar
                tenderId={tenderId}
                roundId={roundId}
                offerId={offerId}
                line={baseLine}
                previewRung={rung}
                canEdit={canEdit}
                onSaved={() => onRung(null)}
              />
            )
          }
        />
      )}
      {line.rungs.length === 0 && baseLine !== null && baseLine.manual_rung !== null && (
        // Ступень сохранена, а лестницы нет (вариант сняли): без этой плашки причина и «Вернуть авто» пропали бы.
        <div className="border-t border-border-subtle px-[18px] py-[15px]">
          <RungSaveBar
            tenderId={tenderId}
            roundId={roundId}
            offerId={offerId}
            line={baseLine}
            previewRung={null}
            canEdit={canEdit}
            onSaved={() => onRung(null)}
          />
        </div>
      )}
      <WorkParamsSection
        params={line.params}
        basis={line.params_basis}
        kind={line.kind}
        rule={data.rule}
        ignored={ignored ?? undefined}
        onToggle={onToggleParam}
      />
      {!ruleMode && (
        <ReferencePanel
          wider={<OtherWorkTypes data={data} line={line} vat={vat} selected={extraTypes} onChange={onExtraTypes} />}
          tenderId={tenderId}
          roundId={roundId}
          offerId={offerId}
          seriesId={seriesId}
          singleRate={shown.rate}
          data={data}
          vat={vat}
          canEdit={canEdit}
          extraTypes={extraTypes}
        />
      )}
      {!ruleMode && data.group_lines.length > 0 && (
        <Family line={line} groupLines={data.group_lines} vat={vat} />
      )}
      {showWhere && (
        <Details
          title={SHEET_SECTION.where}
          testId="sheet-where"
          // Зону строке без неё назначают здесь: раздел раскрыт сразу.
          defaultOpen={line.state === "no_zone" || line.no_history_reason === "no_zone_match"}
        >
          {line.family !== null && (
            <div data-testid="sheet-where-family">
              <span className="block text-sm text-fg-secondary">{SHEET_WHERE_FAMILY}</span>
              <FamilyLabel name={line.family} />
              {historyHref !== null && (
                <Link
                  to={historyHref}
                  data-testid="sheet-family-history"
                  className="ml-2 text-sm font-medium underline underline-offset-2"
                >
                  {FAMILY_HISTORY_LINK}
                </Link>
              )}
            </div>
          )}
          {((line.article ?? null) !== null || line.chapter_path.length > 0) && (
            <div>
              <span className="block text-sm text-fg-secondary">{SHEET_WHERE_ESTIMATE}</span>
              <LineWhere article={line.article} chapterPath={line.chapter_path} />
            </div>
          )}
          {line.kind === "work" && <LineZoneBlock chain={data.zone_chain} canEdit={canAct} answer={answer} />}
        </Details>
      )}
      {/* У строки-комплекта поправка стоит в сравнении, рядом с объяснением. */}
      {!ruleMode && line.state !== "lump_sum" && line.lump !== null && (
        <Details title={SHEET_SECTION.lump} testId="sheet-lump">
          <LumpBlock line={line} canEdit={canEdit} vat={vat} />
        </Details>
      )}
      <footer
        data-testid="sheet-foot"
        className="flex flex-wrap justify-between gap-x-4 gap-y-1.5 border-t border-border-subtle px-[18px] py-[15px] text-xs text-fg-secondary"
      >
        <span>{panelFootLine(line.position_item_id)}</span>
        <span data-testid="panel-foot-prices">
          {PANEL_BASIS_LEAD}{" "}
          {priceBasisLabel(vat, labelRate, shown.view === "single")},{" "}
          {inflationTail(inflation)}
        </span>
      </footer>
    </div>
  );
}

/** Раздел панели (макет `.psec`): отступы 15 × 18, линия сверху, заголовок 16 px. */
function Section({
  title,
  aside,
  testId,
  children,
}: {
  title: string;
  aside?: ReactNode;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <section
      data-testid={testId}
      className="grid grid-cols-[minmax(0,1fr)] gap-2.5 border-t border-border-subtle px-[18px] py-[15px]"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="text-base leading-[1.35] font-semibold text-fg">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Свёрнутый раздел справки: содержимое смонтировано всегда, чтобы открытое в нём окно не терялось. */
function Details({
  title,
  testId,
  defaultOpen = false,
  children,
}: {
  title: string;
  testId: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      data-testid={testId}
      className="border-t border-border-subtle px-[18px] py-[15px]"
    >
      <h3 className="text-base leading-[1.35] font-semibold text-fg">
        <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-1.5 text-left">
          <Chevron aria-hidden="true" className="size-4 flex-none" />
          {title}
        </CollapsibleTrigger>
      </h3>
      <CollapsibleContent keepMounted>
        <div className="grid gap-3 pt-2.5">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Подпись приведения без слова «Цены» впереди: «приведены к марту 2026 по ряду «Ряд А»». */
function inflationTail(inflation: OurPriceInflation | null): string {
  if (inflation === null) return NO_INFLATION_CAPTION;
  return inflation.sentence.replace(/\.$/, "").replace(/^Цены\s+/, "");
}

/** Три цифры под выводом: сумма в КП, цена КП и объём. */
function Figures({ line, vat }: { line: OurPriceLine; vat: VatView }) {
  const price = comparedKpPrice(line, vat);
  const total = pick(line.kp.total, vat);
  const unit = line.unit === null ? "" : ` ${line.unit}`;
  const label = "text-sm text-fg-secondary";
  const value = "m-0 text-base font-semibold whitespace-nowrap tabular-nums";
  return (
    <dl data-testid="sheet-prices" className="m-0 flex flex-wrap justify-between gap-2.5">
      <div className="grid">
        <dt className={label}>{SHEET_FIELD.kpTotal}</dt>
        <dd data-testid="sheet-kp-total" className={value} title={total === null ? undefined : formatMoney(total)}>
          {total === null ? DASH : `${formatShort(total, { sum: true })} ₽`}
        </dd>
      </div>
      <div className="grid">
        <dt className={label}>{SHEET_FIELD.kpPrice}</dt>
        <dd data-testid="sheet-kp-price" className={value} title={price === null ? undefined : cellPriceTitle(price)}>
          {price === null ? DASH : `${formatCellPrice(price)} ${comparedUnit(line)}`}
        </dd>
      </div>
      <div className="grid text-right">
        <dt className={label}>{SHEET_FIELD.quantity}</dt>
        <dd data-testid="sheet-quantity" className={value}>
          {line.quantity === null ? DASH : `${formatQuantity(roundDecimal(line.quantity, 2))}${unit}`}
        </dd>
      </div>
    </dl>
  );
}

interface ComparisonProps {
  tenderId: number;
  roundId: number;
  offerId: number;
  seriesId: number | null;
  data: OurPriceLineView;
  vat: VatView;
  /** Ставка подписи цен и признак единой ставки. */
  vatRate: Decimal | null;
  single: boolean;
  inflation: OurPriceInflation | null;
  canEdit: boolean;
  /** Своё правило (пришло или ещё грузится): ничего не пишется. */
  ruleMode: boolean;
  previewing: boolean;
  noAnalogsInPreview: boolean;
  /** Адрес «Открыть в смете» для станций и исключённых. */
  openHref: (contractId: number, analogId: number) => string;
  kpStation: { net: Decimal; node: ReactNode; no?: number } | null;
}

const NOTE_CLASS =
  "rounded-lg border border-border-subtle bg-surface-sunken px-3 py-2 text-sm leading-normal text-fg";

/**
 * «Наши договоры и КП» и «С какой ценой торговаться». «Сделать целью» — у `admin` и только у сравнимой строки:
 * сервер отвечает `422 target_not_applicable` на выбор у остальных.
 */
function Comparison({
  tenderId,
  roundId,
  offerId,
  seriesId,
  data,
  vat,
  vatRate,
  single,
  inflation,
  canEdit: canEditRaw,
  ruleMode,
  previewing,
  noAnalogsInPreview,
  openHref,
  kpStation,
}: ComparisonProps) {
  const { line } = data;
  const canEdit = canEditRaw && !ruleMode;
  const put = usePutTarget(tenderId, roundId, offerId, seriesId);
  const del = useDeleteTarget(tenderId, roundId, offerId);
  const work = line.kind === "work";
  const rungNo = work ? line.work_rung : null;
  const scope = rungNo?.zone_scope;
  const scopeMark = scope === undefined ? null : zoneScopeMark(scope);
  const scopeWhy =
    scope === "any"
      ? ANY_ZONE_WHY
      : scope === "other" && line.zone !== null
        ? otherZonesWhy(line.zone, data.analogs)
        : null;
  const contracts = new Set(data.analogs.map((a) => a.contract_id)).size;
  const nearest = rungNo === null ? null : nearestWhy(rungNo.nearest);
  const movedOn = rungNo === null ? null : movedOnText(data.excluded, rungNo);
  const choice = line.choice;
  const pinnedAnalogId =
    choice !== null && choice.active && choice.kind === "analog" ? choice.analog_id : null;
  const canChoose = canEdit && line.state === "comparable";
  const ids = { tenderId, roundId, offerId, kpItemId: line.position_item_id };
  // Карточка шлёт вид стратегии, а не аналог: «самая низкая» — снять выбор, остальные — PUT с видом.
  const choose = (strategy: TargetStrategy) => {
    if (strategy === "lowest") del.mutate({ positionItemId: line.position_item_id });
    else put.mutate({ positionItemId: line.position_item_id, kind: strategy });
  };
  const excluded = work && line.no_history_reason === "excluded";
  const reference = work && !ruleMode && choice?.kind === "reference";
  const unit = comparedUnit(line);
  return (
    <>
      <Section
        title={SHEET_SECTION.comparison}
        testId="sheet-comparison"
        aside={
          <span data-testid="sheet-basis" className="text-sm text-fg-secondary">
            {unit === null || unit === "" ? "" : `${unit}, `}
            {priceBasisLabel(vat, vatRate, single)}
            {line.lowest?.from_all_classes === true && <span data-testid="sheet-all-classes">{` · ${ALL_CLASSES_LABEL}`}</span>}
          </span>
        }
      >
        {inflation !== null && (
          <p className="text-sm text-fg-secondary">
            <span data-testid="panel-inflation-caption">{inflationTail(inflation)}</span>. {KP_NOT_ADJUSTED_NOTE}
          </p>
        )}
        {rungNo !== null && (
          <p className="text-sm text-fg-secondary">
            {analogsInContracts(line.analogs_count, contracts)}. {PANEL_RUNG_LEAD} {workRungLabel(rungNo)}
            {scopeMark !== null && `, ${scopeMark}`}
            {line.zone !== null && (
              <>
                {" · "}
                <span data-testid="sheet-zone">{ZONE_CAPTION[line.zone]}</span>
              </>
            )}
          </p>
        )}
        {scopeWhy !== null && (
          <p data-testid="zone-scope-why" className={NOTE_CLASS}>
            {scopeWhy}
          </p>
        )}
        {nearest !== null && (
          <p data-testid="nearest-why" className={NOTE_CLASS}>
            {nearest}
          </p>
        )}
        {movedOn !== null && (
          <p data-testid="excluded-moved-on" className={NOTE_CLASS}>
            {movedOn}
          </p>
        )}
        {work && line.state === "no_zone" && (
          <p data-testid="no-zone-compare" className="text-sm text-fg-secondary">
            {line.family !== null && zoneRequiredNoZonePrefix(line.family)}
            {data.zone_chain === null
              ? NO_ZONE_COMPARE_NO_CHAIN
              : `${NO_ZONE_COMPARE}${canEditRaw ? NO_ZONE_COMPARE_ADMIN_TAIL : ""}`}
          </p>
        )}
        {work && line.no_history_reason === "composite" && (
          <p data-testid={previewing ? "preview-no-analogs" : "composite-no-target"} className={NOTE_CLASS}>
            {previewing
              ? PREVIEW_NO_ANALOGS_COMPOSITE
              : COMPOSITE_NO_TARGET(line.composite_parameter?.name ?? null)}
          </p>
        )}
        {noAnalogsInPreview && (
          <p data-testid="preview-no-analogs" className={NOTE_CLASS}>
            {PREVIEW_NO_ANALOGS}
          </p>
        )}
        {excluded && (
          <p data-testid="excluded-no-compare" className={NOTE_CLASS}>
            {EXCLUDED_NO_COMPARE}
          </p>
        )}
        {line.state === "lump_sum" && line.lump !== null && (
          <>
            <div className="flex flex-wrap items-center gap-1.5 text-sm">
              <Badge variant="secondary">{LINE_STATE_LABEL.lump_sum}</Badge>
              <span className="text-fg-secondary">{LUMP_COMPARISON_NOTE}</span>
            </div>
            <p data-testid="lump-why" className={NOTE_CLASS}>
              {lumpWhy(line.lump, vat, vatRate)}
            </p>
            {!ruleMode && <LumpBlock line={line} canEdit={canEditRaw} vat={vat} />}
          </>
        )}
        {rungNo !== null && (
          <AnalogsTable
            analogs={data.analogs}
            vat={vat}
            canChoose={canChoose}
            canLump={canEdit}
            targetAnalogId={targetAnalogId(line)}
            pinnedAnalogId={pinnedAnalogId}
            contractorAnalogId={line.contractor?.analog_id ?? null}
            busy={put.isPending || del.isPending}
            columns={data.analog_columns}
            zoneScope={rungNo.zone_scope}
            ids={ids}
            formLabel={markFormLabel(line.title, line.unit)}
            openHref={openHref}
            kp={kpStation}
            onChoose={(analogId) =>
              put.mutate({ positionItemId: line.position_item_id, kind: "analog", analogId })
            }
          />
        )}
        {(data.contracts.length > 0 || (rungNo === null && kpStation !== null)) && (
          <ContractRail contracts={data.contracts} vat={vat} kp={rungNo === null ? kpStation : null} />
        )}
        {(rungNo !== null || excluded) && (
          <ExcludedAnalogs
            items={data.excluded}
            workRung={rungNo}
            vat={vat}
            canEdit={canEdit}
            ids={ids}
            family={line.family}
            openHref={openHref}
          />
        )}
        {!ruleMode && data.parts_reference.length > 0 && (
          <div data-testid="sheet-parts" className="grid gap-2">
            <h4 className="text-sm font-semibold">{SHEET_SECTION.parts}</h4>
            <PartsReference groups={data.parts_reference} vat={vat} unit={line.unit} />
          </div>
        )}
        {data.vat_dropped.length > 0 && (
          <div data-testid="sheet-vat-dropped" className="grid gap-2">
            <h4 className="text-sm font-semibold">{SHEET_SECTION.vatDropped}</h4>
            <ul className="space-y-1 text-sm">
              {data.vat_dropped.map((c) => (
                <li key={c.contract_id} data-testid={`vat-dropped-${c.contract_id}`} className="text-fg-secondary">
                  {c.object_title} · {c.year} · {contractNumber(c.number)} —{" "}
                  <span className="text-warning-text">{VAT_DROPPED_NOTE}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Section>
      {(rungNo !== null || reference) && (
        <Section title={SHEET_SECTION.target} testId="sheet-target">
          {rungNo !== null && (
            <TargetCards
              line={line}
              analogs={data.analogs}
              vat={vat}
              canEdit={canEdit}
              busy={put.isPending || del.isPending}
              onChoose={choose}
            />
          )}
          {reference && (
            <ReferenceTargetCard
              line={line}
              vat={vat}
              canEdit={canEditRaw}
              busy={del.isPending}
              onReset={() => del.mutate({ positionItemId: line.position_item_id })}
            />
          )}
        </Section>
      )}
    </>
  );
}

/** Договоры ступени системы: станции по ставке за м² объекта, КП — цена группы на той же линии. */
function ContractRail({
  contracts,
  vat,
  kp,
}: {
  contracts: OurPriceLineView["contracts"];
  vat: VatView;
  kp: { net: Decimal; node: ReactNode; no?: number } | null;
}) {
  return (
    <div data-testid="sheet-contracts">
      <AnalogRail
        text={CONTRACTS_RAIL_LABEL}
        kp={kp}
        stations={contracts.map((c) => {
          const rate = pick(c.rate, vat);
          return {
            id: c.contract_id,
            net: c.rate.net ?? "0",
            target: c.is_lower_bound,
            node: (
              <div
                data-testid={`contract-${c.contract_id}`}
                data-lower-bound={String(c.is_lower_bound)}
                className="flex items-start justify-between gap-2.5 py-2 pr-[34px] pl-1.5"
              >
                <span className="min-w-0">
                  <b className="font-semibold">{c.object_title}</b>{" "}
                  <span className="text-fg-secondary">
                    · {c.year} · {c.rate_class.title}
                  </span>
                  <span className="block text-sm text-fg-secondary">
                    {contractNumber(c.number)} · {c.contractor_title}
                  </span>
                  {(c.is_lower_bound || c.with_this_contractor) && (
                    <span className="mt-0.5 flex flex-wrap gap-1">
                      {c.is_lower_bound && <RailTag>{CONTRACT_LOWER_BOUND}</RailTag>}
                      {c.with_this_contractor && <RailTag>{CONTRACT_WITH_CONTRACTOR}</RailTag>}
                    </span>
                  )}
                  {c.ratio !== null && (
                    <span className="block text-sm text-warning-text">{ratioNote(c.ratio)}</span>
                  )}
                </span>
                <b
                  className="flex-none font-semibold whitespace-nowrap tabular-nums"
                  title={rate === null ? undefined : cellPriceTitle(rate)}
                >
                  {rate === null ? DASH : formatCellPrice(rate)}
                </b>
              </div>
            ),
          };
        })}
      />
    </div>
  );
}

const typeToken = (key: WorkTypeKey): string => (key === null ? "none" : String(key));

function typeLabel(type: WorkTypeRef | null): string {
  if (type === null) return OTHER_TYPES_COPY.withoutType;
  return type.title;
}

/**
 * «Другие виды договоров» (спека «Цены работ» §8.5): кнопки видов истории, кроме вида тендера, и под ними
 * лестница строки по каждому подключённому виду. Основное сравнение выше от них не зависит. Нет других видов —
 * переключатель выключен с подсказкой. Деньги — только из ответа.
 */
function OtherWorkTypes({
  data,
  line,
  vat,
  selected,
  onChange,
}: {
  data: OurPriceLineView;
  line: OurPriceLine;
  vat: VatView;
  selected: WorkTypeKey[];
  onChange: (types: WorkTypeKey[]) => void;
}) {
  const available = data.available_work_types;
  const tenderType = data.tender_work_type;
  return (
    <div data-testid="sheet-other-types" className="grid gap-2.5">
      <p className="text-sm text-fg-secondary">{OTHER_TYPES_COPY.hint}</p>
      {available.length === 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Toggle
            variant="outline"
            size="sm"
            disabled
            pressed={false}
            aria-label={OTHER_TYPES_COPY.title}
            data-testid="other-types-toggle-off"
          >
            {OTHER_TYPES_COPY.title}
          </Toggle>
          <span data-testid="other-types-hint" className="text-fg-secondary">
            {OTHER_TYPES_COPY.onlyOwn(tenderType?.title ?? null)}
          </span>
        </div>
      ) : (
        <ToggleGroup
          multiple
          variant="outline"
          size="sm"
          spacing={1}
          aria-label={OTHER_TYPES_COPY.title}
          className="flex-wrap"
          value={selected.map(typeToken)}
          onValueChange={(tokens) =>
            onChange(
              tokens.map((token) => (token === "none" ? null : Number(token))),
            )
          }
        >
          {available.map((item) => {
            const key = item.work_type?.id ?? null;
            return (
              <ToggleGroupItem
                key={typeToken(key)}
                value={typeToken(key)}
                data-testid={`other-type-toggle-${typeToken(key)}`}
                className="aria-pressed:bg-primary aria-pressed:text-primary-foreground"
              >
                {otherTypeLabel(typeLabel(item.work_type), item.contracts)}
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
      )}
      {tenderType === null && (
        <p data-testid="tender-without-type" className="text-sm text-fg-secondary">
          {OTHER_TYPES_COPY.tenderWithoutType}
        </p>
      )}
      {data.other_types.map((item) => (
        <OtherTypeCard
          key={typeToken(item.work_type?.id ?? null)}
          item={item}
          line={line}
          vat={vat}
        />
      ))}
    </div>
  );
}

function OtherTypeCard({
  item,
  line,
  vat,
}: {
  item: OtherTypeLadder;
  line: OurPriceLine;
  vat: VatView;
}) {
  const token = typeToken(item.work_type?.id ?? null);
  const range = item.range;
  return (
    <div
      data-testid={`other-type-${token}`}
      className="grid gap-1.5 rounded-lg border border-border-subtle px-3 py-2 text-sm"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="secondary">{typeLabel(item.work_type)}</Badge>
        {item.rung !== null && (
          <Badge variant="secondary">{rungLabelOf(item.rung)}</Badge>
        )}
        <span className="text-fg-secondary">
          {item.refused !== null || item.analogs === 0
            ? OTHER_TYPES_COPY.noAnalogs
            : analogsInContracts(item.analogs, item.contracts)}
        </span>
      </div>
      {item.refused !== null && (
        <p role="note" data-testid={`other-type-refused-${token}`} className="text-warning-text">
          {item.refused.message}
        </p>
      )}
      {item.refused === null && range !== null && (
        <p data-testid={`other-type-range-${token}`}>
          {`${OTHER_TYPES_COPY.range} ${formatUnitPrice(pick(range.min, vat) ?? "")}–${formatUnitPrice(pick(range.max, vat) ?? "")} ${priceUnitLabel(line.unit)} · ${OTHER_TYPES_COPY.median} ${formatUnitPrice(pick(range.median, vat) ?? "")}`}
        </p>
      )}
    </div>
  );
}

function Ladder({
  line,
  rung,
  effective,
  onRung,
  footer,
}: {
  line: OurPriceLine;
  rung: Rung | null;
  /** Строка на действующей ступени; `null`, пока её ответ не пришёл. */
  effective: OurPriceLine | null;
  onRung: (rung: Rung | null) => void;
  footer?: ReactNode;
}) {
  const selected: Rung | null = rung ?? line.rung;
  const autoRung = effective?.rung ?? null;
  const manual = effective?.manual_rung ?? null;
  // Действующая ступень — своя метка: «авто», либо «ручная» (у семьи — с пояснением).
  const effectiveTag =
    manual !== null && manual.active
      ? manualRungTag(manual.target)
      : RUNG_AUTO_TAG;
  const available = line.rungs.filter((r) => r.contracts > 0);
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const keyOf = (r: Rung) => `${r.level}-${r.scope}`;

  // Стрелки идут по доступным ступеням по кругу: вправо и вниз — вперёд, влево и вверх — назад.
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, from: Rung) => {
    const step = ARROW_STEP[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const index = available.findIndex((r) => sameRung(from, r));
    const next =
      available[(index + step + available.length) % available.length];
    onRung({ level: next.level, scope: next.scope });
    refs.current.get(keyOf(next))?.focus();
  };

  return (
    <Section title={SHEET_SECTION.ladder} testId="sheet-ladder">
      <div
        role="radiogroup"
        aria-label={SHEET_SECTION.ladder}
        className="space-y-1"
      >
        {line.rungs.map((r) => {
          const checked = sameRung(selected, r);
          return (
            <Button
              key={keyOf(r)}
              ref={(node: HTMLButtonElement | null) => {
                if (node === null) refs.current.delete(keyOf(r));
                else refs.current.set(keyOf(r), node);
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              onKeyDown={(event) => onKeyDown(event, r)}
              data-testid={`rung-${r.level}-${r.scope}`}
              variant={checked ? "default" : "outline"}
              disabled={r.contracts === 0}
              className="h-auto w-full justify-between whitespace-normal py-1.5 text-left"
              onClick={() => onRung({ level: r.level, scope: r.scope })}
            >
              <span>
                {RUNG_LEVEL_LABEL[r.level]} · {RUNG_SCOPE_LABEL[r.scope]}
                {sameRung(autoRung, r) && (
                  <span className="text-xs opacity-70"> · {effectiveTag}</span>
                )}
              </span>
              <span className="tabular-nums text-xs">
                {contractsShort(r.contracts)}
              </span>
            </Button>
          );
        })}
      </div>
      <p className="text-xs text-fg-secondary">
        {RUNG_HINT}
        {rung !== null && (
          <Button
            type="button"
            variant="link"
            size="sm"
            data-testid="rung-reset"
            className="ml-1 h-auto p-0 text-xs"
            onClick={() => onRung(null)}
          >
            {RUNG_RESET_LABEL}
          </Button>
        )}
      </p>
      {footer}
    </Section>
  );
}

function Family({
  line,
  groupLines,
  vat,
}: {
  line: OurPriceLine;
  groupLines: OurPriceLine[];
  vat: VatView;
}) {
  return (
    <Section title={SHEET_SECTION.family} testId="sheet-family">
      {line.group !== null && (
        <p data-testid="group-caption" className="text-sm font-medium">
          {groupLinesCaption(line.group.lines)}
        </p>
      )}
      <ul className="space-y-1 text-sm">
        {groupLines.map((member) => {
          const total = pick(member.kp.total, vat);
          return (
            <li
              key={member.position_item_id}
              data-testid={`group-line-${member.position_item_id}`}
              className={cn(
                "flex items-start justify-between gap-3 rounded-md border border-border-subtle px-3 py-2 text-sm",
                member.position_item_id === line.position_item_id &&
                  "border-info-border bg-info-soft",
              )}
            >
              <span>
                {member.title}
                <span className="block text-xs text-fg-secondary">
                  {member.position_item_id === line.position_item_id &&
                    `${GROUP_THIS_LINE} · `}
                  {member.group === null
                    ? GROUP_OUTSIDE
                    : groupMembership(member.group.lines)}
                </span>
              </span>
              <span className="tabular-nums">
                {total === null ? DASH : formatMoney(total, "")}
              </span>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function UnitWarn({ line, vat }: { line: OurPriceLine; vat: VatView }) {
  const mismatch = line.unit_mismatch;
  if (mismatch === null) return null;
  const median = line.range === null ? null : pick(line.range.median, vat);
  return (
    <div className="px-[18px] pb-4">
      <div
        role="note"
        data-testid="unit-warn"
        className="space-y-1 rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-sm leading-normal text-warning-text"
      >
        <p className="font-semibold">{UNIT_WARN_TITLE}</p>
        {mismatch.kp_ratio !== null && (
          <p>
            {unitWarnKp(
              mismatch.kp_ratio,
              median === null ? null : formatUnitPrice(median),
            )}
          </p>
        )}
        {mismatch.all_outliers && <p>{UNIT_WARN_ALL_OUTLIERS}</p>}
        {mismatch.contracts.length > 0 && (
          <p>{unitWarnContracts(mismatch.contracts.map((c) => c.ratio))}</p>
        )}
        <p>{UNIT_WARN_TAIL}</p>
      </div>
    </div>
  );
}
