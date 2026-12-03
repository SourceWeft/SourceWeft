// @vitest-environment jsdom
// A message that was not sent comes back into the composer without replacing
// anything newer that is already there.
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { afterEach, beforeEach, test, vi } from "vitest";
import { flush, mountWithIntl, unmountAll, withIntl } from "@/test/react";
import { Composer } from "./composer";
import type { ComposerRestore } from "./composer-restore";

let blobs = 0;
beforeEach(() => {
  URL.createObjectURL = vi.fn(() => `blob:test/${(blobs += 1)}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(unmountAll);

const image = {
  dataUrl: "data:image/png;base64,aGk=",
  fileName: "chart.png",
  mimeType: "image/png" as const,
};
const restore: ComposerRestore = {
  id: "restore-1",
  content: "unsent [source:doc-1](Plan) words",
  images: [image],
};

function editor(container: HTMLElement) {
  const node = container.querySelector<HTMLElement>(
    '[data-prompt-input-editor="true"]',
  );
  assert.ok(node, "editor rendered");
  return node;
}

function imageNames(container: HTMLElement) {
  return [...container.querySelectorAll("img")].map((node) =>
    node.getAttribute("alt"),
  );
}

async function paste(node: HTMLElement, text: string) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      items: [],
      getData: (type: string) => (type === "text/plain" ? text : ""),
    },
  });
  await act(async () => {
    node.dispatchEvent(event);
  });
  await flush();
}

async function submit(container: HTMLElement) {
  await act(async () => {
    container.querySelector("form")!.requestSubmit();
  });
  await flush(5);
}

test("restores text, source chips and images into an empty composer, once", async () => {
  const onRestored = vi.fn();
  const view = await mountWithIntl(createElement(Composer, {}));

  await view.render(
    withIntl(createElement(Composer, { restores: [restore], onRestored })),
  );
  await flush();

  const node = editor(view.container);
  assert.equal(node.textContent, "unsent @Plan words");
  assert.equal(
    node.querySelector<HTMLElement>("[data-source-mention-id]")?.dataset
      .sourceMentionId,
    "doc-1",
  );
  assert.deepEqual(imageNames(view.container), ["chart.png"]);
  assert.deepEqual(onRestored.mock.calls, [["restore-1"]]);
});

test("keeps newer input and adds the restored message after it", async () => {
  const view = await mountWithIntl(createElement(Composer, {}));
  await paste(editor(view.container), "newer");

  await view.render(
    withIntl(
      createElement(Composer, {
        restores: [restore, { id: "restore-2", content: "second" }],
        onRestored: () => {},
      }),
    ),
  );
  await flush();

  assert.equal(
    editor(view.container).textContent,
    "newer\nunsent @Plan words\nsecond",
  );
});

test("a message refused during submit survives the composer clearing itself", async () => {
  const sent: string[] = [];
  let restores: ComposerRestore[] = [];
  const element = (): ReturnType<typeof createElement> =>
    createElement(Composer, {
      restores,
      onRestored: () => {
        restores = [];
      },
      onSubmit: (message) => {
        sent.push(message.text);
        // What the thread controller does when it refuses a send.
        restores = [{ id: "refused", content: message.text }];
        void view.render(withIntl(element()));
      },
    });
  const view = await mountWithIntl(element());
  await paste(editor(view.container), "do not lose me");

  await submit(view.container);

  assert.deepEqual(sent, ["do not lose me"]);
  assert.equal(editor(view.container).textContent, "do not lose me");
});

test("an untouched edit seed is replaced by the restored edit", async () => {
  const props = { initialInput: "original" };
  const view = await mountWithIntl(createElement(Composer, props));

  await view.render(
    withIntl(
      createElement(Composer, {
        ...props,
        restores: [{ id: "edit", content: "reworded" }],
      }),
    ),
  );
  await flush();

  assert.equal(editor(view.container).textContent, "reworded");
});
