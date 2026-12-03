/**
 * Turns the accessibility trees of a page's frames into readable text with
 * element references, and keeps every secret out of the result (Issue #810).
 *
 * Only `chrome.debugger` reads a page; this file is the pure part that the
 * worker feeds the trees it has read. Nothing here logs or persists: page text
 * is untrusted data and never leaves as a log line.
 */

export const MAX_PAGE_CHARS = 20_000;

/** A node of `Accessibility.getFullAXTree`, loose on shape so a missing field
 * never throws. */
export type AxNode = {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: string };
  name?: { value?: unknown };
  value?: { value?: unknown };
  childIds?: string[];
  backendDOMNodeId?: number;
};

/** One frame to read: the top frame has no session id, an out-of-process frame
 * carries its CDP session. `url` is the frame's effective address. */
export type Frame = { sessionId?: string; frameId?: string; url: string };

/** The attributes that decide whether a field holds a secret. `null` from
 * `describe` means they could not be established, which is treated as secret. */
export type FieldAttrs = {
  type?: string;
  autocomplete?: string;
  name?: string;
  id?: string;
};

export type ReadIo = {
  axTree(frame: Frame): Promise<AxNode[]>;
  describe(
    backendNodeId: number,
    sessionId?: string,
  ): Promise<FieldAttrs | null>;
};

/** What a ref resolves to, so a later scroll can prove the element is the one
 * that was read. Stays in memory only. */
export type RefTarget = {
  backendNodeId: number;
  sessionId?: string;
  role: string;
  name: string;
};

export type Entry =
  | { kind: "text"; text: string }
  | { kind: "element"; role: string; name: string; target: RefTarget };

export type FieldCategory = "password" | "card" | "otp" | "id" | "unknown";

/** Roles whose value may be a secret, so their attributes must be checked. */
const FIELD_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);

/** Roles worth a reference. Children are not descended into: a control's label
 * is its accessible name, so its child text would only repeat it. */
const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "option",
  "switch",
  "slider",
  "spinbutton",
]);

const TEXT_ROLES = new Set(["StaticText", "text"]);

// Matched against the name, id and label with separators removed, so
// "card-number", "card number" and "cardNumber" all read alike.
const CARD_EN = [
  "cardnumber",
  "creditcard",
  "debitcard",
  "ccnumber",
  "cardnum",
  "cvv",
  "cvc",
  "cvn",
  "csc",
  "securitycode",
  "cardcode",
  "cardverification",
];
const OTP_EN = [
  "onetimecode",
  "onetimepassword",
  "otp",
  "verificationcode",
  "verifycode",
  "authcode",
  "smscode",
  "totp",
  "mfacode",
];
const ID_EN = [
  "passport",
  "idnumber",
  "nationalid",
  "nationalidentity",
  "ssn",
  "socialsecurity",
  "taxid",
  "driverlicense",
  "driverslicense",
];
// Chinese labels keep their separators; matched against the raw text.
const CARD_CN = [
  "卡号",
  "卡號",
  "信用卡",
  "借记卡",
  "簽帳卡",
  "银行卡",
  "銀行卡",
  "安全码",
  "安全碼",
];
const OTP_CN = [
  "验证码",
  "驗證碼",
  "校验码",
  "校驗碼",
  "动态密码",
  "動態密碼",
  "一次性密码",
  "一次性密碼",
  "短信验证",
  "簡訊驗證",
];
const ID_CN = [
  "身份证",
  "身份證",
  "身分證",
  "证件号",
  "證件號",
  "护照",
  "護照",
];

const str = (value: unknown): string =>
  value === undefined || value === null ? "" : String(value);

/** The secret kind a field holds, or null for an ordinary field. */
export function classifyField(
  attrs: FieldAttrs,
  label: string,
): FieldCategory | null {
  const type = str(attrs.type).toLowerCase();
  if (type === "password") return "password";
  const tokens = str(attrs.autocomplete).toLowerCase().split(/\s+/);
  if (tokens.includes("one-time-code")) return "otp";
  if (tokens.some((token) => token.startsWith("cc-"))) return "card";
  if (tokens.includes("current-password") || tokens.includes("new-password"))
    return "password";
  const raw = `${str(attrs.name)} ${str(attrs.id)} ${label}`;
  const compact = raw.toLowerCase().replace(/[\s_-]/g, "");
  const has = (list: string[], hay: string) =>
    list.some((keyword) => hay.includes(keyword));
  if (has(CARD_EN, compact) || has(CARD_CN, raw)) return "card";
  if (has(OTP_EN, compact) || has(OTP_CN, raw)) return "otp";
  if (has(ID_EN, compact) || has(ID_CN, raw)) return "id";
  return null;
}

const hasValue = (node: AxNode) => str(node.value?.value).trim() !== "";

type Sink = {
  element(role: string, name: string, target: RefTarget): void;
  text(text: string): void;
  /** A filled secret field of this kind was seen. */
  sensitive(category: FieldCategory, filled: boolean): void;
};

async function walkFrame(
  nodes: AxNode[],
  io: ReadIo,
  sessionId: string | undefined,
  sink: Sink,
  skip: Set<number> | undefined,
): Promise<void> {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const children = new Set<string>();
  for (const node of nodes)
    for (const id of node.childIds ?? []) children.add(id);
  const roots = nodes.filter((node) => !children.has(node.nodeId));

  const walk = async (node: AxNode): Promise<void> => {
    // The extension's own in-page marker (its host node id) and everything in
    // its shadow root are never part of the page the agent reads.
    if (node.backendDOMNodeId !== undefined && skip?.has(node.backendDOMNodeId))
      return;
    const role = str(node.role?.value);
    const name = str(node.name?.value);
    const recurse = async () => {
      for (const id of node.childIds ?? []) {
        const child = byId.get(id);
        if (child) await walk(child);
      }
    };

    if (FIELD_ROLES.has(role)) {
      const attrs =
        node.backendDOMNodeId === undefined
          ? null
          : await io.describe(node.backendDOMNodeId, sessionId);
      // Attributes unknown → secret by default; drop the whole subtree. A
      // filled field we cannot classify forces a screenshot hand-off, since we
      // cannot prove it is only a masked password.
      if (!attrs) {
        if (hasValue(node)) sink.sensitive("unknown", true);
        return;
      }
      const category = classifyField(attrs, name);
      if (category) {
        sink.sensitive(category, hasValue(node));
        // Value, name and every child text node go with the subtree.
        return;
      }
      if (node.backendDOMNodeId !== undefined)
        sink.element(role, name, {
          backendNodeId: node.backendDOMNodeId,
          sessionId,
          role,
          name,
        });
      return;
    }
    if (node.ignored) return recurse();
    if (TEXT_ROLES.has(role)) {
      if (name.trim()) sink.text(name);
      return;
    }
    if (INTERACTIVE_ROLES.has(role) && node.backendDOMNodeId !== undefined) {
      sink.element(role, name, {
        backendNodeId: node.backendDOMNodeId,
        sessionId,
        role,
        name,
      });
      return;
    }
    await recurse();
  };

  for (const root of roots) await walk(root);
}

/** Walk every frame's tree in order, dropping secrets, into ordered entries.
 * `skip` holds backend node ids whose subtree is left out (the own marker). */
export async function collectEntries(
  frames: Frame[],
  io: ReadIo,
  skip?: Set<number>,
): Promise<{ entries: Entry[]; sensitiveFilled: boolean }> {
  const entries: Entry[] = [];
  let sensitiveFilled = false;
  const sink: Sink = {
    element: (role, name, target) =>
      entries.push({ kind: "element", role, name, target }),
    text: (text) => entries.push({ kind: "text", text }),
    sensitive: (category, filled) => {
      // A masked password does not need a hand-off; a filled card, one-time
      // code, identity or unreadable field does.
      if (filled && category !== "password") sensitiveFilled = true;
    },
  };
  for (const frame of frames) {
    const nodes = await io.axTree(frame);
    await walkFrame(nodes, io, frame.sessionId, sink, skip);
  }
  return { entries, sensitiveFilled };
}

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

function sliceToMax(text: string): string[] {
  if (text.length <= MAX_PAGE_CHARS) return [text];
  const out: string[] = [];
  for (let i = 0; i < text.length; i += MAX_PAGE_CHARS)
    out.push(text.slice(i, i + MAX_PAGE_CHARS));
  return out;
}

/** Pack lines into pages of at most `MAX_PAGE_CHARS` joined characters. */
function paginate(lines: string[]): string[][] {
  const pages: string[][] = [];
  let current: string[] = [];
  let length = 0;
  for (const line of lines) {
    const added = current.length ? line.length + 1 : line.length;
    if (current.length && length + added > MAX_PAGE_CHARS) {
      pages.push(current);
      current = [];
      length = 0;
    }
    length += current.length ? line.length + 1 : line.length;
    current.push(line);
  }
  if (current.length) pages.push(current);
  return pages;
}

/**
 * Lay out collected entries as pages, numbering interactive elements once
 * across the whole read so a ref is unique on every page. Returns the requested
 * page's text, the page count, and the ref of every element (for the scroll
 * store), not only those on the page asked for.
 */
export function formatPage(
  entries: Entry[],
  page: number,
): {
  text: string;
  page: number;
  pages: number;
  refs: Array<{ ref: string; target: RefTarget }>;
} {
  const refs: Array<{ ref: string; target: RefTarget }> = [];
  const lines: string[] = [];
  let n = 0;
  for (const entry of entries) {
    if (entry.kind === "text") {
      const text = collapse(entry.text);
      if (text) for (const slice of sliceToMax(text)) lines.push(slice);
      continue;
    }
    n += 1;
    const ref = `e${n}`;
    refs.push({ ref, target: entry.target });
    const label = collapse(entry.name);
    const line = label
      ? `[${ref}] ${entry.role}: ${label}`
      : `[${ref}] ${entry.role}`;
    // A control's own line must obey the page limit too, so an over-long label
    // is sliced like page text rather than overflowing a page.
    for (const slice of sliceToMax(line)) lines.push(slice);
  }
  const pageLines = paginate(lines);
  const pages = Math.max(1, pageLines.length);
  const wanted = page >= 1 ? pageLines[page - 1] : undefined;
  return { text: wanted ? wanted.join("\n") : "", page, pages, refs };
}

/** Read a page across its frames: collect, then lay out the requested page.
 * `skip` leaves the extension's own marker subtree out of the result. */
export async function readPage(args: {
  frames: Frame[];
  axTree: ReadIo["axTree"];
  describe: ReadIo["describe"];
  page: number;
  skip?: Set<number>;
}): Promise<{
  text: string;
  page: number;
  pages: number;
  refs: Array<{ ref: string; target: RefTarget }>;
}> {
  const { entries } = await collectEntries(
    args.frames,
    { axTree: args.axTree, describe: args.describe },
    args.skip,
  );
  return formatPage(entries, args.page);
}

/** Whether any frame holds a filled card, one-time-code, identity or otherwise
 * unreadable field: a screenshot would capture it, so it must hand off instead.
 * `skip` leaves the extension's own marker subtree out. */
export async function scanSensitive(
  frames: Frame[],
  io: ReadIo,
  skip?: Set<number>,
): Promise<boolean> {
  const { sensitiveFilled } = await collectEntries(frames, io, skip);
  return sensitiveFilled;
}
