/**
 * Native Slack Block Kit builders for data presentation (phase 8).
 * Limits (docs.slack.dev, verified live 2026-07-27):
 * - table: ≤100 rows, ≤20 cols, ≤10k chars
 * - data_visualization: ≤12 series, ≤20 points/series, labels ≤20 chars, title ≤50
 */

export const NATIVE_TABLE_MAX_ROWS = 100;
export const NATIVE_TABLE_MAX_COLS = 20;
export const NATIVE_TABLE_MAX_CHARS = 9000; // headroom under 10k
export const NATIVE_CHART_MAX_SERIES = 12;
export const NATIVE_CHART_MAX_POINTS = 20;
export const NATIVE_CHART_MAX_LABEL = 20;
export const NATIVE_CHART_MAX_TITLE = 50;

export interface TableData {
  columns: string[];
  rows: string[][];
}

export interface ChartData {
  kind: "line" | "bar" | "pie" | "area";
  title: string;
  categories: string[];
  series: Array<{ name: string; values: number[] }>;
}

export function fitsNativeTable(t: TableData): boolean {
  if (t.rows.length > NATIVE_TABLE_MAX_ROWS - 1 || t.columns.length > NATIVE_TABLE_MAX_COLS) {
    return false;
  }
  const chars =
    t.columns.join("").length + t.rows.reduce((n, r) => n + r.join("").length, 0);
  return chars <= NATIVE_TABLE_MAX_CHARS;
}

export function fitsNativeChart(c: ChartData): boolean {
  return (
    c.series.length <= NATIVE_CHART_MAX_SERIES &&
    c.categories.length <= NATIVE_CHART_MAX_POINTS &&
    c.title.length <= NATIVE_CHART_MAX_TITLE &&
    c.categories.every((l) => l.length <= NATIVE_CHART_MAX_LABEL) &&
    c.series.every((s) => s.name.length <= NATIVE_CHART_MAX_LABEL)
  );
}

export function buildTableBlock(t: TableData): Record<string, unknown> {
  const cell = (text: string) => ({ type: "raw_text", text: text.slice(0, 200) });
  return {
    type: "table",
    rows: [t.columns.map(cell), ...t.rows.map((r) => r.map(cell))]
  };
}

export function buildChartBlock(c: ChartData): Record<string, unknown> {
  if (c.kind === "pie") {
    return {
      type: "data_visualization",
      title: c.title.slice(0, NATIVE_CHART_MAX_TITLE),
      chart: {
        type: "pie",
        segments: c.categories.map((label, i) => ({
          label: label.slice(0, NATIVE_CHART_MAX_LABEL),
          value: c.series[0]?.values[i] ?? 0
        }))
      }
    };
  }
  return {
    type: "data_visualization",
    title: c.title.slice(0, NATIVE_CHART_MAX_TITLE),
    chart: {
      type: c.kind,
      series: c.series.map((s) => ({
        name: s.name.slice(0, NATIVE_CHART_MAX_LABEL),
        data: c.categories.map((label, i) => ({
          label: label.slice(0, NATIVE_CHART_MAX_LABEL),
          value: s.values[i] ?? 0
        }))
      })),
      axis_config: { categories: c.categories.map((l) => l.slice(0, NATIVE_CHART_MAX_LABEL)) }
    }
  };
}
