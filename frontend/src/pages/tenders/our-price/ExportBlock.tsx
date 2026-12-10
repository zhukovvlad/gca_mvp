import { useState, type KeyboardEvent } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  apiErrorDetail,
  isFieldRefusal,
  useDeleteAgreed,
  useDeleteComment,
  usePutAgreed,
  usePutComment,
} from "@/services/queries";
import type { AgreedBasis, Decimal, OurPriceLine, OurPriceLineView } from "@/types/domain";

import { formatMoney, formatUnitPrice, pick, priceUnitLabel, type VatView } from "./money";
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

export interface ExportBlockProps {
  tenderId: number;
  roundId: number;
  offerId: number;
  line: OurPriceLine;
  comment: OurPriceLineView["comment"];
  /** Правка решений — только `admin`; у остальных те же значения без полей и кнопок. */
  canEdit: boolean;
  /** `shown` — «Своя ставка» и «Единая» (блок всё равно в ставке КП), `net` — «Без НДС». */
  vatView: VatView;
  /** Ставка КП; `null` — база НДС неизвестна, ввод только нетто. */
  vatRate: Decimal | null;
}

const DASH = "—";

/** Ввод как есть, но без пробелов и с точкой: проверку числа делает сервер. */
const normalizeInput = (text: string) => text.replace(/\s/g, "").replace(/,/g, ".");

/** Число для поля ввода: два знака, без разделителей разрядов. */
const inputText = (value: Decimal) => normalizeInput(formatMoney(value, ""));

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
 * экрана в единой ставке. Состояние (черновики) живёт под ключом строки: открыта другая строка — поле пустое.
 */
export function ExportBlock(props: ExportBlockProps) {
  return <ExportBlockBody key={props.line.position_item_id} {...props} />;
}

/** Черновик «Договорились»: текст и база, в которой он набран (фиксируется при первом изменении поля). */
interface AgreedDraft {
  text: string;
  basis: AgreedBasis;
}

function ExportBlockBody({
  tenderId,
  roundId,
  offerId,
  line,
  comment,
  canEdit,
  vatView,
  vatRate,
}: ExportBlockProps) {
  const positionItemId = line.position_item_id;
  const shownRate = vatView === "shown" ? vatRate : null;
  const basis = shownRate !== null ? "shown" : "net";
  // Файл ставит цену за единицу подрядчика: у системы `line.ours` - ставка ₽/м² объекта, и подписывать
  // её единицей подрядчика нельзя; поэтому справка берёт `file_ours` - то, что уйдёт в книгу.
  const ours = pick(line.file_ours, basis);
  const unit = priceUnitLabel(line.unit);

  const putAgreed = usePutAgreed(tenderId, roundId, offerId);
  const deleteAgreed = useDeleteAgreed(tenderId, roundId, offerId);
  const putComment = usePutComment(tenderId, roundId, offerId);
  const deleteComment = useDeleteComment(tenderId, roundId, offerId);

  const [agreedDraft, setAgreedDraft] = useState<AgreedDraft | null>(null);
  const [agreedError, setAgreedError] = useState<string | null>(null);
  const [commentDraft, setCommentDraft] = useState<string | null>(null);
  const [commentError, setCommentError] = useState<string | null>(null);

  // Решение в ставке КП (`export_agreed`): `agreed` идёт в ставке показа и в блок не попадает.
  const agreedPrice = line.export_agreed === null ? null : pick(line.export_agreed, basis);
  const agreedSaved = agreedPrice === null ? "" : inputText(agreedPrice);
  const agreedText = agreedDraft?.text ?? agreedSaved;
  const agreedValue = normalizeInput(agreedText);
  const agreedBusy = putAgreed.isPending || deleteAgreed.isPending;
  // «Есть правка» — в базе черновика, а не текущего режима: переключение режима черновик не трогает.
  const savedPriceInDraftBasis = agreedDraft === null ? null : pick(line.export_agreed, agreedDraft.basis);
  const savedInDraftBasis = savedPriceInDraftBasis === null ? "" : inputText(savedPriceInDraftBasis);
  // Пустое поле у строки без решения — не правка: удалять нечего.
  const agreedDirty =
    agreedDraft !== null &&
    agreedDraft.text !== savedInDraftBasis &&
    !(agreedValue === "" && line.export_agreed === null);

  const commentSaved = comment.text ?? "";
  const commentText = commentDraft ?? commentSaved;
  const commentDirty = commentDraft !== null && commentDraft !== commentSaved;
  const commentBusy = putComment.isPending || deleteComment.isPending;
  const tag = commentTag(comment);

  const fieldError = (set: (message: string | null) => void) => (error: unknown) => {
    if (isFieldRefusal(error)) set(apiErrorDetail(error) ?? "");
  };

  const saveAgreed = () => {
    if (!agreedDirty || agreedBusy) return;
    const done = {
      onSuccess: () => setAgreedDraft(null),
      onError: fieldError(setAgreedError),
    };
    if (agreedValue === "" || agreedDraft === null) deleteAgreed.mutate({ positionItemId }, done);
    else putAgreed.mutate({ positionItemId, value: agreedValue, basis: agreedDraft.basis }, done);
  };

  const saveComment = () => {
    if (!commentDirty || commentBusy) return;
    putComment.mutate(
      { positionItemId, text: commentText },
      { onSuccess: () => setCommentDraft(null), onError: fieldError(setCommentError) }
    );
  };

  const toTemplate = () => {
    deleteComment.mutate(
      { positionItemId },
      { onSuccess: () => setCommentDraft(null), onError: fieldError(setCommentError) }
    );
  };

  const onAgreedKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    saveAgreed();
  };

  // Подпись поля называет базу черновика, пока он есть; иначе — базу блока.
  const captionBasis = agreedDraft?.basis ?? basis;
  const agreedCaption = agreedLabel(
    line.unit,
    captionBasis === "shown" && vatRate !== null ? vatShownLabel(vatRate) : VAT_NET_LABEL
  );

  // В файл идёт договорённое число, если оно есть, иначе наша расценка; источник называет, откуда оно.
  const fileNumber = agreedPrice ?? ours;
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
    <div data-testid="export-block" className="space-y-4 text-sm">
      <div className="space-y-1.5">
        <p>
          <span data-testid="export-ours" className="font-mono text-2xl font-semibold tabular-nums">
            {fileNumber === null ? DASH : formatUnitPrice(fileNumber)}
            <span className="ml-1.5 font-sans text-sm font-normal text-fg-secondary">{unit}</span>
            <span data-testid="export-ours-vat" className="ml-1.5 font-sans text-sm font-normal text-fg-secondary">
              {exportAmountVatLabel(basis, vatRate)}
            </span>
          </span>
        </p>
        <p data-testid="export-source" className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary" className="h-auto whitespace-normal py-0.5">
            {source}
          </Badge>
          {sourceNote !== null && <span className="text-xs text-fg-secondary">{sourceNote}</span>}
        </p>
        {referenceSource !== null && (
          <p data-testid="export-reference-source" className="text-xs text-fg-secondary">
            {referenceSource}
          </p>
        )}
      </div>

      <div className="space-y-1">
        {canEdit ? (
          <>
            <Label htmlFor="agreed-input">{agreedCaption}</Label>
            <div className="flex items-start gap-2">
              <Input
                id="agreed-input"
                inputMode="decimal"
                autoComplete="off"
                value={agreedText}
                placeholder={AGREED_PLACEHOLDER}
                aria-invalid={agreedError !== null || undefined}
                onChange={(event) => {
                  // База черновика — база блока в момент первого изменения поля; дальше она не меняется.
                  const text = event.target.value;
                  setAgreedDraft((draft) => ({ text, basis: draft?.basis ?? basis }));
                  setAgreedError(null);
                }}
                onKeyDown={onAgreedKey}
              />
              <Button type="button" data-testid="agreed-save" disabled={!agreedDirty || agreedBusy} onClick={saveAgreed}>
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
            <p className="text-fg-secondary">{agreedCaption}</p>
            <p data-testid="agreed-value" className="font-mono tabular-nums">
              {agreedPrice === null ? AGREED_PLACEHOLDER : formatUnitPrice(agreedPrice)}
            </p>
          </>
        )}
        <p className="text-xs text-fg-secondary">{AGREED_HINT}</p>
      </div>

      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-baseline gap-2">
            {canEdit ? <Label htmlFor="comment-input">{COMMENT_LABEL}</Label> : <span>{COMMENT_LABEL}</span>}
            {tag !== null && (
              <span data-testid="comment-tag" className="text-xs text-fg-secondary">
                {tag}
              </span>
            )}
          </span>
          {canEdit && comment.kind === "custom" && (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0 text-xs"
              title={comment.template_text ?? COMMENT_NO_TEMPLATE_HINT}
              disabled={commentBusy}
              onClick={toTemplate}
            >
              {COMMENT_TO_TEMPLATE}
            </Button>
          )}
        </div>
        {canEdit ? (
          <>
            <Textarea
              id="comment-input"
              value={commentText}
              placeholder={COMMENT_PLACEHOLDER}
              aria-invalid={commentError !== null || undefined}
              onChange={(event) => {
                setCommentDraft(event.target.value);
                setCommentError(null);
              }}
            />
            {commentError !== null && (
              <p role="alert" data-testid="comment-error" className="text-xs text-danger-text">
                {commentError}
              </p>
            )}
            <Button type="button" data-testid="comment-save" disabled={!commentDirty || commentBusy} onClick={saveComment}>
              {SAVE_LABEL}
            </Button>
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
