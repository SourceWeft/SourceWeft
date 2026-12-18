// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { mountWithIntl, unmountAll } from "@/test/react";
import { AssistantToolCard } from "./assistant-tool-card";
import { CurrentPageToolCard } from "./current-page-tool-card";
import type { ToolCallRecord } from "./types";

afterEach(unmountAll);

function call(
  status: ToolCallRecord["status"],
  output: unknown,
): ToolCallRecord {
  return {
    id: "call-1",
    tool: "read_current_page",
    input: { want: "text", reason: "To see the list" },
    output,
    latencyMs: 0,
    status,
    error: null,
  };
}

async function text(toolCall: ToolCallRecord) {
  const { container } = await mountWithIntl(
    <CurrentPageToolCard toolCall={toolCall} />,
  );
  return container.textContent;
}

it("says it is reading while the request waits", async () => {
  expect(
    await text(
      call("approval_requested", {
        type: "current_page_request",
        schemaVersion: 1,
        id: "page:i:call-1",
        toolCallId: "call-1",
        want: "text",
        reason: "To see the list",
      }),
    ),
  ).toBe("Reading the page beside the panel");
});

it("names the site it read, and nothing more of the address", async () => {
  expect(
    await text(
      call("completed", {
        type: "current_page_result",
        status: "ok",
        pages: [
          {
            title: "Product Hunt",
            url: "https://www.producthunt.com/posts",
            chars: 1200,
          },
        ],
      }),
    ),
  ).toBe("Read www.producthunt.com");
});

it("says why the page was not read", async () => {
  expect(
    await text(
      call("completed", {
        type: "current_page_result",
        status: "declined",
        pages: [],
      }),
    ),
  ).toBe("Not read: you declined");
  expect(
    await text(
      call("completed", {
        type: "current_page_result",
        status: "failed",
        alreadyRead: true,
        pages: [],
      }),
    ),
  ).toContain("Not read: already read this turn");
});

it("shows another member only that the page beside the panel was read", async () => {
  expect(
    await text(
      call("completed", { type: "current_page_result", redacted: true }),
    ),
  ).toBe("Read the page beside the panel");
});

it("is the card the tool list uses for read_current_page", async () => {
  const { container } = await mountWithIntl(
    <AssistantToolCard
      toolCall={call("completed", {
        type: "current_page_result",
        status: "no_text",
        pages: [],
      })}
    />,
  );
  expect(container.textContent).toBe("Not read: the page has no text");
});
