<h1 align="center">
🔍 Text Diff
</h1>
<p align="center">
    <em>Offline two-pane text & file comparison — highlight every difference and locate the first one in plain language</em>
</p>

<p align="center">
    <b>English</b> · <a href="./README.zh.md">简体中文</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
  <a href="https://tools.newzone.top/en/text-diff"><img src="https://img.shields.io/badge/Live%20Demo-text--diff-blue" alt="Live Demo"></a>
  <a href="https://github.com/rockbenben/365opensource"><img src="https://img.shields.io/badge/365%20Open%20Source%20Plan-%23016-1f6feb" alt="365 Open Source Plan #016"></a>
</p>

**[▶ Try it online](https://tools.newzone.top/en/text-diff)** — nothing to install, nothing uploaded

![Text Diff interface](./public/img/text-diff-en.webp "Text Diff interface")

Most diff tools hand you a wall of colour and leave you to find the part that matters. **Text Diff tells you in one sentence where the first difference is** — which line, which field — and gives you a click to jump straight there.

Beyond that it compares two pieces of text or two files side by side, highlights every change down to the word or character, and supports split and unified (inline) views, structure-aware comparison for CSV/TSV/INI/JSON, whitespace/case-insensitive options, an overview ruler for jumping between changes, and one-click export to a standard unified-diff `.patch`. Everything runs entirely in your browser — no servers, no uploads.

## Key Features

- **Side-by-Side & Unified Views**: switch between a two-pane split view and a single-column inline (unified) view via a Segmented control
- **First-Difference Locator**: a banner reads out exactly where the first change is (line / field), with a one-click jump to it
- **Word & Character-Level Highlights**: changed lines highlight the precise word/character runs that differ, not just the whole line
- **Structure-Aware Comparison**: auto-detects and aligns CSV, TSV, INI, and JSON; falls back to plain-text line diff otherwise (manual format override available)
- **Diff-Only Folding**: collapse unchanged runs with adjustable context lines (0/1/3/5/10) to focus on what changed
- **Ignore Whitespace / Case**: toggle either to suppress noise-only differences
- **Overview Ruler**: a thin track beside the diff marks every change as a colored tick — click to jump to that hunk
- **Similarity Readout**: per-side line totals plus a line-level similarity percentage
- **File & Encoding Support**: drag in files; encoding auto-detected (UTF-8, GBK, Big5, UTF-16LE) with manual override
- **Export** — share a marked-up HTML report, print or save a PDF, or download CriticMarkup (`.md`) or a unified diff (`.patch`).
- **Fully Local**: runs entirely in your browser — large files stay private, nothing is uploaded

## How to Use

1. Paste text into the **A** and **B** panes, or drag a file into either side.
2. Read the **first-difference banner** to see where A and B start to diverge, and click it to jump there.
3. Adjust the comparison:
   - Switch **Split / Unified** view.
   - Toggle **Diff only** and pick how many **context** lines to keep.
   - Enable **char-level**, **ignore whitespace**, or **ignore case** as needed.
   - Override the detected **format** (plain / CSV / TSV / INI / JSON) if auto-detection guessed wrong.
4. Navigate changes with the prev/next block buttons or the **overview ruler**.
5. **Swap** the two sides, **Copy** either side, or open **Export** to choose a format.

## Comparison Modes

The format is auto-detected from the file name and content, and can be overridden:

- **Plain text** — line-by-line diff (the default fallback)
- **CSV / TSV** — rows aligned as records; field-level changes highlighted
- **INI** — key/value aware
- **JSON** — compared as text (formatting differences are surfaced; a notice reminds you it's a textual, not semantic, JSON diff)

## Performance

For very large inputs (beyond ~5000 lines per side) the O(n×m) line diff is gated behind a confirmation so the page never freezes unexpectedly — click "compute anyway" to proceed. Char-level highlighting is skipped on oversized inputs to keep navigation responsive.

## FAQ

**What's compared — text or files?** Both. Type or paste into either pane, or drag in a file. Files are decoded locally with encoding auto-detection (UTF-8 / GBK / Big5 / UTF-16LE), and you can override the encoding.

**How is the "first difference" located?** The engine reports the first changed hunk and renders a banner naming the line (and, for structured formats, the field) where A and B diverge, with a jump link — so you don't have to scan the whole diff.

**Does it understand JSON / CSV structure?** It aligns CSV/TSV rows and is INI key-aware. JSON is diffed as text (it surfaces formatting changes, not a semantic key-by-key diff) — a notice makes this explicit.

**Which export format should I use?** **HTML and PDF** use the current side-by-side, inline or redline view, comparison options and unchanged-line context. HTML can be opened offline. **CriticMarkup** exports the full comparison with the current comparison options; **.patch** preserves the original A/B text for use with tools such as `git apply`. Export filenames use the name of B, then A, then `text-diff`.

**Is anything uploaded?** No. The tool runs entirely in your browser — no servers, no uploads. Even large files stay private.

## Documentation & Deployment

For detailed usage instructions and deployment guides, see the **[Official Documentation](https://docs.newzone.top/en/guide/text/text-diff.html)**.

## Contributing

Contributions are welcome! Feel free to open issues and pull requests.

## About the 365 Open Source Plan

Project **#016** of the [365 Open Source Plan](https://github.com/rockbenben/365opensource) — one person + AI, 300+ open-source projects in a year. [Submit your idea →](https://365.aishort.top/) · [Discord](https://discord.gg/PZTQfJ4GjX) · [Telegram](https://t.me/aishort_top)
