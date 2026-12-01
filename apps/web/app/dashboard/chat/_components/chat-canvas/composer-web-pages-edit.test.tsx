// @vitest-environment jsdom
import { createElement } from "react";
import { afterEach, expect, test } from "vitest";
import {
  addPendingWebPage,
  getPendingWebPages,
  removePendingWebPage,
  setPendingWebPages,
} from "@/lib/pending-web-pages";
import { mount, unmountAll } from "@/test/react";
import { useComposerWebPagesKey } from "./composer-web-pages";

const THREAD = "thread:t1";
afterEach(async () => {
  await unmountAll();
  setPendingWebPages(THREAD, []);
});

const part = {
  type: "web_page" as const,
  id: "stored-1",
  url: "https://example.com/a",
  title: "A",
  text: "body",
  kind: "page" as const,
  truncated: false,
};
const groups = [
  {
    groupId: "g",
    role: "user" as const,
    versions: [{ id: "m1", contentJson: { version: 1, parts: [part] } }],
  },
];

let key: string | undefined;
function Probe({ editing }: { editing: boolean }) {
  key = useComposerWebPagesKey({
    editingMessageId: editing ? "m1" : null,
    isEditing: editing,
    messageGroups: groups as never,
    webPagesKey: THREAD,
  });
  return null;
}

test("editing works on a copy of the message's pages, apart from the draft's", async () => {
  addPendingWebPage(THREAD, { ...part, type: undefined } as never);
  setPendingWebPages(THREAD, [{ ...getPendingWebPages(THREAD)[0]!, id: "d" }]);
  const view = await mount(createElement(Probe, { editing: false }));
  expect(key).toBe(THREAD);

  await view.render(createElement(Probe, { editing: true }));
  expect(key).toBe("edit:m1");
  const { type: _type, ...stored } = part;
  expect(getPendingWebPages("edit:m1")).toEqual([stored]);

  removePendingWebPage("edit:m1", "stored-1");
  await view.render(createElement(Probe, { editing: true }));
  expect(getPendingWebPages("edit:m1")).toEqual([]);

  await view.render(createElement(Probe, { editing: false }));
  expect(key).toBe(THREAD);
  expect(getPendingWebPages("edit:m1")).toEqual([]);
  expect(getPendingWebPages(THREAD).map((page) => page.id)).toEqual(["d"]);
});
