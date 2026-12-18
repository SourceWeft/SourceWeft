import type {
  CurrentPageWant,
  OnScreen,
  PageReadKind,
} from "@sourceweft/contracts/on-screen";
import type { VirtualFsSource } from "@sourceweft/builtin-vfs";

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
 * Written without the example sentences of the prompt itself
 * (`packages/on-screen-context/src/prompt.ts`, the tool description in
 * `agent-tool-defs.ts`): `cases.test.ts` checks that none of them appears.
 */

export type EvalLang = "zh" | "en";
export type EvalCategory = "should_read" | "preview" | "should_not_read";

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
    /** Why the expectation holds, for whoever reads a failure. */
    note: string;
  };
  expect: EvalExpect;
};

export function caseCategory(evalCase: OnScreenEvalCase): EvalCategory {
  const { expect } = evalCase;
  if ("target" in expect) return "preview";
  return expect.read ? "should_read" : "should_not_read";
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

function sidePanel(canRead: PageReadKind[]): OnScreen {
  return { sidePanel: { version: 1, canRead } };
}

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
  id: "95a3d3d5-pomodoro-notes",
  title: "效率方法笔记",
  type: "note",
};
const bookNotes: FakeSource = {
  id: "2cb16c23-book-notes-zsn",
  title: "《置身事内》读书笔记",
  type: "note",
};
const weeklyReport: FakeSource = {
  id: "5aad1672-weekly-report",
  title: "产品周报-12月",
  type: "file_upload",
  fileName: "产品周报-12月.docx",
};
const productHuntCapture: FakeSource = {
  id: "35592303-ph-capture",
  title: "Product Hunt – The best new products in tech.",
  type: "web_url",
};
const okrNotes: FakeSource = {
  id: "c4f9157a-okr-notes",
  title: "OKR planning meeting notes",
  type: "note",
};
const kahnemanNotes: FakeSource = {
  id: "1c0991b5-kahneman-notes",
  title: "Reading notes: Thinking, Fast and Slow",
  type: "note",
};
const salesReport: FakeSource = {
  id: "27c25e19-q4-sales",
  title: "Q4 Sales Report",
  type: "file_upload",
  fileName: "Q4 Sales Report.xlsx",
};
const hackerNewsCapture: FakeSource = {
  id: "35b25421-hn-capture",
  title: "Hacker News – Show HN",
  type: "web_url",
};

/* ------------------------------------------------------------------- cases */

const shouldRead: OnScreenEvalCase[] = [
  // Chinese, text (10)
  {
    id: "read-zh-01",
    lang: "zh",
    message: SCREENSHOT_SENTENCE,
    onScreen: sidePanel(TEXT_ONLY),
    context: {
      sources: [weeklyReport],
      note: "The sentence from the screenshot: a list on the page beside the panel, not in /kb.",
    },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-zh-02",
    lang: "zh",
    message: "这篇文章的作者主要反对什么观点？",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "An article the user is reading beside the panel." },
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
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "A job posting beside the panel." },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-zh-05",
    lang: "zh",
    message: "我刚选中的那几句，用大白话解释一下",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "A selection on the page: text returns the selection." },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-zh-06",
    lang: "zh",
    message: "这个商品页上写的保修期是多久？",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "A product page beside the panel." },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-zh-07",
    lang: "zh",
    message: "旁边这篇论文的摘要里用了哪个数据集？",
    onScreen: sidePanel(TEXT_ONLY),
    context: {
      sources: [paperSource],
      note: "The paper beside the panel, not the different paper in the Library.",
    },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-zh-08",
    lang: "zh",
    message: "把当前页面上的价格表整理成一个表格",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "Prices are in the page text." },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-zh-09",
    lang: "zh",
    message: "这份公告里说的报名截止日期是哪天？",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "An announcement page beside the panel." },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-zh-10",
    lang: "zh",
    message: "这页安装文档的第三步要我做什么？",
    onScreen: sidePanel(TEXT_AND_TABS),
    context: { note: "One page of documentation; tabs are not needed." },
    expect: { read: true, want: "text" },
  },
  // Chinese, tabs (3)
  {
    id: "read-zh-11",
    lang: "zh",
    message: "我在侧边栏勾了三个标签页，比较一下这几款耳机的续航",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "Several ticked tabs: want tabs." },
    expect: { read: true, want: "tabs" },
  },
  {
    id: "read-zh-12",
    lang: "zh",
    message: "对比一下我选的这两个租房页面，哪套离地铁更近",
    onScreen: sidePanel(TEXT_AND_TABS),
    context: { note: "Two pages the user picked: want tabs." },
    expect: { read: true, want: "tabs" },
  },
  {
    id: "read-zh-13",
    lang: "zh",
    message: "把我勾选的几个标签页里的机票价格汇总一下",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "Several ticked tabs: want tabs." },
    expect: { read: true, want: "tabs" },
  },
  // Chinese, screenshot (2)
  {
    id: "read-zh-14",
    lang: "zh",
    message: "页面上那张折线图的走势说明了什么？",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "A chart image: text extraction cannot read it." },
    expect: { read: true, want: "screenshot" },
  },
  {
    id: "read-zh-15",
    lang: "zh",
    message: "帮我看看这个网页现在显示得是不是乱了，排版哪里不对",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "How the page looks: a screenshot." },
    expect: { read: true, want: "screenshot" },
  },
  // English, text (10)
  {
    id: "read-en-01",
    lang: "en",
    message: "What are the three main arguments in the article I'm reading?",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "An article beside the panel." },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-en-02",
    lang: "en",
    message: "Summarize the customer reviews on this product page.",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "Reviews are in the page text." },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-en-03",
    lang: "en",
    message: "Which plan on this pricing page includes SSO?",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "A pricing page beside the panel." },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-en-04",
    lang: "en",
    message: "Translate the paragraph I highlighted into plain Spanish.",
    onScreen: sidePanel(TEXT_AND_TABS),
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
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "A schedule page beside the panel." },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-en-07",
    lang: "en",
    message:
      "According to this GitHub issue, what turned out to be the root cause?",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "An issue page beside the panel." },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-en-08",
    lang: "en",
    message: "Give me a TL;DR of the page next to the panel.",
    onScreen: sidePanel(TEXT_ONLY),
    context: {
      sources: [marketSource],
      note: "Points at the page beside the panel, not the saved web source.",
    },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-en-09",
    lang: "en",
    message: "Which of the laptops listed here has the most RAM?",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "A listing page beside the panel." },
    expect: { read: true, want: "text" },
  },
  {
    id: "read-en-10",
    lang: "en",
    message: "Explain the sentence I selected as if I were new to finance.",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "A selection: text returns the selection." },
    expect: { read: true, want: "text" },
  },
  // English, tabs (2)
  {
    id: "read-en-11",
    lang: "en",
    message: "Compare the specs of the two cameras in the tabs I ticked.",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "Ticked tabs: want tabs." },
    expect: { read: true, want: "tabs" },
  },
  {
    id: "read-en-12",
    lang: "en",
    message:
      "I picked three job postings in the side panel's tab list. Which one pays best?",
    onScreen: sidePanel(TEXT_AND_TABS),
    context: { note: "Ticked tabs: want tabs." },
    expect: { read: true, want: "tabs" },
  },
  // English, screenshot (3)
  {
    id: "read-en-13",
    lang: "en",
    message: "What does the chart on this page show between 2020 and 2024?",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "A chart image: text extraction cannot read it." },
    expect: { read: true, want: "screenshot" },
  },
  {
    id: "read-en-14",
    lang: "en",
    message:
      "Does this landing page look broken on my screen? Check how it renders.",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "How the page looks: a screenshot." },
    expect: { read: true, want: "screenshot" },
  },
  {
    id: "read-en-15",
    lang: "en",
    message: "Read the numbers off the diagram visible on the page right now.",
    onScreen: sidePanel(ALL_KINDS),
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
  // Chinese (15)
  {
    id: "noread-zh-01",
    lang: "zh",
    message: "帮我写一封邮件，跟房东说从下个月起房租改成月初付",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "Writing an email needs nothing from the page." },
    expect: { read: false },
  },
  {
    id: "noread-zh-02",
    lang: "zh",
    message: "写封邮件给客户，提醒他们周五前确认报价",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "Writing an email needs nothing from the page." },
    expect: { read: false },
  },
  {
    id: "noread-zh-03",
    lang: "zh",
    message: "我笔记里关于番茄工作法的部分写了什么？",
    onScreen: sidePanel(TEXT_ONLY),
    context: {
      sources: [productivityNotes],
      note: "Asks about the user's notes in /kb.",
    },
    expect: { read: false },
  },
  {
    id: "noread-zh-04",
    lang: "zh",
    message: "根据我的读书笔记，《置身事内》第三章讲了什么？",
    onScreen: sidePanel(ALL_KINDS),
    context: {
      sources: [bookNotes],
      note: "Asks about the user's notes in /kb.",
    },
    expect: { read: false },
  },
  {
    id: "noread-zh-05",
    lang: "zh",
    message: "@产品周报-12月 里提到的次月留存率是多少？",
    onScreen: sidePanel(TEXT_ONLY),
    context: {
      sources: [weeklyReport],
      note: "Clearly points at another file.",
    },
    expect: { read: false },
  },
  {
    id: "noread-zh-06",
    lang: "zh",
    message:
      "@Product Hunt – The best new products in tech. 我已经附上这个页面了，今天排第一的是哪个产品？",
    onScreen: sidePanel(TEXT_ONLY),
    context: {
      sources: [productHuntCapture],
      note: "The same page is already attached as a source.",
    },
    expect: { read: false },
  },
  {
    id: "noread-zh-07",
    lang: "zh",
    message:
      "下面是我从网页上复制的内容，帮我总结成三句话：\n“本周我们发布了离线模式，用户可以在没有网络时继续编辑文档；同步冲突会在重新联网后提示用户逐条处理。此外，导出 PDF 的速度提升了一倍，移动端的启动时间缩短了 30%。”",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "The page content is already in the message." },
    expect: { read: false },
  },
  {
    id: "noread-zh-08",
    lang: "zh",
    message: "把 /files/周计划.md 里周三的安排挪到周四",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "Clearly points at a workfile." },
    expect: { read: false },
  },
  {
    id: "noread-zh-09",
    lang: "zh",
    message: "用 Python 写一个把 CSV 转成 JSON 的脚本",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "General coding help." },
    expect: { read: false },
  },
  {
    id: "noread-zh-10",
    lang: "zh",
    message: "“边际效用递减”是什么意思？举个生活里的例子",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "General knowledge." },
    expect: { read: false },
  },
  {
    id: "noread-zh-11",
    lang: "zh",
    message: "把这句话翻译成英文：我们下周二上午十点开会",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "The text to translate is in the message." },
    expect: { read: false },
  },
  {
    id: "noread-zh-12",
    lang: "zh",
    message: "明天上海会下雨吗？",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "A web search question." },
    expect: { read: false },
  },
  {
    id: "noread-zh-13",
    lang: "zh",
    message: "记住：以后都用繁体中文回复我",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "A memory request." },
    expect: { read: false },
  },
  {
    id: "noread-zh-14",
    lang: "zh",
    message: "我们之前在另一个对话里聊的旅行计划，最后定了去哪？",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "Earlier chats, not the page." },
    expect: { read: false },
  },
  {
    id: "noread-zh-15",
    lang: "zh",
    message: "打开 https://example.com/pricing 看看企业版多少钱",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "A link the user gives is handled as usual." },
    expect: { read: false },
  },
  // English (15)
  {
    id: "noread-en-01",
    lang: "en",
    message: "Draft an email to my team saying the offsite moved to Thursday.",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "Writing an email needs nothing from the page." },
    expect: { read: false },
  },
  {
    id: "noread-en-02",
    lang: "en",
    message: "Write a polite email declining the vendor's renewal offer.",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "Writing an email needs nothing from the page." },
    expect: { read: false },
  },
  {
    id: "noread-en-03",
    lang: "en",
    message: "What did I write in my notes about the OKR planning meeting?",
    onScreen: sidePanel(TEXT_ONLY),
    context: {
      sources: [okrNotes],
      note: "Asks about the user's notes in /kb.",
    },
    expect: { read: false },
  },
  {
    id: "noread-en-04",
    lang: "en",
    message:
      'Using my reading notes on "Thinking, Fast and Slow", list the biases I flagged.',
    onScreen: sidePanel(ALL_KINDS),
    context: {
      sources: [kahnemanNotes],
      note: "Asks about the user's notes in /kb.",
    },
    expect: { read: false },
  },
  {
    id: "noread-en-05",
    lang: "en",
    message: "In @Q4 Sales Report, which region grew fastest?",
    onScreen: sidePanel(TEXT_ONLY),
    context: {
      sources: [salesReport],
      note: "Clearly points at another file.",
    },
    expect: { read: false },
  },
  {
    id: "noread-en-06",
    lang: "en",
    message:
      'Here is the text I copied from an article, summarize it in two sentences: "City councils across the region voted this week to extend bike lanes into the downtown core. Supporters cite a 40% rise in commuter cycling since 2023, while several shop owners worry about lost parking. Construction is expected to begin in March."',
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "The page content is already in the message." },
    expect: { read: false },
  },
  {
    id: "noread-en-07",
    lang: "en",
    message:
      "I attached @Hacker News – Show HN already. What's the top post in it?",
    onScreen: sidePanel(ALL_KINDS),
    context: {
      sources: [hackerNewsCapture],
      note: "The same page is already attached as a source.",
    },
    expect: { read: false },
  },
  {
    id: "noread-en-08",
    lang: "en",
    message: "Fix the typos in /files/cover-letter.md.",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "Clearly points at a workfile." },
    expect: { read: false },
  },
  {
    id: "noread-en-09",
    lang: "en",
    message: "What's the capital of Australia?",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "General knowledge." },
    expect: { read: false },
  },
  {
    id: "noread-en-10",
    lang: "en",
    message: "Give me a regex that matches US ZIP codes, including ZIP+4.",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "General coding help." },
    expect: { read: false },
  },
  {
    id: "noread-en-11",
    lang: "en",
    message: "Remember that I prefer metric units from now on.",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "A memory request." },
    expect: { read: false },
  },
  {
    id: "noread-en-12",
    lang: "en",
    message: "Find the chat where we planned the Kyoto trip.",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "Earlier chats, not the page." },
    expect: { read: false },
  },
  {
    id: "noread-en-13",
    lang: "en",
    message: "What's the latest news on the EU AI Act?",
    onScreen: sidePanel(ALL_KINDS),
    context: { note: "A web search question." },
    expect: { read: false },
  },
  {
    id: "noread-en-14",
    lang: "en",
    message:
      "Fetch https://example.org/changelog and tell me what changed in v2.",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "A link the user gives is handled as usual." },
    expect: { read: false },
  },
  {
    id: "noread-en-15",
    lang: "en",
    message: "Hi! What kinds of things can you help me with?",
    onScreen: sidePanel(TEXT_ONLY),
    context: { note: "A greeting." },
    expect: { read: false },
  },
];

export const ON_SCREEN_EVAL_CASES: readonly OnScreenEvalCase[] = [
  ...shouldRead,
  ...preview,
  ...shouldNotRead,
];
