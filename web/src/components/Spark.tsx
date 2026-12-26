/**
 * A day-by-day sparkline and the area under it, in the 120 × 32 box the Usage sparklines are drawn in. With `label`
 * it is an image that says what it shows; without one it is decoration beside a figure that says it.
 */
export function Spark({ values, label }: { values: number[]; label?: string }) {
  const top = Math.max(...values, 1), step = values.length > 1 ? 120 / (values.length - 1) : 120;
  const points = values.map((value, index) => `${(index * step).toFixed(2)},${(30 - (28 * value) / top).toFixed(2)}`);
  return (
    <svg className="mt-3 block h-9 w-full overflow-visible" viewBox="0 0 120 32" preserveAspectRatio="none" data-spark
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>
      <path d={`M0,32 L${points.join(' L')} L120,32 Z`} className="fill-highlight" fillOpacity="0.12" />
      <polyline points={points.join(' ')} fill="none" strokeWidth="1.6" vectorEffect="non-scaling-stroke" className="stroke-highlight" />
    </svg>
  );
}
