/** The part of a DOM node the text walk reads. */
export type TextNode = {
  nodeType: number;
  nodeName: string;
  textContent?: string | null;
  childNodes?: ArrayLike<TextNode>;
};

const SKIPPED = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "IFRAME",
  "INPUT",
  "TEXTAREA",
  "SELECT",
]);

const BLOCKS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DIV",
  "DL",
  "DT",
  "DD",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "TABLE",
  "TR",
  "UL",
]);

/**
 * Plain text with a line per block. `textContent` alone would run headings and
 * paragraphs together. Form fields are skipped: what a person typed is not part
 * of the page they chose to share.
 */
export function nodeToText(root: TextNode): string {
  const parts: Array<{ text: string; keep: boolean } | "block" | "line"> = [];

  const walk = (node: TextNode, preformatted: boolean) => {
    if (node.nodeType === 3) {
      const raw = node.textContent ?? "";
      parts.push({
        text: preformatted ? raw : raw.replace(/\s+/g, " "),
        keep: preformatted,
      });
      return;
    }
    const name = node.nodeName.toUpperCase();
    if (SKIPPED.has(name)) return;
    if (name === "BR") {
      parts.push("line");
      return;
    }
    const block = BLOCKS.has(name);
    if (block) parts.push("block");
    for (const child of Array.from(node.childNodes ?? [])) {
      walk(child, preformatted || name === "PRE");
    }
    if (block) parts.push("block");
    if (name === "TD" || name === "TH") {
      parts.push({ text: " ", keep: false });
    }
  };
  walk(root, false);

  let out = "";
  let breaks = 0;
  for (const part of parts) {
    if (part === "block") {
      breaks = 2;
    } else if (part === "line") {
      breaks = Math.max(breaks, 1);
    } else {
      let { text } = part;
      if (!part.keep) {
        if (!out || breaks || /\s$/.test(out)) text = text.replace(/^ /, "");
        if (!text) continue;
      }
      if (out && breaks) {
        out = out.replace(/ +$/, "") + "\n".repeat(breaks);
      }
      breaks = 0;
      out += text;
    }
  }
  return out.replace(/ +$/, "");
}
