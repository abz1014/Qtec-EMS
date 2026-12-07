import { PresetChart, type PresetChartProps } from '@/design/charts/presets';

/** A preset chart that fills the positioned parent (mockup `.pl-fill`). */
export function Fill(props: PresetChartProps) {
  return (
    <div className="op-fill">
      <PresetChart {...props} height="100%" />
    </div>
  );
}
