import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { expect, test, vi } from "vitest";

import PrivacyPolicyPage from "./page";

// The page's chrome needs a running app; its sections are what is under test.
vi.mock("../_landing/legal/legal-page", () => ({
  LegalPage: ({ sections }: { sections: { body: ReactNode[] }[] }) => (
    <>{sections.flatMap((section) => section.body)}</>
  ),
}));

// The Chrome Web Store requires this affirmation on the extension's own site.
test("the browser extension's data use is held to the store's Limited Use", () => {
  const text = renderToStaticMarkup(<PrivacyPolicyPage />);
  expect(text).toContain("Chrome Web Store User Data Policy");
  expect(text).toContain("including the Limited Use requirements");
});

// The text must match how the extension grants and asks for access.
test("the extension section describes connecting and approvals", () => {
  const text = renderToStaticMarkup(<PrivacyPolicyPage />);
  expect(text).not.toContain("off until you turn it on");
  expect(text).toContain("uses sites without asking you each time");
  expect(text).toContain("choose to be asked before each new site");
});
