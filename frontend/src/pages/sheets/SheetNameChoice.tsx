import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

/** В книге несколько подходящих листов — человек называет нужный. */
export function SheetNameChoice({
  sheets,
  value,
  onChange,
}: {
  sheets: string[];
  value: string | null;
  onChange: (sheet: string) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-2">Подходящих листов несколько — выберите один.</legend>
      <RadioGroup value={value} onValueChange={(v) => onChange(v as string)}>
        {sheets.map((sheet) => (
          <Label key={sheet} className="flex items-center gap-2 font-normal">
            <RadioGroupItem value={sheet} />
            {sheet}
          </Label>
        ))}
      </RadioGroup>
    </fieldset>
  );
}
