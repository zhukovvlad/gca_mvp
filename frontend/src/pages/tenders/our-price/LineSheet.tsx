import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { X } from "lucide-react";
import { useIsMutating } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import { useCurrentUser } from "@/hooks/useAuth";
import { usePriceDisplayUrl } from "@/hooks/usePriceDisplayUrl";
import { familyHistoryHref } from "@/pages/work-prices/familyHref";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Toggle } from "@/components/ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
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
import { FamilyLabel, ParamsList } from "./OfferMarks";
import { PanelScale } from "./PanelScale";
import { PanelVerdict } from "./PanelVerdict";
import { PartsReference } from "./PartsReference";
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
import { PARAMS_COPY, paramText, paramWarn, tableNote } from "./paramsCopy";
import { WorkParamsSection } from "./WorkParamsSection";

import {
  comparedKpPrice,
  comparedUnit,
  formatMoney,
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
  PANEL_CLOSE_LABEL,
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
  workRungLabel as rungLabelOf,
  sectionSheetNote,
} from "./ourPriceCopy";
import { ExportBlock } from "./ExportBlock";
import { LineStateText } from "./LineStateText";
import { LumpBlock } from "./LumpBlock";
import { LineZoneBlock, type PanelAnswer } from "./LineZoneBlock";
import { RecalcOverlay } from "./RecalcOverlay";
import { RungSaveBar } from "./RungSaveBar";
import { useLineDrafts, type LineDrafts } from "./useLineDrafts";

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
  /**
   * Куда вернуть фокус при закрытии (решение плана 10): кнопка открытия строки, с которой панель открыта, либо
   * запасная точка страницы. Уходит в `finalFocus` попапа; без него фокус возвращает сам Base UI.
   */
  returnFocus?: () => HTMLElement | null;
  /** Черновики строки, если их держит владелец (он же спрашивает о несохранённом); без него — сама панель. */
  drafts?: LineDrafts;
}

type Rung = { level: RungLevel; scope: RungScope };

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

/**
 * Панель строки КП (спека 4а §2.12, дизайн 3.5): цены, лестница ступеней, договоры выбранной
 * ступени, выпавшие из-за базы НДС, плашка про единицы учёта и последним разделом «Для
 * выгрузки» (спека 4б §2.14). Выбор ступени — предпросмотр в самой панели: цифры страницы
 * разбора он не трогает (4а §2.5); сохранить его, вернуть авто, вписать «Договорились» и
 * комментарий может только `admin`, остальные видят те же значения без полей. Сохранение идёт
 * под серым слоем: старые цифры видны, пока не придут новые.
 */
export function LineSheet({ drafts, ...props }: LineSheetProps) {
  return drafts === undefined ? (
    <LineSheetWithOwnDrafts {...props} />
  ) : (
    <LineSheetView {...props} drafts={drafts} />
  );
}

function LineSheetWithOwnDrafts(props: Omit<LineSheetProps, "drafts">) {
  const drafts = useLineDrafts(props.tenderId, props.roundId, props.offerId, props.positionItemId);
  return <LineSheetView {...props} drafts={drafts} />;
}

function LineSheetView({
  positionItemId,
  onClose,
  returnFocus,
  ...rest
}: LineSheetProps & { drafts: LineDrafts }) {
  return (
    <Sheet
      open={positionItemId !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {/* Ширина — тем же вариантным префиксом, что у базового Sheet: простой `sm:max-w-*` его не побеждает. */}
      <SheetContent
        data-testid="line-sheet"
        side="right"
        showCloseButton={false}
        finalFocus={
          returnFocus === undefined ? undefined : () => returnFocus() ?? true
        }
        className="gap-0 data-[side=right]:w-full overflow-y-auto bg-surface p-0 data-[side=right]:sm:max-w-[680px]"
      >
        {positionItemId !== null && (
          <LineSheetBody
            key={positionItemId}
            positionItemId={positionItemId}
            {...rest}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

type BodyProps = Omit<LineSheetProps, "positionItemId" | "onClose" | "drafts"> & {
  positionItemId: number;
  drafts: LineDrafts;
};

/** Живёт, пока открыта одна строка: выбор ступени пропадает вместе с телом при смене строки. */
function LineSheetBody({
  tenderId,
  roundId,
  offerId,
  positionItemId,
  position,
  savedSingleRate = null,
  vatRate,
  canResolve = false,
  sectionRows,
  drafts,
}: BodyProps) {
  const [rung, setRung] = useState<Rung | null>(null);
  // Правило пользователя (спека А12 §5 п. 3): id снятых главных параметров; `null` - правило каталога.
  // Живёт с телом панели (смена строки и закрытие сбрасывают его), в адрес не пишется.
  const [ignore, setIgnore] = useState<number[] | null>(null);
  // Отказ записи: поле и ошибка должны быть видны, а в просмотре правила блока выгрузки нет.
  const [seenRefusals, setSeenRefusals] = useState(drafts.refusals);
  if (drafts.refusals !== seenRefusals) {
    setSeenRefusals(drafts.refusals);
    if (drafts.refusals > seenRefusals) setIgnore(null);
  }
  // Подключённые виды договоров (спека «Цены работ» §8.5): уходят в `extra_work_types` запроса панели.
  const [extraTypes, setExtraTypes] = useState<WorkTypeKey[]>([]);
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
  // Строка на действующей ступени: у неё ручная ступень, лестница и метка «авто» / «ручная».
  const baseLine = autoRead.data?.response.line ?? null;

  // Закреплённая шапка: пока блок вывода виден, в ней одно наименование; ушёл за верх — к нему добавляется сжатый
  // вывод (решение плана 7). Наблюдатель смотрит на блок вывода, а не на прокрутку.
  const slotRef = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  const hasData = data !== undefined && shown !== undefined;
  useEffect(() => {
    const slot = slotRef.current;
    if (
      !hasData ||
      slot === null ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry === undefined) return;
        setStuck(
          !entry.isIntersecting &&
            entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0),
        );
      },
      { rootMargin: "-64px 0px 0px 0px" },
    );
    observer.observe(slot);
    return () => observer.disconnect();
  }, [hasData]);

  const preview = data?.rule?.preview ?? null;
  const vat = shown === undefined ? "net" : vatViewOf(shown);
  const compact =
    data === undefined ? null : preview !== null || ignore !== null ? (
      PANEL_PREVIEW_COMPACT
    ) : data.line.to_lowest_pct !== null ? (
      <PanelVerdict line={data.line} vat={vat} compact />
    ) : (
      lineStateLabel(data.line)
    );

  return (
    <>
      <div
        data-testid="sheet-stick"
        data-stuck={stuck || undefined}
        className={cn(
          "sticky top-0 z-[6] flex items-start justify-between gap-4 border-b border-transparent bg-surface px-7 pt-[22px] transition-[padding,border-color,box-shadow] duration-[180ms] motion-reduce:transition-none",
          stuck &&
            "border-border py-2.5 shadow-[0_8px_14px_-12px_rgba(0,0,0,.35)]",
        )}
      >
        <div className="min-w-0">
          <SheetTitle
            className={cn(
              "font-sans text-lg leading-[1.35] font-semibold tracking-[-0.005em] text-fg",
              stuck && "line-clamp-1 text-[15px]",
            )}
          >
            {data === undefined ? SHEET_TITLE : data.line.title}
          </SheetTitle>
          {stuck && compact !== null && (
            <p
              data-testid="sheet-stick-verdict"
              aria-hidden="true"
              className="mt-0.5 text-[12.5px] text-fg-secondary"
            >
              {compact}
            </p>
          )}
        </div>
        <SheetClose
          render={
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={PANEL_CLOSE_LABEL}
              className={cn(
                "size-8 flex-none text-fg-secondary",
                stuck && "size-7",
              )}
            />
          }
        >
          <X aria-hidden="true" />
        </SheetClose>
      </div>
      {data === undefined && (
        <header className="px-7 pt-1.5 pb-4">
          <SheetDescription className="text-[13px] leading-[1.45] text-fg-secondary">
            {SHEET_DESCRIPTION}
          </SheetDescription>
        </header>
      )}
      {data === undefined && query.failure !== null && ignore === null && (
        <div
          role="alert"
          className="mx-7 rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-sm text-warning-text"
        >
          {SHEET_ERROR_LABEL}
        </div>
      )}
      {data === undefined && query.failure !== null && ignore !== null && (
        // Отказ или сбой запроса с правилом: без кнопки возврата панель осталась бы без выхода.
        <div
          role="alert"
          data-testid="rule-refusal"
          className="mx-7 space-y-2 rounded-lg border border-border-subtle bg-surface-sunken px-3 py-2 text-[13px] leading-normal text-fg"
        >
          <p>{apiErrorDetail(query.failure) ?? SHEET_ERROR_LABEL}</p>
          <Button type="button" variant="outline" size="sm" onClick={resetRule}>
            {PARAMS_COPY.rule.reset}
          </Button>
        </div>
      )}
      {data === undefined && query.failure === null && (
        <div className="space-y-2 px-7">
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
              className="mx-7 mt-3 rounded-lg border border-border-subtle bg-surface-sunken px-3 py-2 text-[13px] leading-normal text-fg-secondary"
            >
              {sectionSheetNote(sectionTitle(sectionRows, data.line.section.kind_id))}
            </p>
          )}
          <PanelContent
            tenderId={tenderId}
            roundId={roundId}
            offerId={offerId}
            data={data}
            baseLine={baseLine}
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

/** Плашка просмотра правила пользователя (спека А12 §5 п. 4): нейтральная, не предупреждение. */
function RulePreviewBanner({
  preview,
  onReset,
}: {
  preview: LineRulePreview;
  onReset: () => void;
}) {
  return (
    <div
      role="note"
      data-testid="rule-preview-banner"
      className="grid min-h-[124px] gap-1.5 rounded-lg border border-dashed border-border-strong bg-surface-sunken px-[18px] py-3.5 text-[13.5px]"
    >
      <p className="text-[15px] font-semibold">
        {PARAMS_COPY.rule.previewTitle}
      </p>
      {preview.ignored.length > 0 && (
        <p>{PARAMS_COPY.rule.ignoredLine(preview.ignored)}</p>
      )}
      {preview.required_by_user.length > 0 && (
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
  /** Строка на действующей ступени; `null`, пока её ответ не пришёл. */
  baseLine: OurPriceLine | null;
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
  baseLine,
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
  const stateNode =
    stateText !== null && line.state !== "lump_sum" ? (
      <span data-testid="sheet-state">
        <LineStateText line={line} label={stateText} canResolve={canResolve} />
      </span>
    ) : undefined;
  const articleLine =
    line.article === null || line.article === undefined
      ? null
      : `${line.article.code === null ? "" : `${line.article.code} `}${line.article.title}`;
  const zoneCaption =
    line.kind === "work" && line.zone !== null ? ZONE_CAPTION[line.zone] : null;
  const where = [articleLine, zoneCaption]
    .filter((part): part is string => part !== null)
    .join(" · ");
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
  return (
    <div>
      <header
        data-testid="sheet-head"
        className="grid gap-4 px-7 pt-1.5 pb-[18px]"
      >
        <div>
          <SheetDescription className="text-[13px] leading-[1.45] text-fg-secondary">
            {line.family === null ? (
              SHEET_DESCRIPTION
            ) : (
              <FamilyLabel name={line.family} />
            )}
          </SheetDescription>
          {historyHref !== null && (
            <Link
              to={historyHref}
              data-testid="sheet-family-history"
              className="mt-1.5 inline-block text-[13px] text-accent-text underline underline-offset-[3px] dark:text-accent"
            >
              {FAMILY_HISTORY_LINK}
            </Link>
          )}
          {line.params.length > 0 && (
            <ParamsList
              params={line.params.map((param) => ({
                name: param.name,
                value: paramText(param),
                released: paramWarn(param),
                note: tableNote(param, line.params_basis) ?? undefined,
              }))}
            />
          )}
          {where !== "" && (
            <p className="mt-2 text-[12.5px] text-fg-tertiary">{where}</p>
          )}
        </div>
        <div
          ref={slotRef}
          data-testid="panel-verdict-slot"
          className="grid gap-4"
        >
          {preview !== null ? (
            <>
              <RulePreviewBanner preview={preview} onReset={onResetRule} />
              {stateNode !== undefined && (
                <p className="text-sm text-fg-secondary">{stateNode}</p>
              )}
            </>
          ) : ruleMode ? (
            stateNode !== undefined && (
              <p className="text-sm text-fg-secondary">{stateNode}</p>
            )
          ) : line.state === "lump_sum" ? null : (
            <PanelVerdict
              line={line}
              vat={vat}
              compact={false}
              state={stateNode}
            />
          )}
        </div>
        <Prices
          line={line}
          vat={vat}
          vatRate={labelRate}
          single={shown.view === "single"}
          inflation={inflation}
        />
      </header>
      {line.kind === "work" &&
        line.no_history_reason === "no_zone_match" &&
        line.family !== null && (
          <div className="px-7 pb-5">
            <p
              data-testid="zone-required-note"
              className="rounded-md border border-border-subtle bg-surface-sunken px-3 py-2 text-[13px] leading-normal text-fg"
            >
              {zoneRequiredNote(line.family)}
            </p>
          </div>
        )}
      <UnitWarn line={line} vat={vat} />
      {/* У работы секция есть всегда: блок «Зона места» стоит в ней и без статьи и пути. */}
      {(line.kind === "work" ||
        (line.article ?? null) !== null ||
        line.chapter_path.length > 0) && (
        <Section title={SHEET_SECTION.where} testId="sheet-where">
          <LineWhere article={line.article} chapterPath={line.chapter_path} />
          {line.kind === "work" && (
            <LineZoneBlock
              chain={data.zone_chain}
              canEdit={canAct}
              answer={answer}
            />
          )}
        </Section>
      )}
      <WorkParamsSection
        params={line.params}
        basis={line.params_basis}
        kind={line.kind}
        rule={data.rule}
        ignored={ignored ?? undefined}
        onToggle={onToggleParam}
      />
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
      {line.rungs.length === 0 && (baseLine ?? line).manual_rung !== null && (
        // Ступень сохранена, а лестницы нет (вариант сняли): без этой плашки причина и «Вернуть авто» пропали бы.
        <Block>
          <RungSaveBar
            tenderId={tenderId}
            roundId={roundId}
            offerId={offerId}
            line={baseLine ?? line}
            previewRung={null}
            canEdit={canEdit}
            onSaved={() => onRung(null)}
          />
        </Block>
      )}
      <PanelScale
        line={line}
        analogs={data.analogs}
        contracts={data.contracts}
        vat={vat}
      />
      {line.kind === "work" && line.state === "no_zone" && (
        <Section title={SHEET_SECTION.comparison} testId="sheet-comparison">
          <p
            data-testid="no-zone-compare"
            className="text-sm text-fg-secondary"
          >
            {line.family !== null && zoneRequiredNoZonePrefix(line.family)}
            {data.zone_chain === null
              ? NO_ZONE_COMPARE_NO_CHAIN
              : `${NO_ZONE_COMPARE}${canEdit ? NO_ZONE_COMPARE_ADMIN_TAIL : ""}`}
          </p>
        </Section>
      )}
      {line.kind === "work" && line.no_history_reason === "composite" && (
        <Section title={SHEET_SECTION.comparison} testId="sheet-comparison">
          {previewing ? (
            <p
              data-testid="preview-no-analogs"
              className="rounded-lg border border-border-subtle bg-surface-sunken px-3 py-2 text-[13px] leading-normal text-fg"
            >
              {PREVIEW_NO_ANALOGS_COMPOSITE}
            </p>
          ) : (
            <p
              data-testid="composite-no-target"
              className="rounded-lg border border-border-subtle bg-surface-sunken px-3 py-2 text-[13px] leading-normal text-fg"
            >
              {COMPOSITE_NO_TARGET(line.composite_parameter?.name ?? null)}
            </p>
          )}
        </Section>
      )}
      {noAnalogsInPreview && (
        <Section title={SHEET_SECTION.comparison} testId="sheet-comparison">
          <p
            data-testid="preview-no-analogs"
            className="rounded-lg border border-border-subtle bg-surface-sunken px-3 py-2 text-[13px] leading-normal text-fg"
          >
            {PREVIEW_NO_ANALOGS}
          </p>
        </Section>
      )}
      {line.kind === "work" && line.no_history_reason === "excluded" && (
        <Section title={SHEET_SECTION.comparison} testId="sheet-comparison">
          <p
            data-testid="excluded-no-compare"
            className="rounded-lg border border-border-subtle bg-surface-sunken px-3 py-2 text-[13px] leading-normal text-fg"
          >
            {EXCLUDED_NO_COMPARE}
          </p>
          <ExcludedAnalogs
            items={data.excluded}
            workRung={null}
            vat={vat}
            canEdit={canAct}
            ids={{
              tenderId,
              roundId,
              offerId,
              kpItemId: line.position_item_id,
            }}
            family={line.family}
            openHref={openHref}
          />
        </Section>
      )}
      {line.state === "lump_sum" && line.lump !== null && (
        <Section title={SHEET_SECTION.comparison} testId="sheet-comparison">
          <div className="flex flex-wrap items-center gap-1.5 text-sm">
            <Badge variant="secondary">{LINE_STATE_LABEL.lump_sum}</Badge>
            <span className="text-fg-secondary">{LUMP_COMPARISON_NOTE}</span>
          </div>
          <p
            data-testid="lump-why"
            className="rounded-lg border border-border-subtle bg-surface-sunken px-3 py-2 text-[13px] leading-normal text-fg"
          >
            {lumpWhy(line.lump, vat, labelRate)}
          </p>
          {!ruleMode && <LumpBlock line={line} canEdit={canEdit} vat={vat} />}
        </Section>
      )}
      {line.kind === "work" &&
        !ruleMode &&
        line.choice?.kind === "reference" && (
          <Block>
            <ReferenceTarget
              tenderId={tenderId}
              roundId={roundId}
              offerId={offerId}
              line={line}
              vat={vat}
              canEdit={canEdit}
            />
          </Block>
        )}
      {line.kind === "work" && line.work_rung !== null && (
        <WorkComparison
          tenderId={tenderId}
          roundId={roundId}
          offerId={offerId}
          seriesId={seriesId}
          line={line}
          data={data}
          vat={vat}
          canEdit={canEdit}
          readOnly={ruleMode}
          openHref={openHref}
        />
      )}
      {line.kind === "work" && !ruleMode && (
        <OtherWorkTypes
          data={data}
          line={line}
          vat={vat}
          selected={extraTypes}
          onChange={onExtraTypes}
        />
      )}
      {/* У строки со ступенью блок поправки стоит в «Сравнении» сразу под карточками (макет, состояние 3). */}
      {!ruleMode &&
        line.state !== "lump_sum" &&
        line.lump !== null &&
        !(line.kind === "work" && line.work_rung !== null) && (
          <Block>
            <LumpBlock line={line} canEdit={canEdit} vat={vat} />
          </Block>
        )}
      {!ruleMode && data.parts_reference.length > 0 && (
        <Section title={SHEET_SECTION.parts} testId="sheet-parts">
          <PartsReference
            groups={data.parts_reference}
            vat={vat}
            unit={line.unit}
          />
        </Section>
      )}
      {!ruleMode && (
        <ReferencePanel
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
      {data.contracts.length > 0 && (
        <Contracts contracts={data.contracts} vat={vat} />
      )}
      {data.vat_dropped.length > 0 && (
        <Section title={SHEET_SECTION.vatDropped} testId="sheet-vat-dropped">
          <ul className="space-y-1 text-sm">
            {data.vat_dropped.map((c) => (
              <li
                key={c.contract_id}
                data-testid={`vat-dropped-${c.contract_id}`}
                className="text-fg-secondary"
              >
                {c.object_title} · {c.year} · {contractNumber(c.number)} —{" "}
                <span className="text-warning-text">{VAT_DROPPED_NOTE}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {!ruleMode && (
        <Section title={SHEET_SECTION.export} testId="sheet-export">
          <ExportBlock
            tenderId={tenderId}
            roundId={roundId}
            offerId={offerId}
            line={baseLine ?? line}
            comment={data.comment}
            canEdit={canEdit}
            vatView={vat}
            vatRate={vatRate}
            drafts={drafts}
          />
        </Section>
      )}
      <footer
        data-testid="sheet-foot"
        className="flex flex-wrap justify-between gap-x-4 gap-y-1.5 border-t border-border-subtle px-7 pt-4 pb-[22px] text-[12.5px] text-fg-secondary"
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

/** Раздел панели (макет `.sec`): отступы 28 × 20, линия сверху, заголовок 15 px. */
function Section({
  title,
  testId,
  children,
}: {
  title: string;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <section
      data-testid={testId}
      className="grid grid-cols-[minmax(0,1fr)] gap-3 border-t border-border-subtle px-7 py-5"
    >
      <h4 className="text-[15px] leading-[1.35] font-semibold text-fg">
        {title}
      </h4>
      {children}
    </section>
  );
}

/** Блок без своего заголовка внутри панели: те же поля, что у раздела, без линии. */
function Block({ children }: { children: ReactNode }) {
  return <div className="px-7 pb-5">{children}</div>;
}

/** Подпись приведения без слова «Цены» впереди: «приведены к марту 2026 по ряду «Ряд А»». */
function inflationTail(inflation: OurPriceInflation | null): string {
  if (inflation === null) return NO_INFLATION_CAPTION;
  return inflation.sentence.replace(/\.$/, "").replace(/^Цены\s+/, "");
}

/**
 * Цифры шапки (макет `figures`): подпись цен — режим НДС и приведение, цена КП, сумма строки у системы, объём и
 * «Самая низкая (справкой)». Приведение называет ряд ПОКАЗАННОГО ответа (`frame.data.inflation`), а не страницы:
 * пока новый ответ не пришёл, подпись и цифры принадлежат одному ряду (спека §2.3).
 */
function Prices({
  line,
  vat,
  vatRate,
  single = false,
  inflation,
}: {
  line: OurPriceLine;
  vat: VatView;
  /** Ставка подписи: единая ставка показанного ответа, иначе ставка КП. */
  vatRate: Decimal | null;
  single?: boolean;
  inflation: OurPriceInflation | null;
}) {
  const unitPrice = comparedKpPrice(line, vat);
  const priceUnit = comparedUnit(line);
  const system = line.kind === "system";
  const total = pick(line.kp.total, vat);
  const ours = line.lowest === null ? null : pick(line.lowest.value, vat);
  const unit = line.unit === null ? "" : ` ${line.unit}`;
  return (
    <section data-testid="sheet-prices" className="grid gap-2.5">
      <h4 className="sr-only">{SHEET_SECTION.prices}</h4>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[12.5px] text-fg-secondary">
        <p data-testid="sheet-basis">
          {PANEL_BASIS_LEAD}{" "}
          <b className="font-medium text-fg">
            {priceBasisLabel(vat, vatRate, single)}
          </b>
          ,{" "}
          <span data-testid="panel-inflation-caption">
            {inflationTail(inflation)}
          </span>
        </p>
        {inflation !== null && <span>{KP_NOT_ADJUSTED_NOTE}</span>}
      </div>
      <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-x-5 gap-y-3 [&>div]:grid [&>div]:content-start [&>div]:gap-0.5">
        <div>
          <dt className="text-[12.5px] text-fg-secondary">
            {SHEET_FIELD.kpPrice}
          </dt>
          <dd
            data-testid="sheet-kp-price"
            className="m-0 text-[15px] font-semibold tabular-nums"
          >
            {unitPrice === null ? (
              DASH
            ) : (
              <>
                {formatUnitPrice(unitPrice)}{" "}
                <span className="text-[13px] font-normal text-fg-secondary">
                  {priceUnit}
                </span>
              </>
            )}
          </dd>
        </div>
        {system && (
          <div>
            <dt className="text-[12.5px] text-fg-secondary">
              {SHEET_FIELD.kpTotal}
            </dt>
            <dd
              data-testid="sheet-kp-total"
              className="m-0 text-[15px] font-semibold tabular-nums"
            >
              {total === null ? DASH : formatMoney(total)}
            </dd>
          </div>
        )}
        <div>
          <dt className="text-[12.5px] text-fg-secondary">
            {SHEET_FIELD.quantity}
          </dt>
          <dd
            data-testid="sheet-quantity"
            className="m-0 text-[15px] font-semibold tabular-nums"
          >
            {line.quantity === null
              ? DASH
              : `${formatMoney(line.quantity, "")}${unit}`}
          </dd>
        </div>
        <div>
          <dt className="text-[12.5px] text-fg-secondary">
            {SHEET_FIELD.ours}
          </dt>
          <dd
            data-testid="sheet-ours"
            className="m-0 text-[15px] font-semibold tabular-nums"
          >
            {ours === null ? (
              DASH
            ) : (
              <>
                {formatUnitPrice(ours)}{" "}
                <span className="text-[13px] font-normal text-fg-secondary">
                  {priceUnit}
                </span>
              </>
            )}
            {line.lowest?.from_all_classes === true && (
              <span className="ml-1.5 text-xs font-medium text-fg-secondary">
                {ALL_CLASSES_LABEL}
              </span>
            )}
          </dd>
        </div>
      </dl>
    </section>
  );
}

/** Карточка справочной цели: «вернуть самую низкую» — прежнее снятие выбора (`DELETE …/target`). */
function ReferenceTarget({
  tenderId,
  roundId,
  offerId,
  line,
  vat,
  canEdit,
}: {
  tenderId: number;
  roundId: number;
  offerId: number;
  line: OurPriceLine;
  vat: VatView;
  canEdit: boolean;
}) {
  const del = useDeleteTarget(tenderId, roundId, offerId);
  return (
    <ReferenceTargetCard
      line={line}
      vat={vat}
      canEdit={canEdit}
      busy={del.isPending}
      onReset={() => del.mutate({ positionItemId: line.position_item_id })}
    />
  );
}

interface WorkComparisonProps {
  tenderId: number;
  roundId: number;
  offerId: number;
  seriesId: number | null;
  line: OurPriceLine;
  data: OurPriceLineView;
  vat: VatView;
  canEdit: boolean;
  /** Просмотр правила: кнопок цели, «комплект» и «не аналог» нет, поправка скрыта (спека А12 §5 п. 6). */
  readOnly?: boolean;
  /** Адрес «Открыть в смете» для карточек аналогов и исключённых. */
  openHref: (contractId: number, analogId: number) => string;
}

/**
 * «Сравнение» строки-работы (спека лестницы аналогов §2.20): подпись ступени и зона, две
 * карточки цифр и справка аналогов. «Сделать целью» — у `admin` и только у сравнимой строки:
 * сервер отвечает `422 target_not_applicable` на выбор у остальных.
 */
function WorkComparison({
  tenderId,
  roundId,
  offerId,
  seriesId,
  line,
  data,
  vat,
  canEdit: canEditRaw,
  readOnly = false,
  openHref,
}: WorkComparisonProps) {
  const canEdit = canEditRaw && !readOnly;
  const put = usePutTarget(tenderId, roundId, offerId, seriesId);
  const del = useDeleteTarget(tenderId, roundId, offerId);
  const rungNo = line.work_rung;
  if (rungNo === null) return null;
  const scope = rungNo.zone_scope;
  const scopeMark = zoneScopeMark(scope);
  const scopeWhy =
    scope === "any"
      ? ANY_ZONE_WHY
      : scope === "other" && line.zone !== null
        ? otherZonesWhy(line.zone, data.analogs)
        : null;
  const contracts = new Set(data.analogs.map((a) => a.contract_id)).size;
  const nearest = nearestWhy(rungNo.nearest);
  const choice = line.choice;
  const pinnedAnalogId =
    choice !== null && choice.active && choice.kind === "analog"
      ? choice.analog_id
      : null;
  const canChoose = canEdit && line.state === "comparable";
  const ids = { tenderId, roundId, offerId, kpItemId: line.position_item_id };
  const movedOn = movedOnText(data.excluded, rungNo);
  // Карточка шлёт вид стратегии, а не аналог: «самая низкая» — снять выбор, остальные — PUT с видом.
  const choose = (strategy: TargetStrategy) => {
    if (strategy === "lowest")
      del.mutate({ positionItemId: line.position_item_id });
    else put.mutate({ positionItemId: line.position_item_id, kind: strategy });
  };
  return (
    <Section title={SHEET_SECTION.comparison} testId="sheet-comparison">
      <div className="flex flex-wrap items-center gap-1.5 text-sm">
        <Badge variant="secondary">{workRungLabel(rungNo)}</Badge>
        {scopeMark !== null && <Badge variant="secondary">{scopeMark}</Badge>}
        <span className="text-fg-secondary">
          {analogsInContracts(line.analogs_count, contracts)}
          {line.zone !== null && (
            <>
              {" · "}
              <span data-testid="sheet-zone">{ZONE_CAPTION[line.zone]}</span>
            </>
          )}
        </span>
      </div>
      {scopeWhy !== null && (
        <p
          data-testid="zone-scope-why"
          className="rounded-lg border border-border-subtle bg-surface-sunken px-3 py-2 text-[13px] leading-normal text-fg"
        >
          {scopeWhy}
        </p>
      )}
      {nearest !== null && (
        <p
          data-testid="nearest-why"
          className="rounded-lg border border-border-subtle bg-surface-sunken px-3 py-2 text-[13px] leading-normal text-fg"
        >
          {nearest}
        </p>
      )}
      {movedOn !== null && (
        <p
          data-testid="excluded-moved-on"
          className="rounded-lg border border-border-subtle bg-surface-sunken px-3 py-2 text-[13px] leading-normal text-fg"
        >
          {movedOn}
        </p>
      )}
      <TargetCards
        line={line}
        analogs={data.analogs}
        vat={vat}
        canEdit={canEdit}
        busy={put.isPending || del.isPending}
        onChoose={choose}
      />
      {!readOnly && line.lump !== null && (
        <LumpBlock line={line} canEdit={canEdit} vat={vat} />
      )}
      <h4 className="pt-1 text-xs font-semibold uppercase tracking-wide text-fg-secondary">
        {SHEET_SECTION.analogs}
      </h4>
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
        zoneScope={scope}
        ids={ids}
        formLabel={markFormLabel(line.title, line.unit)}
        openHref={openHref}
        onChoose={(analogId) =>
          put.mutate({
            positionItemId: line.position_item_id,
            kind: "analog",
            analogId,
          })
        }
      />
      <ExcludedAnalogs
        items={data.excluded}
        workRung={rungNo}
        vat={vat}
        canEdit={canEdit}
        ids={ids}
        family={line.family}
        openHref={openHref}
      />
    </Section>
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
    <Section title={OTHER_TYPES_COPY.title} testId="sheet-other-types">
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
                {`${typeLabel(item.work_type)} · ${item.contracts}`}
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
      )}
      {tenderType === null && (
        <p data-testid="tender-without-type" className="text-[13px] text-fg-secondary">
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
    </Section>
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
    <Section title={SHEET_SECTION.ladder}>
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
                "flex items-start justify-between gap-3 rounded-md border border-border-subtle px-3 py-2 text-[13.5px]",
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

function Contracts({
  contracts,
  vat,
}: {
  contracts: OurPriceLineView["contracts"];
  vat: VatView;
}) {
  return (
    <Section title={SHEET_SECTION.contracts} testId="sheet-contracts">
      <ul className="space-y-1">
        {contracts.map((c) => {
          const rate = pick(c.rate, vat);
          return (
            <li
              key={c.contract_id}
              data-testid={`contract-${c.contract_id}`}
              data-lower-bound={String(c.is_lower_bound)}
              className={cn(
                "flex items-start justify-between gap-3 rounded-md border border-border-subtle px-3 py-2 text-[13.5px]",
                c.is_lower_bound && "border-info-border bg-info-soft",
                c.ratio !== null && "border-warning-border bg-warning-soft",
              )}
            >
              <span>
                {c.object_title} · {c.year} · {c.rate_class.title}
                <span className="block text-xs text-fg-secondary">
                  {contractNumber(c.number)} · {c.contractor_title}
                </span>
                {(c.is_lower_bound || c.with_this_contractor) && (
                  <span className="mt-0.5 flex flex-wrap gap-1">
                    {c.is_lower_bound && (
                      <Badge variant="outline">{CONTRACT_LOWER_BOUND}</Badge>
                    )}
                    {c.with_this_contractor && (
                      <Badge variant="secondary">
                        {CONTRACT_WITH_CONTRACTOR}
                      </Badge>
                    )}
                  </span>
                )}
                {c.ratio !== null && (
                  <span className="block text-xs text-warning-text">
                    {ratioNote(c.ratio)}
                  </span>
                )}
              </span>
              <span className="tabular-nums">
                {rate === null ? DASH : formatUnitPrice(rate)}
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
    <div className="px-7 pb-5">
      <div
        role="note"
        data-testid="unit-warn"
        className="space-y-1 rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-[13px] leading-normal text-warning-text"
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
