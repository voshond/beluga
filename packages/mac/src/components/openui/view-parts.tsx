import type { ComponentRenderer } from '@openuidev/react-lang';
import type { OverrideRenderers } from './library.js';
import { View, asList, cellOf, childProps } from './nodes.js';

/** react-ui's Table and charts, drawn by Beluga's views from the same props. */

type ColProps = { label: string; data?: ReadonlyArray<object | string | number | boolean | null>; type?: 'string' | 'number' | 'action' };
type SeriesProps = { category: string; values?: ReadonlyArray<number | null> };
type Their<P> = ComponentRenderer<P>;

const Table: Their<{ columns?: ReadonlyArray<{ props: ColProps }> }> = ({ props }) => {
  const columns = childProps<ColProps>(props.columns);
  const length = Math.max(0, ...columns.map((c) => asList(c.data).length));
  const data = Array.from({ length }, (_, i) => Object.fromEntries(columns.map((c) => [c.label, cellOf(asList(c.data)[i])])));
  // The agent says what each column holds, so the view never guesses ("#147" read as a color).
  const types = columns.map((c) => ({ key: c.label, type: c.type === 'number' ? 'number' : 'text' }));
  return <View spec={{ type: 'table', columns: types, data }} />;
};

const seriesChart =
  (chart: 'bar' | 'line' | 'area'): Their<{ labels?: string[]; series?: ReadonlyArray<{ props: SeriesProps }>; variant?: string }> =>
  ({ props }) => {
    const series = childProps<SeriesProps>(props.series);
    const data = asList(props.labels).map((label, i) => ({ label, ...Object.fromEntries(series.map((s) => [s.category, asList(s.values)[i] ?? null])) }));
    return <View spec={{ type: 'chart', chart, x: 'label', y: series.map((s) => s.category), ...(props.variant === 'stacked' ? { stacked: true } : {}), data }} />;
  };

const PieChart: Their<{ labels?: string[]; values?: number[]; variant?: string }> = ({ props }) => {
  const values = asList(props.values);
  const data = asList(props.labels).map((label, i) => ({ label, value: values[i] ?? null }));
  return <View spec={{ type: 'chart', chart: props.variant === 'donut' ? 'donut' : 'pie', x: 'label', y: ['value'], data }} />;
};

export const VIEW_RENDERERS: OverrideRenderers = { Table, BarChart: seriesChart('bar'), LineChart: seriesChart('line'), AreaChart: seriesChart('area'), PieChart };
