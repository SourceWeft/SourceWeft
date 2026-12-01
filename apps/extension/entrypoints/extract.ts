import { Readability } from "@mozilla/readability";
import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { nodeToText } from "../lib/page-text";

/**
 * Injected into the tab the person asked about; its return value is the result.
 * It reads what is already there: a selection if there is one, else the article
 * in a copy of the document. Nothing in the page is changed.
 */
export default defineUnlistedScript(() => {
  const selection = window.getSelection()?.toString() ?? "";
  let title = document.title;
  let articleText = "";
  if (!selection.trim()) {
    const article = new Readability(document.cloneNode(true) as Document, {
      serializer: (element) => element,
    }).parse();
    if (article?.content) {
      articleText = nodeToText(article.content as unknown as Element);
      title = article.title || title;
    }
  }
  return { url: location.href, title, selection, articleText };
});
