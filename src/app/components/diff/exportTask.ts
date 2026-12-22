import { createPatch } from "diff";
import { formatCriticMarkup, formatRedlineHtml, type RedlineExportMeta } from "./redline";
import type { DiffRow } from "./diffEngine";
import type { DiffHighlightLines } from "./syntaxTypes";

export type Report = {
  kind: "html" | "print";
  rows: DiffRow[];
  meta: RedlineExportMeta;
  ignoreCase: boolean;
  view: "split" | "unified" | "redline";
  highlight: DiffHighlightLines | null;
  fold?: { context: number; expanded: Set<number>; template: string };
};
export type DiffExport = Report
  | { kind: "patch"; file: string; a: string; b: string; aLabel: string; bLabel: string }
  | { kind: "critic"; rows: DiffRow[]; ignoreCase: boolean };

export function formatDiffExport(input: DiffExport) {
  if (input.kind === "patch") return createPatch(input.file, input.a, input.b, input.aLabel, input.bLabel);
  if (input.kind === "critic") return formatCriticMarkup(input.rows, { ignoreCase: input.ignoreCase });
  const { rows, meta, ignoreCase, view, highlight, fold } = input;
  return formatRedlineHtml(rows, meta, {
    ignoreCase, view, highlight,
    fold: fold && { ...fold, label: n => fold.template.replace("{n}", String(n)) },
  });
}

export function run({ input, type }: { input: DiffExport; type: string }) {
  const text = formatDiffExport(input);
  return input.kind === "print" ? text : new Blob([text], { type });
}
