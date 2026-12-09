import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** shadcn Select with labels for the trigger (Base UI shows the label, not the raw value). */
export function Choice({ labelledBy, value, items, onChange, width = 200 }: {
  labelledBy: string;
  value: string;
  items: { value: string; label: string }[];
  onChange: (v: string) => void;
  width?: number;
}) {
  return (
    <Select items={items} value={value} onValueChange={(v) => v != null && onChange(String(v))}>
      <SelectTrigger size="sm" aria-labelledby={labelledBy} style={{ width }}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((i) => (
          <SelectItem key={i.value} value={i.value}>
            {i.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
