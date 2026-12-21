"use client";

import { useFileDrop } from "@/app/hooks/useFileDrop";
import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Alert, App, Button, Dropdown, Segmented, Select, Space, Spin, Tooltip, Typography, Upload, type MenuProps } from "antd";
import {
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
import { createPatch } from "diff";
import { decodeFileBytes, normalizeNewlines, getFileTypePresetConfig } from "@/app/utils";
import { useLocalStorage } from "@/app/hooks/useLocalStorage";
import { useCopyToClipboard } from "@/app/hooks/useCopyToClipboard";
import { useFileExport } from "@/app/hooks/useFileExport";
import { computeDiff, detectFormat, type DiffResult } from "@/app/components/diff/diffEngine";
import { computeDiffAsync } from "@/app/components/diff/computeDiffAsync";
import { getDiffExportNames } from "@/app/components/diff/exportNames";
import type { FormatKind } from "@/app/components/diff/formats";
import DiffPane, { type DiffPaneHandle, type DiffViewMode } from "@/app/components/diff/DiffPane";
import { formatCriticMarkup, formatRedlineHtml, printRedlineHtml } from "@/app/components/diff/redline";
import FirstDiffBanner from "./FirstDiffBanner";
import CodeInput from "./CodeInput";
import styles from "./textDiff.module.css";

const ENCODINGS = ["utf-8", "gbk", "big5", "utf-16le"] as const;
const FORMATS: FormatKind[] = ["plain", "csv", "tsv", "ini", "json"];
const SYNC_DIFF_CHAR_LIMIT = 10_000;

interface DiffRequestKey {
  aText: string;
  bText: string;
  format: FormatKind;
  ignoreWhitespace: boolean;
  ignoreCase: boolean;
  charLevel: boolean;
  force: boolean;
}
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

interface SideState { text: string; bytes: ArrayBuffer | null; filename: string | null; encoding: string; }
const emptySide: SideState = { text: "", bytes: null, filename: null, encoding: "utf-8" };

const countLines = (s: string) => (s === "" ? 0 : s.split("\n").length);

const TextDiff = () => {
  const t = useTranslations("TextDiff");
  const tCommon = useTranslations("common");
  const { message } = App.useApp();
  const exportFile = useFileExport();

  const [a, setA] = useState<SideState>(emptySide);
  const [b, setB] = useState<SideState>(emptySide);
  const [formatOverride, setFormatOverride] = useLocalStorage<FormatKind | "auto">("text-diff-format", "auto");
  const [ignoreWhitespace, setIgnoreWhitespace] = useLocalStorage("text-diff-ignoreWhitespace", false);
  const [ignoreCase, setIgnoreCase] = useLocalStorage("text-diff-ignoreCase", false);
  const [charLevel, setCharLevel] = useLocalStorage("text-diff-charLevel", true);
  const [diffOnly, setDiffOnly] = useLocalStorage("text-diff-diffOnly", true);
  const [context, setContext] = useLocalStorage("text-diff-context", 1);
  const [view, setView] = useLocalStorage<DiffViewMode>("text-diff-view", "split");
  const [hunkIdx, setHunkIdx] = useState(0);
  const [expandedFolds, setExpandedFolds] = useState<Set<number>>(() => new Set());
  const [forceCompute, setForceCompute] = useState(false); // user opted into a full diff after a timeout
  const [maximized, setMaximized] = useState(false); // fullscreen the diff for large-screen comparison
  const [inputsCollapsed, setInputsCollapsed] = useState(false);
  const { copyToClipboard } = useCopyToClipboard();

  const paneRef = useRef<DiffPaneHandle>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  // Per-side load sequence: a file decode is async (jschardet lazy-load), so a
  // stale onload could otherwise clobber text the user typed (or a newer file)
  // while it was decoding. Any mutation bumps the side's seq to supersede it.
  const loadSeq = useRef<{ a: number; b: number }>({ a: 0, b: 0 });

  // useDeferredValue keeps typing responsive: the textarea updates immediately,
  // then the heavy diff recomputes at lower priority and is abandoned if the
  // user keeps typing — no per-keystroke O(n×m) jank.
  const aText = useDeferredValue(a.text);
  const bText = useDeferredValue(b.text);
  const bothPresent = aText.trim() !== "" && bText.trim() !== "";
  const hasAnyContent = Boolean(a.text || b.text || a.bytes || b.bytes);

  const format: FormatKind = useMemo(
    () => (formatOverride !== "auto" ? formatOverride : detectFormat(a.filename ?? b.filename, aText || bText)),
    [formatOverride, a.filename, b.filename, aText, bText],
  );

  // Any content change re-arms the timeout guard: a forced full compare applies
  // only to the inputs it was requested for, not to whatever is typed next.
  // (Render-time reset per React's "adjust state when inputs change" pattern,
  // same as prevResult below — guarded so it can't loop.)
  const [prevInputs, setPrevInputs] = useState({ a: aText, b: bText });
  const inputsChanged = prevInputs.a !== aText || prevInputs.b !== bText;
  if (inputsChanged) {
    setPrevInputs({ a: aText, b: bText });
    setForceCompute(false);
  }
  // Apply the reset THIS render: `forceCompute` state lags by one render, so
  // without this an edit after a force would run one full (slow) compare before
  // the timeout guard re-arms on the next render.
  const effectiveForce = forceCompute && !inputsChanged;

  // Keep small diffs synchronous for instant keystroke feedback; offload large
  // inputs and forced full compares to the Web Worker so the main thread stays responsive.
  const shouldComputeAsync = bothPresent && (effectiveForce || aText.length + bText.length > SYNC_DIFF_CHAR_LIMIT);
  const [asyncDiff, setAsyncDiff] = useState<{ key: DiffRequestKey; result: DiffResult } | null>(null);

  const syncComputed = useMemo(
    () =>
      bothPresent && !shouldComputeAsync
        ? computeDiff(aText, bText, { format, ignoreWhitespace, ignoreCase, charLevel }, false)
        : null,
    [bothPresent, shouldComputeAsync, aText, bText, format, ignoreWhitespace, ignoreCase, charLevel],
  );

  useEffect(() => {
    if (!shouldComputeAsync) return;
    const controller = new AbortController();
    const requestKey: DiffRequestKey = {
      aText,
      bText,
      format,
      ignoreWhitespace,
      ignoreCase,
      charLevel,
      force: effectiveForce,
    };
    void computeDiffAsync(
      aText,
      bText,
      { format, ignoreWhitespace, ignoreCase, charLevel },
      controller.signal,
      effectiveForce,
    ).then(
      (nextResult) => {
        if (!controller.signal.aborted) {
          setAsyncDiff({ key: requestKey, result: nextResult });
        }
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [shouldComputeAsync, aText, bText, format, ignoreWhitespace, ignoreCase, charLevel, effectiveForce]);

  const asyncMatches = Boolean(
    asyncDiff &&
      asyncDiff.key.aText === aText &&
      asyncDiff.key.bText === bText &&
      asyncDiff.key.format === format &&
      asyncDiff.key.ignoreWhitespace === ignoreWhitespace &&
      asyncDiff.key.ignoreCase === ignoreCase &&
      asyncDiff.key.charLevel === charLevel &&
      asyncDiff.key.force === effectiveForce,
  );
  const computed = !bothPresent ? null : shouldComputeAsync ? (asyncMatches ? asyncDiff!.result : null) : syncComputed;
  const isComputing = shouldComputeAsync && !asyncMatches;
  // On timeout show only the warning — no diff. `result` is null'd so every diff
  // surface (banner, toolbar, readout, pane) skips, leaving the warning + force.
  const aborted = !!computed?.aborted;
  const result = aborted ? null : computed;
  const showCollapsedBar = inputsCollapsed && !!result;

  // When the diff recomputes (text/options changed), the old block index is
  // stale — reset it so the "i / n" counter can't show an impossible i > n.
  // Navigation clicks keep the same memoized `result`, so they don't reset.
  const [prevResult, setPrevResult] = useState(result);
  if (prevResult !== result) {
    setPrevResult(result);
    setHunkIdx(0);
    setExpandedFolds(new Set());
  }

  const loadFile = (side: "a" | "b", file: File) => {
    const seq = ++loadSeq.current[side];
    const reader = new FileReader();
    reader.onload = async (e) => {
      const buffer = e.target?.result as ArrayBuffer;
      try {
        const text = normalizeNewlines(await decodeFileBytes(buffer));
        if (seq !== loadSeq.current[side]) return; // superseded by a newer load or a user edit
        const next: SideState = { text, bytes: buffer, filename: file.name, encoding: "utf-8" };
        (side === "a" ? setA : setB)(next);
        if (/\uFFFD/.test(text)) message.warning(t("notTextFile"));
      } catch {
        if (seq !== loadSeq.current[side]) return;
        // 解码失败【仍然留住 bytes】。右上角那个编码选择器以 s.bytes 为渲染
        // 条件,而 changeEncoding 只需要 bytes —— 它正是为「自动识别不出来的
        // 文件」存在的。丢掉 bytes 等于把唯一的补救入口一起关掉:用户既看不到
        // 内容,也没法手动指定编码,这个文件就彻底 diff 不了了。
        // (decodeFileBytes 对识别不出的编码抛出而非回退成 U+FFFD 之后,这条
        //  分支从「几乎走不到」变成了这类文件的常规路径。)
        (side === "a" ? setA : setB)({ text: "", bytes: buffer, filename: file.name, encoding: "utf-8" });
        message.error(t("notTextFile"));
      }
    };
    reader.readAsArrayBuffer(file);
    return false; // suppress antd auto-upload
  };

  const changeEncoding = (side: "a" | "b", encoding: string) => {
    const s = side === "a" ? a : b;
    if (!s.bytes) return;
    try {
      const text = normalizeNewlines(new TextDecoder(encoding).decode(s.bytes));
      (side === "a" ? setA : setB)({ ...s, encoding, text });
    } catch {
      message.error(t("notTextFile"));
    }
  };

  const editText = (side: "a" | "b", text: string) => {
    loadSeq.current[side]++; // cancel any in-flight file decode for this side
    (side === "a" ? setA : setB)((prev) => ({ ...prev, text, bytes: null, filename: null }));
  };

  const clearSide = (side: "a" | "b") => {
    loadSeq.current[side]++;
    (side === "a" ? setA : setB)(emptySide);
  };

  const loadSample = () => {
    loadSeq.current.a++;
    loadSeq.current.b++;
    setA({ text: SAMPLE_A, bytes: null, filename: "config-v1.csv", encoding: "utf-8" });
    setB({ text: SAMPLE_B, bytes: null, filename: "config-v2.csv", encoding: "utf-8" });
    setInputsCollapsed(false);
  };

  const swap = () => { loadSeq.current.a++; loadSeq.current.b++; setA(b); setB(a); };
  const clearAll = () => {
    loadSeq.current.a++;
    loadSeq.current.b++;
    setA(emptySide);
    setB(emptySide);
    setHunkIdx(0);
    setForceCompute(false);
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

  const exportPatch = () => {
    // Export is an explicit user action — let it run to completion even on a large
    // raw diff (slow is acceptable when the user clicked it), rather than failing.
    const patch = createPatch(b.filename ?? "diff", a.text, b.text, a.filename ?? t("sideA"), b.filename ?? t("sideB"));
    void exportFile(patch, exportNames.patch);
  };

  const buildHtmlReport = () => {
    if (!result) return "";
    const lang = typeof document !== "undefined" ? (document.documentElement.lang || "en") : "en";
    const dir = typeof document !== "undefined" && document.documentElement.dir === "rtl" ? "rtl" : "ltr";
    const aLabel = a.filename ? `${t("sideA")} · ${a.filename}` : t("sideA");
    const bLabel = b.filename ? `${t("sideB")} · ${b.filename}` : t("sideB");
    const { mods, adds, dels } = result.stats;
    return formatRedlineHtml(
      result.rows,
      {
        title: `${aLabel} → ${bLabel}`,
        aLabel,
        bLabel,
        lang,
        dir,
        labels: {
          deleted: t("redlineDeleted"),
          added: t("redlineAdded"),
          statsSummary: t("stats", { count: mods + adds + dels, mods, adds, dels }),
        },
      },
      { ignoreCase, view, fold: diffOnly ? { context, expanded: expandedFolds, label: (n) => t("foldHidden", { n }) } : undefined },
    );
  };

  const exportHtml = () => {
    const html = buildHtmlReport();
    if (!html) return;
    void exportFile(html, exportNames.html, "text/html;charset=utf-8");
  };

  const printCurrentView = async () => {
    const html = buildHtmlReport();
    if (!html) return;
    if (!(await printRedlineHtml(html, exportNames.printTitle))) {
      message.error(t("printFailed"));
    }
  };

  const exportCriticMarkup = () => {
    if (!result) return;
    const md = formatCriticMarkup(result.rows, { ignoreCase });
    void exportFile(md, exportNames.critic, "text/markdown;charset=utf-8");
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

  const renderSide = (side: "a" | "b") => {
    const s = side === "a" ? a : b;
    const sideLabel = side === "a" ? t("sideA") : t("sideB");
    const copyLabel = side === "a" ? t("copyA") : t("copyB");
    const lines = countLines(s.text);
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
          {s.text !== "" && (
            <span className={styles.paneMeta}>{tCommon("lineCount", { count: lines })}</span>
          )}
          <span className={styles.paneTools}>
            {/* Encoding only matters for decoding uploaded bytes — surface it
                contextually once a file is loaded, not as a dead disabled
                control that clutters the manual-input default state. */}
            {s.bytes && (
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
                disabled={!s.text && !s.bytes}
                onClick={() => clearSide(side)}
              />
            </Tooltip>
          </span>
        </div>
        <CodeInput
          value={s.text}
          onChange={(text) => editText(side, text)}
          ariaLabel={sideLabel}
          placeholder={tCommon("pasteUploadContent")}
          minRows={8}
          maxRows={14}
        />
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
          <span className={styles.metricBig} style={{ color: compare.similarity === 100 ? "var(--td-add)" : "var(--td-text)" }}>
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
      <Button icon={<UpOutlined aria-hidden />} title={t("prev")} aria-label={t("prev")} onClick={() => gotoHunk(hunkIdx - 1)} disabled={!result.hunks.length} />
      <Button style={{ pointerEvents: "none", fontFamily: "var(--td-mono)" }}>
        {result.hunks.length ? t("blockNav", { i: hunkIdx + 1, n: result.hunks.length }) : "0 / 0"}
      </Button>
      <Button icon={<DownOutlined aria-hidden />} title={t("next")} aria-label={t("next")} onClick={() => gotoHunk(hunkIdx + 1)} disabled={!result.hunks.length} />
    </Space.Compact>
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

      {!maximized && (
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
                <span className={styles.collapsedLines}>{tCommon("lineCount", { count: countLines(a.text) })}</span>
              </span>
              <Tooltip title={t("swap")}>
                <Button size="small" type="text" icon={<SwapOutlined aria-hidden />} aria-label={t("swap")} onClick={swap} />
              </Tooltip>
              <span className={styles.collapsedSide}>
                <i className={`${styles.dotB}`} aria-hidden />
                <span className={styles.collapsedTag}>{t("sideB")}</span>
                <span className={styles.collapsedName} title={b.filename ?? t("manualInput")}>{b.filename ?? t("manualInput")}</span>
                <span className={styles.collapsedLines}>{tCommon("lineCount", { count: countLines(b.text) })}</span>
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
            description={t("linesAB", { a: countLines(aText), b: countLines(bText) })}
            action={
              <Button size="small" onClick={() => setForceCompute(true)}>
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
      {result && (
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

            <FirstDiffBanner first={result.first} onJump={() => gotoHunk(0)} embedded />

            <DiffPane
              ref={paneRef}
              result={result}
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
              embedded
            />
          </div>
        </div>
      )}
    </div>
  );
};

export default TextDiff;
