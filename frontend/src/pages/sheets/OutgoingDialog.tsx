import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { X } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCurrentUser } from "@/hooks/useAuth";
import {
  apiErrorCode,
  useChangeSheetOutgoing,
  useReleaseSheetWord,
  useSendSheetToModel,
  useSheetOutgoing,
} from "@/services/queries";
import { RecalcOverlay } from "@/pages/tenders/our-price/RecalcOverlay";
import type { SheetCheck, SheetOutgoing, SheetOutgoingChange } from "@/types/sheets";

import { ROW_GRID, RowText } from "./OutgoingText";
import { UnfamiliarWords } from "./UnfamiliarWords";
import { outgoingView } from "./outgoingModel";
import { MASK_SOURCE, NO_CUSTOMER_NAMES, entryText, marksText, partsText, rowsWord, usdText } from "./sheetCopy";
import { afterAction, currentWord, visibleWords, wordSections, type WordItem } from "./wordsModel";

const LIST_ITEM = "border-b border-border-subtle px-3.5 py-2.5 sm:px-5";
/** Строки вне экрана браузер не раскладывает: текст бывает в 1 500 строк. */
const TEXT_ITEM = "border-b border-border-subtle px-3.5 py-1.5 [content-visibility:auto] [contain-intrinsic-size:auto_40px] sm:px-5";
const Nothing = ({ children }: { children: ReactNode }) => <p className="px-5 py-7 text-fg-secondary">{children}</p>;

interface Actions {
  change: (change: Omit<SheetOutgoingChange, "revision">, onDone?: () => void) => void;
  busy: boolean;
}

function WholeText({ view, actions }: { view: ReturnType<typeof outgoingView>; actions: Actions }) {
  const [search, setSearch] = useState("");
  const [word, setWord] = useState("");
  const query = useDeferredValue(search.trim().toLowerCase());
  const blocks = view.sent
    .map(({ part, rows }) => ({
      part,
      rows: query
        ? rows.filter((r) => `${r.number} ${r.title} ${r.comment}`.toLowerCase().includes(query))
        : rows,
    }))
    .filter((b) => b.rows.length > 0);

  return (
    <>
      <div className="flex flex-wrap gap-2 border-b border-border-subtle px-3.5 py-2.5 sm:px-5">
        <Input
          type="search"
          aria-label="Найти в тексте"
          placeholder="Найти в тексте"
          className="w-full bg-surface sm:w-64"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <form
          className="flex min-w-0 flex-1 gap-2 sm:justify-end"
          onSubmit={(e) => {
            e.preventDefault();
            const value = word.trim();
            if (value && !actions.busy) actions.change({ hide: [value] }, () => setWord(""));
          }}
        >
          <Input
            aria-label="Слово или фраза, которые надо скрыть"
            placeholder="Слово или фраза"
            className="min-w-0 bg-surface sm:w-64"
            value={word}
            onChange={(e) => setWord(e.target.value)}
          />
          <Button type="submit" variant="outline" disabled={actions.busy}>Скрыть везде</Button>
        </form>
      </div>
      {blocks.length === 0 && <Nothing>Такого текста нет.</Nothing>}
      {blocks.map(({ part, rows }) => (
        <div key={`${part.request_hash}-${part.row_nos[0]}`}>
          {part.header && (
            <p className="border-b border-border-subtle bg-surface-sunken px-3.5 py-1.5 text-sm text-fg-secondary [overflow-wrap:anywhere] sm:px-5">
              {part.header}
            </p>
          )}
          <ul>
            {rows.map((row) => (
              <li key={row.row_no} className={TEXT_ITEM}>
                <div className="flex items-start gap-2.5">
                  <div className={`${ROW_GRID} min-w-0 flex-1`}>
                    <RowText row={row} />
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={actions.busy}
                    aria-label={`Не отправлять строку ${row.row_no}`}
                    title="Не отправлять"
                    onClick={() => actions.change({ skip: [row.row_no] })}
                  >
                    <X />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}

function Hidden({ data, actions }: { data: SheetOutgoing; actions: Actions }) {
  if (data.hidden.length === 0) return <Nothing>Ничего не скрыто.</Nothing>;
  return (
    <ul>
      {data.hidden.map((item) => (
        <li key={item.word} className={`${LIST_ITEM} grid gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_110px] md:items-center`}>
          <span className="[overflow-wrap:anywhere]">
            <b>{item.word}</b>
            <span className="block text-sm text-fg-secondary">
              {item.manual ? "скрыто вручную" : (MASK_SOURCE[item.mask] ?? "скрыто программой")}, строк: {item.rows.length}
            </span>
          </span>
          <span>уйдёт «{item.mask}»</span>
          {item.manual && (
            <Button variant="outline" className="justify-self-start md:justify-self-end" disabled={actions.busy} onClick={() => actions.change({ show: [item.word] })}>
              Вернуть
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

function NotSent({
  data,
  view,
  actions,
  onRelease,
}: {
  data: SheetOutgoing;
  view: ReturnType<typeof outgoingView>;
  actions: Actions;
  /** Только у `admin`. */
  onRelease: ((entry: SheetOutgoing["releasable"][number]) => void) | null;
}) {
  if (data.held.length === 0 && view.blocked.length === 0) return <Nothing>Уйдут все строки.</Nothing>;
  return (
    <ul>
      {view.blocked.map(({ part, number }) => {
        const inHeader = [
          ...(part.header_block?.marks.length ? [marksText(part.header_block.marks)] : []),
          ...(part.header_block?.entries.map(entryText) ?? []),
        ];
        const rows = part.row_nos.filter((no) => data.blocked_rows.includes(no));
        return (
          <li key={number} className={LIST_ITEM}>
            <b>Часть {number} целиком</b>
            <span className="block text-warning-text">
              Не прошла последнюю проверку
              {inHeader.length > 0 && `: в заголовке ${inHeader.join(", ")}`}
              {rows.length > 0 && `: ${rowsWord(rows.length)} ${rows.join(", ")}`}. Скройте слово или уберите строку.
            </span>
          </li>
        );
      })}
      {data.held.map((held) => {
        const row = view.rows.get(held.row_no);
        const entry = data.releasable.find((r) => r.kind === held.entry?.kind && r.text === held.entry?.text);
        const reason =
          held.reason === "mark"
            ? `Есть ${marksText(held.detail.split(", "))}`
            : held.reason === "dictionary" && held.entry
              ? entryText(held.entry).replace("похоже", "Похоже")
              : "Убрали вручную";
        return (
          <li key={held.row_no} className={`${LIST_ITEM} grid gap-2 md:grid-cols-[minmax(0,1fr)_230px_170px] md:items-start`}>
            <div className={ROW_GRID}>{row && <RowText row={row} />}</div>
            <span className="[overflow-wrap:anywhere]">{reason}</span>
            <span className="md:justify-self-end">
              {held.reason === "skipped" && (
                <Button variant="outline" disabled={actions.busy} onClick={() => actions.change({ restore: [held.row_no] })}>
                  Вернуть
                </Button>
              )}
              {held.reason === "dictionary" && entry && onRelease && (
                <Button variant="outline" disabled={actions.busy} onClick={() => onRelease(entry)}>
                  Это обычное слово
                </Button>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Body({ sheet, onClose, onSent }: { sheet: SheetCheck; onClose: () => void; onSent: () => void }) {
  const query = useSheetOutgoing(sheet.id);
  const change = useChangeSheetOutgoing(sheet.id);
  const release = useReleaseSheetWord(sheet.id);
  const send = useSendSheetToModel(sheet.id);
  const admin = useCurrentUser().data?.role === "admin";
  const [tab, setTab] = useState("unfamiliar");
  const [showAll, setShowAll] = useState(false);
  // Выбор на вкладке слов живёт здесь: сама вкладка при переключении снимается.
  const [choice, setChoice] = useState({ word: null as string | null, allRows: false, plainOpen: false });

  // Кнопка действия гаснет или исчезает вместе со строкой, и фокус выпадает из окна: возвращаем его.
  const tabList = useRef<HTMLDivElement>(null);
  const wordsRoot = useRef<HTMLDivElement>(null);
  const acted = useRef<"words" | "other" | null>(null);

  const data = query.data;
  const view = useMemo(() => data && outgoingView(data, showAll), [data, showAll]);
  const sections = useMemo(() => wordSections(view?.unfamiliar ?? []), [view]);
  const visible = visibleWords(sections, choice.plainOpen);
  const word = currentWord(visible, choice.word);
  // Выбранное слово пропало из списка или спряталось с группой — выбор переходит и не возвращается.
  if (view && word !== choice.word) setChoice({ ...choice, word, allRows: false });
  const pickWord = useCallback(
    (next: string | null) => setChoice((c) => (c.word === next ? c : { ...c, word: next, allRows: false })),
    []
  );
  const busy = change.isPending || release.isPending || send.isPending || query.isFetching;
  const stale = send.isError && apiErrorCode(send.error) === "text_changed";

  useEffect(() => {
    if (busy || !acted.current) return;
    const from = acted.current;
    acted.current = null;
    const active = document.activeElement;
    const lost = active === document.body || active?.getAttribute("role") === "dialog";
    const tab = () => tabList.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    const root = wordsRoot.current;
    if (from === "words" && (lost || root?.contains(active))) {
      // Выбранное слово, без видимых — кнопка свёрнутой группы, без слов — вкладка.
      const target =
        root?.querySelector<HTMLElement>('[data-word][aria-pressed="true"]') ??
        root?.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]');
      (target ?? tab())?.focus();
    } else if (lost) {
      tab()?.focus();
    }
    // Быстрый ответ приходит одной отрисовкой с началом запроса: его выдаёт только время отправки.
  }, [busy, data, change.submittedAt, release.submittedAt]);

  const actions: Actions = {
    busy,
    change: (patch, onDone) => {
      acted.current = "other";
      send.reset();
      change.mutate({ revision: data!.revision, ...patch }, { onSuccess: onDone });
    },
  };

  /** Действие над выбранным словом: при успехе выбор идёт дальше, при отказе остаётся. */
  const actOnWord = (item: WordItem, patch: Omit<SheetOutgoingChange, "revision">) => {
    const next = afterAction(visible, item.word);
    actions.change(patch, () => pickWord(next));
    acted.current = "words";
  };

  let footer = "";
  if (data && view) {
    if (view.hashes.length === 0) footer = "Отправлять нечего: всё уже отправлено или не прошло проверку.";
    else if (view.repeat) {
      footer = `${view.sendRows} ${rowsWord(view.sendRows)}, ${partsText(view.sendParts)} из ${data.parts.length}${
        sheet.model.price_usd === null ? "" : `, около ${usdText(sheet.model.price_usd)}`
      }`;
    } else {
      const { rows, parts, price_usd } = data.totals;
      footer = `${rows} ${rowsWord(rows)}, ${partsText(parts)}, около ${usdText(price_usd)}`;
    }
  }

  const tabs = data && view && [
    { id: "unfamiliar", label: `Незнакомые слова ${view.unfamiliar.length}` },
    { id: "text", label: `Весь текст ${view.textRows}` },
    { id: "hidden", label: `Скрыто ${data.hidden.length}` },
    { id: "held", label: `Не уйдут ${data.held.length + view.blocked.length}` },
  ];

  return (
    <>
      <div className="grid justify-items-start gap-2 px-3.5 pt-4 pb-2.5 sm:px-5">
        <DialogTitle className="text-lg font-semibold">Что уйдёт модели</DialogTitle>
        <DialogDescription>
          Проверьте, что в тексте нет имён, адресов и реквизитов. Цены, площадь, объект и файл не отправляются.
        </DialogDescription>
        {view?.repeat && (
          <Label className="flex items-center gap-2 font-normal">
            <Switch checked={showAll} onCheckedChange={setShowAll} />
            Показать всю ведомость
          </Label>
        )}
        {data?.customer_names_missing && (
          <Alert>
            <AlertDescription className="text-warning-text">{NO_CUSTOMER_NAMES}</AlertDescription>
          </Alert>
        )}
        {stale && (
          <Alert>
            <AlertDescription className="text-warning-text">
              Текст изменился, пока окно было открыто. Проверьте его ещё раз и отправьте.
            </AlertDescription>
          </Alert>
        )}
      </div>

      {!data || !view || !tabs ? (
        <p className="flex-1 px-5 py-7 text-fg-secondary">
          {query.isError ? "Не удалось собрать текст. Закройте окно и откройте снова." : "Собираем текст…"}
        </p>
      ) : (
        <Tabs value={tab} onValueChange={(v) => setTab(v as string)} className="min-h-0 flex-1 gap-0">
          <TabsList ref={tabList} className="mx-3.5 mb-2.5 h-auto! max-w-full flex-wrap justify-start sm:mx-5">
            {tabs.map((t) => (
              <TabsTrigger
                key={t.id}
                value={t.id}
                className="h-7 flex-none px-2.5 data-active:bg-action! data-active:text-action-text!"
              >
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {/* Слой лежит на неподвижной обёртке, прокручивается список внутри неё. */}
          <div className="flex min-h-0 flex-1 flex-col border-t border-border-subtle *:flex *:min-h-0 *:flex-1 *:flex-col">
            <RecalcOverlay active={change.isPending || release.isPending || query.isFetching} label="Собираем текст заново…">
              {/* У слов прокручиваются по отдельности список и строки, у остальных вкладок — вся. */}
              <div className={tab === "unfamiliar" ? "flex min-h-0 flex-1 flex-col" : "min-h-0 flex-1 overflow-auto"}>
                <TabsContent value="unfamiliar" className="flex min-h-0 flex-col">
                  <UnfamiliarWords
                    sections={sections}
                    rows={view.rows}
                    selected={word}
                    plainOpen={choice.plainOpen}
                    allRows={choice.allRows}
                    busy={busy}
                    rootRef={wordsRoot}
                    onPick={pickWord}
                    onPlainOpen={(plainOpen) => setChoice((c) => ({ ...c, plainOpen }))}
                    onAllRows={() => setChoice((c) => ({ ...c, allRows: true }))}
                    onHide={(item) => actOnWord(item, { hide: [item.word] })}
                    onSkip={(item) => actOnWord(item, { skip: item.rows })}
                  />
                </TabsContent>
                <TabsContent value="text">
                  <WholeText view={view} actions={actions} />
                </TabsContent>
                <TabsContent value="hidden">
                  <Hidden data={data} actions={actions} />
                </TabsContent>
                <TabsContent value="held">
                  <p className="px-3.5 pt-2.5 text-fg-secondary sm:px-5">
                    Правила программы на этих строках работают, модель их не увидит.
                  </p>
                  <NotSent
                    data={data}
                    view={view}
                    actions={actions}
                    onRelease={
                      admin
                        ? (entry) => {
                            acted.current = "other";
                            release.mutate({
                              revision: data.revision,
                              kind: entry.kind,
                              text: entry.text,
                              rows_hash: entry.rows_hash,
                            });
                          }
                        : null
                    }
                  />
                </TabsContent>
              </div>
            </RecalcOverlay>
          </div>
        </Tabs>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border-subtle px-3.5 py-3 sm:px-5">
        <span className="mr-auto text-sm text-fg-secondary">{footer}</span>
        <Button variant="outline" onClick={onClose}>Отмена</Button>
        <Button
          className="h-auto min-h-8 whitespace-normal"
          disabled={!view || view.hashes.length === 0 || busy || data?.customer_names_missing}
          loading={send.isPending}
          onClick={() =>
            send.mutate(view!.hashes, {
              onSuccess: () => {
                onSent();
                onClose();
              },
            })
          }
        >
          Имён, адресов и реквизитов нет, отправить
        </Button>
      </div>
    </>
  );
}

/** «Что уйдёт модели». Каждое действие в окне сохраняется сразу. */
export function OutgoingDialog({
  sheet,
  open,
  onClose,
  sentFocus,
}: {
  sheet: SheetCheck;
  open: boolean;
  onClose: () => void;
  /** Куда вести фокус после отправки: кнопки, открывшей окно, уже нет. */
  sentFocus: RefObject<HTMLElement | null>;
}) {
  const sent = useRef(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      onOpenChangeComplete={(next) => {
        if (next) sent.current = false;
        // `finalFocus` берёт только то, до чего доходит Tab, а полоса — не кнопка: ведём сами.
        else if (sent.current) sentFocus.current?.focus();
      }}
    >
      <DialogContent
        showCloseButton={false}
        finalFocus={() => !sent.current}
        className="flex h-[min(820px,calc(100dvh-32px))] w-[min(1080px,calc(100vw-24px))] max-w-none flex-col gap-0 overflow-hidden p-0 text-base sm:max-w-none"
      >
        <Body sheet={sheet} onClose={onClose} onSent={() => (sent.current = true)} />
      </DialogContent>
    </Dialog>
  );
}
