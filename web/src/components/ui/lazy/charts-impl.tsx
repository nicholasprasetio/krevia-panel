import {
  Area,
  AreaChart as RAreaChart,
  Bar,
  BarChart as RBarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { tm } from '@/lib/i18n';
import type { AreaChartProps, BarChartProps, DonutChartProps } from '../charts';
import { chartColor } from '../charts';

const axis = { stroke: 'var(--kp-chart-axis)', fontSize: 12, tickLine: false, axisLine: false } as const;
const tooltipStyle = {
  contentStyle: { background: 'var(--kp-surface)', border: '1px solid var(--kp-line)', borderRadius: 10, boxShadow: '0 8px 24px -8px rgb(16 24 40 / 0.2)', fontSize: 13, color: 'var(--kp-fg)' },
  labelStyle: { color: 'var(--kp-fg-muted)', fontWeight: 600, marginBottom: 4 },
  itemStyle: { color: 'var(--kp-fg)', padding: 0 },
};

export function AreaChartImpl({ data, xKey, series, height = 260, valueFormatter, tooltipFormatter, xFormatter, stacked, hideLegend, hideGrid }: AreaChartProps) {
  const tip = tooltipFormatter ?? valueFormatter;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <RAreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <defs>
          {series.map((s, i) => (
            <linearGradient key={s.key} id={`kp-area-${s.key}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.color ?? chartColor(i)} stopOpacity={0.28} />
              <stop offset="100%" stopColor={s.color ?? chartColor(i)} stopOpacity={0.02} />
            </linearGradient>
          ))}
        </defs>
        {!hideGrid && <CartesianGrid stroke="var(--kp-chart-grid)" vertical={false} />}
        <XAxis dataKey={xKey} {...axis} tickFormatter={xFormatter} minTickGap={24} />
        <YAxis {...axis} width={56} tickFormatter={valueFormatter ? (v: number) => valueFormatter(v) : undefined} />
        <Tooltip {...tooltipStyle} labelFormatter={xFormatter ? (l) => xFormatter(l) : undefined} formatter={(v) => (tip ? tip(Number(v)) : String(v))} />
        {!hideLegend && series.length > 1 && <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12 }} />}
        {series.map((s, i) => (
          <Area
            key={s.key}
            type="monotone"
            dataKey={s.key}
            name={tm(s.label)}
            stackId={stacked ? 'a' : undefined}
            stroke={s.color ?? chartColor(i)}
            strokeWidth={2}
            fill={`url(#kp-area-${s.key})`}
            isAnimationActive={false}
          />
        ))}
      </RAreaChart>
    </ResponsiveContainer>
  );
}

export function BarChartImpl({ data, xKey, series, height = 260, valueFormatter, tooltipFormatter, xFormatter, stacked, hideLegend, hideGrid, horizontal }: BarChartProps) {
  const tip = tooltipFormatter ?? valueFormatter;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <RBarChart data={data} layout={horizontal ? 'vertical' : 'horizontal'} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        {!hideGrid && <CartesianGrid stroke="var(--kp-chart-grid)" vertical={!!horizontal} horizontal={!horizontal} />}
        {horizontal ? (
          <>
            <XAxis type="number" {...axis} tickFormatter={valueFormatter ? (v: number) => valueFormatter(v) : undefined} />
            <YAxis type="category" dataKey={xKey} {...axis} width={110} tickFormatter={xFormatter} />
          </>
        ) : (
          <>
            <XAxis dataKey={xKey} {...axis} tickFormatter={xFormatter} minTickGap={12} />
            <YAxis {...axis} width={56} tickFormatter={valueFormatter ? (v: number) => valueFormatter(v) : undefined} />
          </>
        )}
        <Tooltip {...tooltipStyle} cursor={{ fill: 'var(--kp-chart-grid)', opacity: 0.5 }} labelFormatter={xFormatter ? (l) => xFormatter(l) : undefined} formatter={(v) => (tip ? tip(Number(v)) : String(v))} />
        {!hideLegend && series.length > 1 && <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12 }} />}
        {series.map((s, i) => (
          <Bar key={s.key} dataKey={s.key} name={tm(s.label)} stackId={stacked ? 'a' : undefined} fill={s.color ?? chartColor(i)} radius={stacked ? 0 : 4} maxBarSize={40} isAnimationActive={false} />
        ))}
      </RBarChart>
    </ResponsiveContainer>
  );
}

export function DonutChartImpl({ data, height = 200, valueFormatter, centerLabel, centerValue, hideLegend }: DonutChartProps) {
  const rows = data.map((d, i) => ({ name: tm(d.label), value: d.value, color: d.color ?? chartColor(i) }));
  const total = rows.reduce((a, r) => a + (r.value || 0), 0);
  const fmt = (v: number) => (valueFormatter ? valueFormatter(v) : v.toLocaleString());
  return (
    <div className="grid gap-4">
      <div className="relative mx-auto w-full" style={{ height, maxWidth: height + 40 }}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Tooltip {...tooltipStyle} formatter={(v) => fmt(Number(v))} />
            <Pie data={rows} dataKey="value" nameKey="name" innerRadius="68%" outerRadius="94%" paddingAngle={rows.length > 1 ? 2 : 0} stroke="none" isAnimationActive={false}>
              {rows.map((r) => (
                <Cell key={r.name} fill={r.color} />
              ))}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
        {(centerLabel || centerValue) && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
            <div className="max-w-[60%]">
              <div className="truncate text-lg font-bold text-fg">{centerValue}</div>
              <div className="truncate text-xs text-fg-subtle">{tm(centerLabel)}</div>
            </div>
          </div>
        )}
      </div>
      {!hideLegend && (
        <ul className="grid gap-1.5 text-sm">
          {rows.map((r) => (
            <li key={r.name} className="flex items-center gap-2">
              <span className="size-2.5 shrink-0 rounded-full" style={{ background: r.color }} aria-hidden />
              <span className="min-w-0 flex-1 truncate text-fg-muted">{r.name}</span>
              <span className="font-medium text-fg tabular-nums">{fmt(r.value)}</span>
              {total > 0 && <span className="w-10 text-right text-xs text-fg-subtle tabular-nums">{Math.round((r.value / total) * 100)}%</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
