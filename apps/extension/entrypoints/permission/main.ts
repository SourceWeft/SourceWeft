import {
  PROMPT_ANSWER_MESSAGE,
  PROMPT_VIEW_MESSAGE,
  type PromptView,
  type SiteAnswer,
} from "../../lib/site-policy";

/** The question about one site. It shows what the worker holds for the request
 * in this page's address and sends the answer back to the worker only. */
const request = new URLSearchParams(location.search).get("request") ?? "";
const text = (key: string) => chrome.i18n.getMessage(key);
const byId = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;

function expired() {
  byId("question").hidden = true;
  byId("expired").hidden = false;
}

async function send<T>(message: object): Promise<T | undefined> {
  try {
    return await chrome.runtime.sendMessage<object, T>({
      ...message,
      request,
    });
  } catch {
    return undefined;
  }
}

document.documentElement.lang = chrome.i18n.getUILanguage();
document.title = text("siteTitle");
byId("title").textContent = text("siteTitle");
byId("wants").textContent = text("siteWants");
byId("address-label").textContent = text("siteFullAddress");
byId("scope").textContent = text("siteScope");
byId("expired").textContent = text("siteExpired");

const choices: Array<[SiteAnswer, string]> = [
  ["once", "siteOnce"],
  ["site", "siteAlways"],
  ["deny", "siteDeny"],
];
for (const [answer, label] of choices) {
  const button = byId<HTMLButtonElement>(answer);
  button.textContent = text(label);
  button.addEventListener("click", () => {
    void send<{ accepted: boolean }>({
      type: PROMPT_ANSWER_MESSAGE,
      answer,
    }).then((reply) => (reply?.accepted ? window.close() : expired()));
  });
}

void send<{ view: PromptView | null }>({ type: PROMPT_VIEW_MESSAGE }).then(
  (reply) => {
    const view = reply?.view;
    if (!view) return expired();
    // As text only: the address is the page's choice.
    byId("action").textContent = text(`siteAction_${view.action}`);
    byId("origin").textContent = view.origin;
    byId("address").textContent = view.url;
    byId("question").hidden = false;
  },
);
