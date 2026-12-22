import type { HighlightRequest } from "./syntaxHighlight";
import { scanDiffTexts } from "./syntaxScanner";

self.onmessage = ({ data }: MessageEvent<{ input: HighlightRequest }>) => {
  const { a, b, language } = data.input;
  void scanDiffTexts(a, b, language, () => self.postMessage({ started: true })).then(
    (value) => self.postMessage({ ok: true, value }),
    () => self.postMessage({ ok: false }),
  );
};
