export interface AvailabilityProps {
  value: string;
  onChange: (value: string) => void;
}

export function AvailabilitySelect({ value, onChange }: AvailabilityProps) {
  return (
    <select className="wc-select" aria-label="启用状态" value={value} onChange={e => onChange(e.target.value)}>
      <option value="all">全部状态</option>
      <option value="active">已启用</option>
      <option value="inactive">已停用</option>
    </select>
  );
}
