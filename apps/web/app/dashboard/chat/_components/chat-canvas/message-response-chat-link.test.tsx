// @vitest-environment jsdom

import { afterEach, expect, test } from "vitest";
import { CitationAwareMessageResponse } from "./message-response";
import { mountWithIntl, unmountAll } from "@/test/react";

afterEach(unmountAll);

async function render(text: string) {
  const { container } = await mountWithIntl(
    <CitationAwareMessageResponse citations={[]}>
      {text}
    </CitationAwareMessageResponse>,
  );
  return {
    text: container.textContent ?? "",
    links: [...container.querySelectorAll("a")].map((a) => [
      a.getAttribute("href"),
      a.textContent,
    ]),
  };
}

test("a bare past-chat path in a reply is a link to that chat", async () => {
  const path = "/dashboard/chat/a0598918-c9ec-4ca2-8106-0d9913a63f43";
  const other = "/dashboard/chat/df179ac3-c8b2-49d9-a181-6c95606ae29d";
  const text = `偏好设定那次：${path}\n记忆验证那次: ${other}.`;
  const rendered = await render(text);
  expect(rendered.links).toEqual([
    [path, path],
    [other, other],
  ]);
  expect(rendered.text).toContain(text);
});

test("a path that is only part of a longer address is left as text", async () => {
  const rendered = await render(
    "see example.com/dashboard/chat/abc and /dashboard/chat/ and /dashboard/chat/abc/files",
  );
  expect(rendered.links).toEqual([]);
});

test("a Markdown link to a past chat stays one link, in a list too", async () => {
  const path = "/dashboard/chat/a0598918-c9ec-4ca2-8106-0d9913a63f43";
  const rendered = await render(
    `- [Preference for short answers](${path})\n- [${path}](${path})`,
  );
  expect(rendered.links).toEqual([
    [path, "Preference for short answers"],
    [path, path],
  ]);
});
