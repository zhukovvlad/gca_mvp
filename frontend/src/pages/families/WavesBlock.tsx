import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import { RecalcOverlay } from "@/pages/tenders/our-price/RecalcOverlay";
import { SAVING_LABEL } from "@/pages/tenders/our-price/ourPriceCopy";
import { useStartWaveNow, useUnits } from "@/services/queries";
import type { BudgetPause, WaveInfo } from "@/types/domain";

import { dayClock, resumeAt } from "./clock";
import { EXPANDED_LABEL, scopeLineOf } from "./waveScope";

const MINUTE_MS = 60_000;

/** Точка состояния — токены темы, как `.d-wait/.d-run/.d-budget/.d-done` макета. */
const DOT_CLASS: Record<WaveInfo["state"], string> = {
  waiting: "bg-fg-muted",
  running: "bg-info",
  budget: "bg-warning",
  done: "bg-accent",
};

const STATE_LABEL: Record<WaveInfo["state"], string> = {
  waiting: "Ждёт конца правок",
  running: "Идёт",
  budget: "Ждёт бюджета",
  done: "Готово",
};

const numberText = (n: number) => n.toLocaleString("ru-RU");

/** «последняя правка семей 2 мин назад»: меньше минуты — «только что». */
function sinceEditText(lastEditIso: string): string {
  const minutes = Math.floor((Date.now() - new Date(lastEditIso).getTime()) / MINUTE_MS);
  return minutes < 1 ? "последняя правка семей только что" : `последняя правка семей ${minutes} мин назад`;
}

/** «волна начнётся через ≈ 3 мин…»; срок прошёл, а тик ещё не запустил волну — «с минуты на минуту». */
function untilStartText(dueIso: string): string {
  const minutes = Math.ceil((new Date(dueIso).getTime() - Date.now()) / MINUTE_MS);
  return minutes < 1 ? "волна начнётся с минуты на минуту" : `волна начнётся через ≈ ${minutes} мин`;
}

function Fact({ label, value }: { label: string; value: number }) {
  return (
    <span>
      {label} <b className="font-semibold text-fg tabular-nums">{numberText(value)}</b>
    </span>
  );
}

function WaveRow({
  wave,
  budgetPause,
  unitLabel,
  onOpenSummary,
  onStartNow,
}: {
  wave: WaveInfo;
  budgetPause: BudgetPause | null;
  unitLabel: string;
  onOpenSummary: (waveId: number) => void;
  onStartNow: (waveId: number) => void;
}) {
  const { counts } = wave;
  const scopeLine = scopeLineOf(wave);
  const remaining = wave.planned === null ? null : Math.max(0, wave.planned - wave.answered);
  const percent =
    wave.planned === null || wave.planned === 0 ? 0 : Math.min(100, Math.round((wave.answered / wave.planned) * 100));

  return (
    <div
      data-testid="wave-row"
      data-state={wave.state}
      className="grid grid-cols-[64px_minmax(0,1fr)_auto] items-center gap-3.5 border-t border-border-subtle px-4 py-2.5 text-[13px]"
    >
      <b className="text-fg">{unitLabel}</b>

      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
        <span className="flex items-center gap-2">
          <span aria-hidden className={`size-2 flex-none rounded-full ${DOT_CLASS[wave.state]}`} />
          <span className="font-medium text-fg">{STATE_LABEL[wave.state]}</span>
          {wave.state === "done" && wave.finished_at !== null && (
            <span className="text-fg-tertiary">{dayClock(wave.finished_at)}</span>
          )}
        </span>

        {wave.scope === "expanded" && <span className="text-fg-secondary">{EXPANDED_LABEL}</span>}

        {wave.state === "waiting" && (
          <span className="text-fg-secondary">
            {sinceEditText(wave.last_edit_at)}, {untilStartText(wave.due_at)}, если правок больше не будет
          </span>
        )}

        {wave.state === "running" && (
          <>
            <span className="flex items-center gap-2">
              <Progress
                value={percent}
                aria-label="Прогресс волны"
                className="w-28 flex-nowrap [&_[data-slot=progress-indicator]]:bg-accent [&_[data-slot=progress-track]]:h-1.5 [&_[data-slot=progress-track]]:bg-border"
              />
              <span className="text-fg-secondary tabular-nums">
                {wave.planned === null
                  ? numberText(wave.answered)
                  : `${numberText(wave.answered)} из ${numberText(wave.planned)}`}
              </span>
            </span>
            <span className="flex flex-wrap gap-x-3.5 text-fg-secondary">
              <Fact label="сменено само" value={counts.assigned + counts.changed} />
              <Fact label="в очередь" value={counts.queued} />
              <Fact label="ИИ сомневается" value={counts.doubt} />
            </span>
          </>
        )}

        {wave.state === "budget" && (
          <span className="text-fg-secondary">
            суточный лимит исчерпан
            {budgetPause !== null && `, продолжим ${resumeAt(budgetPause.until, false)}`}
            {remaining !== null && wave.planned !== null && (
              <>
                {" · "}осталось {numberText(remaining)} из {numberText(wave.planned)}
              </>
            )}
          </span>
        )}

        {wave.state === "done" && (
          <span className="flex flex-wrap gap-x-3.5 text-fg-secondary">
            <Fact label="проверено" value={counts.checked} />
            <Fact label="назначено" value={counts.assigned} />
            <Fact label="сменено" value={counts.changed} />
            <Fact label="в очередь" value={counts.queued} />
            <Fact label="ИИ сомневается" value={counts.doubt} />
          </span>
        )}
      </div>

      <div className="flex gap-2">
        {wave.state === "waiting" ? (
          <Button variant="ghost" size="sm" onClick={() => onStartNow(wave.wave_id)}>
            Начать сейчас
          </Button>
        ) : (
          <Button variant="outline" size="sm" onClick={() => onOpenSummary(wave.wave_id)}>
            Сводка
          </Button>
        )}
      </div>

      {scopeLine !== null && (
        <p data-testid="wave-scope" className="col-span-full text-[12.5px] text-fg-secondary">
          {scopeLine}
        </p>
      )}
    </div>
  );
}

interface WavesBlockProps {
  /** `status.waves`: последняя волна каждой единицы; пусто — блока нет. */
  waves: WaveInfo[];
  /** Пауза по времени из того же статуса: срок для строки «Ждёт бюджета». */
  budgetPause: BudgetPause | null;
  onOpenSummary: (waveId: number) => void;
}

/**
 * Блок «Пересмотр семей» шапки «Предложений» (спека пересмотра семей §8, макет): строка на
 * единицу в одном из четырёх состояний — «Ждёт конца правок», «Идёт», «Ждёт бюджета», «Готово».
 * Обратный отсчёт считается от `due_at` по часам браузера и обновляется опросом статуса; свежие
 * числа — в сводке. «Начать сейчас» перечитывает статус, пока идёт запрос, строки лежат под серым
 * слоем.
 */
export function WavesBlock({ waves, budgetPause, onOpenSummary }: WavesBlockProps) {
  const unitsQ = useUnits();
  const startNow = useStartWaveNow();

  if (waves.length === 0) return null;

  function unitLabel(wave: WaveInfo): string {
    if (wave.unit_code === null) return "без единицы";
    return unitsQ.data?.find((u) => u.code === wave.unit_code)?.symbol ?? wave.unit_code;
  }

  return (
    <section
      data-testid="waves-block"
      aria-labelledby="waves-block-title"
      className="overflow-hidden rounded-[10px] border border-border-subtle bg-surface"
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 pt-3 pb-2">
        <h3 id="waves-block-title" className="font-semibold text-fg">
          Пересмотр семей
        </h3>
        <span className="text-[12.5px] text-fg-secondary">
          после правок справочника ИИ сам переспрашивает контексты единицы и применяет уверенные ответы
        </span>
      </div>
      <RecalcOverlay active={startNow.isPending} label={SAVING_LABEL}>
        {waves.map((wave) => (
          <WaveRow
            key={wave.wave_id}
            wave={wave}
            budgetPause={budgetPause}
            unitLabel={unitLabel(wave)}
            onOpenSummary={onOpenSummary}
            onStartNow={(waveId) => startNow.mutate(waveId)}
          />
        ))}
      </RecalcOverlay>
    </section>
  );
}
