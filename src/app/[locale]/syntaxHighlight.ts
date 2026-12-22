import { WorkerChannel } from "@/app/lib/computation/workerChannel";
import { MAX_HIGHLIGHT_CHARS, WORKER_LIMITS } from "@/app/lib/largeTextPolicy";
import type { FormatKind } from "@/app/components/diff/formats";
import type { DiffHighlightLines } from "@/app/components/diff/syntaxTypes";

export interface SyntaxLanguageOption {
  value: SyntaxLanguage;
  label: string;
  /** Extra search terms (file extensions / aliases) for the searchable dropdown. */
  keywords?: string;
}

export const SYNTAX_LANGUAGES = [
  { value: "assembly", label: "Assembly", keywords: "asm s" },
  { value: "astro", label: "Astro" },
  { value: "bash", label: "Bash / Shell", keywords: "sh shell zsh" },
  { value: "c", label: "C", keywords: "h" },
  { value: "cpp", label: "C++", keywords: "cc cxx hpp cpp" },
  { value: "csharp", label: "C#", keywords: "cs dotnet csharp" },
  { value: "css", label: "CSS" },
  { value: "dart", label: "Dart", keywords: "flutter" },
  { value: "dockerfile", label: "Dockerfile", keywords: "docker" },
  { value: "elixir", label: "Elixir", keywords: "ex exs" },
  { value: "git-diff", label: "Diff / Patch", keywords: "diff patch" },
  { value: "go", label: "Go", keywords: "golang" },
  { value: "graphql", label: "GraphQL", keywords: "gql" },
  { value: "heex", label: "HEEx", keywords: "phoenix elixir" },
  { value: "html", label: "HTML", keywords: "htm xml" },
  { value: "ini", label: "INI", keywords: "conf cfg properties" },
  { value: "java", label: "Java" },
  { value: "javascript", label: "JavaScript", keywords: "js jsx mjs cjs" },
  { value: "json", label: "JSON", keywords: "jsonc json5" },
  { value: "kotlin", label: "Kotlin", keywords: "kt kts" },
  { value: "lua", label: "Lua" },
  { value: "markdown", label: "Markdown", keywords: "md mdx" },
  { value: "nginx", label: "Nginx", keywords: "conf" },
  { value: "objective-c", label: "Objective-C", keywords: "objc m mm" },
  { value: "perl", label: "Perl", keywords: "pl pm" },
  { value: "php", label: "PHP" },
  { value: "powershell", label: "PowerShell", keywords: "ps1 pwsh" },
  { value: "python", label: "Python", keywords: "py" },
  { value: "r", label: "R" },
  { value: "ruby", label: "Ruby", keywords: "rb" },
  { value: "rust", label: "Rust", keywords: "rs" },
  { value: "scss", label: "SCSS / Sass", keywords: "sass" },
  { value: "sql", label: "SQL", keywords: "mysql postgres sqlite" },
  { value: "svelte", label: "Svelte" },
  { value: "swift", label: "Swift" },
  { value: "toml", label: "TOML" },
  { value: "tsx", label: "TSX", keywords: "react typescript" },
  { value: "typescript", label: "TypeScript", keywords: "ts mts cts" },
  { value: "vue", label: "Vue" },
  { value: "yaml", label: "YAML", keywords: "yml" },
] as const;

export type SyntaxLanguage = (typeof SYNTAX_LANGUAGES)[number]["value"];
export type HighlightSelection = "auto" | "none" | SyntaxLanguage;

const VALID_LANGUAGES = new Set<string>(SYNTAX_LANGUAGES.map((l) => l.value));

export function isSyntaxLanguage(value: string): value is SyntaxLanguage {
  return VALID_LANGUAGES.has(value);
}

const EXTENSION_TO_LANGUAGE: Readonly<Record<string, SyntaxLanguage>> = {
  asm: "assembly",
  s: "assembly",
  astro: "astro",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  cs: "csharp",
  css: "css",
  dart: "dart",
  dockerfile: "dockerfile",
  ex: "elixir",
  exs: "elixir",
  diff: "git-diff",
  patch: "git-diff",
  go: "go",
  graphql: "graphql",
  gql: "graphql",
  heex: "heex",
  html: "html",
  htm: "html",
  xml: "html",
  svg: "html",
  ini: "ini",
  conf: "ini",
  cfg: "ini",
  properties: "ini",
  editorconfig: "ini",
  java: "java",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "json",
  json5: "json",
  kt: "kotlin",
  kts: "kotlin",
  lua: "lua",
  md: "markdown",
  markdown: "markdown",
  mdown: "markdown",
  mkd: "markdown",
  mkdn: "markdown",
  mdwn: "markdown",
  mdx: "markdown",
  m: "objective-c",
  mm: "objective-c",
  pl: "perl",
  pm: "perl",
  php: "php",
  ps1: "powershell",
  psm1: "powershell",
  psd1: "powershell",
  py: "python",
  r: "r",
  rb: "ruby",
  rs: "rust",
  scss: "scss",
  sass: "scss",
  sql: "sql",
  svelte: "svelte",
  swift: "swift",
  toml: "toml",
  tsx: "tsx",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  vue: "vue",
  yaml: "yaml",
  yml: "yaml",
};

function languageFromFilename(filename: string | null | undefined): SyntaxLanguage | null {
  if (!filename) return null;
  const base = filename.trim().split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (!base) return null;
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
  if (base === "nginx.conf") return "nginx";
  const dot = base.lastIndexOf(".");
  if (dot < 0 || dot === base.length - 1) return null;
  const extension = base.slice(dot + 1);
  return Object.hasOwn(EXTENSION_TO_LANGUAGE, extension) ? EXTENSION_TO_LANGUAGE[extension] : null;
}

/**
 * High-confidence language resolution for "auto" syntax highlighting:
 * 1. Explicit file extension / filename from either side (e.g. `.dart`, `.tsx`, `Dockerfile`).
 * 2. Strict structured format detection (`json` via JSON.parse, or `ini`).
 * Plain text, CSV, and TSV stay `null` (no heuristic code guessing).
 */
export function detectHighlightLanguage(
  aFilename: string | null | undefined,
  bFilename: string | null | undefined,
  format: FormatKind,
): SyntaxLanguage | null {
  const fromFile = languageFromFilename(aFilename) ?? languageFromFilename(bFilename);
  if (fromFile) return fromFile;
  if (format === "json") return "json";
  if (format === "ini") return "ini";
  return null;
}

export interface HighlightRequest {
  a: string;
  b: string;
  language: SyntaxLanguage;
}

// A fresh worker isolates each request so cancelling a preview never cancels an export.
export async function highlightDiffTexts(
  a: string,
  b: string,
  language: SyntaxLanguage,
  signal?: AbortSignal,
): Promise<DiffHighlightLines | null> {
  if (signal?.aborted || typeof Worker === "undefined") return null;
  // Do not clone huge inputs only to discard them in the syntax scanner.
  if (a.length > MAX_HIGHLIGHT_CHARS) a = "";
  if (b.length > MAX_HIGHLIGHT_CHARS) b = "";
  if (!a && !b) return null;
  const channel = new WorkerChannel(() => new Worker(new URL("./syntaxWorker.ts", import.meta.url), { type: "module" }));
  try {
    return await channel.request<DiffHighlightLines | null>("syntax", { a, b, language } satisfies HighlightRequest, signal, {
      regex: true, timeoutMs: WORKER_LIMITS.grammarLoadMs, scanMs: WORKER_LIMITS.syntaxScanMs,
    });
  } catch {
    return null;
  } finally {
    channel.dispose();
  }
}
