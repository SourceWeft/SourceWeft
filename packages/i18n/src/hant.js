// Simplified → Traditional Chinese (Taiwan) for everything SourceWeft renders in
// zh-TW: the web UI catalogs (apps/web/scripts/i18n-hant.mjs) and generated
// content such as skill overviews (backend). OpenCC `twp` handles characters and
// common phrasing; the glossary then applies product terms and the fixes OpenCC
// gets wrong. One glossary keeps UI and content in the same vocabulary.
//
// Plain JS (with hant.d.ts) so the web generator can run it under bare Node.
import { Converter } from "opencc-js/cn2t";

import terms from "../glossary/zh-TW-terms.json" with { type: "json" };
import glossary from "../glossary/zh-TW.json" with { type: "json" };

/** Glossary entries, longest source first so a phrase wins over its substrings. */
const glossaryEntries = Object.entries(glossary).sort(
  (a, b) => b[0].length - a[0].length,
);

/**
 * Phrases the general glossary must not rewrite, such as the activity terms
 * that contain a word it replaces everywhere else. Each is set aside as one
 * Unicode noncharacter while the glossary runs; unlike private-use characters,
 * which icon fonts use, those do not occur in text. There are 32 of them.
 */
const termEntries = Object.entries(terms)
  .sort((a, b) => b[0].length - a[0].length)
  .map(([from, to], index) => [from, to, String.fromCharCode(0xfdd0 + index)]);

let converter = null;

/** Simplified Chinese text in Traditional Chinese, Taiwan usage and SourceWeft terms. */
export function toTaiwanTraditional(text) {
  converter ??= Converter({ from: "cn", to: "twp" });
  let out = converter(text);
  for (const [from, , mark] of termEntries) {
    out = out.split(from).join(mark);
  }
  for (const [from, to] of glossaryEntries) {
    out = out.split(from).join(to);
  }
  for (const [, to, mark] of termEntries) {
    out = out.split(mark).join(to);
  }
  return out;
}

/** The glossary applied after OpenCC: converted text → preferred Taiwan wording. */
export const zhTwGlossary = Object.freeze({ ...glossary });
