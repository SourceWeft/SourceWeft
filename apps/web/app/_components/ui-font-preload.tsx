// The same file the `Geist Variable` @font-face in globals.css points at.
import geistLatin from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2" with {
  turbopackModuleType: "asset",
};

// Scripts whose UI font is not Geist (the `html:lang(…)` rules in globals.css).
const OTHER_SCRIPT = /^(zh|ja|ko|ar|he|hi|mr|ne|th)(-|$)/i;

/**
 * Asks for the UI font with the document, so text paints in it from the first
 * frame. Without this the first frame uses the fallback face and the later,
 * larger text counts as a second Largest Contentful Paint.
 *
 * A `<link>` in the markup rather than `preload()`: from a server layout the
 * call only reaches the client payload, not the HTML head.
 */
export function UiFontPreload({ htmlLang }: { htmlLang: string }) {
  if (OTHER_SCRIPT.test(htmlLang)) return null;
  return (
    <link
      rel="preload"
      as="font"
      type="font/woff2"
      crossOrigin="anonymous"
      href={geistLatin}
    />
  );
}
