import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { UiFontPreload } from "./ui-font-preload";

const render = (htmlLang: string) =>
  renderToStaticMarkup(<UiFontPreload htmlLang={htmlLang} />);

describe("UiFontPreload", () => {
  it("preloads Geist for a page whose UI font is Geist", () => {
    const markup = render("en");

    expect(markup).toContain('rel="preload"');
    expect(markup).toContain('as="font"');
    expect(markup).toContain('crossorigin="anonymous"');
    expect(markup).toContain("geist-latin-wght-normal");
  });

  it("leaves it out where the UI uses another font", () => {
    for (const lang of ["zh-CN", "zh-TW", "ja", "ar"]) {
      expect(render(lang)).toBe("");
    }
  });
});
