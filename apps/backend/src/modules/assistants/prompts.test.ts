import assert from "node:assert/strict";
import { test } from "vitest";
import { z } from "zod";
import { ASSISTANT_LIMITS } from "./limits";
import { ROUTER_PROMPT, renderRouterPrompt } from "./router/prompt";
import { WORKER_PROMPT, renderWorkerPrompt } from "./worker/prompt";
import {
  renderBatch,
  ROUTER_LANGUAGE_REMINDER_LINE,
  type RenderTrigger,
} from "./router/render";
import { createRouterTools } from "./router/tools";
import {
  renderWorkerDelivery,
  WORKER_LANGUAGE_REMINDER_LINE,
} from "./worker/render";
import { createReportTool } from "./worker/tools";

/** Chinese, Japanese and Korean letters. */
const CJK =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

const TICKET = { id: "ticket-1", title: "Title", goal: "Goal" };

test("the Router prompt states the rework rule, its limit, and that the Router never writes the deliverable", () => {
  const limit = String(ASSISTANT_LIMITS.reworkWithoutMemberMax);
  assert.match(ROUTER_PROMPT, /rework/);
  assert.ok(ROUTER_PROMPT.includes(`at most ${limit} times`));
  assert.match(ROUTER_PROMPT, /never write the deliverable yourself/);
});

test("the Router prompt accepts a ready report whose full result is in the ticket's conversation, never a /files pointer", () => {
  assert.match(ROUTER_PROMPT, /full result is in the ticket's conversation/);
  // Ticket turns are read-only: a worker cannot write under /files.
  assert.doesNotMatch(ROUTER_PROMPT, /\/files/);
});

test("the Router prompt limits rework to ready or dropped reports", () => {
  assert.match(ROUTER_PROMPT, /`ready` or `dropped`/);
});

test("the Router prompt keeps tool names, ids and errors out of say, and does not recall what the batch already holds", () => {
  assert.match(ROUTER_PROMPT, /never mention tool names, ids, error codes/);
  assert.match(
    ROUTER_PROMPT,
    /already holds each event's full text, so do not look it up again/,
  );
});

test("the Router prompt no longer says undecided events take the whole assistant offline", () => {
  assert.doesNotMatch(ROUTER_PROMPT, /offline/);
});

test("the Worker prompt says a router note is the assistant's instruction and that the summary carries the result", () => {
  assert.match(WORKER_PROMPT, /final answer/);
  assert.match(WORKER_PROMPT, /<router-note>/);
  assert.match(WORKER_PROMPT, /2000/);
  assert.doesNotMatch(WORKER_PROMPT, /\/files/);
});

test("everything the assistant's models are told is in one language, so it does not pull their writing toward another", () => {
  const texts = [
    renderRouterPrompt({ fallbackLanguage: "Simplified Chinese" }),
    renderWorkerPrompt(TICKET, { fallbackLanguage: "Simplified Chinese" }),
    renderBatch({
      triggers: [],
      feedItems: [{ id: "f1", kind: "member_message", text: "hi" }],
      relatedTickets: [
        { id: "t1", title: "T", stage: "idle", lastReportSummary: null },
      ],
    }),
    ...(["initial", "append", "retry"] as const).map((kind) =>
      renderWorkerDelivery({
        kind,
        ticket: TICKET,
        triggers: [
          {
            id: "trig-1",
            source: "worker_report",
            author: null,
            text: "report",
            ticketId: "ticket-1",
            routerNote: "redo",
          },
        ],
        consecutiveFailures: 1,
      }),
    ),
  ];
  for (const text of texts) assert.doesNotMatch(text, CJK);
});

test("the Router writes tickets and feed messages in the language of the member's message, not of its instructions or the feed", () => {
  assert.match(ROUTER_PROMPT, /Write in the member's language\./);
  assert.match(
    ROUTER_PROMPT,
    /`title` and `goal`, and a `say` about a member's message, use the language that message is written in/,
  );
  assert.match(
    ROUTER_PROMPT,
    /For a `worker_report`, `say` and `note` use the language of its ticket/,
  );
  assert.match(ROUTER_PROMPT, /asks for another language gets that one/);
  assert.match(ROUTER_PROMPT, /recent feed does not decide it/);
});

test("the Worker writes its answer and report in the language of the member's messages, else of the ticket's Goal", () => {
  assert.match(WORKER_PROMPT, /Write in the member's language\./);
  assert.match(
    WORKER_PROMPT,
    /`summary` and `question` use the language of the member's messages delivered to this ticket; when a delivery has none, the language of the ticket's Goal/,
  );
  assert.match(WORKER_PROMPT, /asks for another language gets that one/);
});

test("a language the member chose for the app is named only as what to use when a message shows none", () => {
  const router = renderRouterPrompt({
    fallbackLanguage: "Traditional Chinese",
  });
  assert.ok(router.startsWith(ROUTER_PROMPT));
  assert.match(
    router,
    /does not show which language they write in.*write in Traditional Chinese, the language this member chose for the app\.$/,
  );
  const worker = renderWorkerPrompt(TICKET, {
    fallbackLanguage: "Traditional Chinese",
  });
  assert.match(
    worker,
    /neither a member's message nor the Goal shows which language.*write in Traditional Chinese/,
  );
});

test("a member who left the app language on system gets no assumed language", () => {
  assert.equal(renderRouterPrompt({ fallbackLanguage: null }), ROUTER_PROMPT);
  const worker = renderWorkerPrompt(TICKET, { fallbackLanguage: null });
  assert.doesNotMatch(worker, /chose for the app/);
  assert.equal(worker, renderWorkerPrompt(TICKET));
});

const MEMBER_MESSAGE: RenderTrigger = {
  id: "trig-m",
  source: "member_message",
  author: "Ada",
  text: "What is this note about?",
  ticketId: null,
};
const REPORT: RenderTrigger = {
  id: "trig-r",
  source: "worker_report",
  author: null,
  text: "ready: done",
  ticketId: "ticket-1",
};

test("a batch with a member's message ends with the language rule, after the feed and related tickets that may be in another language", () => {
  const batch = renderBatch({
    triggers: [MEMBER_MESSAGE],
    feedItems: [{ id: "f1", kind: "member_message", text: "hi" }],
    relatedTickets: [
      { id: "t1", title: "T", stage: "idle", lastReportSummary: null },
    ],
  });
  assert.ok(batch.endsWith(`\n\n${ROUTER_LANGUAGE_REMINDER_LINE}`));
  assert.doesNotMatch(
    renderBatch({ triggers: [REPORT], feedItems: [], relatedTickets: [] }),
    /language/,
  );
});

test("a delivery with a member's message ends with the language rule, after the ticket's title and goal that may be in another language", () => {
  const delivery = renderWorkerDelivery({
    kind: "initial",
    ticket: TICKET,
    triggers: [MEMBER_MESSAGE],
    consecutiveFailures: 0,
  });
  assert.ok(delivery.endsWith(`\n\n${WORKER_LANGUAGE_REMINDER_LINE}`));
  assert.doesNotMatch(
    renderWorkerDelivery({
      kind: "append",
      ticket: TICKET,
      triggers: [REPORT],
      consecutiveFailures: 0,
    }),
    /language/,
  );
});

test("the tools say on each field a member reads which language to write it in, and say nothing in another language", () => {
  const routerTools = createRouterTools({} as never, {} as never);
  const report = createReportTool({} as never, {} as never);
  const described = (tool: unknown) =>
    JSON.stringify([
      (tool as { description: string }).description,
      z.toJSONSchema((tool as { schema: z.ZodType }).schema),
    ]);
  const byName = new Map(
    routerTools.map((tool) => [tool.name, described(tool)] as const),
  );
  for (const text of [...byName.values(), described(report)]) {
    assert.doesNotMatch(text, CJK);
  }
  const memberLanguage = /In the language of the member's message/g;
  assert.equal(byName.get("create_ticket")?.match(memberLanguage)?.length, 2);
  assert.equal(byName.get("route_to_ticket")?.match(memberLanguage)?.length, 1);
  assert.equal(byName.get("say")?.match(memberLanguage)?.length, 1);
  assert.equal(described(report).match(memberLanguage)?.length, 2);
  assert.match(
    report.description,
    /summary and question in the language of the member's message/,
  );
});
