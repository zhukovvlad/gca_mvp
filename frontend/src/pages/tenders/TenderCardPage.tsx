import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { isAxiosError } from "axios";
import { Plus } from "lucide-react";

import { BiddingScheme } from "@/components/tenders/BiddingScheme";
import { BiddingTable } from "@/components/tenders/BiddingTable";
import { defaultVatView, type VatView } from "@/components/tenders/biddingModel";
import { RoundFile } from "@/components/tenders/RoundFile";
import * as copy from "@/components/tenders/tenderCopy";
import { TenderFormDialog } from "@/components/tenders/TenderFormDialog";
import { TenderHeader } from "@/components/tenders/TenderHeader";
import { TenderVerdict } from "@/components/tenders/TenderVerdict";
import { UnallocatedSheet } from "@/components/tenders/UnallocatedSheet";
import { Breadcrumbs } from "@/components/ui-domain/Breadcrumbs";
import { EmptyState } from "@/components/ui-domain/EmptyState";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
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
import { useCurrentUser } from "@/hooks/useAuth";
import { cardUnit } from "@/lib/moneyUnit";
import { URL_WRITE } from "@/lib/urlParams";
import { RECALC_LABEL } from "@/pages/tenders/our-price/ourPriceCopy";
import { RecalcOverlay } from "@/pages/tenders/our-price/RecalcOverlay";
import {
  useCreateRound,
  useDeleteTender,
  useTender,
  useTenderOurClass,
} from "@/services/queries";
import type { TenderCard } from "@/types/domain";

/**
 * Карточка тендера: шапка, вывод о победителе, таблица торга со схемой и «Файл этапа» выбранного этапа.
 *
 * Выбранный раунд живёт в `?round=` (спека §2.14): по умолчанию — последний по
 * `stage_no`, потому что это этап, который обычно интересует сразу после
 * открытия карточки. Смена этапа переписывает адрес — ссылку на конкретный
 * этап можно передать коллеге.
 */
export default function TenderCardPage() {
  const { tenderId } = useParams();
  const id = tenderId ? Number(tenderId) : undefined;
  const [params, setParams] = useSearchParams();
  const { data: user } = useCurrentUser();
  const isAdmin = user?.role === "admin";
  const navigate = useNavigate();

  const [editOpen, setEditOpen] = useState(false);
  const [roundFormOpen, setRoundFormOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  // Выбор предложений для свода по этапам (спека свода §2.1, задача 7):
  // сметы РОВНО одного участника, отсюда и `Set` — порядок выбора неважен.
  const [selectedOfferIds, setSelectedOfferIds] = useState<ReadonlySet<number>>(new Set());

  const cardQ = useTender(id);
  const card = cardQ.data;
  // Наш договор грузится отдельно: таблица его не ждёт.
  const ourQ = useTenderOurClass(id);
  const filePanel = useRef<HTMLDivElement>(null);
  // Раскрытие «Файла этапа» переживает смену этапа.
  const [fileOpen, setFileOpen] = useState(false);

  // Сверка выбора с картой при каждом её обновлении (находка финального
  // ревью, fix round 3): выбор — это id предложений в состоянии СТРАНИЦЫ, и
  // ничто раньше не сверяло их с перезагруженной картой. Перезалив файла
  // раунда меняет offer_id/estimate_id его ячеек; id из выбора, который
  // больше не называет ячейку с обоими полями разом, отовсюду исчез — и
  // участник по нему больше не находится (`selectedParticipant` ниже вернул
  // бы `undefined`), из-за чего КАЖДАЯ плитка на решётke вычисляла бы себя
  // «чужой» и решётка блокировалась целиком, а кнопка свода вела бы на адрес,
  // который сервер отказал бы кодом «у предложения нет сметы».
  //
  // Снимаются ТОЛЬКО устаревшие id, не весь выбор — так второй, ещё живой
  // выбор того же участника не пропадает зря. Приём — синхронная
  // корректировка состояния в теле рендера (тот же, что у `TenderDeleteDialog`
  // ниже, где он подробно обоснован через `react-hooks/set-state-in-effect`),
  // а не `useEffect`: `card` — новый объект при каждом успешном рефетче
  // (react-query не сохраняет ссылку, если данные изменились), поэтому
  // сравнение с «последней увиденной» картой ловит именно момент обновления.
  const [reconciledCard, setReconciledCard] = useState(card);
  if (card !== reconciledCard) {
    setReconciledCard(card);
    const liveOfferIds = new Set(
      (card?.cells ?? [])
        .filter((c) => c.offer_id !== null && c.estimate_id !== null)
        .map((c) => c.offer_id as number)
    );
    setSelectedOfferIds((prev) => {
      const next = new Set([...prev].filter((id) => liveOfferIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }

  const rounds = card?.rounds ?? [];
  // `rounds.length + 1` коллизирует, если удалён средний раунд (этапы [1, 3] →
  // формула снова предложит 3, сервер откажет 409, и диалог зациклится: ручного
  // ввода номера этапа у него нет). Берём максимум по факту, а не по счётчику.
  const nextStageNo = rounds.length === 0 ? 1 : Math.max(...rounds.map((r) => r.stage_no)) + 1;
  const fromUrl = params.get("round") ? Number(params.get("round")) : undefined;
  const selected = rounds.find((r) => r.id === fromUrl) ?? rounds.at(-1);

  function selectRound(roundId: number) {
    const next = new URLSearchParams(params);
    next.set("round", String(roundId));
    setParams(next, { flushSync: true });
  }

  // Sheet этапного разноса «Нераспределённого» (спека этапного разноса §2.7):
  // параметр читается И ВАЛИДИРУЕТСЯ — принимается только раунд ТЕКУЩЕЙ
  // карточки, у которого счётчик НЕ `null`. Ноль — годное значение и раунд с
  // нулём принимается: снять ошибочное решение с полностью разнесённого этапа
  // больше неоткуда (§2.7). Чужой или устаревший id
  // не запускает запрос вовсе (`round` в GET-хук уходит `undefined`,
  // `enabled` гасит его). Открытие/закрытие правят ТОЛЬКО `?unallocated=` —
  // остальные параметры (`?round=` и любые будущие) копируются как есть.
  const unallocatedParam = params.get("unallocated");
  const unallocatedRound =
    unallocatedParam === null
      ? undefined
      : rounds.find((r) => r.id === Number(unallocatedParam) && r.unallocated_pending_sections !== null);

  function openUnallocated(roundId: number) {
    const next = new URLSearchParams(params);
    next.set("unallocated", String(roundId));
    setParams(next, { flushSync: true });
  }

  function closeUnallocated() {
    const next = new URLSearchParams(params);
    next.delete("unallocated");
    setParams(next, { flushSync: true });
  }

  // Находка ревью задачи 12 (D): фоновый рефетч карточки может обнулить
  // счётчик УЖЕ открытого раунда — его offer-сметы пропали (например, этап
  // остался без единого участника). Тогда `unallocatedRound` выше становится
  // `undefined`, и проп `open` у `UnallocatedSheet` падает в `false` КАК ПРОП
  // — у контролируемого диалога это не пользовательское закрытие, и колбэк
  // `onOpenChange` НЕ зовётся (симметричный путь — 404 «раунд/сметы больше
  // недоступны» — Sheet замыкает сам, см. `handleRoundGone` в
  // `UnallocatedSheet.tsx`; здесь это же самое, только причина обнаружена
  // снаружи, самим Sheet'ом не видна). Без этого эффекта мёртвый
  // `?unallocated=` остался бы в адресе навсегда.
  //
  // Эффект, а не правка состояния в теле рендера (тем приёмом, что
  // `reconciledCard`/`renderedTenderId` в этом файле): та правка годится для
  // СОБСТВЕННОГО состояния компонента, а `setParams` — это навигация роутера,
  // внешняя по отношению к текущему рендеру. По этому же образцу уже правит
  // адрес `ComparePage.tsx` (`target_month`/`single_rate`) — `useEffect` с
  // `{ replace: true }`, чтобы автокоррекция не плодила лишние записи истории.
  //
  // Не бороться с пользователем во время загрузки: `cardQ.isPending` гасит
  // эффект целиком — пока карточка не пришла, `rounds` пуст по построению
  // (`card?.rounds ?? []`), и `unallocatedRound` был бы `undefined` НЕ ПОТОМУ,
  // что раунд действительно недоступен, а потому, что карта ещё не загрузилась;
  // выйти раньше здесь обязательно, иначе первый же рендер с валидным
  // `?unallocated=` стёр бы параметр раньше, чем карточка успела бы его
  // подтвердить.
  useEffect(() => {
    if (cardQ.isPending) return;
    if (unallocatedParam !== null && unallocatedRound === undefined) {
      const next = new URLSearchParams(params);
      next.delete("unallocated");
      setParams(next, { replace: true });
    }
  }, [cardQ.isPending, unallocatedParam, unallocatedRound, params, setParams]);

  /** Свод строится по одному участнику: отметка у другого начинает выбор заново. */
  function toggleOffer(offerId: number) {
    const owner = (id: number) => card?.cells.find((c) => c.offer_id === id)?.package_id;
    setSelectedOfferIds((prev) => {
      const next = new Set([...prev].filter((id) => owner(id) === owner(offerId)));
      if (next.has(offerId)) next.delete(offerId);
      else next.add(offerId);
      return next;
    });
  }

  function selectParticipant(packageId: number) {
    const own = (card?.cells ?? [])
      .filter((c) => c.package_id === packageId && c.offer_id !== null && c.estimate_id !== null)
      .map((c) => c.offer_id as number);
    // Повторный клик по участнику, у которого уже выбраны все сметы, снимает
    // выбор целиком — тот же toggle, что у отдельной плитки, но пакетом.
    setSelectedOfferIds((prev) => (own.length > 0 && own.every((id) => prev.has(id)) ? new Set() : new Set(own)));
  }

  function openFile(roundId: number) {
    selectRound(roundId);
    setFileOpen(true);
    filePanel.current?.scrollIntoView({ block: "center" });
  }

  const vatParam = params.get("vat");
  const schemeOff = params.get("scheme") === "off";

  function toggleScheme() {
    const next = new URLSearchParams(params);
    if (schemeOff) next.delete("scheme");
    else next.set("scheme", "off");
    setParams(next, URL_WRITE);
  }

  function setView(view: VatView) {
    const next = new URLSearchParams(params);
    next.set("vat", view);
    setParams(next, URL_WRITE);
  }

  if (cardQ.isPending) {
    return (
      <div className="container-wide grid gap-4 pt-5 pb-12" aria-busy="true" aria-label={copy.LOADING}>
        <Skeleton className="h-4 w-[180px]" />
        <Skeleton className="h-[30px] w-[420px]" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-[330px] w-full" />
      </div>
    );
  }

  if (!card) {
    // «Не найден» и «не ответил» — разные состояния: второе лечится повтором.
    const missing = isAxiosError(cardQ.error) && cardQ.error.response?.status === 404;
    return (
      <div className="container-wide pt-3.5 pb-12">
        <Breadcrumbs items={[{ label: copy.BREADCRUMB_TENDERS, to: "/tenders" }, { label: "" }]} />
        {missing ? (
          <EmptyState
            title={copy.NOT_FOUND_TITLE}
            description={copy.NOT_FOUND_TEXT}
            action={
              <Link to="/tenders" className={buttonVariants({ variant: "outline" })}>
                {copy.TO_LIST}
              </Link>
            }
          />
        ) : (
          <EmptyState
            title={copy.LOAD_FAILED_TITLE}
            description={copy.LOAD_FAILED_TEXT}
            action={<Button onClick={() => void cardQ.refetch()}>{copy.RETRY}</Button>}
          />
        )}
      </div>
    );
  }

  const view: VatView = vatParam === "net" || vatParam === "gross" ? vatParam : defaultVatView(card);
  const unit = cardUnit(card.cells.flatMap((c) => [c.kp_total?.shown ?? null, c.total_including_vat]));

  // При одном этапе линию вести не между чем: нет ни схемы, ни кнопки.
  const hasScheme = rounds.length > 1;

  return (
    <div className="kp-screen container-wide pt-3.5 pb-12 tabular-nums">
      <Breadcrumbs
        items={[
          { label: copy.BREADCRUMB_TENDERS, to: "/tenders" },
          { label: `${card.tender_number} · ${card.object_title}` },
        ]}
      />
      <TenderHeader
        card={card}
        isAdmin={isAdmin}
        onNewRound={() => setRoundFormOpen(true)}
        onEdit={() => setEditOpen(true)}
        onDelete={() => setDeleteOpen(true)}
      />

      {rounds.length === 0 ? (
        <section className="mt-3 grid justify-items-start gap-2.5 rounded-lg border border-border-subtle bg-surface px-7 py-11">
          <h2 className="text-[19px] font-semibold text-fg">{copy.EMPTY_TITLE}</h2>
          <p className="max-w-[60ch] text-fg-secondary">{copy.EMPTY_TEXT}</p>
          {isAdmin && (
            <Button className="rounded-md px-3" onClick={() => setRoundFormOpen(true)}>
              <Plus aria-hidden />
              {copy.CREATE_FIRST_ROUND}
            </Button>
          )}
        </section>
      ) : (
        <RecalcOverlay active={ourQ.isFetching && ourQ.data !== undefined} label={RECALC_LABEL}>
          <TenderVerdict card={card} view={view} unit={unit} our={ourQ.data} ourPending={ourQ.isPending} />
          <BiddingTable
            card={card}
            view={view}
            onViewChange={setView}
            unit={unit}
            our={ourQ.data}
            ourFailed={ourQ.isError}
            onRetryOur={() => void ourQ.refetch()}
            selectedRoundId={selected?.id}
            onSelectRound={selectRound}
            onOpenFile={openFile}
            onOpenUnallocated={openUnallocated}
            selectedOfferIds={selectedOfferIds}
            onToggleOffer={toggleOffer}
            onSelectParticipant={selectParticipant}
            onClearSelection={() => setSelectedOfferIds(new Set())}
            onToggleScheme={hasScheme ? toggleScheme : undefined}
            schemeRow={
              hasScheme && !schemeOff
                ? (columns, hover) => (
                    <BiddingScheme card={card} our={ourQ.data} view={view} unit={unit} columns={columns} hover={hover} />
                  )
                : undefined
            }
          />
        </RecalcOverlay>
      )}

      {selected && (
        <div ref={filePanel}>
          {/* `key` обязателен: панель читает последнее задание этапа один раз, при монтировании. */}
          <RoundFile
            key={selected.id}
            card={card}
            round={selected}
            view={view}
            unit={unit}
            open={fileOpen}
            onOpenChange={setFileOpen}
          />
        </div>
      )}

      <TenderFormDialog open={editOpen} onOpenChange={setEditOpen} tender={card} />
      {roundFormOpen && (
        <NewRoundDialog tenderId={card.id} nextStageNo={nextStageNo} onOpenChange={setRoundFormOpen} />
      )}
      <UnallocatedSheet
        tenderId={card.id}
        round={unallocatedRound}
        open={unallocatedRound !== undefined}
        onOpenChange={(open) => {
          if (!open) closeUnallocated();
        }}
      />
      <TenderDeleteDialog
        tender={deleteOpen ? card : null}
        onOpenChange={() => setDeleteOpen(false)}
        onDeleted={() => navigate("/tenders")}
      />
    </div>
  );
}

/**
 * Новый этап: номер (`stage_no`) назначается автоматически — следующий по
 * порядку, без ручного ввода (иначе можно было бы завести дубликат или дыру
 * в нумерации, а сервер такой номер всё равно бы отверг).
 */
function NewRoundDialog({
  tenderId,
  nextStageNo,
  onOpenChange,
}: {
  tenderId: number;
  nextStageNo: number;
  onOpenChange: (open: boolean) => void;
}) {
  const [label, setLabel] = useState("");
  const [heldOn, setHeldOn] = useState("");
  const create = useCreateRound();

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    try {
      await create.mutateAsync({
        tenderId,
        input: { stage_no: nextStageNo, label: label.trim() || null, held_on: heldOn || null },
      });
      onOpenChange(false);
    } catch {
      // Причина уже в тосте (`toastApiError`); диалог оставляем открытым.
    }
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Новый этап</DialogTitle>
          <DialogDescription>
            Этап {nextStageNo} — следующий по порядку; номер назначается автоматически.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="round-label">Название этапа</Label>
            <Input id="round-label" value={label} onChange={(e) => setLabel(e.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="round-held-on">Дата проведения</Label>
            <Input
              id="round-held-on"
              type="date"
              value={heldOn}
              onChange={(e) => setHeldOn(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Отмена
            </Button>
            <Button type="submit" disabled={create.isPending}>
              Создать этап
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Удаление тендера целиком — тем же приёмом, что `ContractDeleteDialog`:
 * кнопка разблокируется только точным вводом номера тендера, операция
 * необратима.
 */
function TenderDeleteDialog({
  tender,
  onOpenChange,
  onDeleted,
}: {
  tender: TenderCard | null;
  onOpenChange: (open: boolean) => void;
  onDeleted?: () => void;
}) {
  const [typed, setTyped] = useState("");
  const remove = useDeleteTender();

  // Сброс поля при смене тендера — БЕЗ `useEffect`, тем же приёмом, что
  // `ContractDeleteDialog` (react-hooks/set-state-in-effect запрещает именно
  // подгонку состояния под проп в эффекте; этот путь — синхронная корректировка
  // в теле рендера, официально документированный паттерн).
  const [renderedTenderId, setRenderedTenderId] = useState(tender?.id);
  if (renderedTenderId !== tender?.id) {
    setRenderedTenderId(tender?.id);
    setTyped("");
  }

  const confirmed = tender !== null && typed === tender.tender_number;

  return (
    <AlertDialog open={tender !== null} onOpenChange={(open) => !open && onOpenChange(false)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Удалить тендер «{tender?.tender_number}»?</AlertDialogTitle>
          <AlertDialogDescription>
            Вместе с тендером будут удалены все этапы, сметы участников, история загрузок и
            файлы. Действие необратимо: восстановить их из приложения будет нельзя.
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-2">
          <Label htmlFor="confirm-tender-number">Введите номер тендера, чтобы подтвердить</Label>
          <Input
            id="confirm-tender-number"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
          />
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel render={<Button variant="outline">Отмена</Button>} />
          <AlertDialogAction
            render={
              <Button
                variant="destructive"
                disabled={!confirmed || remove.isPending}
                onClick={() => {
                  if (!tender || !confirmed) return;
                  remove.mutate(tender.id, {
                    onSuccess: () => {
                      onOpenChange(false);
                      onDeleted?.();
                    },
                  });
                }}
              >
                Удалить тендер
              </Button>
            }
          />
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
