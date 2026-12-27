import { Pencil } from "lucide-react";

import { Checkbox } from "@/components/ui/checkbox";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { LineParam, LineRule, ParamMatch, ParamsBasis } from "@/types/domain";

import { SourceMark } from "./OfferMarks";
import { applyNote, matchText, outcomeText, PARAMS_COPY, paramSourceText, paramText, paramWarn } from "./paramsCopy";

export interface WorkParamsSectionProps {
  params: LineParam[];
  basis: ParamsBasis | null;
  kind: "work" | "system";
  /** Правило подбора строки (спека А12 §4.1); `null` - галочки недоступны, стоят в положении каталога. */
  rule?: LineRule | null;
  /** Id снятых параметров в показанном положении; без него - правило каталога. */
  ignored?: number[];
  onToggle?: (parameterId: number, ignored: boolean) => void;
}

type Position = "required" | "ignored";

/** Положение каталога у параметра без правила: стоит галочка, если подбор требует значение так или иначе. */
const CATALOG_ON: ReadonlySet<ParamMatch> = new Set<ParamMatch>(["required", "same_set", "nearest", "matched"]);

/**
 * «Параметры при подборе» панели (макет `params`, дизайн §4.4): три колонки — «Параметр» (у второстепенного
 * подпись «второстепенный», у всех — откуда значение), «В строке КП», «Должен совпасть» (галочка у главного при
 * правиле; без правила — недоступная в положении каталога; у второстепенных — прочерк) и «У аналогов» (итог
 * подбора). Изменённое вами правило помечено «изменено вами» и строкой «в каталоге: …». Таблица прокручивается
 * в себе: на узком экране страница вбок не едет.
 */
export function WorkParamsSection({ params, basis, kind, rule = null, ignored, onToggle }: WorkParamsSectionProps) {
  if (params.length === 0) return null;
  const hasPath = params.some((p) => p.source === "path");
  return (
    <section data-testid="sheet-work-params" className="grid gap-3 border-t border-border-subtle px-[18px] py-[15px]">
      <h3 className="text-base leading-[1.35] font-semibold text-fg">{PARAMS_COPY.sectionTitle}</h3>
      <div className="overflow-x-auto" data-testid="work-params-scroll">
        <table className="w-full table-fixed border-collapse text-[13px]">
          <colgroup>
            <col style={{ width: "36%" }} />
            <col style={{ width: "44%" }} />
            <col style={{ width: "20%" }} />
          </colgroup>
          <thead>
            <tr className="[&>th]:border-b [&>th]:border-border [&>th]:pr-2 [&>th]:pb-2 [&>th]:text-left [&>th]:align-bottom [&>th]:text-xs [&>th]:font-medium [&>th]:text-fg-secondary">
              <th>{PARAMS_COPY.columns.param}</th>
              <th>
                {PARAMS_COPY.columns.value}
                <span className="block font-normal">
                  <MatchHeader kind={kind} basis={basis} />
                </span>
              </th>
              <th>{PARAMS_COPY.columns.setting}</th>
            </tr>
          </thead>
          <tbody className="[&>tr:last-child>td]:border-b-0 [&>tr>td]:border-b [&>tr>td]:border-border-subtle [&>tr>td]:py-[9px] [&>tr>td]:pr-2 [&>tr>td]:align-top [&>tr>td]:leading-[1.4]">
            {params.map((param) => (
              <ParamRow
                key={param.name}
                param={param}
                basis={basis}
                rule={rule}
                ignored={ignored ?? rule?.catalog_ignored ?? []}
                onToggle={onToggle}
              />
            ))}
          </tbody>
        </table>
      </div>
      {hasPath && <p className="text-xs leading-[1.45] text-fg-secondary">{PARAMS_COPY.pathNote}</p>}
    </section>
  );
}

function MatchHeader({ kind, basis }: { kind: "work" | "system"; basis: ParamsBasis | null }) {
  const label = PARAMS_COPY.columns.match;
  return (
    <>
      {kind === "work" ? (
        <Tooltip>
          <TooltipTrigger
            title={PARAMS_COPY.matchHint}
            render={<span className="cursor-help underline decoration-dotted underline-offset-[3px]">{label}</span>}
          />
          <TooltipContent>{PARAMS_COPY.matchHint}</TooltipContent>
        </Tooltip>
      ) : (
        label
      )}
      {basis === "catalog" && (
        <span className="block text-xs font-normal text-fg-tertiary">{PARAMS_COPY.catalogHint}</span>
      )}
    </>
  );
}

function ParamRow({
  param,
  basis,
  rule,
  ignored,
  onToggle,
}: {
  param: LineParam;
  basis: ParamsBasis | null;
  rule: LineRule | null;
  ignored: number[];
  onToggle?: (parameterId: number, ignored: boolean) => void;
}) {
  const main = param.role === "main";
  const withRule = rule !== null && main;
  const position: Position = ignored.includes(param.parameter_id) ? "ignored" : "required";
  const catalog: Position = rule?.catalog_ignored.includes(param.parameter_id) ? "ignored" : "required";
  const required = position === "required";
  let outcome: string;
  if (withRule) {
    outcome = required
      ? outcomeText(param.match, basis, param.nearest, param.releasable)
      : (applyNote(param, "ignored") ?? matchText("ignored", basis));
    if (required && basis === "catalog") outcome = "—";
  } else if (main) {
    const on = param.match !== null && CATALOG_ON.has(param.match);
    outcome = on && basis === "catalog" ? "—" : outcomeText(param.match, basis, param.nearest, param.releasable);
  } else {
    outcome = outcomeText(param.match, basis, param.nearest, param.releasable);
  }
  const changed = withRule && position !== catalog;
  return (
    <tr data-testid="work-param-row">
      <td>
        {param.name}
        <span className="block text-xs font-normal text-fg-tertiary">
          {[main ? null : PARAMS_COPY.secondaryRole, paramSourceText(param)].filter((part) => part !== null).join(" · ")}
        </span>
      </td>
      <td className="break-words">
        <span
          data-testid="work-param-value"
          className={cn("block font-semibold", paramWarn(param) && "font-medium text-warning")}
        >
          {paramText(param)}
        </span>
        <span data-testid="work-param-match" className="mt-0.5 block text-xs text-fg-secondary">
          {PARAMS_COPY.columns.match}: {outcome}
        </span>
        {changed && (
          <span data-testid="param-changed" className="mt-[5px] grid gap-px text-xs text-fg-secondary">
            <SourceMark icon={<Pencil />} text={PARAMS_COPY.rule.changedMark} />
            <span className="text-fg-tertiary">{PARAMS_COPY.rule.catalogWas(catalog)}</span>
          </span>
        )}
      </td>
      <td className="pt-2.5!">
        {withRule ? (
          <Checkbox
            checked={required}
            aria-label={PARAMS_COPY.settingLabel(param.name)}
            onCheckedChange={(next) => {
              // Положение меняется только на противоположное: у галочки нет «неопределённого».
              if (next === required) return;
              onToggle?.(param.parameter_id, !next);
            }}
          />
        ) : main ? (
          <Checkbox
            checked={param.match !== null && CATALOG_ON.has(param.match)}
            disabled
            title={PARAMS_COPY.settingCatalogTitle}
            aria-label={PARAMS_COPY.settingCatalogLabel(param.name)}
          />
        ) : (
          <span className="text-fg-tertiary" title={PARAMS_COPY.secondaryDashTitle}>
            —
          </span>
        )}
      </td>
    </tr>
  );
}
