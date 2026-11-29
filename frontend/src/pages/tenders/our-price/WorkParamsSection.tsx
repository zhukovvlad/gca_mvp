import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { LineParam, LineRule, ParamsBasis } from "@/types/domain";

import { applyNote, matchText, PARAMS_COPY, paramSourceText, paramText, paramWarn } from "./paramsCopy";

export interface WorkParamsSectionProps {
  params: LineParam[];
  basis: ParamsBasis | null;
  kind: "work" | "system";
  /** Правило подбора строки (спека А12 §4.1); `null` - переключателей нет. */
  rule?: LineRule | null;
  /** Id снятых параметров в показанном положении; без него - правило каталога. */
  ignored?: number[];
  onToggle?: (parameterId: number, ignored: boolean) => void;
}

/**
 * Раздел «Работа» панели строки (спека параметров варианта §2.8): каждый параметр строкой -
 * значение в КП, откуда оно взято и как учитывается при подборе. Подсказка колонки «При подборе»
 * есть только у работы: уровень `p` системы форм не сравнивает (§2.3). При `rule !== null` у
 * главного параметра вместо подписи - переключатель «должен совпасть / не учитывать» (спека А12 §5).
 */
export function WorkParamsSection({ params, basis, kind, rule = null, ignored, onToggle }: WorkParamsSectionProps) {
  if (params.length === 0) return null;
  const hasPath = params.some((p) => p.source === "path");
  return (
    <section data-testid="sheet-work-params" className="space-y-2">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-fg-secondary">{PARAMS_COPY.sectionTitle}</h4>
      <Table className="text-sm">
        <TableHeader>
          <TableRow>
            <TableHead className="whitespace-normal">{PARAMS_COPY.columns.param}</TableHead>
            <TableHead className="whitespace-normal">{PARAMS_COPY.columns.value}</TableHead>
            <TableHead className="whitespace-normal">{PARAMS_COPY.columns.source}</TableHead>
            <TableHead className="whitespace-normal">
              <MatchHeader kind={kind} basis={basis} />
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {params.map((param) => (
            <TableRow key={param.name} data-testid="work-param-row">
              <TableCell className="whitespace-normal align-top">
                {param.name}
                {param.role === "secondary" && (
                  <span className="block text-xs text-fg-secondary">{PARAMS_COPY.secondaryRole}</span>
                )}
              </TableCell>
              <TableCell
                data-testid="work-param-value"
                className={cn("whitespace-normal align-top", paramWarn(param) && "text-warning")}
              >
                {paramText(param)}
              </TableCell>
              <TableCell className="whitespace-normal align-top text-fg-secondary">{paramSourceText(param)}</TableCell>
              <TableCell className="whitespace-normal align-top">
                {rule !== null && param.role === "main" ? (
                  <RuleToggle
                    param={param}
                    rule={rule}
                    ignored={ignored ?? rule.catalog_ignored}
                    onToggle={onToggle}
                  />
                ) : (
                  matchText(param.match, basis, param.nearest, param.releasable)
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {hasPath && <p className="text-xs text-fg-secondary">{PARAMS_COPY.pathNote}</p>}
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
            render={<span className="cursor-help underline decoration-dotted underline-offset-2">{label}</span>}
          />
          <TooltipContent>{PARAMS_COPY.matchHint}</TooltipContent>
        </Tooltip>
      ) : (
        label
      )}
      {basis === "catalog" && <span className="block text-xs font-normal text-fg-secondary">{PARAMS_COPY.catalogHint}</span>}
    </>
  );
}

type Position = "required" | "ignored";

/** Переключатель положения параметра, подпись применения и пометка изменённого (спека А12 §5 п. 1, 2, 5). */
function RuleToggle({
  param,
  rule,
  ignored,
  onToggle,
}: {
  param: LineParam;
  rule: LineRule;
  ignored: number[];
  onToggle?: (parameterId: number, ignored: boolean) => void;
}) {
  const position: Position = ignored.includes(param.parameter_id) ? "ignored" : "required";
  const catalog: Position = rule.catalog_ignored.includes(param.parameter_id) ? "ignored" : "required";
  const note = applyNote(param, position);
  return (
    <div className="space-y-1">
      <ToggleGroup
        variant="outline"
        size="sm"
        spacing={0}
        orientation="vertical"
        className="flex-col items-stretch"
        aria-label={param.name}
        value={[position]}
        onValueChange={(next) => {
          // Повторное нажатие на выбранное положение снимает выбор: у переключателя он обязателен.
          const picked = next[0] as Position | undefined;
          if (picked === undefined || picked === position) return;
          onToggle?.(param.parameter_id, picked === "ignored");
        }}
      >
        <ToggleGroupItem value="required" className="h-auto justify-start whitespace-normal rounded-none px-2 py-1 text-xs first:rounded-t-lg last:rounded-b-lg aria-pressed:bg-primary aria-pressed:text-primary-foreground">
          {PARAMS_COPY.rule.required}
        </ToggleGroupItem>
        <ToggleGroupItem value="ignored" className="border-t-0 h-auto justify-start whitespace-normal rounded-none px-2 py-1 text-xs first:rounded-t-lg last:rounded-b-lg aria-pressed:bg-primary aria-pressed:text-primary-foreground">
          {PARAMS_COPY.rule.ignored}
        </ToggleGroupItem>
      </ToggleGroup>
      {note !== null && <span className="block text-xs text-fg-secondary">{note}</span>}
      {position !== catalog && (
        <span data-testid="param-changed" className="block text-xs text-fg-secondary">
          {PARAMS_COPY.rule.changed(catalog)}
        </span>
      )}
    </div>
  );
}
