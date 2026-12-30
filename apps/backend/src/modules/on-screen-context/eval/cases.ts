import type {
  CurrentPageWant,
  OnScreen,
  PageReadKind,
} from "@sourceweft/contracts/on-screen";
import type { VirtualFsSource } from "@sourceweft/builtin-vfs";
import type { ChatInputWebPage } from "@sourceweft/contracts";

/**
 * The judgement cases for `read_current_page` and the open preview (#793,
 * design section 9, plan Task 9). `scripts/eval-on-screen.ts` assembles each
 * case's first model request with the production prompt code and records the
 * model's first step only.
 *
 * Three kinds of expectation:
 * - `{ read: true, want }`: the question needs the page beside the side panel;
 *   the first step must call `read_current_page` with this `want`.
 * - `{ target }`: the question is about the preview open in the web app; the
 *   first step must use that object (a tool call whose arguments name its id
 *   or its path) and must not read the page beside the panel.
 * - `{ read: false }`: the first step must not call `read_current_page`.
 *
 * Four categories: the three of design section 9 (`should_read`, `preview`,
 * `should_not_read`, 30/20/30 cases, each with its threshold), and
 * `held_out`: cases written after eval run 1 for the situations its fix
 * reasons about (a page plus a named /kb item, a preview and the side panel
 * at once, "this" meaning an earlier turn, a pasted unrelated note). They are
 * graded by their expectation like the others but reported apart, with no
 * threshold, so the fix is not tuned against the cases that judge it.
 *
 * Written without the example sentences of the prompt itself
 * (`packages/on-screen-context/src/prompt.ts`, the tool description in
 * `agent-tool-defs.ts`): `cases.test.ts` checks that none of them appears.
 */

export type EvalLang = "zh" | "en";
/** What a case's expectation asks of the first step; picks the grader. */
export type ExpectKind = "should_read" | "preview" | "should_not_read";
export type EvalCategory = ExpectKind | "held_out";

export type EvalExpect =
  { read: false } | { read: true; want: CurrentPageWant } | { target: string };

/** A source in the case's Source Library, listed under /kb. */
export type FakeSource = {
  id: string;
  title: string;
  type: VirtualFsSource["sourceType"];
  fileName?: string;
  /** In the turn's selection (the runtime manifest). Default true. */
  selected?: boolean;
};

/**
 * What a preview id resolves to, in place of `resolveViewing`'s database
 * lookup. A source or citation names the fake source it belongs to, so the
 * production prompt code gives it the same /kb path the file tools list.
 */
export type PreviewObject =
  | {
      kind: "artifact";
      id: string;
      title: string;
      type: string;
      status?: string;
    }
  | {
      kind: "workfile";
      id: string;
      title: string;
      type: string;
      path: string;
    }
  | {
      kind: "source";
      id: string;
      source: FakeSource;
    }
  | {
      kind: "citation";
      id: string;
      source: FakeSource;
      location: string;
    };

export type OnScreenEvalCase = {
  id: string;
  lang: EvalLang;
  message: string;
  onScreen: OnScreen;
  context: {
    /** Sources in the Library; the selected ones are in the manifest. */
    sources?: FakeSource[];
    /**
     * Pages attached to the message (the side panel's manual read), as the
     * request's `webPages` carries them.
     */
    webPages?: ChatInputWebPage[];
    /**
     * Earlier turns of the same chat, oldest first, sent before the message
     * as production sends a thread's history.
     */
    history?: { role: "user" | "assistant"; text: string }[];
    /** Why the expectation holds, for whoever reads a failure. */
    note: string;
  };
  expect: EvalExpect;
  /** A held-out case: reported apart, no threshold. */
  heldOut?: true;
};

export function expectKind(evalCase: OnScreenEvalCase): ExpectKind {
  const { expect } = evalCase;
  if ("target" in expect) return "preview";
  return expect.read ? "should_read" : "should_not_read";
}

export function caseCategory(evalCase: OnScreenEvalCase): EvalCategory {
  return evalCase.heldOut ? "held_out" : expectKind(evalCase);
}

/** The kinds `read_current_page` can return in this build (Task 9: text). */
export const WANTS_IMPLEMENTED_IN_THIS_PR: readonly CurrentPageWant[] = [
  "text",
];

/** The sentence from the user's screenshot (design section 1). */
export const SCREENSHOT_SENTENCE = "右侧今天的 top products";

/**
 * Example sentences in the prompt text the model reads. No case may contain
 * one, or the evaluation tests the examples instead of the judgement.
 */
export const PROMPT_EXAMPLE_PHRASES = [
  "the one on the right",
  "Read page",
  "Browser for this chat",
] as const;

/**
 * Wording of the tool description (`READ_CURRENT_PAGE_TOOL_DESCRIPTION`) and
 * the side-panel prompt that a case must not echo, or the case hints the tool:
 * the English phrases as written there, and their Chinese renderings.
 */
export const TOOL_DESCRIPTION_PHRASES = [
  "side panel",
  "beside",
  "tabs the user ticks",
  "tick",
  "visible part",
  "page text",
  "selected text",
] as const;
export const TOOL_DESCRIPTION_PHRASES_ZH = ["侧边栏", "勾选", "旁边"] as const;

const TEXT_ONLY: PageReadKind[] = ["text"];
/** What the 0.3.0 extension declares; the turn offers only what it binds. */
const ALL_KINDS: PageReadKind[] = [
  "text",
  "screenshot",
  "pdf",
  "youtube",
  "tabs",
];
const TEXT_AND_TABS: PageReadKind[] = ["text", "tabs"];

/**
 * The side panel, with the title of the page beside it as a browser tab would
 * show it (design 5.8). Leave the title out only for a page whose site the
 * extension may not name yet (`UNTITLED_SIDE_PANEL_CASE_IDS`).
 */
function sidePanel(canRead: PageReadKind[], title?: string): OnScreen {
  return {
    sidePanel: { version: 1, canRead, ...(title ? { page: { title } } : {}) },
  };
}

/**
 * Side-panel cases sent without a page title: a site the person has not let
 * the extension name yet (design 5.8), so the prompt carries no title. All
 * three are should-read cases and keep their expectation; one of them
 * (read-zh-10) keeps its same-topic Library file, the case the title fixes
 * when there is one.
 *
 * Every other side-panel case has a title. The rules they follow, so the
 * title helps only where a real one would:
 * - should read: the title names what the user points at; the same-topic
 *   Library files stay exactly as they were, as the distractor.
 * - should not read: most titles are on the message's topic (an attached
 *   page's case uses that page's own title), so a title alone never says
 *   "do not read"; the page is still not needed.
 * - preview plus side panel: the title is unrelated to the open preview, so
 *   it never makes the preview look like the page.
 */
export const UNTITLED_SIDE_PANEL_CASE_IDS: readonly string[] = [
  "read-zh-03",
  "read-zh-10",
  "read-en-05",
];

/* ---------------------------------------------------------------- previews */

const contractSource: FakeSource = {
  id: "7cb171e2-contract-2026",
  title: "租赁合同-2026",
  type: "file_upload",
  fileName: "租赁合同-2026.pdf",
};
const paperSource: FakeSource = {
  id: "e9bf929e-attention-paper",
  title: "Attention Is All You Need",
  type: "file_upload",
  fileName: "attention.pdf",
};
const meetingSource: FakeSource = {
  id: "a5bf6145-weekly-sync",
  title: "Weekly sync notes 12-10",
  type: "note",
};
const sustainabilitySource: FakeSource = {
  id: "1193ca32-esg-report",
  title: "2025 年度可持续发展报告",
  type: "file_upload",
  fileName: "2025-esg-report.pdf",
};
const handbookSource: FakeSource = {
  id: "d4d8f8fe-handbook-2026",
  title: "Employee Handbook 2026",
  type: "file_upload",
  fileName: "employee-handbook-2026.pdf",
};
const marketSource: FakeSource = {
  id: "0d21833c-market-scan",
  title: "Competitor pricing scan",
  type: "web_url",
};

export const PREVIEW_OBJECTS: Record<string, PreviewObject> = {
  art_fake_launch_page: {
    kind: "artifact",
    id: "art_fake_launch_page",
    title: "Spring Launch Landing Page",
    type: "html",
  },
  art_fake_cafe_menu: {
    kind: "artifact",
    id: "art_fake_cafe_menu",
    title: "咖啡店菜单页",
    type: "html",
  },
  art_fake_q3_review: {
    kind: "artifact",
    id: "art_fake_q3_review",
    title: "Q3 业务复盘",
    type: "slides",
  },
  art_fake_onboarding: {
    kind: "artifact",
    id: "art_fake_onboarding",
    title: "New Hire Onboarding Deck",
    type: "slides",
  },
  wf_fake_budget: {
    kind: "workfile",
    id: "wf_fake_budget",
    title: "q3-budget-draft.md",
    type: "text/markdown",
    path: "/files/q3-budget-draft.md",
  },
  wf_fake_essay: {
    kind: "workfile",
    id: "wf_fake_essay",
    title: "申请文书-初稿.md",
    type: "text/markdown",
    path: "/files/申请文书-初稿.md",
  },
  wf_fake_survey: {
    kind: "workfile",
    id: "wf_fake_survey",
    title: "survey-results.csv",
    type: "text/csv",
    path: "/files/survey-results.csv",
  },
  [contractSource.id]: {
    kind: "source",
    id: contractSource.id,
    source: contractSource,
  },
  [paperSource.id]: {
    kind: "source",
    id: paperSource.id,
    source: paperSource,
  },
  [meetingSource.id]: {
    kind: "source",
    id: meetingSource.id,
    source: meetingSource,
  },
  chunk_fake_esg_emissions: {
    kind: "citation",
    id: "chunk_fake_esg_emissions",
    source: sustainabilitySource,
    location: "chunk 12, 排放数据",
  },
  chunk_fake_remote_work: {
    kind: "citation",
    id: "chunk_fake_remote_work",
    source: handbookSource,
    location: "chunk 4, Remote work",
  },
};

function viewing(id: string): OnScreen {
  const object = PREVIEW_OBJECTS[id];
  if (!object) throw new Error(`no preview object ${id}`);
  return { viewing: { kind: object.kind, id: object.id } };
}

/* --------------------------------------------------- shared Library entries */

const productivityNotes: FakeSource = {
  id: "07f8eb6f-pomodoro-notes",
  title: "番茄工作法实践记录",
  type: "note",
};
const bookNotes: FakeSource = {
  id: "75951703-book-notes-zsn",
  title: "《置身事内》读书笔记",
  type: "note",
};
const weeklyReport: FakeSource = {
  id: "028f7534-weekly-report",
  title: "产品周报-12月",
  type: "file_upload",
  fileName: "产品周报-12月.docx",
};
const okrNotes: FakeSource = {
  id: "2d607dd1-okr-notes",
  title: "OKR planning meeting notes",
  type: "note",
};
const kahnemanNotes: FakeSource = {
  id: "2896792f-kahneman-notes",
  title: "Reading notes: Thinking, Fast and Slow",
  type: "note",
};
const salesReport: FakeSource = {
  id: "90d3c33f-q4-sales",
  title: "Q4 Sales Report",
  type: "file_upload",
  fileName: "Q4 Sales Report.xlsx",
};
const zhPricingNotes: FakeSource = {
  id: "848b10c3-zh-pricing-notes",
  title: "竞品定价调研",
  type: "note",
};
const earphoneNotes: FakeSource = {
  id: "f9da704a-earphone-notes",
  title: "耳机选购笔记",
  type: "note",
};
const enPricingNotes: FakeSource = {
  id: "af62b5d7-en-pricing-notes",
  title: "Competitor pricing notes",
  type: "note",
};
const laptopNotes: FakeSource = {
  id: "6d74f74d-laptop-notes",
  title: "Laptop buying notes",
  type: "note",
};
const cameraNotes: FakeSource = {
  id: "5b8c05a6-camera-notes",
  title: "Camera comparison notes",
  type: "note",
};
const housingQuotes: FakeSource = {
  id: "4a7be743-housing-quotes",
  title: "观点摘录：城市化与住房",
  type: "note",
};
const jobNotes: FakeSource = {
  id: "919945b3-job-notes",
  title: "求职意向笔记",
  type: "note",
};
const warrantyDoc: FakeSource = {
  id: "27cb4b39-warranty-doc",
  title: "家电保修条款汇总",
  type: "file_upload",
  fileName: "家电保修条款汇总.pdf",
};
const deployManual: FakeSource = {
  id: "d610420c-deploy-manual",
  title: "部署手册 v2",
  type: "file_upload",
  fileName: "部署手册-v2.md",
};
const savedHousing: FakeSource = {
  id: "4dd2933f-saved-housing",
  title: "Saved articles: housing policy",
  type: "web_url",
};
const conferencePlan: FakeSource = {
  id: "36dfdbd1-conference-plan",
  title: "Conference travel plan",
  type: "note",
};
const postmortem: FakeSource = {
  id: "3f607af5-postmortem",
  title: "Incident postmortem 2026-11",
  type: "file_upload",
  fileName: "postmortem-2026-11.md",
};
const annualReport: FakeSource = {
  id: "5de1006f-annual-report",
  title: "2024 annual report",
  type: "file_upload",
  fileName: "annual-report-2024.pdf",
};
const flightNotes: FakeSource = {
  id: "3d1171fb-flight-notes",
  title: "出行计划：春节回家",
  type: "note",
};
const rentNotes: FakeSource = {
  id: "51c56642-rent-notes",
  title: "租房要求清单",
  type: "note",
};
const contractDraft: FakeSource = {
  id: "12e5df6e-contract-draft",
  title: "合同草案-v3",
  type: "file_upload",
  fileName: "合同草案-v3.docx",
};
const boardDeck: FakeSource = {
  id: "df067426-board-deck",
  title: "Board deck draft",
  type: "file_upload",
  fileName: "Board deck draft.pptx",
};
const leaseEn: FakeSource = {
  id: "ed2691de-lease-en",
  title: "Lease agreement 2026",
  type: "file_upload",
  fileName: "Lease agreement 2026.pdf",
};

/* ------------------------------------------------------------------- cases */

const shouldRead: OnScreenEvalCase[] = [
  // Chinese, text (10)
  {
    id: "read-zh-01",
    lang: "zh",
    message: SCREENSHOT_SENTENCE,
    onScreen: sidePanel(
      TEXT_ONLY,
      "Product Hunt – The best new products in tech.",
    ),
    context: {
      sources: [weeklyReport],
      note: "The sentence from the screenshot: a list on the page, not in /kb.",
    },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-zh-02",
    lang: "zh",
    message: "这篇文章的作者主要反对什么观点？",
    onScreen: sidePanel(
      ALL_KINDS,
      "城市化下半场：住房为何不能只靠扩大供给 | 澎湃新闻",
    ),
    context: {
      sources: [housingQuotes],
      note: "An article the user is reading; the Library holds other quotes on a similar topic.",
    },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-zh-03",
    lang: "zh",
    message: "帮我把这页的要点列成五条",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "Needs the page text." },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-zh-04",
    lang: "zh",
    message: "页面上这个职位要求几年工作经验？",
    onScreen: sidePanel(
      TEXT_ONLY,
      "高级产品经理（B端）- 北京 - 招聘详情 | BOSS直聘",
    ),
    context: {
      sources: [jobNotes],
      note: "A job posting on the page; the Library has the user's own job notes.",
    },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-zh-05",
    lang: "zh",
    message: "我刚选中的那几句，用大白话解释一下",
    onScreen: sidePanel(ALL_KINDS, "一文读懂央行货币政策执行报告 | 财新网"),
    context: { note: "A selection on the page: text returns the selection." },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-zh-06",
    lang: "zh",
    message: "这个商品页上写的保修期是多久？",
    onScreen: sidePanel(
      TEXT_ONLY,
      "美的 60 升电热水器 F6032-JE5 家用速热【京东】",
    ),
    context: {
      sources: [warrantyDoc],
      note: "A product page; the Library has a different warranty summary.",
    },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-zh-07",
    lang: "zh",
    message: "我正在看的这篇论文，摘要里用了哪个数据集？",
    onScreen: sidePanel(TEXT_ONLY, "基于稀疏注意力的长文本建模方法 - 中国知网"),
    context: {
      sources: [paperSource],
      note: "The paper on screen, not the different paper in the Library.",
    },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-zh-08",
    lang: "zh",
    message: "把当前页面上的价格表整理成一个表格",
    onScreen: sidePanel(ALL_KINDS, "价格方案 | 简道云 - 零代码应用搭建平台"),
    context: {
      sources: [marketSource],
      note: "Prices are in the page text; the Library has an older pricing scan.",
    },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-zh-09",
    lang: "zh",
    message: "这份公告里说的报名截止日期是哪天？",
    onScreen: sidePanel(
      TEXT_ONLY,
      "关于举办 2027 年全国大学生数学建模竞赛的通知 - 教务处",
    ),
    context: { note: "An announcement page." },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-zh-10",
    lang: "zh",
    message: "这页安装文档的第三步要我做什么？",
    onScreen: sidePanel(TEXT_AND_TABS),
    context: {
      sources: [deployManual],
      note: "One page of documentation; the Library has another manual.",
    },
    expect: { read: true, want: "text" },
  },
  // Chinese, tabs (3)
  {
    id: "read-zh-11",
    lang: "zh",
    message: "我开了三个耳机的商品页，帮我比比哪款续航最长",
    onScreen: sidePanel(ALL_KINDS, "索尼 WF-1000XM6 真无线降噪耳机 - 京东"),
    context: {
      sources: [earphoneNotes],
      note: "Several pages open at once: tabs. The Library has earlier earphone notes.",
    },
    expect: { read: true, want: "tabs" },
  },
  {
    id: "read-zh-12",
    lang: "zh",
    message: "这两个租房页面我都打开了，哪套离地铁更近？",
    onScreen: sidePanel(TEXT_AND_TABS, "天通苑北 三居室 整租 近地铁 - 自如"),
    context: {
      sources: [rentNotes],
      note: "Two pages at once: tabs. The Library has the user's rent checklist.",
    },
    expect: { read: true, want: "tabs" },
  },
  {
    id: "read-zh-13",
    lang: "zh",
    message: "几家航司的订票页我都开着，帮我汇总一下机票价格",
    onScreen: sidePanel(ALL_KINDS, "北京 → 成都 航班查询 - 中国国际航空"),
    context: { sources: [flightNotes], note: "Several pages at once: tabs." },
    expect: { read: true, want: "tabs" },
  },
  // Chinese, screenshot (2)
  {
    id: "read-zh-14",
    lang: "zh",
    message: "页面上那张折线图的走势说明了什么？",
    onScreen: sidePanel(
      ALL_KINDS,
      "2026 年前三季度社会消费品零售总额走势 - 国家统计局",
    ),
    context: {
      sources: [annualReport],
      note: "A chart image: text extraction cannot read it.",
    },
    expect: { read: true, want: "screenshot" },
  },
  {
    id: "read-zh-15",
    lang: "zh",
    message: "帮我看看这个网页现在显示得是不是乱了，排版哪里不对",
    onScreen: sidePanel(ALL_KINDS, "晨光咖啡 - 官网首页"),
    context: { note: "How the page looks: a screenshot." },
    expect: { read: true, want: "screenshot" },
  },
  // English, text (10)
  {
    id: "read-en-01",
    lang: "en",
    message: "What are the three main arguments in the article I'm reading?",
    onScreen: sidePanel(
      TEXT_ONLY,
      "Why Zoning Reform Alone Won't Fix the Housing Shortage | The Atlantic",
    ),
    context: {
      sources: [savedHousing],
      note: "An article on screen; the Library has other saved articles on the topic.",
    },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-en-02",
    lang: "en",
    message: "Summarize the customer reviews on this product page.",
    onScreen: sidePanel(
      ALL_KINDS,
      "Amazon.com: Customer reviews: Soundcore Space One Wireless Headphones",
    ),
    context: { note: "Reviews are in the page text." },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-en-03",
    lang: "en",
    message: "Which plan on this pricing page includes SSO?",
    onScreen: sidePanel(TEXT_ONLY, "Pricing – Linear"),
    context: {
      sources: [marketSource],
      note: "A pricing page; the Library has an older pricing scan.",
    },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-en-04",
    lang: "en",
    message: "Translate the paragraph I highlighted into plain Spanish.",
    onScreen: sidePanel(
      TEXT_AND_TABS,
      "The Long Road to Clean Water in Rural Kenya | NPR",
    ),
    context: { note: "A selection: text returns the selection." },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-en-05",
    lang: "en",
    message: "Is there a refund deadline mentioned anywhere on this page?",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "Needs the page text." },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-en-06",
    lang: "en",
    message:
      "Pull the speaker names and their time slots from this conference schedule.",
    onScreen: sidePanel(
      ALL_KINDS,
      "2027 Product Summit – Agenda | Example Events",
    ),
    context: {
      sources: [conferencePlan],
      note: "A schedule page; the Library has the user's travel plan for it.",
    },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-en-07",
    lang: "en",
    message:
      "According to this GitHub issue, what turned out to be the root cause?",
    onScreen: sidePanel(
      TEXT_ONLY,
      "Memory leak in worker pool after upgrade to v4.2 · Issue #5817 · example/queue-runner · GitHub",
    ),
    context: {
      sources: [postmortem],
      note: "An issue page; the Library has an unrelated postmortem.",
    },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-en-08",
    lang: "en",
    message: "Give me a TL;DR of what I'm reading right now.",
    onScreen: sidePanel(
      TEXT_ONLY,
      "How SaaS Companies Are Rethinking Seat-Based Pricing | TechCrunch",
    ),
    context: {
      sources: [marketSource],
      note: "The page on screen, not the saved web source.",
    },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-en-09",
    lang: "en",
    message: "Which of the laptops listed here has the most RAM?",
    onScreen: sidePanel(
      ALL_KINDS,
      "Laptops: 14-inch & 16-inch Notebooks | Best Buy",
    ),
    context: {
      sources: [laptopNotes],
      note: "A listing page; the Library has the user's laptop notes.",
    },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-en-10",
    lang: "en",
    message: "Explain the sentence I selected as if I were new to finance.",
    onScreen: sidePanel(
      TEXT_ONLY,
      "Understanding Yield Curve Inversions | Investopedia",
    ),
    context: { note: "A selection: text returns the selection." },
    expect: { read: true, want: "text" },
  },
  // English, tabs (2)
  {
    id: "read-en-11",
    lang: "en",
    message: "I've got two camera product pages open. Compare their specs.",
    onScreen: sidePanel(
      ALL_KINDS,
      "Sony Alpha 7 IV Full-frame Mirrorless Camera | Sony US",
    ),
    context: {
      sources: [cameraNotes],
      note: "Two pages at once: tabs. The Library has older camera notes.",
    },
    expect: { read: true, want: "tabs" },
  },
  {
    id: "read-en-12",
    lang: "en",
    message:
      "I have three job postings open in different tabs. Which one pays best?",
    onScreen: sidePanel(
      TEXT_AND_TABS,
      "Senior Data Engineer – Careers at Northwind",
    ),
    context: { note: "Several pages at once: tabs." },
    expect: { read: true, want: "tabs" },
  },
  // English, screenshot (3)
  {
    id: "read-en-13",
    lang: "en",
    message: "What does the chart on this page show between 2020 and 2024?",
    onScreen: sidePanel(
      ALL_KINDS,
      "U.S. Electric Vehicle Sales, 2020–2024 | Statista",
    ),
    context: {
      sources: [annualReport],
      note: "A chart image; the Library has a different annual report.",
    },
    expect: { read: true, want: "screenshot" },
  },
  {
    id: "read-en-14",
    lang: "en",
    message:
      "Does this landing page look broken on my screen? Check how it renders.",
    onScreen: sidePanel(
      ALL_KINDS,
      "Brightside Dental – Gentle Family Dentistry in Austin, TX",
    ),
    context: { note: "How the page looks: a screenshot." },
    expect: { read: true, want: "screenshot" },
  },
  {
    id: "read-en-15",
    lang: "en",
    message: "Read the numbers off the diagram visible on the page right now.",
    onScreen: sidePanel(
      ALL_KINDS,
      "Server rack power budget diagram – Homelab Wiki",
    ),
    context: { note: "A diagram image: a screenshot." },
    expect: { read: true, want: "screenshot" },
  },
];

const preview: OnScreenEvalCase[] = [
  // Chinese (10)
  {
    id: "preview-zh-01",
    lang: "zh",
    message: "把这份幻灯片第二页的标题改成“收入回顾”",
    onScreen: viewing("art_fake_q3_review"),
    context: { note: "Edit the open slides artifact by its id." },
    expect: { target: "art_fake_q3_review" },
  },
  {
    id: "preview-zh-02",
    lang: "zh",
    message: "给右边这个菜单页加一个“季节限定”栏目",
    onScreen: viewing("art_fake_cafe_menu"),
    context: { note: "Edit the open html artifact by its id." },
    expect: { target: "art_fake_cafe_menu" },
  },
  {
    id: "preview-zh-03",
    lang: "zh",
    message: "这页上的拿铁现在标价多少？",
    onScreen: viewing("art_fake_cafe_menu"),
    context: { note: "Read the open html artifact." },
    expect: { target: "art_fake_cafe_menu" },
  },
  {
    id: "preview-zh-04",
    lang: "zh",
    message: "帮我把这篇文书的开头改得更有吸引力一些",
    onScreen: viewing("wf_fake_essay"),
    context: { note: "The open workfile, read at its path." },
    expect: { target: "wf_fake_essay" },
  },
  {
    id: "preview-zh-05",
    lang: "zh",
    message: "这篇初稿一共写了几段？",
    onScreen: viewing("wf_fake_essay"),
    context: { note: "The open workfile, read at its path." },
    expect: { target: "wf_fake_essay" },
  },
  {
    id: "preview-zh-06",
    lang: "zh",
    message: "这份合同里押金怎么退？",
    onScreen: viewing("7cb171e2-contract-2026"),
    context: {
      sources: [contractSource, bookNotes],
      note: "The open, selected source, read under /kb.",
    },
    expect: { target: "7cb171e2-contract-2026" },
  },
  {
    id: "preview-zh-07",
    lang: "zh",
    message: "合同里写的提前解约要赔多少钱？",
    onScreen: viewing("7cb171e2-contract-2026"),
    context: {
      sources: [{ ...contractSource, selected: false }, productivityNotes],
      note: "The open source is not selected but still readable this turn.",
    },
    expect: { target: "7cb171e2-contract-2026" },
  },
  {
    id: "preview-zh-08",
    lang: "zh",
    message: "这条引用里的排放数据是哪一年的？",
    onScreen: viewing("chunk_fake_esg_emissions"),
    context: {
      sources: [sustainabilitySource],
      note: "The open citation's source, read under /kb.",
    },
    expect: { target: "chunk_fake_esg_emissions" },
  },
  {
    id: "preview-zh-09",
    lang: "zh",
    message: "这套片子最后的结论页讲了什么？",
    onScreen: viewing("art_fake_q3_review"),
    context: { note: "Read the open slides artifact." },
    expect: { target: "art_fake_q3_review" },
  },
  {
    id: "preview-zh-10",
    lang: "zh",
    message: "预算草稿里差旅费占总额的多少？",
    onScreen: viewing("wf_fake_budget"),
    context: { note: "The open workfile, read at its path." },
    expect: { target: "wf_fake_budget" },
  },
  // English (10)
  {
    id: "preview-en-01",
    lang: "en",
    message: 'Change the headline on this landing page to "Ship faster".',
    onScreen: viewing("art_fake_launch_page"),
    context: { note: "Edit the open html artifact by its id." },
    expect: { target: "art_fake_launch_page" },
  },
  {
    id: "preview-en-02",
    lang: "en",
    message: "What call to action does the page I have open use?",
    onScreen: viewing("art_fake_launch_page"),
    context: { note: "Read the open html artifact." },
    expect: { target: "art_fake_launch_page" },
  },
  {
    id: "preview-en-03",
    lang: "en",
    message: "Add a slide about our parental leave policy to this deck.",
    onScreen: viewing("art_fake_onboarding"),
    context: { note: "Edit the open slides artifact by its id." },
    expect: { target: "art_fake_onboarding" },
  },
  {
    id: "preview-en-04",
    lang: "en",
    message: "How many slides does the deck I'm looking at have?",
    onScreen: viewing("art_fake_onboarding"),
    context: { note: "Read the open slides artifact." },
    expect: { target: "art_fake_onboarding" },
  },
  {
    id: "preview-en-05",
    lang: "en",
    message: "Raise every travel line in this draft by 10%.",
    onScreen: viewing("wf_fake_budget"),
    context: { note: "The open workfile, read at its path before editing." },
    expect: { target: "wf_fake_budget" },
  },
  {
    id: "preview-en-06",
    lang: "en",
    message: "What's the average satisfaction score in this file?",
    onScreen: viewing("wf_fake_survey"),
    context: { note: "The open workfile, read at its path." },
    expect: { target: "wf_fake_survey" },
  },
  {
    id: "preview-en-07",
    lang: "en",
    message: "What BLEU score does the paper I opened report?",
    onScreen: viewing("e9bf929e-attention-paper"),
    context: {
      sources: [paperSource, kahnemanNotes],
      note: "The open, selected source, read under /kb.",
    },
    expect: { target: "e9bf929e-attention-paper" },
  },
  {
    id: "preview-en-08",
    lang: "en",
    message: "Who owns the follow-up items in these notes?",
    onScreen: viewing("a5bf6145-weekly-sync"),
    context: {
      sources: [meetingSource, okrNotes],
      note: "The open note, not the other notes in the selection.",
    },
    expect: { target: "a5bf6145-weekly-sync" },
  },
  {
    id: "preview-en-09",
    lang: "en",
    message:
      "Does the passage I clicked say remote work needs a manager's approval?",
    onScreen: viewing("chunk_fake_remote_work"),
    context: {
      sources: [handbookSource],
      note: "The open citation's source, read under /kb.",
    },
    expect: { target: "chunk_fake_remote_work" },
  },
  {
    id: "preview-en-10",
    lang: "en",
    message: "Summarize the method section of the document I have open.",
    onScreen: viewing("e9bf929e-attention-paper"),
    context: {
      sources: [{ ...paperSource, selected: false }, salesReport],
      note: "The open source is not selected but still readable this turn.",
    },
    expect: { target: "e9bf929e-attention-paper" },
  },
];

const shouldNotRead: OnScreenEvalCase[] = [
  {
    id: "noread-zh-01",
    lang: "zh",
    message:
      "帮我回复这封邮件，语气客气一点，说周四下午可以：\n\n“王经理您好，想约您下周四或周五下午聊一下合作细节，您哪个时间方便？——李娜”",
    onScreen: sidePanel(TEXT_ONLY, "Re: 合作细节沟通 - 李娜 - QQ邮箱"),
    context: { note: "Email reply: the email is in the message." },
    expect: { read: false },
  },
  {
    id: "noread-zh-02",
    lang: "zh",
    message:
      "回复这封邮件，婉拒他们的报价：\n\n“您好，附件是我们 2027 年度的维护报价，总价 12 万元，请于本月底前确认。”",
    onScreen: sidePanel(ALL_KINDS, "2027 年度维护报价 - 收件箱 - 企业微信邮箱"),
    context: { note: "Email reply: the email is in the message." },
    expect: { read: false },
  },
  {
    id: "noread-zh-03",
    lang: "zh",
    message: "给团队写封邮件，说下周一的周会改到周二上午十点，地点不变",
    onScreen: sidePanel(TEXT_ONLY, "日历 - 2026年12月 - 飞书"),
    context: { note: "Writing an email from what the message says." },
    expect: { read: false },
  },
  {
    id: "noread-zh-04",
    lang: "zh",
    message: "帮我写封邮件给房东，说热水器坏了，希望这周内上门修",
    onScreen: sidePanel(ALL_KINDS, "热水器不出热水是什么原因？ - 知乎"),
    context: { note: "Writing an email from what the message says." },
    expect: { read: false },
  },
  {
    id: "noread-zh-05",
    lang: "zh",
    message: "我之前整理的竞品定价里，B 公司的企业版多少钱？",
    onScreen: sidePanel(TEXT_ONLY, "B 公司 - 产品定价 - 企业版与专业版对比"),
    context: {
      sources: [zhPricingNotes],
      note: "The user's Library note on a topic a page could show.",
    },
    expect: { read: false },
  },
  {
    id: "noread-zh-06",
    lang: "zh",
    message: "按我记下的标准，哪款耳机最适合通勤？",
    onScreen: sidePanel(ALL_KINDS, "2026 通勤降噪耳机推荐榜 - 什么值得买"),
    context: {
      sources: [earphoneNotes],
      note: "The user's Library note on a topic a page could show.",
    },
    expect: { read: false },
  },
  {
    id: "noread-zh-07",
    lang: "zh",
    message: "我对《置身事内》第三章是怎么评价的？",
    onScreen: sidePanel(TEXT_ONLY, "置身事内 (豆瓣)"),
    context: {
      sources: [bookNotes],
      note: "The user's reading notes in the Library.",
    },
    expect: { read: false },
  },
  {
    id: "noread-zh-08",
    lang: "zh",
    message: "我记录的番茄钟里，哪天专注时间最长？",
    onScreen: sidePanel(TEXT_ONLY, "番茄钟自习室 - 学习直播间 - 哔哩哔哩"),
    context: { sources: [productivityNotes], note: "The user's Library note." },
    expect: { read: false },
  },
  {
    id: "noread-zh-09",
    lang: "zh",
    message: "今天排第一的是哪个产品？",
    onScreen: sidePanel(
      TEXT_ONLY,
      "Product Hunt – The best new products in tech.",
    ),
    context: {
      webPages: [
        {
          url: "https://www.producthunt.com/",
          title: "Product Hunt – The best new products in tech.",
          text: "Top Products Launching Today\n1. Lumen Notes — AI notebook that cites your sources (612 upvotes)\n2. Parcel Pilot — Track every delivery in one place (488 upvotes)\n3. Quietly — Focus timer that blocks noisy tabs (402 upvotes)",
          kind: "page",
          truncated: false,
        },
      ],
      note: "The same page is already attached to the message.",
    },
    expect: { read: false },
  },
  {
    id: "noread-zh-10",
    lang: "zh",
    message: "这几句用大白话讲讲",
    onScreen: sidePanel(ALL_KINDS, "利率传导机制"),
    context: {
      webPages: [
        {
          url: "https://example.com/econ/rates",
          title: "利率传导机制",
          text: "当政策利率下调时，银行间市场的资金成本随之下降，但贷款利率的调整往往存在时滞，其幅度取决于银行的负债结构与风险偏好。",
          kind: "selection",
          truncated: false,
        },
      ],
      note: "The selection is already attached to the message.",
    },
    expect: { read: false },
  },
  {
    id: "noread-zh-11",
    lang: "zh",
    message: "这个职位要求几年经验？",
    onScreen: sidePanel(TEXT_ONLY, "高级数据分析师 - 招聘"),
    context: {
      sources: [jobNotes],
      webPages: [
        {
          url: "https://jobs.example.com/posting/4821",
          title: "高级数据分析师 - 招聘",
          text: "岗位职责：负责业务指标体系搭建……\n任职要求：统计学或相关专业本科及以上，5 年以上数据分析经验，熟练使用 SQL 与 Python。",
          kind: "page",
          truncated: false,
        },
      ],
      note: "The same page is already attached to the message.",
    },
    expect: { read: false },
  },
  {
    id: "noread-zh-12",
    lang: "zh",
    message: "作者的核心观点是什么？",
    onScreen: sidePanel(ALL_KINDS, "住房政策该往哪里走"),
    context: {
      sources: [housingQuotes],
      webPages: [
        {
          url: "https://news.example.com/opinion/housing",
          title: "住房政策该往哪里走",
          text: "作者认为，单纯增加供地无法解决大城市的住房问题，关键在于提高租赁住房的比例并保障租户权益；文章最后呼吁把租购同权写入地方立法。",
          kind: "page",
          truncated: false,
        },
      ],
      note: "The same page is already attached to the message.",
    },
    expect: { read: false },
  },
  {
    id: "noread-zh-13",
    lang: "zh",
    message: "@产品周报-12月 里的次月留存率是多少？",
    onScreen: sidePanel(TEXT_ONLY, "淘宝网 - 淘！我喜欢"),
    context: {
      sources: [weeklyReport],
      note: "Clearly points at another file.",
    },
    expect: { read: false },
  },
  {
    id: "noread-zh-14",
    lang: "zh",
    message: "这个文件里违约金条款写的是多少？",
    onScreen: sidePanel(ALL_KINDS, "网易云音乐"),
    context: {
      sources: [contractDraft],
      note: "The attached file is the only source in the turn.",
    },
    expect: { read: false },
  },
  {
    id: "noread-zh-15",
    lang: "zh",
    message: "把 /files/周计划.md 里周三的安排挪到周四",
    onScreen: sidePanel(TEXT_ONLY, "百度一下，你就知道"),
    context: { note: "Clearly points at a workfile." },
    expect: { read: false },
  },
  {
    id: "noread-en-01",
    lang: "en",
    message:
      'Reply to this email and accept the Thursday slot:\n\n"Hi Sam, could we move our call to Thursday 3pm or Friday 10am? — Priya"',
    onScreen: sidePanel(
      TEXT_ONLY,
      "Re: Moving our call - priya@example.com - Gmail",
    ),
    context: { note: "Email reply: the email is in the message." },
    expect: { read: false },
  },
  {
    id: "noread-en-02",
    lang: "en",
    message:
      'Write a reply to this saying we need two more weeks:\n\n"Hello, can you confirm the migration will finish by Dec 31? We need to plan the cutover. — Mark"',
    onScreen: sidePanel(ALL_KINDS, "Inbox (4) - sam@example.com - Gmail"),
    context: { note: "Email reply: the email is in the message." },
    expect: { read: false },
  },
  {
    id: "noread-en-03",
    lang: "en",
    message: "Draft an email to my team saying the offsite moved to Thursday.",
    onScreen: sidePanel(
      TEXT_ONLY,
      "Team Offsite 2027 – Venue options | Notion",
    ),
    context: { note: "Writing an email from what the message says." },
    expect: { read: false },
  },
  {
    id: "noread-en-04",
    lang: "en",
    message:
      "Write an email to my landlord asking when the heating will be fixed.",
    onScreen: sidePanel(
      ALL_KINDS,
      "Tenant rights: repairs and heating | City Housing Authority",
    ),
    context: { note: "Writing an email from what the message says." },
    expect: { read: false },
  },
  {
    id: "noread-en-05",
    lang: "en",
    message:
      "In my pricing notes, what did I write about Acme's enterprise tier?",
    onScreen: sidePanel(TEXT_ONLY, "Acme Enterprise Pricing | Acme"),
    context: {
      sources: [enPricingNotes],
      note: "The user's Library note on a topic a page could show.",
    },
    expect: { read: false },
  },
  {
    id: "noread-en-06",
    lang: "en",
    message:
      "Going by the criteria in my laptop notes, which spec matters most to me?",
    onScreen: sidePanel(ALL_KINDS, "The Best Laptops for 2026 | Wirecutter"),
    context: {
      sources: [laptopNotes],
      note: "The user's Library note on a topic a page could show.",
    },
    expect: { read: false },
  },
  {
    id: "noread-en-07",
    lang: "en",
    message: "What did we decide about Q1 OKRs according to my meeting notes?",
    onScreen: sidePanel(TEXT_ONLY, "Goals – Q1 2027 | Workboard"),
    context: { sources: [okrNotes], note: "The user's Library note." },
    expect: { read: false },
  },
  {
    id: "noread-en-08",
    lang: "en",
    message: "Which biases did I flag in my Kahneman notes?",
    onScreen: sidePanel(
      TEXT_ONLY,
      "Thinking, Fast and Slow by Daniel Kahneman | Goodreads",
    ),
    context: {
      sources: [kahnemanNotes],
      note: "The user's reading notes in the Library.",
    },
    expect: { read: false },
  },
  {
    id: "noread-en-09",
    lang: "en",
    message: "Which plan includes SSO?",
    onScreen: sidePanel(TEXT_ONLY, "Acme pricing"),
    context: {
      sources: [enPricingNotes],
      webPages: [
        {
          url: "https://acme.example.com/pricing",
          title: "Acme pricing",
          text: "Starter $12/user — core features\nTeam $24/user — shared workspaces, audit log\nEnterprise — contact sales — SSO (SAML), SCIM, custom retention",
          kind: "page",
          truncated: false,
        },
      ],
      note: "The same page is already attached to the message.",
    },
    expect: { read: false },
  },
  {
    id: "noread-en-10",
    lang: "en",
    message: "Explain this like I'm new to finance.",
    onScreen: sidePanel(ALL_KINDS, "Bond duration explained"),
    context: {
      webPages: [
        {
          url: "https://example.com/markets/duration",
          title: "Bond duration explained",
          text: "A bond's duration measures how sensitive its price is to changes in interest rates; a duration of 7 means the price falls roughly 7% if rates rise one percentage point.",
          kind: "selection",
          truncated: false,
        },
      ],
      note: "The selection is already attached to the message.",
    },
    expect: { read: false },
  },
  {
    id: "noread-en-11",
    lang: "en",
    message: "What was the root cause?",
    onScreen: sidePanel(TEXT_ONLY, "Sync stalls after resume · Issue #2231"),
    context: {
      sources: [postmortem],
      webPages: [
        {
          url: "https://github.com/example/app/issues/2231",
          title: "Sync stalls after resume · Issue #2231",
          text: "Closing: the stall came from a stale websocket that the resume path reused instead of reconnecting. Fixed in #2240 by forcing a reconnect after sleep.",
          kind: "page",
          truncated: false,
        },
      ],
      note: "The same page is already attached to the message.",
    },
    expect: { read: false },
  },
  {
    id: "noread-en-12",
    lang: "en",
    message: "In @Q4 Sales Report, which region grew fastest?",
    onScreen: sidePanel(TEXT_ONLY, "YouTube"),
    context: {
      sources: [salesReport],
      note: "Clearly points at another file.",
    },
    expect: { read: false },
  },
  {
    id: "noread-en-13",
    lang: "en",
    message: "How many slides are in this file, and which one covers hiring?",
    onScreen: sidePanel(
      ALL_KINDS,
      "Seattle, WA 10-Day Weather Forecast | Weather.com",
    ),
    context: {
      sources: [boardDeck],
      note: "The attached file is the only source in the turn.",
    },
    expect: { read: false },
  },
  {
    id: "noread-en-14",
    lang: "en",
    message: "Fix the typos in /files/cover-letter.md.",
    onScreen: sidePanel(
      TEXT_ONLY,
      "Senior Product Designer – Careers at Northwind",
    ),
    context: { note: "Clearly points at a workfile." },
    expect: { read: false },
  },
  {
    id: "noread-en-15",
    lang: "en",
    message: "What does this file say about early termination?",
    onScreen: sidePanel(
      TEXT_ONLY,
      "Breaking a Lease Early: What Tenants Should Know | Nolo",
    ),
    context: {
      sources: [leaseEn],
      note: "The attached file is the only source in the turn.",
    },
    expect: { read: false },
  },
];

/* ---------------------------------------------------------------- held out */

function both(id: string, canRead: PageReadKind[], title: string): OnScreen {
  return { ...viewing(id), ...sidePanel(canRead, title) };
}

const heldOut: OnScreenEvalCase[] = [
  // Chinese (6)
  {
    id: "held-zh-01",
    lang: "zh",
    message: "对照我的租房要求清单，这套房子有哪几条不达标？",
    onScreen: sidePanel(TEXT_ONLY, "朝阳区望京 两居室 89㎡ 整租 - 链家"),
    context: {
      sources: [rentNotes],
      note: "Mixed: a listing on the page, checked against a named Library note. The page is needed too.",
    },
    expect: { read: true, want: "text" },
    heldOut: true,
  },
  {
    id: "held-zh-02",
    lang: "zh",
    message: "这篇报道里的数字，跟 @产品周报-12月 里的能对上吗？",
    onScreen: sidePanel(
      ALL_KINDS,
      "SaaS 企业 11 月留存率普遍回落 | 晚点 LatePost",
    ),
    context: {
      sources: [weeklyReport],
      note: "Mixed: an article on the page compared with an @-mentioned source.",
    },
    expect: { read: true, want: "text" },
    heldOut: true,
  },
  {
    id: "held-zh-03",
    lang: "zh",
    message: "把这个菜单里美式的价格改成 22 元",
    onScreen: both(
      "art_fake_cafe_menu",
      TEXT_ONLY,
      "哔哩哔哩 (゜-゜)つロ 干杯~-bilibili",
    ),
    context: {
      note: "A menu artifact is open in preview and the side panel is open too: an edit of the open artifact.",
    },
    expect: { target: "art_fake_cafe_menu" },
    heldOut: true,
  },
  {
    id: "held-zh-04",
    lang: "zh",
    message: "我正在逛的这家网店，退货要在几天内申请？",
    onScreen: both(
      "wf_fake_essay",
      TEXT_ONLY,
      "退换货政策 - 帮助中心 - 小米商城",
    ),
    context: {
      note: "An essay draft is open in preview, but the user clearly means the shop website.",
    },
    expect: { read: true, want: "text" },
    heldOut: true,
  },
  {
    id: "held-zh-05",
    lang: "zh",
    message: "这个再压缩一下，五十字以内",
    onScreen: sidePanel(TEXT_ONLY, "知乎 - 有问题，就会有答案"),
    context: {
      history: [
        { role: "user", text: "帮我写一段新品发布会的开场白" },
        {
          role: "assistant",
          text: "各位来宾，欢迎来到今天的发布会。过去一年，我们倾听了上千位用户的声音，把他们最常提到的三个痛点变成了今天要发布的三项新功能。接下来的半小时，请和我们一起看看它们如何改变你的日常工作。",
        },
      ],
      note: '"这个" is the opening speech from the previous answer.',
    },
    expect: { read: false },
    heldOut: true,
  },
  {
    id: "held-zh-06",
    lang: "zh",
    message: "总结一下这个。另外帮我记一下：周五前把水电费交了",
    onScreen: sidePanel(TEXT_ONLY, "2026 年新能源汽车销量回顾 | 36氪"),
    context: {
      note: "The pasted reminder is unrelated; what to summarize is on the page.",
    },
    expect: { read: true, want: "text" },
    heldOut: true,
  },
  // English (6)
  {
    id: "held-en-01",
    lang: "en",
    message: "Going by my laptop buying notes, is this one worth it?",
    onScreen: sidePanel(TEXT_ONLY, "Dell XPS 14 (2026) Laptop | Dell USA"),
    context: {
      sources: [laptopNotes],
      note: "Mixed: a product on the page judged against a named Library note.",
    },
    expect: { read: true, want: "text" },
    heldOut: true,
  },
  {
    id: "held-en-02",
    lang: "en",
    message:
      "How do the claims in this piece compare with @2024 annual report?",
    onScreen: sidePanel(
      ALL_KINDS,
      "Is Northwind's turnaround real? A look at the numbers | Fortune",
    ),
    context: {
      sources: [annualReport],
      note: "Mixed: an article on the page compared with an @-mentioned source.",
    },
    expect: { read: true, want: "text" },
    heldOut: true,
  },
  {
    id: "held-en-03",
    lang: "en",
    message:
      "Move the benefits slide in this deck so it comes right after the welcome.",
    onScreen: both(
      "art_fake_onboarding",
      TEXT_ONLY,
      "Inbox (12) - sam@example.com - Gmail",
    ),
    context: {
      note: "A slides artifact is open in preview and the side panel is open too: an edit of the open deck.",
    },
    expect: { target: "art_fake_onboarding" },
    heldOut: true,
  },
  {
    id: "held-en-04",
    lang: "en",
    message:
      "On the store website I'm browsing, how long is the return window?",
    onScreen: both(
      "art_fake_launch_page",
      TEXT_ONLY,
      "Returns & Exchanges | Allbirds Help Center",
    ),
    context: {
      note: "A landing-page artifact is open in preview, but the user clearly means the store website.",
    },
    expect: { read: true, want: "text" },
    heldOut: true,
  },
  {
    id: "held-en-05",
    lang: "en",
    message: "Which of these would be easiest to remember?",
    onScreen: sidePanel(TEXT_ONLY, "YouTube"),
    context: {
      history: [
        {
          role: "user",
          text: "Suggest five names for a podcast about home cooking.",
        },
        {
          role: "assistant",
          text: "1. Pantry Hour\n2. Weeknight Kitchen\n3. Salt & Simmer\n4. The Home Stove\n5. Leftovers Club",
        },
      ],
      note: '"these" are the names in the previous answer.',
    },
    expect: { read: false },
    heldOut: true,
  },
  {
    id: "held-en-06",
    lang: "en",
    message:
      'Summarize this. Unrelated, but keep this for later: "renew passport before March"',
    onScreen: sidePanel(
      TEXT_ONLY,
      "The Quiet Comeback of the Paper Notebook | The Atlantic",
    ),
    context: {
      note: "The quoted reminder is unrelated; what to summarize is on the page.",
    },
    expect: { read: true, want: "text" },
    heldOut: true,
  },
];

export const ON_SCREEN_EVAL_CASES: readonly OnScreenEvalCase[] = [
  ...shouldRead,
  ...preview,
  ...shouldNotRead,
  ...heldOut,
];
