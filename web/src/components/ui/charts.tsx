import { lazy, Suspense, type ReactNode } from 'react';
import type { Text } from '@/lib/i18n';
import { Skeleton } from './display';

/** Theme chart colours (CSS variables, switch with dark mode). */
export const CHART_COLORS = ['var(--kp-chart-1)', 'var(--kp-chart-2)', 'var(--kp-chart-3)', 'var(--kp-chart-4)', 'var(--kp-chart-5)', 'var(--kp-chart-6)'];
export function chartColor(i: number) {
  return CHART_COLORS[i % CHART_COLORS.length]!;
}

export interface ChartSeries {
  /** Field in each data row. */
  key: string;
  label: Text;
  /** CSS colour (default: theme palette by index). */
  color?: string;
}

interface CartesianProps {
  data: Record<string, any>[];
  /** Field used for the X axis (category / time). */
  xKey: string;
  series: ChartSeries[];
  /** px (default 260) */
  height?: number;
  /** Axis ticks (fixed 56px Y axis: keep it compact, e.g. '1,2 jt') — also the tooltip when tooltipFormatter is not set. */
  valueFormatter?: (value: number) => string;
  /** Tooltip value (full, e.g. formatIDR → 'Rp 1.200.000'). Defaults to valueFormatter. */
  tooltipFormatter?: (value: number) => string;
  /** Format X ticks / tooltip label. */
  xFormatter?: (value: any) => string;
  stacked?: boolean;
  hideLegend?: boolean;
  hideGrid?: boolean;
}
export type AreaChartProps = CartesianProps;
export interface BarChartProps extends CartesianProps {
  horizontal?: boolean;
}
export interface DonutChartProps {
  data: { label: Text; value: number; color?: string }[];
  height?: number;
  valueFormatter?: (value: number) => string;
  centerLabel?: Text;
  centerValue?: ReactNode;
  hideLegend?: boolean;
}

const LArea = lazy(() => import('./lazy/charts-impl').then((m) => ({ default: m.AreaChartImpl })));
const LBar = lazy(() => import('./lazy/charts-impl').then((m) => ({ default: m.BarChartImpl })));
const LDonut = lazy(() => import('./lazy/charts-impl').then((m) => ({ default: m.DonutChartImpl })));

const fallback = (h: number) => <Skeleton className="w-full" style={{ height: h }} />;

/** <AreaChart data={rows} xKey="date" series={[{ key: 'bytes', label: t('Bandwidth', 'Bandwidth') }]} valueFormatter={formatBytes} /> */
export function AreaChart(props: AreaChartProps) {
  return (
    <Suspense fallback={fallback(props.height ?? 260)}>
      <LArea {...props} />
    </Suspense>
  );
}

/** <BarChart data={rows} xKey="day" series={[{ key: 'hits', label: 'Kunjungan' }]} /> */
export function BarChart(props: BarChartProps) {
  return (
    <Suspense fallback={fallback(props.height ?? 260)}>
      <LBar {...props} />
    </Suspense>
  );
}

/** <DonutChart data={[{ label: 'Email', value: 1200 }, …]} centerValue="3,4 GB" centerLabel="Total" /> */
export function DonutChart(props: DonutChartProps) {
  return (
    <Suspense fallback={fallback(props.height ?? 220)}>
      <LDonut {...props} />
    </Suspense>
  );
}
