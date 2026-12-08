/**
 * present_data: tables and charts as native Slack blocks, posted after the reply.
 * Tables too big for a table block go up as a CSV file instead. No rendered images.
 */

import { tool } from "ai";
import { z } from "zod";
import { safeExecute } from "./safe-execute";
import { fitsNativeTable, fitsNativeChart, buildTableBlock, buildChartBlock, type ChartData } from "../slack/blocks";
import { uploadFileToSlack } from "../slack/files";

export interface PresentConfig {
  slackToken: string;
  channel: string;
  threadTs?: string;
  /** Turn-scoped collector: the turn posts these after the text reply. */
  queueBlocks: (title: string, blocks: Record<string, unknown>[]) => void;
}

export function buildPresentTool(cfg: PresentConfig) {
  return {
    present_data: tool({
      description:
        "Show data in Slack as a native table, or as a line, bar, area or pie chart. Slack renders it below your reply, so don't repeat the same data in your text. Charts allow up to 12 series and 20 categories, with labels up to 20 characters; use one chart per measure rather than mixing very different scales. Tables allow up to 99 rows and 20 columns (bigger tables are posted as a CSV file).",
      inputSchema: z.object({
        kind: z.enum(["table", "line", "bar", "area", "pie"]),
        title: z.string().max(120),
        columns: z.array(z.string()).max(20).optional().describe("Table column headers"),
        rows: z.array(z.array(z.string())).max(2000).optional().describe("Table rows, as strings"),
        categories: z.array(z.string()).max(20).optional().describe("Chart x-axis labels, or pie segment names"),
        series: z
          .array(z.object({ name: z.string(), values: z.array(z.number()) }))
          .max(12)
          .optional()
          .describe("Chart series: one value per category (pie charts use the first series)"),
      }),
      execute: (input) =>
        safeExecute(
          "present_data",
          async () => {
            if (input.kind === "table") {
              if (!input.columns?.length || !input.rows?.length) return { error: "a table needs columns and rows" };
              const table = { columns: input.columns, rows: input.rows };
              if (fitsNativeTable(table)) {
                cfg.queueBlocks(input.title, [buildTableBlock(table)]);
                return { presented: "table", note: "the table will appear below your reply" };
              }
              const csv = [input.columns, ...input.rows].map((r) => r.map(csvEscape).join(",")).join("\n");
              const up = await uploadFileToSlack({
                token: cfg.slackToken,
                channel: cfg.channel,
                threadTs: cfg.threadTs,
                filename: `${slug(input.title)}.csv`,
                bytes: new TextEncoder().encode(csv),
                comment: input.title,
              });
              return up.ok ? { presented: "csv_file", note: "too big for a Slack table, so it was posted as a CSV file" } : { error: `CSV upload failed: ${up.error}` };
            }
            if (!input.categories?.length || !input.series?.length || input.series.some((s) => !s.values.length)) {
              return { error: "a chart needs categories and series with values" };
            }
            const chart: ChartData = { kind: input.kind, title: input.title, categories: input.categories, series: input.series };
            if (!fitsNativeChart(chart)) {
              return {
                error:
                  "too much for a Slack chart (max 12 series, 20 categories, labels up to 20 characters, title up to 50). Shorten the labels, aggregate the data, or use a table.",
              };
            }
            cfg.queueBlocks(input.title, [buildChartBlock(chart)]);
            return { presented: "chart", note: "the chart will appear below your reply" };
          },
          { timeoutMs: 60_000 },
        ),
    }),
  };
}

export function buildDiscussionTool(onEnd: () => void) {
  return {
    end_discussion: tool({
      description: "End the discussion you're in, once it has reached a conclusion or has nothing useful left. Give your closing summary in your reply text.",
      inputSchema: z.object({ reason: z.string().max(200).optional() }),
      execute: async () => {
        onEnd();
        return { ended: true };
      },
    }),
  };
}

function csvEscape(s: string): string {
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "data";
}
