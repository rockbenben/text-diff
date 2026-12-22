"use client";

import SourceArea from "@/app/components/SourceArea";
import { shouldDiffInWorker, textBytes } from "@/app/lib/largeTextPolicy";
import { useDeferredTextStats } from "@/app/hooks/useTextStats";
import { useFileDrop } from "@/app/hooks/useFileDrop";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Alert, App, Button, Dropdown, Segmented, Select, Space, Spin, Tooltip, Typography, Upload, type MenuProps } from "antd";
import {
  BgColorsOutlined,
  ClearOutlined,
  CloseOutlined,
  CopyOutlined,
  DownloadOutlined,
  DownOutlined,
  EditOutlined,
  FileMarkdownOutlined,
  FilePdfOutlined,
  FileTextOutlined,
  FullscreenExitOutlined,
  FullscreenOutlined,
  Html5Outlined,
  SwapOutlined,
  UploadOutlined,
  UpOutlined,
} from "@ant-design/icons";
import { useTranslations } from "next-intl";
import { useTaskRunner } from "@/app/hooks/useComputation";
import { TaskRunner } from "@/app/lib/computation/runner";
import { runWithLocalFallback } from "@/app/lib/computation/workerChannel";
import { formatDiffExport, run as buildReport, type DiffExport, type Report } from "@/app/components/diff/exportTask";
import { FileDecodeError, readTextFile } from "@/app/utils/readTextFile";
import { getFileTypePresetConfig } from "@/app/utils";
import { useLocalStorage } from "@/app/hooks/useLocalStorage";
import { useCopyToClipboard } from "@/app/hooks/useCopyToClipboard";
import { useFileExport } from "@/app/hooks/useFileExport";
import { computeDiff, type DiffResult } from "@/app/components/diff/diffEngine";
import { computeDiffAsync } from "@/app/components/diff/computeDiffAsync";
import { getDiffExportNames } from "@/app/components/diff/exportNames";
import { resolveFormat, type FormatKind } from "@/app/components/diff/formats";
import DiffPane, { type DiffPaneHandle, type DiffViewMode } from "@/app/components/diff/DiffPane";
import { closeEmptyPrintWindow, openPrintWindow, printRedlineHtml } from "@/app/components/diff/redline";
import { normalizeSyntaxTheme, syntaxThemeNames, syntaxThemeStyle } from "@/app/components/diff/syntaxThemes";
import type { DiffHighlightLines } from "@/app/components/diff/syntaxTypes";
import FirstDiffBanner from "./FirstDiffBanner";
import { previewDiff } from "@/app/components/diff/linePreview";
import CodeInput from "./CodeInput";
import {
  SYNTAX_LANGUAGES,
  detectHighlightLanguage,
  highlightDiffTexts,
  isSyntaxLanguage,
  type HighlightSelection,
  type SyntaxLanguage,
} from "./syntaxHighlight";
import styles from "./textDiff.module.css";

const THEME_OPTIONS = syntaxThemeNames.map(value => ({ value, label: value }));
const ENCODINGS = ["utf-8", "gbk", "big5", "utf-16le"] as const;
const FORMATS: FormatKind[] = ["plain", "csv", "tsv", "ini", "json"];

// Shared richText preset (single source of truth in fileTypes.ts) + the text/*
// MIME wildcard so any text file passes the OS dialog's default filter (user can
// still switch to "all files").
const ACCEPT = `${getFileTypePresetConfig("richText").accept},text/*`;

const SAMPLE_A = [
  "id,service,region,timeout_ms,status",
  "101,auth-gateway,us-east,1200,active",
  "102,billing-core,us-east,2500,active",
  "103,cache-edge,eu-west,800,active",
  "104,email-worker,ap-south,3000,active",
  "105,file-ingest,us-west,4500,active",
  "106,media-transcode,eu-central,6000,active",
  "107,search-index,us-east,1800,active",
  "108,legacy-webhook,us-east,2000,beta",
].join("\n");

const SAMPLE_B = [
  "id,service,region,timeout_ms,status",
  "101,auth-gateway,us-east,1200,active",
  "102,billing-core,us-east,2500,active",
  "103,cache-edge,eu-west,950,active",
  "104,email-worker,ap-south,3000,active",
  "106,media-transcode,eu-central,6000,active",
  "107,search-index,us-east,1800,active",
  "108,legacy-webhook,us-east,2000,stable",
  "109,audit-stream,eu-west,1500,active",
].join("\n");

interface SideState { documentId?: symbol; text: string; file: File | null; filename: string | null; encoding: string; }
const emptySide: SideState = { text: "", file: null, filename: null, encoding: "utf-8" };

const TextDiff = () => {
  const t = useTranslations("TextDiff");
  const tCommon = useTranslations("common");
  const { message } = App.useApp();
  const exportFile = useFileExport();

  const [a, setA] = useState<SideState>(emptySide);
  const [b, setB] = useState<SideState>(emptySide);
  const [formatOverride, setFormatOverride] = useLocalStorage<FormatKind | "auto">("text-diff-format", "auto");
  const [highlightOverrideRaw, setHighlightOverride] = useLocalStorage<HighlightSelection>("text-diff-highlight", "auto");
  const [storedTheme, setSyntaxTheme] = useLocalStorage("text-diff-syntax-theme", "Diff");
  const syntaxTheme = normalizeSyntaxTheme(storedTheme);
  const previewThemeOnActive = useRef(false);
  const highlightOverride: HighlightSelection =
    highlightOverrideRaw === "auto" || highlightOverrideRaw === "none" || isSyntaxLanguage(highlightOverrideRaw)
      ? highlightOverrideRaw
      : "auto";
  const [ignoreWhitespace, setIgnoreWhitespace] = useLocalStorage("text-diff-ignoreWhitespace", false);
  const [ignoreCase, setIgnoreCase] = useLocalStorage("text-diff-ignoreCase", false);
  const [charLevel, setCharLevel] = useLocalStorage("text-diff-charLevel", true);
  const [diffOnly, setDiffOnly] = useLocalStorage("text-diff-diffOnly", true);
  const [context, setContext] = useLocalStorage("text-diff-context", 1);
  const [view, setView] = useLocalStorage<DiffViewMode>("text-diff-view", "split");
  const [hunkIdx, setHunkIdx] = useState(0);
  const [expandedFolds, setExpandedFolds] = useState<Set<number>>(() => new Set());
  const diffRunner = useTaskRunner();
  const [attempt, setAttempt] = useState(0);
  const [maximized, setMaximized] = useState(false); // fullscreen the diff for large-screen comparison
  const [inputsCollapsed, setInputsCollapsed] = useState(false);
  const { copyToClipboard } = useCopyToClipboard();

  const paneRef = useRef<DiffPaneHandle>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  // Cancel only the affected side when a file is replaced or edited.
  const reads = useRef<{ a?: AbortController; b?: AbortController }>({});
  useEffect(() => {
    const active = reads.current;
    return () => { active.a?.abort(); active.b?.abort(); };
  }, []);

  // useDeferredTextStats keeps typing responsive: the textarea updates immediately,
  // then the heavy diff recomputes at lower priority and is abandoned if the
  // user keeps typing — no per-keystroke O(n×m) jank.
  const { deferredText: aText, stats: aStats } = useDeferredTextStats(a.text);
  const { deferredText: bText, stats: bStats } = useDeferredTextStats(b.text);
  const { totalLines: aLines } = aStats;
  const { totalLines: bLines } = bStats;
  const bothPresent = aText.trim() !== "" && bText.trim() !== "";
  const hasAnyContent = Boolean(a.text || b.text || a.file || b.file);

  const filename = a.filename ?? b.filename;
  const sampleText = aText || bText;
  const { format, delimiter } = useMemo(
    () => resolveFormat(filename, sampleText, formatOverride),
    [filename, sampleText, formatOverride],
  );

  // Any content change re-arms the timeout guard: a forced full compare applies
  // only to the inputs it was requested for, not to whatever is typed next.
  // (Render-time reset per React's "adjust state when inputs change" pattern,
  // same as prevResult below — guarded so it can't loop.)
  const [prevInputs, setPrevInputs] = useState({ a: aText, b: bText });
  const inputsChanged = prevInputs.a !== aText || prevInputs.b !== bText;
  if (inputsChanged) {
    setPrevInputs({ a: aText, b: bText });
    setAttempt(0);
  }
  // Every retry needs its own request identity, even after a forced diff fails.
  const retry = inputsChanged ? 0 : attempt;

  // Keep small diffs synchronous for instant keystroke feedback; offload large
  // inputs and forced full compares to the Web Worker so the main thread stays responsive.
  const shouldComputeAsync = bothPresent && (retry > 0 || shouldDiffInWorker(aText, bText));
  // The request is also the identity of its result. Both paths use the same
  // options, including the separator selected by automatic detection.
  const request = useMemo(() => ({
    aText, bText, retry,
    options: { format, delimiter, ignoreWhitespace, ignoreCase, charLevel },
  }), [aText, bText, retry, format, delimiter, ignoreWhitespace, ignoreCase, charLevel]);
  const [asyncDiff, setAsyncDiff] = useState<{ key: typeof request; result: DiffResult } | null>(null);

  const syncComputed = useMemo(
    () => bothPresent && !shouldComputeAsync
      ? computeDiff(request.aText, request.bText, request.options)
      : null,
    [bothPresent, shouldComputeAsync, request],
  );

  useEffect(() => {
    if (!shouldComputeAsync) {
      diffRunner.dispose();
      return;
    }
    const controller = new AbortController();
    void computeDiffAsync(request.aText, request.bText, request.options, controller.signal, request.retry > 0, diffRunner).then(
      (nextResult) => {
        if (!controller.signal.aborted) setAsyncDiff({ key: request, result: nextResult });
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [shouldComputeAsync, request, diffRunner]);

  if (asyncDiff && asyncDiff.key !== request) setAsyncDiff(null);
  const asyncMatches = asyncDiff?.key === request;
  const computed = !bothPresent ? null : shouldComputeAsync ? (asyncMatches ? asyncDiff.result : null) : syncComputed;
  const isComputing = shouldComputeAsync && !asyncMatches;
  // On timeout show only the warning — no diff. `result` is null'd so every diff
  // surface (banner, toolbar, readout, pane) skips, leaving the warning + force.
  const aborted = !!computed?.aborted;
  const result = aborted ? null : computed;
  const preview = useMemo(() => result && previewDiff(result, request.options), [result, request]);
  const showCollapsedBar = inputsCollapsed && !!result;

  const autoHighlightLang: SyntaxLanguage | null = useMemo(
    () => detectHighlightLanguage(a.filename, b.filename, format),
    [a.filename, b.filename, format],
  );
  const effectiveHighlightLang: SyntaxLanguage | null =
    highlightOverride === "none"
      ? null
      : highlightOverride === "auto"
        ? autoHighlightLang
        : highlightOverride;

  // Lazy-load and tokenize syntax highlights only when a language is active (auto-matched or selected).
  const [highlightState, setHighlightState] = useState<{
    key: { aText: string; bText: string; language: SyntaxLanguage };
    data: DiffHighlightLines | null;
  } | null>(null);

  useEffect(() => {
    if (!result || !effectiveHighlightLang) return;
    const controller = new AbortController();
    void highlightDiffTexts(aText, bText, effectiveHighlightLang, controller.signal).then((data) => {
      if (!controller.signal.aborted) {
        setHighlightState({ key: { aText, bText, language: effectiveHighlightLang }, data });
      }
    });
    return () => controller.abort();
  }, [result, aText, bText, effectiveHighlightLang]);

  const highlightMatches = Boolean(
    effectiveHighlightLang &&
      highlightState &&
      highlightState.key.aText === aText &&
      highlightState.key.bText === bText &&
      highlightState.key.language === effectiveHighlightLang,
  );
  if (highlightState && (!result || !highlightMatches)) setHighlightState(null);
  const activeHighlight = highlightMatches ? highlightState!.data : null;

  // Guard async exports against stale closures if inputs or highlight selection change mid-flight.
  const exportContext = useMemo(() => ({
    aText, bText, highlightLang: effectiveHighlightLang, syntaxTheme, result, view, diffOnly, context, expandedFolds, ignoreCase,
    filenameA: a.filename, filenameB: b.filename,
  }), [aText, bText, effectiveHighlightLang, syntaxTheme, result, view, diffOnly, context, expandedFolds, ignoreCase, a.filename, b.filename]);
  const latestExportContext = useRef<typeof exportContext | null>(exportContext);
  useEffect(() => {
    latestExportContext.current = exportContext;
    return () => { latestExportContext.current = null; };
  }, [exportContext]);

  // When the diff recomputes (text/options changed), the old block index is
  // stale — reset it so the "i / n" counter can't show an impossible i > n.
  // Navigation clicks keep the same memoized `result`, so they don't reset.
  const [prevResult, setPrevResult] = useState(result);
  if (prevResult !== result) {
    setPrevResult(result);
    setHunkIdx(0);
    setExpandedFolds(new Set());
  }

  // Keep the immutable File for re-decoding, including after detection
  // fails. Each side has an independent lifetime across drops and edits.
  const readSide = async (side: "a" | "b", file: File, encoding?: string) => {
    reads.current[side]?.abort();
    const controller = new AbortController();
    reads.current[side] = controller;
    const setSide = side === "a" ? setA : setB;
    try {
      const text = await readTextFile(file, { encoding, fatal: false, normalize: true, signal: controller.signal });
      if (controller.signal.aborted) return;
      setSide({ text, file, documentId: Symbol(), filename: file.name, encoding: encoding ?? "utf-8" });
      if (!encoding && /\uFFFD/.test(text)) message.warning(t("notTextFile"));
    } catch (error) {
      if (controller.signal.aborted) return;
      if (!(error instanceof FileDecodeError)) {
        message.error(tCommon("fileReadFailed"));
        return;
      }
      if (!encoding) setSide({ text: "", file, filename: file.name, encoding: "utf-8" });
      message.error(t("notTextFile"));
    } finally {
      // An aborted signal retains the cancellation stack, including old editor text.
      if (reads.current[side] === controller) delete reads.current[side];
    }
  };

  const loadFile = (side: "a" | "b", file: File) => {
    void readSide(side, file);
    return false; // suppress antd auto-upload
  };

  const changeEncoding = (side: "a" | "b", encoding: string) => {
    const { file } = side === "a" ? a : b;
    if (file) void readSide(side, file, encoding);
  };

  const editText = (side: "a" | "b", text: string) => {
    reads.current[side]?.abort(); // cancel any in-flight file decode for this side
    (side === "a" ? setA : setB)((prev) => ({ ...prev, text, file: null, filename: null }));
  };

  const clearSide = (side: "a" | "b") => {
    reads.current[side]?.abort();
    (side === "a" ? setA : setB)(emptySide);
  };

  const loadSample = () => {
    reads.current.a?.abort();
    reads.current.b?.abort();
    setA({ text: SAMPLE_A, file: null, filename: "config-v1.csv", encoding: "utf-8" });
    setB({ text: SAMPLE_B, file: null, filename: "config-v2.csv", encoding: "utf-8" });
    setInputsCollapsed(false);
  };

  const swap = () => {
    reads.current.a?.abort();
    reads.current.b?.abort();
    setA({ ...b, documentId: Symbol() });
    setB({ ...a, documentId: Symbol() });
  };
  const clearAll = () => {
    reads.current.a?.abort();
    reads.current.b?.abort();
    setA(emptySide);
    setB(emptySide);
    setHunkIdx(0);
    setAttempt(0);
    setMaximized(false);
    setInputsCollapsed(false);
  };

  // While maximized: Esc exits, and the page body is scroll-locked behind the
  // fixed overlay so a stray wheel/trackpad scroll can't move the hidden page.
  useEffect(() => {
    if (!maximized) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMaximized(false); };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = prevOverflow; };
  }, [maximized]);

  // On entering fullscreen, move focus into the overlay — the page behind is inert,
  // so focus must not stay on a now-unreachable control. No scroll handling needed:
  // the DiffPane sits in a stable position (never remounts across the toggle), so it
  // simply keeps its current scroll — entering fullscreen doesn't jump the view.
  useEffect(() => {
    if (maximized) overlayRef.current?.focus();
  }, [maximized]);

  // Export the comparison as a standard unified diff (.patch) — pasteable into
  // `git apply`, review tools, etc. Header names fall back to A/B when typed in.
  const exportNames = getDiffExportNames(a.filename, b.filename, view);

  const deliver = async (input: DiffExport, filename: string, type?: string, printWindow?: NonNullable<ReturnType<typeof openPrintWindow>>) => {
    try {
      const report = { input, type: type ?? "text/plain;charset=utf-8" };
      const content = shouldDiffInWorker(aText, bText)
        ? await runWithLocalFallback(new TaskRunner(),
            runner => runner.run("diffExport", report, undefined, { size: textBytes(aText) + textBytes(bText) }),
            () => latestExportContext.current === exportContext ? buildReport(report) : undefined,
          )
        : formatDiffExport(input);
      if (content === undefined || latestExportContext.current !== exportContext) return;
      if (input.kind === "print") {
        return typeof content === "string" && await printRedlineHtml(content, filename, printWindow);
      } else if (type) {
        await exportFile(content, filename, type);
      } else {
        await exportFile(content, filename);
      }
    } catch {
      if (input.kind !== "print") message.error(tCommon("exportFailed", { fileName: filename }));
      return false;
    }
  };

  const exportPatch = () => void deliver({
    kind: "patch", file: b.filename ?? "diff", a: a.text, b: b.text,
    aLabel: a.filename ?? t("sideA"), bLabel: b.filename ?? t("sideB"),
  }, exportNames.patch);

  const exportReport = async (kind: Report["kind"], printWindow?: NonNullable<ReturnType<typeof openPrintWindow>>) => {
    if (!result) return;
    let highlight = activeHighlight;
    if (effectiveHighlightLang && !highlightMatches) {
      highlight = await highlightDiffTexts(aText, bText, effectiveHighlightLang);
      if (latestExportContext.current !== exportContext) return;
    }
    const lang = typeof document !== "undefined" ? (document.documentElement.lang || "en") : "en";
    const dir = typeof document !== "undefined" && document.documentElement.dir === "rtl" ? "rtl" : "ltr";
    const aLabel = a.filename ? `${t("sideA")} · ${a.filename}` : t("sideA");
    const bLabel = b.filename ? `${t("sideB")} · ${b.filename}` : t("sideB");
    const { mods, adds, dels } = result.stats;
    return deliver({
      kind, rows: result.rows,
      meta: {
        title: `${aLabel} → ${bLabel}`,
        aLabel,
        bLabel,
        lang,
        dir,
        syntaxTheme,
        labels: {
          deleted: t("redlineDeleted"),
          added: t("redlineAdded"),
          theme: `${t("highlightLabel")} · ${tCommon("toggleTheme")}`,
          statsSummary: t("stats", { count: mods + adds + dels, mods, adds, dels }),
        },
      },
      ignoreCase, view, highlight,
      fold: diffOnly ? { context, expanded: expandedFolds, template: t("foldHidden", { n: "{n}" }) } : undefined,
    }, kind === "print" ? exportNames.printTitle : exportNames.html, "text/html;charset=utf-8", printWindow);
  };

  const exportHtml = () => void exportReport("html");
  const printCurrentView = async () => {
    // Open during the click, before syntax highlighting or the export worker.
    const report = openPrintWindow();
    if (!report) {
      message.error(t("printFailed"));
      return;
    }
    let printed = false;
    try {
      printed = (await exportReport("print", report)) === true;
    } catch {
      printed = false;
    } finally {
      if (!printed) {
        closeEmptyPrintWindow(report);
        if (latestExportContext.current === exportContext) message.error(t("printFailed"));
      }
    }
  };
  const exportCriticMarkup = () => {
    if (result) void deliver({ kind: "critic", rows: result.rows, ignoreCase }, exportNames.critic, "text/markdown;charset=utf-8");
  };

  const exportMenuItems: MenuProps["items"] = [
    { key: "html", icon: <Html5Outlined aria-hidden />,
      label: `HTML (.html) · ${t(view === "split" ? "viewSplit" : view === "unified" ? "viewUnified" : "viewRedline")}`,
      onClick: exportHtml },
    { key: "pdf", icon: <FilePdfOutlined aria-hidden />, label: t("exportRedlinePdf"), onClick: printCurrentView },
    { key: "critic", icon: <FileMarkdownOutlined aria-hidden />, label: t("exportCriticMarkup"), onClick: exportCriticMarkup },
    { type: "divider" },
    { key: "patch", icon: <FileTextOutlined aria-hidden />, label: t("exportPatch"), onClick: exportPatch },
  ];

  const gotoHunk = (idx: number) => {
    if (!result || result.hunks.length === 0) return;
    const clamped = (idx + result.hunks.length) % result.hunks.length;
    setHunkIdx(clamped);
    paneRef.current?.scrollToHunk(result.hunks[clamped].start);
  };

  // Keyboard shortcuts for hunk navigation (F7 / Shift+F7, Alt+ArrowDown / Alt+ArrowUp)
  // while a diff result is active, without interfering with Select dropdowns or text editing.
  const hunkNavRef = useRef({ count: 0, idx: 0, goto: gotoHunk });
  useEffect(() => {
    hunkNavRef.current = { count: result?.hunks.length ?? 0, idx: hunkIdx, goto: gotoHunk };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || hunkNavRef.current.count === 0) return;
      if (e.target instanceof Element && e.target.getAttribute("role") === "combobox" && e.target.getAttribute("aria-expanded") === "true") return;
      if (e.key === "F7" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        hunkNavRef.current.goto(hunkNavRef.current.idx + (e.shiftKey ? -1 : 1));
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        hunkNavRef.current.goto(hunkNavRef.current.idx + (e.key === "ArrowDown" ? 1 : -1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Row-click select: make that block current WITHOUT scroll-centering — the row
  // the user clicked is already in view, so jumping it to center would be jarring.
  const selectHunk = (idx: number) => {
    if (!result || result.hunks.length === 0) return;
    setHunkIdx((idx + result.hunks.length) % result.hunks.length);
  };

  // Comparison readout, derived purely from the diff rows: per-side line totals
  // (A has same+mod+del lines, B has same+mod+add) and a line-level similarity
  // (matching lines / total compared units). No engine change — keeps the
  // diffEngine stats contract (and its tests) untouched.
  const compare = useMemo(() => {
    if (!result) return null;
    const { mods, adds, dels } = result.stats;
    const total = result.rows.length;
    const same = total - (mods + adds + dels);
    const aLines = result.rows.filter((r) => r.aLine !== undefined).length;
    const bLines = result.rows.filter((r) => r.bLine !== undefined).length;
    const similarity = total ? Math.round((same / total) * 100) : 100;
    return { aLines, bLines, similarity };
  }, [result]);

  // The currently-navigated hunk — highlighted in DiffPane so prev/next gives
  // visible feedback even when the (folded) diff fits the viewport and nothing
  // actually scrolls.
  const activeHunkIndex = result && result.hunks.length ? Math.min(hunkIdx, result.hunks.length - 1) : undefined;
  const activeHunk = activeHunkIndex !== undefined && result ? result.hunks[activeHunkIndex] : undefined;

  const dropA = useFileDrop((files) => loadFile("a", files[0]));
  const dropB = useFileDrop((files) => loadFile("b", files[0]));
  // Replacing a long selection can shrink the document in one keystroke.
  // Keep the active textarea mounted until focus leaves it.
  const [focusedPreview, setFocusedPreview] = useState<"a" | "b" | null>(null);

  const renderSide = (side: "a" | "b") => {
    const s = side === "a" ? a : b;
    const sideLabel = side === "a" ? t("sideA") : t("sideB");
    const copyLabel = side === "a" ? t("copyA") : t("copyB");
    const stats = side === "a" ? aStats : bStats;
    const { isDraggingFile: isDragging, dropProps } = side === "a" ? dropA : dropB;

    return (
      <div
        key={side}
        className={`${styles.pane}${isDragging ? ` ${styles.paneDragging}` : ""}`}
        {...dropProps}>
        <div className={styles.paneHead}>
          <span className={`${styles.paneTag} ${side === "a" ? styles.paneTagA : styles.paneTagB}`}>
            <i aria-hidden />
            {sideLabel}
          </span>
          <span className={styles.paneFile} title={isDragging ? t("dropFileHere") : (s.filename ?? t("manualInput"))}>
            {isDragging ? t("dropFileHere") : (s.filename ?? t("manualInput"))}
          </span>
          {s.text !== "" && stats.isEditable && (
            <span className={styles.paneMeta}>{tCommon("lineCount", { count: stats.totalLines })}</span>
          )}
          <span className={styles.paneTools}>
            {/* Encoding only matters for decoding uploaded bytes — surface it
                contextually once a file is loaded, not as a dead disabled
                control that clutters the manual-input default state. */}
            {s.file && (
              <Select
                size="small"
                value={s.encoding}
                style={{ width: 92 }}
                aria-label={tCommon("fileEncoding")}
                onChange={(enc) => changeEncoding(side, enc)}
                options={ENCODINGS.map((enc) => ({ value: enc, label: enc }))}
              />
            )}
            <Upload accept={ACCEPT} beforeUpload={(f) => loadFile(side, f)} showUploadList={false} maxCount={1}>
              <Button size="small" type="text" icon={<UploadOutlined aria-hidden />}>{t("fill")}</Button>
            </Upload>
            <Tooltip title={copyLabel}>
              <Button
                size="small"
                type="text"
                icon={<CopyOutlined aria-hidden />}
                aria-label={copyLabel}
                disabled={!s.text}
                onClick={() => copyToClipboard(s.text, sideLabel)}
              />
            </Tooltip>
            <Tooltip title={t("clearSide")}>
              <Button
                size="small"
                type="text"
                icon={<CloseOutlined aria-hidden />}
                aria-label={`${t("clearSide")} ${sideLabel}`}
                disabled={!s.text && !s.file}
                onClick={() => clearSide(side)}
              />
            </Tooltip>
          </span>
        </div>
        {stats.isTooLong || focusedPreview === side ? (
          <div
            className={styles.preview}
            onFocus={(event) => {
              if (event.target instanceof HTMLTextAreaElement) setFocusedPreview(side);
            }}
            onBlur={() => setFocusedPreview(null)}>
            <SourceArea
              documentId={s.documentId}
              sourceText={s.text}
              setSourceText={(text) => editText(side, text)}
              stats={stats}
              ariaLabel={sideLabel}
              variant="borderless"
              textDirection="auto"
              rows={12}
            />
          </div>
        ) : (
          <CodeInput
            value={s.text}
            onChange={(text) => editText(side, text)}
            ariaLabel={sideLabel}
            placeholder={tCommon("pasteUploadContent")}
            minRows={8}
            maxRows={14}
          />
        )}
      </div>
    );
  };

  // Readout + DiffPane are rendered in exactly ONE place at a time (inline, or
  // inside the fullscreen overlay) so the single paneRef/virtualizer is never
  // duplicated. The overlay reuses these same elements.
  const readout = result && (
    <div className={styles.readout}>
      {compare && (
        <span className={styles.metric}>
          <span className={styles.metricLabel}>{t("similarityLabel")}</span>
          <span className={styles.metricBig} style={{ color: compare.similarity === 100 ? "var(--td-add-text)" : "var(--td-text)" }}>
            {compare.similarity}%
          </span>
        </span>
      )}
      <Tooltip title={t("stats", { count: result.stats.mods + result.stats.adds + result.stats.dels, mods: result.stats.mods, adds: result.stats.adds, dels: result.stats.dels })}>
        {/* dir=ltr: `+`/`~` here are prefixes, but a neutral at the start of an RTL
            run resolves to the paragraph direction — /ar rendered them as `0+`. */}
        <span dir="ltr" className={styles.counts}>
          <span className={`${styles.countPill} ${styles.cMod}`}>~{result.stats.mods}</span>
          <span className={`${styles.countPill} ${styles.cAdd}`}>+{result.stats.adds}</span>
          <span className={`${styles.countPill} ${styles.cDel}`}>−{result.stats.dels}</span>
        </span>
      </Tooltip>
      {compare && <span className={styles.totals}>{t("linesAB", { a: compare.aLines, b: compare.bLines })}</span>}
      {format === "json" && (
        <Typography.Text type="warning" style={{ fontSize: 12 }}>
          {t("jsonAsText")}
        </Typography.Text>
      )}
    </div>
  );

  const navControls = result && (
    <Space.Compact size="small">
      <Button icon={<UpOutlined aria-hidden />} title={`${t("prev")} (Alt+↑ / Shift+F7)`} aria-label={t("prev")} onClick={() => gotoHunk(hunkIdx - 1)} disabled={!result.hunks.length} />
      <Button
        disabled={!result.hunks.length}
        onClick={() => gotoHunk(hunkIdx)}
        style={{ fontFamily: "var(--td-mono)" }}>
        {result.hunks.length ? t("blockNav", { i: hunkIdx + 1, n: result.hunks.length }) : "0 / 0"}
      </Button>
      <Button icon={<DownOutlined aria-hidden />} title={`${t("next")} (Alt+↓ / F7)`} aria-label={t("next")} onClick={() => gotoHunk(hunkIdx + 1)} disabled={!result.hunks.length} />
    </Space.Compact>
  );

  const autoHighlightLabel = useMemo(() => {
    if (!autoHighlightLang) return t("highlightNoneShort");
    return SYNTAX_LANGUAGES.find((l) => l.value === autoHighlightLang)?.label ?? autoHighlightLang;
  }, [autoHighlightLang, t]);

  const highlightOptions = useMemo(
    () => [
      {
        value: "auto" as HighlightSelection,
        label: `${t("highlightAuto")} · ${autoHighlightLabel}`,
        shortLabel: autoHighlightLang ? `${t("highlightAuto")} · ${autoHighlightLabel}` : t("highlightNoneShort"),
        search: `${t("highlightAuto")} auto ${autoHighlightLabel} ${autoHighlightLang ?? ""}`.toLowerCase(),
      },
      {
        value: "none" as HighlightSelection,
        label: t("highlightNone"),
        shortLabel: t("highlightNoneShort"),
        search: `${t("highlightLabel")} ${t("highlightNone")} ${t("highlightNoneShort")} none plain text`.toLowerCase(),
      },
      ...SYNTAX_LANGUAGES.map((lang) => ({
        value: lang.value as HighlightSelection,
        label: lang.label,
        shortLabel: lang.label,
        search: `${lang.label} ${lang.value} ${"keywords" in lang ? lang.keywords : ""}`.toLowerCase(),
      })),
    ],
    [autoHighlightLang, autoHighlightLabel, t],
  );

  const optionBar = result && (
    <div className={styles.studioOptions}>
      <div className={styles.optionGroup}>
        <Select<FormatKind | "auto">
          size="small"
          value={formatOverride}
          onChange={setFormatOverride}
          style={{ minWidth: 132 }}
          aria-label={t("formatLabel")}
          options={[
            { value: "auto", label: `${t("detectedAs")}: ${t(("format" + format[0].toUpperCase() + format.slice(1)) as never)}` },
            ...FORMATS.map((fmt) => ({ value: fmt, label: t(("format" + fmt[0].toUpperCase() + fmt.slice(1)) as never) })),
          ]}
        />

        <Select<HighlightSelection>
          size="small"
          value={highlightOverride}
          onChange={setHighlightOverride}
          style={{ minWidth: 148 }}
          aria-label={t("highlightLabel")}
          popupMatchSelectWidth={200}
          showSearch={{
            filterOption: (input, option) => {
              const q = input.trim().toLowerCase();
              if (!q) return true;
              const search = typeof option?.search === "string" ? option.search : "";
              return search.includes(q);
            },
          }}
          labelRender={(item) => {
            const matched = highlightOptions.find((o) => o.value === item.value);
            return `${t("highlightLabel")}: ${matched?.shortLabel ?? item.label}`;
          }}
          options={highlightOptions}
        />

        {effectiveHighlightLang && (
          <Select<string>
            size="small"
            style={{ minWidth: 148 }}
            prefix={<BgColorsOutlined aria-hidden />}
            title={`${t("highlightLabel")} · ${tCommon("toggleTheme")}`}
            aria-label={`${t("highlightLabel")} · ${tCommon("toggleTheme")}`}
            value={syntaxTheme}
            options={THEME_OPTIONS}
            onChange={setSyntaxTheme}
            onInputKeyDown={(event) => {
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              if (event.altKey || event.ctrlKey || event.metaKey) return;
              event.preventDefault();
              if (event.currentTarget.getAttribute("aria-expanded") === "true") {
                previewThemeOnActive.current = true;
              } else {
                // A closed Select does not move the active option on the first arrow.
                const step = event.key === "ArrowDown" ? 1 : -1;
                const count = syntaxThemeNames.length;
                setSyntaxTheme(syntaxThemeNames[(syntaxThemeNames.indexOf(syntaxTheme) + step + count) % count]);
              }
            }}
            onActive={(value) => {
              // Ant Design also activates options on hover and when opening.
              if (!previewThemeOnActive.current) return;
              previewThemeOnActive.current = false;
              if (value) setSyntaxTheme(value);
            }}
          />
        )}

        <span className={styles.optionDivider} aria-hidden />

        <span className={styles.optionCluster}>
          <button
            type="button"
            className={`${styles.optionPill}${diffOnly ? ` ${styles.optionPillActive}` : ""}`}
            aria-pressed={diffOnly}
            onClick={() => setDiffOnly((v) => !v)}>
            {t("diffOnly")}
          </button>
          <Tooltip title={t("contextTooltip")}>
            <Select<number>
              size="small"
              value={context}
              disabled={!diffOnly}
              onChange={setContext}
              style={{ width: 112 }}
              aria-label={t("contextLinesLabel")}
              options={[0, 1, 3, 5, 10].map((n) => ({ value: n, label: n === 0 ? t("contextNone") : t("contextLines", { n }) }))}
            />
          </Tooltip>
        </span>

        <span className={styles.optionDivider} aria-hidden />

        <button
          type="button"
          className={`${styles.optionPill}${charLevel ? ` ${styles.optionPillActive}` : ""}`}
          aria-pressed={charLevel}
          disabled={view === "redline"}
          onClick={() => setCharLevel((v) => !v)}>
          {t("charLevel")}
        </button>

        <button
          type="button"
          className={`${styles.optionPill}${ignoreWhitespace ? ` ${styles.optionPillActive}` : ""}`}
          aria-pressed={ignoreWhitespace}
          onClick={() => setIgnoreWhitespace((v) => !v)}>
          {t("ignoreWhitespace")}
        </button>

        <button
          type="button"
          className={`${styles.optionPill}${ignoreCase ? ` ${styles.optionPillActive}` : ""}`}
          aria-pressed={ignoreCase}
          onClick={() => setIgnoreCase((v) => !v)}>
          {t("ignoreCase")}
        </button>
      </div>

      {!maximized && !showCollapsedBar && (
        <Button size="small" type="text" danger icon={<ClearOutlined aria-hidden />} onClick={clearAll}>
          {t("clearBoth")}
        </Button>
      )}
    </div>
  );

  return (
    <div className={styles.surface}>
      {/* Background goes inert while maximized so Tab/AT can't reach the controls
          hidden behind the fixed overlay. */}
      <div className={styles.workspace} inert={maximized || undefined}>
        {/* Tier 1: Inputs — collapsible summary bar once a diff is present, or
            full side-by-side editors with center swap button. */}
        {showCollapsedBar ? (
          <div className={styles.collapsedBar}>
            <div dir="ltr" className={styles.collapsedSides}>
              <span className={styles.collapsedSide}>
                <i className={`${styles.dotA}`} aria-hidden />
                <span className={styles.collapsedTag}>{t("sideA")}</span>
                <span className={styles.collapsedName} title={a.filename ?? t("manualInput")}>{a.filename ?? t("manualInput")}</span>
                <span className={styles.collapsedLines}>{tCommon("lineCount", { count: aLines })}</span>
              </span>
              <Tooltip title={t("swap")}>
                <Button size="small" type="text" icon={<SwapOutlined aria-hidden />} aria-label={t("swap")} onClick={swap} />
              </Tooltip>
              <span className={styles.collapsedSide}>
                <i className={`${styles.dotB}`} aria-hidden />
                <span className={styles.collapsedTag}>{t("sideB")}</span>
                <span className={styles.collapsedName} title={b.filename ?? t("manualInput")}>{b.filename ?? t("manualInput")}</span>
                <span className={styles.collapsedLines}>{tCommon("lineCount", { count: bLines })}</span>
              </span>
            </div>
            <div className={styles.collapsedActions}>
              <Button size="small" icon={<EditOutlined aria-hidden />} onClick={() => setInputsCollapsed(false)}>
                {t("expandInputs")}
              </Button>
              <Button size="small" type="text" danger icon={<ClearOutlined aria-hidden />} onClick={clearAll}>
                {t("clearBoth")}
              </Button>
            </div>
          </div>
        ) : (
          /* LTR-pinned together with the diff below: A/B's left-to-right order is
             the one pairing the result rows have to agree with. */
          <div dir="ltr" className={styles.inputGrid}>
            {renderSide("a")}
            <div className={styles.swapCol}>
              <Tooltip title={t("swap")}>
                <Button
                  size="small"
                  className={styles.swapBtn}
                  icon={<SwapOutlined aria-hidden />}
                  aria-label={t("swap")}
                  disabled={!hasAnyContent}
                  onClick={swap}
                />
              </Tooltip>
            </div>
            {renderSide("b")}
          </div>
        )}

        {!result && !aborted && isComputing && (
          <div className={styles.emptyBar}>
            <Spin size="small" />
          </div>
        )}

        {!result && !aborted && !isComputing && (
          <div className={styles.emptyBar}>
            {!hasAnyContent ? (
              <>
                <span className={styles.emptyHint}>{t("emptyHint")}</span>
                <Button size="small" icon={<FileTextOutlined aria-hidden />} onClick={loadSample}>
                  {tCommon("loadExample")}
                </Button>
              </>
            ) : (
              <>
                <span className={styles.emptyHint}>{t("waitingOtherSide")}</span>
                <Space size="small">
                  <Button size="small" icon={<SwapOutlined aria-hidden />} onClick={swap}>{t("swap")}</Button>
                  <Button size="small" type="text" danger icon={<ClearOutlined aria-hidden />} onClick={clearAll}>{t("clearBoth")}</Button>
                </Space>
              </>
            )}
          </div>
        )}

        {aborted && (
          <Alert
            type="warning"
            showIcon
            title={t("largeWarning")}
            description={t("linesAB", { a: aLines, b: bLines })}
            action={
              <Button size="small" onClick={() => setAttempt(n => n + 1)}>
                {t("computeAnyway")}
              </Button>
            }
          />
        )}
      </div>

      {/* Result zone — a STABLE sibling rendered in the SAME position whether inline
          or maximized, so the DiffPane never remounts and simply keeps its scroll
          across the toggle (no jump-to-top). Lives OUTSIDE the inert wrapper so it
          stays interactive as the fullscreen overlay. */}
      {preview && (
        <div
          ref={overlayRef}
          className={maximized ? styles.overlay : styles.resultZone}
          {...(maximized ? { tabIndex: -1, role: "dialog", "aria-modal": true, "aria-label": t("maximize") } : {})}>
          <div className={maximized ? `${styles.studio} ${styles.studioMax}` : styles.studio}>
            <div className={styles.studioHead}>
              {readout}
              <div className={styles.studioActions}>
                <Segmented<DiffViewMode>
                  size="small"
                  value={view}
                  onChange={setView}
                  options={[
                    { value: "split", label: t("viewSplit") },
                    { value: "unified", label: t("viewUnified") },
                    { value: "redline", label: t("viewRedline") },
                  ]}
                />
                {navControls}
                <Dropdown menu={{ items: exportMenuItems }} trigger={["click"]} autoFocus>
                  <Button size="small" aria-haspopup="menu" icon={<DownloadOutlined aria-hidden />}>
                    {t("exportDiff")}
                    <DownOutlined aria-hidden style={{ fontSize: 10 }} />
                  </Button>
                </Dropdown>
                {!maximized && !showCollapsedBar && (
                  <Button size="small" icon={<UpOutlined aria-hidden />} onClick={() => setInputsCollapsed(true)}>
                    {t("collapseInputs")}
                  </Button>
                )}
                <Button
                  size="small"
                  icon={maximized ? <FullscreenExitOutlined aria-hidden /> : <FullscreenOutlined aria-hidden />}
                  onClick={() => setMaximized((m) => !m)}>
                  {maximized ? t("exitMaximize") : t("maximize")}
                </Button>
              </div>
            </div>

            {optionBar}

            <FirstDiffBanner first={preview.first} onJump={() => gotoHunk(0)} embedded />

            <DiffPane
              ref={paneRef}
              result={preview}
              diffOnly={diffOnly}
              context={context}
              view={view}
              ignoreCase={ignoreCase}
              activeHunk={activeHunk}
              activeHunkIndex={activeHunkIndex}
              aLabel={a.filename ?? t("manualInput")}
              bLabel={b.filename ?? t("manualInput")}
              labels={{ sideA: t("sideA"), sideB: t("sideB"), foldHidden: (n) => t("foldHidden", { n }) }}
              onSelectHunk={gotoHunk}
              onPickHunk={selectHunk}
              maximized={maximized}
              expanded={expandedFolds}
              onExpand={(key) => setExpandedFolds((prev) => new Set(prev).add(key))}
              highlight={activeHighlight}
              syntaxStyle={activeHighlight ? syntaxThemeStyle(syntaxTheme) : undefined}
              embedded
            />
          </div>
        </div>
      )}
    </div>
  );
};

export default TextDiff;
