/*!
 * TextMate grammar scanner adapted from MicroLighter 2.2.0
 * (https://github.com/davatron5000/microlighter)
 *
 * MIT License — Copyright (c) 2026 Dave Rupert
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import { MAX_HIGHLIGHT_CHARS, MAX_HIGHLIGHT_LINE_LEN } from "@/app/lib/largeTextPolicy";
import { createGrammarLoader, type LoadedGrammars } from "microlighter/grammar-dependencies.js";
import type { Grammar, GrammarCaptures, GrammarRepositoryEntry, GrammarRule } from "microlighter/grammar.js";
import { normalize } from "@/app/components/diff/diffEngine";
import type { SyntaxLanguage } from "./syntaxHighlight";
import type { DiffHighlightLines, SyntaxToken, SyntaxTokenCategory } from "@/app/components/diff/syntaxTypes";

// Explicit static dynamic-import map so Next.js/Turbopack/Webpack/Vitest split
// every grammar into its own tiny lazy chunk and never lose grammars to dynamic
// template-string import analysis.
const GRAMMAR_LOADERS: Record<SyntaxLanguage, () => Promise<{ default: Grammar }>> = {
  assembly: () => import("microlighter/grammars/assembly.js"),
  astro: () => import("microlighter/grammars/astro.js"),
  bash: () => import("microlighter/grammars/bash.js"),
  c: () => import("microlighter/grammars/c.js"),
  cpp: () => import("microlighter/grammars/cpp.js"),
  csharp: () => import("microlighter/grammars/csharp.js"),
  css: () => import("microlighter/grammars/css.js"),
  dart: () => import("microlighter/grammars/dart.js"),
  dockerfile: () => import("microlighter/grammars/dockerfile.js"),
  elixir: () => import("microlighter/grammars/elixir.js"),
  "git-diff": () => import("microlighter/grammars/git-diff.js"),
  go: () => import("microlighter/grammars/go.js"),
  graphql: () => import("microlighter/grammars/graphql.js"),
  heex: () => import("microlighter/grammars/heex.js"),
  html: () => import("microlighter/grammars/html.js"),
  ini: () => import("microlighter/grammars/ini.js"),
  java: () => import("microlighter/grammars/java.js"),
  javascript: () => import("microlighter/grammars/javascript.js"),
  json: () => import("microlighter/grammars/json.js"),
  kotlin: () => import("microlighter/grammars/kotlin.js"),
  lua: () => import("microlighter/grammars/lua.js"),
  markdown: () => import("microlighter/grammars/markdown.js"),
  nginx: () => import("microlighter/grammars/nginx.js"),
  "objective-c": () => import("microlighter/grammars/objective-c.js"),
  perl: () => import("microlighter/grammars/perl.js"),
  php: () => import("microlighter/grammars/php.js"),
  powershell: () => import("microlighter/grammars/powershell.js"),
  python: () => import("microlighter/grammars/python.js"),
  r: () => import("microlighter/grammars/r.js"),
  ruby: () => import("microlighter/grammars/ruby.js"),
  rust: () => import("microlighter/grammars/rust.js"),
  scss: () => import("microlighter/grammars/scss.js"),
  sql: () => import("microlighter/grammars/sql.js"),
  svelte: () => import("microlighter/grammars/svelte.js"),
  swift: () => import("microlighter/grammars/swift.js"),
  toml: () => import("microlighter/grammars/toml.js"),
  tsx: () => import("microlighter/grammars/tsx.js"),
  typescript: () => import("microlighter/grammars/typescript.js"),
  vue: () => import("microlighter/grammars/vue.js"),
  yaml: () => import("microlighter/grammars/yaml.js"),
};

const loadGrammars = createGrammarLoader(async (language) => {
  if (!Object.hasOwn(GRAMMAR_LOADERS, language)) return null;
  try {
    const mod = await GRAMMAR_LOADERS[language as SyntaxLanguage]();
    return mod.default;
  } catch {
    return null;
  }
});

// Safety caps so minified bundles or huge files can't stall the UI thread.
const MAX_SCAN_TIME_MS = 250;

const CATEGORIES: readonly SyntaxTokenCategory[] = [
  "comment",
  "keyword",
  "string",
  "constant",
  "function",
  "type",
  "variable",
  "property",
  "tag",
  "selector",
  "inserted",
  "deleted",
];

const CATEGORY_ID: Record<SyntaxTokenCategory, number> = {
  comment: 1,
  keyword: 2,
  string: 3,
  constant: 4,
  function: 5,
  type: 6,
  variable: 7,
  property: 8,
  tag: 9,
  selector: 10,
  inserted: 11,
  deleted: 12,
};

/** Map MicroLighter's flattened scope category to our 12 visual token groups. */
function mapScopeToCategory(scope: string): SyntaxTokenCategory | undefined {
  const parts = scope.split(".");
  const [first, second, third] = parts;
  const last = parts[parts.length - 1] ?? "";

  let raw: string | undefined;
  if (first === "markup" && (second === "quote" || second === "inserted" || second === "deleted" || second === "raw")) {
    raw = second;
  } else if (first === "entity" && second === "name") {
    raw = third;
  } else if (scope.startsWith("constant.character.entity")) {
    raw = "character-entity";
  } else if (parts.includes("numeric")) {
    raw = "numeric";
  } else if (scope.startsWith("support.type.property-name")) {
    raw = "property";
  } else if (parts.includes("attribute-value")) {
    raw = "attribute-value";
  } else if (scope.startsWith("string.other.link")) {
    raw = "link";
  } else if (
    last === "doctype" ||
    last === "at-rule" ||
    last === "important" ||
    last === "regexp" ||
    last === "boolean" ||
    last === "symbol" ||
    last === "operator" ||
    last === "attribute-name"
  ) {
    raw = last;
  } else if (
    first === "comment" ||
    first === "string" ||
    first === "constant" ||
    first === "storage" ||
    first === "keyword" ||
    first === "variable" ||
    first === "punctuation" ||
    first === "entity" ||
    first === "support"
  ) {
    raw = first;
  }

  switch (raw) {
    case "comment":
    case "quote":
      return "comment";
    case "keyword":
    case "storage":
    case "at-rule":
    case "doctype":
    case "important":
    case "section":
      return "keyword";
    case "string":
    case "regexp":
    case "attribute-value":
    case "link":
    case "raw":
      return "string";
    case "numeric":
    case "boolean":
    case "constant":
    case "symbol":
    case "character-entity":
    case "anchor":
    case "entity":
      return "constant";
    case "function":
    case "decorator":
    case "animation":
      return "function";
    case "type":
    case "support":
      return "type";
    case "variable":
    case "interpolation":
      return "variable";
    case "property":
    case "key":
    case "attribute-name":
      return "property";
    case "tag":
      return "tag";
    case "selector":
      return "selector";
    case "inserted":
      return "inserted";
    case "deleted":
      return "deleted";
    // operator & punctuation intentionally inherit default text color to cut DOM/HTML bloat.
    default:
      return undefined;
  }
}

interface RawRange {
  start: number;
  end: number;
  catId: number;
}

type MatchIndices = RegExpIndicesArray & { 0: [number, number] };
type MatchOffsets = { indices: MatchIndices };
type Match = RegExpExecArray & MatchOffsets;
interface RuleContext {
  grammar: Grammar;
  rule: GrammarRule;
}

const NO_MATCH: MatchOffsets = { indices: [[Infinity, Infinity]] as unknown as MatchIndices };

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function expandEnd(pattern: string, beginMatch: Match): string {
  return pattern.replace(/\\(\d+)/g, (reference, index) => {
    const captured = beginMatch[Number(index)];
    return captured === undefined ? reference : escapeRegex(captured);
  });
}

function getRules(rule: GrammarRepositoryEntry | GrammarRule[] | undefined): GrammarRule[] {
  if (!rule) return [];
  if (Array.isArray(rule)) return rule;
  if ("match" in rule && rule.match) return [rule as GrammarRule];
  if ("begin" in rule && rule.begin) return [rule as GrammarRule];
  if ("include" in rule && rule.include) return [rule as GrammarRule];
  return rule.patterns ?? [];
}

/**
 * Scan normalized full text with a loaded MicroLighter grammar, returning raw
 * ranges ordered outer-to-inner so inner captures and nested rules override outer coats.
 */
function scanText(text: string, grammar: Grammar, grammars: LoadedGrammars): RawRange[] {
  if (!text) return [];

  const ranges: RawRange[] = [];
  const regexes = new Map<string, RegExp>();
  const matches = new Map<string, MatchOffsets>();
  const deadline = Date.now() + MAX_SCAN_TIME_MS;
  let steps = 0;
  let timedOut = false;

  const pushRange = (start: number, end: number, scope: string) => {
    if (start >= end) return;
    const cat = mapScopeToCategory(scope);
    if (!cat) return;
    ranges.push({ start, end, catId: CATEGORY_ID[cat] });
  };

  const addCaptures = (match: Match, captures?: GrammarCaptures) => {
    if (!captures) return;
    for (const [index, capture] of Object.entries(captures)) {
      const offsets = match.indices[Number(index)];
      if (offsets) pushRange(offsets[0], offsets[1], capture.name);
    }
  };

  const exec = (pattern: string, start: number, end: number): Match | null => {
    let match = matches.get(pattern);
    if (!match || match.indices[0][0] < start) {
      let regex = regexes.get(pattern);
      if (!regex) {
        try {
          regex = new RegExp(pattern, "dgm");
        } catch {
          matches.set(pattern, NO_MATCH);
          return null;
        }
        regexes.set(pattern, regex);
      }
      regex.lastIndex = start;
      match = (regex.exec(text) as Match | null) || NO_MATCH;
      matches.set(pattern, match);
    }
    return match.indices[0][0] < end && match.indices[0][1] <= end ? (match as Match) : null;
  };

  const resolveInclude = (include: string, curGrammar: Grammar, baseGrammar: Grammar) => {
    if (include === "$self") return { grammar: curGrammar, rules: curGrammar.patterns };
    if (include === "$base") return { grammar: baseGrammar, rules: baseGrammar.patterns };
    if (include[0] === "#") {
      return { grammar: curGrammar, rules: getRules(curGrammar.repository?.[include.slice(1)]) };
    }
    const [scopeName, repositoryName] = include.split("#");
    const includedGrammar = grammars.scopes.get(scopeName);
    if (!includedGrammar) return null;
    return {
      grammar: includedGrammar,
      rules: repositoryName
        ? getRules(includedGrammar.repository?.[repositoryName])
        : includedGrammar.patterns,
    };
  };

  const expandRules = (
    rules: GrammarRule[],
    curGrammar: Grammar,
    baseGrammar: Grammar,
    activeIncludes = new Set<string>(),
  ): RuleContext[] => {
    const expanded: RuleContext[] = [];
    for (const rule of rules) {
      if (rule.include) {
        const includeKey = `${curGrammar.scopeName}:${rule.include}`;
        if (activeIncludes.has(includeKey)) continue;
        const included = resolveInclude(rule.include, curGrammar, baseGrammar);
        if (!included) continue;
        const nextIncludes = new Set(activeIncludes);
        nextIncludes.add(includeKey);
        expanded.push(...expandRules(included.rules, included.grammar, baseGrammar, nextIncludes));
        continue;
      }
      if (rule.match || (rule.begin && rule.end)) {
        expanded.push({ grammar: curGrammar, rule });
      }
    }
    return expanded;
  };

  const nextRule = (contexts: RuleContext[], start: number, end: number): (RuleContext & { match: Match }) | null => {
    let winner: (RuleContext & { match: Match }) | null = null;
    for (const context of contexts) {
      const pattern = (context.rule.match || context.rule.begin) as string;
      const match = exec(pattern, start, end);
      if (!match) continue;
      if (!winner || match.indices[0][0] < winner.match.indices[0][0]) {
        winner = { ...context, match };
      }
    }
    return winner;
  };

  const scanRegion = (
    rules: GrammarRule[],
    start: number,
    end: number,
    curGrammar: Grammar,
    baseGrammar: Grammar = curGrammar,
    closing: { pattern: string; applyEndPatternLast?: boolean } | null = null,
    depth = 0,
  ): { contentEnd: number; end: number; match: Match | null } => {
    if (depth > 32 || timedOut) return { contentEnd: end, end, match: null };
    const contexts = expandRules(rules, curGrammar, baseGrammar);
    let cursor = start;

    while (cursor < end) {
      if ((++steps & 255) === 0 && Date.now() > deadline) {
        timedOut = true;
        return { contentEnd: end, end, match: null };
      }
      const candidate = nextRule(contexts, cursor, end);
      const endMatch = closing ? exec(closing.pattern, cursor, end) : null;
      const candidateStart = candidate?.match.indices[0][0] ?? Infinity;
      const endStart = endMatch?.indices[0][0] ?? Infinity;

      if (endMatch && (endStart < candidateStart || (endStart === candidateStart && !closing?.applyEndPatternLast))) {
        return { contentEnd: endStart, end: endMatch.indices[0][1], match: endMatch };
      }

      if (!candidate) return { contentEnd: end, end, match: null };

      const { rule, match, grammar: ruleGrammar } = candidate;
      if (rule.match) {
        if (rule.name) pushRange(match.indices[0][0], match.indices[0][1], rule.name);
        addCaptures(match, rule.captures);
        cursor = match.indices[0][1] > cursor ? match.indices[0][1] : cursor + 1;
        continue;
      }

      // Reserve slots BEFORE scanning nested content so outer coats always sit
      // beneath inner tokens when flattening overlapping ranges.
      const insertAt = ranges.length;
      const nested = scanRegion(
        rule.patterns || [],
        match.indices[0][1],
        end,
        ruleGrammar,
        baseGrammar,
        { pattern: expandEnd(rule.end as string, match), applyEndPatternLast: rule.applyEndPatternLast },
        depth + 1,
      );

      const outerCoats: RawRange[] = [];
      if (rule.name) {
        const cat = mapScopeToCategory(rule.name);
        if (cat && match.indices[0][0] < nested.end) {
          outerCoats.push({ start: match.indices[0][0], end: nested.end, catId: CATEGORY_ID[cat] });
        }
      }
      if (rule.contentName) {
        const cat = mapScopeToCategory(rule.contentName);
        if (cat && match.indices[0][1] < nested.contentEnd) {
          outerCoats.push({ start: match.indices[0][1], end: nested.contentEnd, catId: CATEGORY_ID[cat] });
        }
      }
      if (outerCoats.length > 0) {
        ranges.splice(insertAt, 0, ...outerCoats);
      }

      addCaptures(match, rule.beginCaptures || rule.captures);
      if (nested.match) addCaptures(nested.match, rule.endCaptures || rule.captures);

      cursor = nested.end > cursor ? nested.end : cursor + 1;
    }

    return { contentEnd: end, end, match: null };
  };

  scanRegion(grammar.patterns, 0, text.length, grammar);
  return ranges;
}

/** Mirror diffEngine.ts line splitting so 1-based line keys align 1:1 with DiffRow.aLine / bLine. */
function splitNormalizedLines(raw: string): string[] {
  const lines = normalize(raw).split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function tokenizeToLines(
  raw: string,
  grammar: Grammar,
  grammars: LoadedGrammars,
): Map<number, SyntaxToken[]> {
  const result = new Map<number, SyntaxToken[]>();
  const lines = splitNormalizedLines(raw);
  if (lines.length === 0) return result;

  // A single regex execution cannot be interrupted by the scan deadline.
  // Keep the newline placeholders so token line numbers still match the diff.
  let total = lines.length - 1; // normalized newline separators
  for (let i = 0; i < lines.length; i++) {
    total += lines[i].length;
    if (total > MAX_HIGHLIGHT_CHARS) return result;
    if (lines[i].length > MAX_HIGHLIGHT_LINE_LEN) lines[i] = "";
  }
  const fullText = lines.join("\n");
  const rawRanges = scanText(fullText, grammar, grammars);
  if (rawRanges.length === 0) return result;

  // Build line start/end offset tables.
  const lineStarts = new Int32Array(lines.length);
  const lineEnds = new Int32Array(lines.length);
  let pos = 0;
  for (let i = 0; i < lines.length; i++) {
    lineStarts[i] = pos;
    pos += lines[i].length;
    lineEnds[i] = pos;
    pos += 1; // '\n'
  }

  // Bucket clipped raw ranges per 0-based line index.
  const perLine = new Map<number, RawRange[]>();
  for (const r of rawRanges) {
    let lo = 0;
    let hi = lines.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (lineEnds[mid] <= r.start) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < lines.length && lineStarts[i] < r.end; i++) {
      const len = lines[i].length;
      if (len === 0) continue;
      const s = Math.max(0, r.start - lineStarts[i]);
      const e = Math.min(len, r.end - lineStarts[i]);
      if (s >= e) continue;
      let bucket = perLine.get(i);
      if (!bucket) {
        bucket = [];
        perLine.set(i, bucket);
      }
      bucket.push({ start: s, end: e, catId: r.catId });
    }
  }

  // Flatten each line's overlapping ranges in outer-to-inner paint order into
  // sorted, non-overlapping tokens using a compact Uint8Array scratch buffer.
  for (const [lineIdx, bucket] of perLine) {
    const len = lines[lineIdx].length;
    const paint = new Uint8Array(len);
    for (const r of bucket) {
      paint.fill(r.catId, r.start, r.end);
    }
    const tokens: SyntaxToken[] = [];
    let i = 0;
    while (i < len) {
      const catId = paint[i];
      if (catId === 0) {
        i++;
        continue;
      }
      const start = i;
      while (i < len && paint[i] === catId) i++;
      tokens.push({ start, end: i, category: CATEGORIES[catId - 1] });
    }
    if (tokens.length > 0) {
      result.set(lineIdx + 1, tokens);
    }
  }

  return result;
}

/**
 * Load the grammar (and its external dependencies) for `language` and tokenize
 * both diff sides into per-line sorted, non-overlapping syntax tokens.
 */
export async function scanDiffTexts(
  aRaw: string,
  bRaw: string,
  language: SyntaxLanguage,
  onReady?: () => void,
): Promise<DiffHighlightLines | null> {
  const grammars = await loadGrammars([language]);
  const grammar = grammars.languages[language];
  if (!grammar) return null;
  onReady?.();

  return {
    language,
    aLines: tokenizeToLines(aRaw, grammar, grammars),
    bLines: tokenizeToLines(bRaw, grammar, grammars),
  };
}
