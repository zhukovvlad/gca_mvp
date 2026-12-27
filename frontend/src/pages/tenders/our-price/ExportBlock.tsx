import { useEffect, useRef, type KeyboardEvent } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { Decimal, OurPriceLine, OurPriceLineView } from "@/types/domain";

import { dirtyFields, inputText } from "./lineDrafts";
import { formatUnitPrice, pick, priceUnitLabel, type VatView } from "./money";
import {
  AGREED_HINT,
  AGREED_PLACEHOLDER,
  agreedLabel,
  COMMENT_LABEL,
  COMMENT_NO_TEMPLATE_HINT,
  COMMENT_PLACEHOLDER,
  COMMENT_TAG,
  COMMENT_TAG_EMPTY,
  COMMENT_TO_TEMPLATE,
  EXPORT_GOES_LEAD,
  EXPORT_NOTHING_NOTE,
  EXPORT_OURS_NOTE,
  EXPORT_SOURCE,
  exportAmountVatLabel,
  REF_TARGET,
  refExportSource,
  SAVE_LABEL,
  TARGET_CARD,
  VAT_NET_LABEL,
  vatShownLabel,
} from "./ourPriceCopy";
import type { LineDrafts } from "./useLineDrafts";

export interface ExportBlockProps {
  tenderId: number;
  roundId: number;
  offerId: number;
  line: OurPriceLine;
  comment: OurPriceLineView["comment"];
  /** Когда получены `line` и `comment`: чтение старше записи не возвращает прежнее сохранённое. */
  readAt: number;
  /** Правка решений — только `admin`; у остальных те же значения без полей и кнопок. */
  canEdit: boolean;
  /** `shown` — «Своя ставка» и «Единая» (блок всё равно в ставке КП), `net` — «Без НДС». */
  vatView: VatView;
  /** Ставка КП; `null` — база НДС неизвестна, ввод только нетто. */
  vatRate: Decimal | null;
  /** Черновики и запись открытой строки: живут у владельца панели, переживают смену её вида. */
  drafts: LineDrafts;
}

const DASH = "—";

function commentTag(comment: OurPriceLineView["comment"]): string | null {
  if (comment.kind === null) return null;
  if (comment.kind === "template") return COMMENT_TAG.template;
  return comment.text === "" ? COMMENT_TAG_EMPTY : COMMENT_TAG.custom;
}

/** Подпись цели в источнике числа: действующий выбор человека, иначе самая низкая. */
function targetLabel(line: OurPriceLine): string {
  const choice = line.choice;
  if (choice === null || !choice.active) return TARGET_CARD.lowest;
  if (choice.kind === "reference") return REF_TARGET.origin[choice.origin ?? "search"];
  return choice.kind === "analog" ? TARGET_CARD.pinned : TARGET_CARD[choice.kind];
}

/**
 * Блок «В файл подрядчику» (спека 4б §2.14, упрощения каталога §2.11): крупно число, которое уйдёт в
 * выгрузку, и откуда оно, затем «Договорились» и комментарий для подрядчика. Сохранение — явной
 * кнопкой; отказ уровня поля стоит у поля, а не тостом. Цель выбирается карточками в разделе «Сравнение».
 *
 * Блок всегда в ставке КП (спека tender-controls §3.4): файл подрядчику ставки показа не знает, поэтому
 * источники цифр — `file_ours`, `export_agreed`, `export_nominal`, `export_kp_unit_nominal`, а не поля
 * экрана в единой ставке. Черновик виден только своей строке: открыта другая — поле пустое.
 */
export function ExportBlock({
  line,
  comment,
  readAt,
  canEdit,
  vatView,
  vatRate,
  drafts,
}: ExportBlockProps) {
  const positionItemId = line.position_item_id;
  const shownRate = vatView === "shown" ? vatRate : null;
  const basis = shownRate !== null ? "shown" : "net";
  // Файл ставит цену за единицу подрядчика: у системы `line.ours` - ставка ₽/м² объекта, и подписывать
  // её единицей подрядчика нельзя; поэтому справка берёт `file_ours` - то, что уйдёт в книгу.
  const ours = pick(line.file_ours, basis);
  const unit = priceUnitLabel(line.unit);

  const draft = drafts.draft?.positionItemId === positionItemId ? drafts.draft : null;
  const agreedError = drafts.errors.agreed ?? null;
  const commentError = drafts.errors.comment ?? null;

  // Решение в ставке КП (`export_agreed`): `agreed` идёт в ставке показа и в блок не попадает.
  const agreedPrice = line.export_agreed === null ? null : pick(line.export_agreed, basis);
  const agreedSaved = agreedPrice === null ? "" : inputText(agreedPrice);
  const agreedText = draft?.agreed?.text ?? agreedSaved;
  const commentSaved = comment.text ?? "";
  const commentText = draft?.comment ?? commentSaved;
  const saved = drafts.known({ agreed: line.export_agreed, comment: commentSaved }, readAt);
  const dirty = dirtyFields(draft === null ? null : { ...draft, saved });
  const agreedDirty = dirty.includes("agreed");
  const commentDirty = dirty.includes("comment");
  const agreedBusy = drafts.busy.agreed === true;
  const commentBusy = drafts.busy.comment === true;
  const tag = commentTag(comment);

  const { sync, focusField, focusDone } = drafts;
  const hasAgreed = saved.agreed !== null;
  const savedNet = saved.agreed?.net ?? null;
  const savedShown = saved.agreed?.shown ?? null;
  useEffect(() => {
    const agreed = hasAgreed ? { net: savedNet, shown: savedShown } : null;
    sync(positionItemId, { agreed, comment: saved.comment });
  }, [sync, positionItemId, hasAgreed, savedNet, savedShown, saved.comment]);

  const agreedRef = useRef<HTMLInputElement>(null);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const field = focusField === "agreed" ? agreedRef.current : focusField === "comment" ? commentRef.current : null;
    if (field === null) return;
    field.focus();
    focusDone();
  }, [focusField, focusDone]);

  const saveAgreed = () => {
    if (!agreedDirty || agreedBusy) return;
    void drafts.save(["agreed"]);
  };

  const saveComment = () => {
    if (!commentDirty || commentBusy) return;
    void drafts.save(["comment"]);
  };

  const onAgreedKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    saveAgreed();
  };

  // Подпись поля называет базу черновика, пока он есть; иначе — базу блока.
  const captionBasis = draft?.agreed?.basis ?? basis;
  const agreedCaption = agreedLabel(
    line.unit,
    captionBasis === "shown" && vatRate !== null ? vatShownLabel(vatRate) : VAT_NET_LABEL
  );

  // В файл идёт договорённое число, если оно есть, иначе наша расценка; источник называет, откуда оно.
  // Книга получает цену в ставке КП: пока сервер её знает, строка называет её при любом положении экрана.
  const withVat = vatRate === null ? null : pick(line.export_agreed ?? line.file_ours, "shown");
  const fileNumber = withVat ?? agreedPrice ?? ours;
  const fileBasis = withVat === null ? "net" : "shown";
  const source =
    line.export_agreed !== null
      ? line.file_ours !== null
        ? EXPORT_SOURCE.agreedOverTarget
        : EXPORT_SOURCE.agreedManual
      : ours === null
        ? EXPORT_SOURCE.nothing
        : line.kind === "work"
          ? EXPORT_SOURCE.target(targetLabel(line))
          : EXPORT_SOURCE.ours;
  // Справочная цель: «Источник» файла называет договор, раздел и пересчёт (спека §2.15).
  const reference = line.choice !== null && line.choice.active && line.choice.kind === "reference" ? line.choice : null;
  const refRow = reference?.reference ?? null;
  const quoted = refRow === null ? null : pick(refRow.export_nominal, basis);
  // Как в файле (`price_in_kp_unit(номинал, N)`): номинал ÷ точное N, а не цена после инфляции.
  const convertedPrice = refRow === null ? null : pick(refRow.export_kp_unit_nominal, basis);
  const vatLabel = shownRate !== null ? vatShownLabel(shownRate) : VAT_NET_LABEL;
  const referenceSource =
    line.export_agreed !== null || reference === null || refRow === null
      ? null
      : refExportSource({
          object: refRow.contract.object_title,
          number: refRow.contract.number,
          year: refRow.contract.year,
          path:
            refRow.chapter_paths.length === 0 ? null : refRow.chapter_paths[0].map((step) => step.title).join(" → "),
          quote: quoted === null ? null : formatUnitPrice(quoted),
          unit: refRow.unit,
          vat: vatLabel,
          conversion:
            reference.conversion == null
              ? null
              : {
                  factorShown: reference.conversion.factor_shown,
                  basis: reference.conversion.basis,
                  kpUnit: line.unit,
                  converted: convertedPrice === null ? null : formatUnitPrice(convertedPrice),
                },
        });
  const sourceNote = line.export_agreed !== null ? null : ours === null ? EXPORT_NOTHING_NOTE : EXPORT_OURS_NOTE;

  return (
    <div data-testid="export-block" className="text-sm">
      <p
        data-testid="export-goes"
        className="text-sm leading-[1.5] text-fg-secondary"
        title={ours === null ? undefined : (sourceNote ?? undefined)}
      >
        {fileNumber !== null && `${EXPORT_GOES_LEAD} `}
        <span data-testid="export-ours">
          <b className="font-semibold text-fg tabular-nums">{fileNumber === null ? DASH : formatUnitPrice(fileNumber)}</b>{" "}
          {unit}
        </span>{" "}
        <span data-testid="export-ours-vat">{exportAmountVatLabel(fileBasis, vatRate)}</span>
        {", "}
        <span data-testid="export-source">
          {source}
        </span>
      </p>
      {ours === null && sourceNote !== null && <p className="text-sm text-fg-secondary">{sourceNote}</p>}
      {referenceSource !== null && (
        <p data-testid="export-reference-source" className="mt-1 text-sm text-fg-secondary">
          {referenceSource}
        </p>
      )}

      <div className="mt-2.5 space-y-1">
        {canEdit ? (
          <>
            <Label htmlFor="agreed-input" className="font-normal" title={AGREED_HINT}>
              {agreedCaption}
            </Label>
            <div className="flex items-start gap-2">
              <Input
                ref={agreedRef}
                id="agreed-input"
                title={AGREED_HINT}
                inputMode="decimal"
                autoComplete="off"
                value={agreedText}
                placeholder={AGREED_PLACEHOLDER}
                aria-invalid={agreedError !== null || undefined}
                // База черновика — база блока в момент первого изменения поля; дальше она не меняется.
                onChange={(event) => drafts.setAgreed(positionItemId, saved, event.target.value, basis)}
                onKeyDown={onAgreedKey}
              />
              <Button type="button" variant="outline" data-testid="agreed-save" disabled={!agreedDirty || agreedBusy} onClick={saveAgreed}>
                {SAVE_LABEL}
              </Button>
            </div>
            {agreedError !== null && (
              <p role="alert" data-testid="agreed-error" className="text-xs text-danger-text">
                {agreedError}
              </p>
            )}
          </>
        ) : (
          <>
            <p className="text-fg-secondary" title={AGREED_HINT}>
              {agreedCaption}
            </p>
            <p data-testid="agreed-value" className="tabular-nums">
              {agreedPrice === null ? AGREED_PLACEHOLDER : formatUnitPrice(agreedPrice)}
            </p>
          </>
        )}
      </div>

      <div className="mt-3 space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {canEdit ? (
            <Label htmlFor="comment-input" className="font-normal">
              {COMMENT_LABEL}
            </Label>
          ) : (
            <span>{COMMENT_LABEL}</span>
          )}
          {tag !== null && (
            <Badge variant="secondary" data-testid="comment-tag">
              {tag}
            </Badge>
          )}
        </div>
        {canEdit ? (
          <>
            <Textarea
              ref={commentRef}
              id="comment-input"
              className="min-h-[84px]"
              value={commentText}
              placeholder={COMMENT_PLACEHOLDER}
              aria-invalid={commentError !== null || undefined}
              onChange={(event) => drafts.setComment(positionItemId, saved, event.target.value)}
            />
            {commentError !== null && (
              <p role="alert" data-testid="comment-error" className="text-xs text-danger-text">
                {commentError}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3 pt-0.5">
              <Button
                type="button"
                variant="outline"
                data-testid="comment-save"
                disabled={!commentDirty || commentBusy}
                onClick={saveComment}
              >
                {SAVE_LABEL}
              </Button>
              {comment.kind === "custom" && (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto p-0 text-sm"
                  title={comment.template_text ?? COMMENT_NO_TEMPLATE_HINT}
                  disabled={commentBusy}
                  onClick={() => drafts.toTemplate(positionItemId)}
                >
                  {COMMENT_TO_TEMPLATE}
                </Button>
              )}
            </div>
          </>
        ) : (
          <p data-testid="comment-text" className="whitespace-pre-wrap">
            {commentSaved === "" ? COMMENT_PLACEHOLDER : commentSaved}
          </p>
        )}
      </div>
    </div>
  );
}
