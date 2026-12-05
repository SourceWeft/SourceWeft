import assert from "node:assert/strict";
import { test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { runtimeGrantFromCapabilities } from "@sourceweft/contracts/artifact-execution";
import { HtmlPreview } from "../src/ui/html-preview";

const frame = (runtime?: ReturnType<typeof runtimeGrantFromCapabilities>) => {
  const html = renderToStaticMarkup(
    <HtmlPreview
      fileUrl="https://app.test/file"
      downloadUrl={null}
      title="Game"
      runtime={runtime}
    />,
  );
  const tag = html.match(/<iframe[^>]*>/)?.[0] ?? "";
  return {
    sandbox: tag.match(/sandbox="([^"]*)"/)?.[1],
    allow: tag.match(/allow="([^"]*)"/)?.[1],
  };
};

test("a page that declared nothing keeps today's frame attributes", () => {
  assert.deepEqual(frame(), {
    sandbox: "allow-scripts allow-forms allow-modals",
    allow: "fullscreen",
  });
});

test("the frame gets exactly the declared relaxations and never same-origin or camera", () => {
  const all = frame(
    runtimeGrantFromCapabilities([
      "runtime.compute",
      "runtime.device",
      "runtime.pointer-lock",
    ]),
  );
  assert.equal(
    all.sandbox,
    "allow-scripts allow-forms allow-modals allow-pointer-lock",
  );
  assert.equal(
    all.allow,
    "fullscreen; autoplay; gamepad; accelerometer; gyroscope; screen-wake-lock",
  );
  for (const forbidden of ["same-origin", "popups", "camera", "microphone"])
    assert.doesNotMatch(`${all.sandbox} ${all.allow}`, new RegExp(forbidden));
  // compute alone changes the CSP only, never the frame attributes
  assert.deepEqual(frame(runtimeGrantFromCapabilities(["runtime.compute"])), {
    sandbox: "allow-scripts allow-forms allow-modals",
    allow: "fullscreen",
  });
});
