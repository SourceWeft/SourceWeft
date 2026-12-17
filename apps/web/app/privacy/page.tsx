import type { Metadata } from "next";

import { LegalPage } from "../_landing/legal/legal-page";
import { OG_IMAGE, SITE_NAME, SITE_URL } from "../seo";

const title = "Privacy Policy | SourceWeft";
const description =
  "How SourceWeft handles account information, connected knowledge sources, workspace content, AI provider processing, retention, and security.";
const canonicalUrl = `${SITE_URL}/privacy`;

export const metadata: Metadata = {
  // `absolute` bypasses the root layout's "%s | SourceWeft" template, which
  // would otherwise suffix the site name a second time.
  title: { absolute: title },
  description,
  alternates: {
    canonical: canonicalUrl,
  },
  openGraph: {
    description,
    images: [OG_IMAGE],
    siteName: SITE_NAME,
    title,
    type: "website",
    url: canonicalUrl,
  },
  twitter: {
    card: "summary_large_image",
    description,
    images: [OG_IMAGE.url],
    title,
  },
};

const sections = [
  {
    title: "Introduction",
    body: [
      "SourceWeft helps people collect, organize, and work with their own sources using AI-assisted workflows. This Privacy Policy explains what information we collect, how we use it, and the choices you have when you use our website, applications, and related services.",
      "By using SourceWeft, you acknowledge that you have read and understood this Privacy Policy. We may update it from time to time, and the updated version will be posted on this page.",
    ],
  },
  {
    title: "Information We Collect",
    body: [
      "We collect information you provide directly, information generated through your use of the product, and limited technical information needed to keep SourceWeft reliable and secure.",
    ],
    items: [
      "Account information, such as your name, email address, authentication details, organization membership, and billing status.",
      "Workspace content, such as uploaded files, connected sources, prompts, chat messages, generated outputs, citations, and metadata you choose to store in SourceWeft.",
      "Usage information, such as feature interactions, source indexing status, model selections, credit usage, and product diagnostics.",
      "Technical information, such as IP address, device and browser type, operating system, log data, cookies, and similar technologies.",
      "Payment information handled by our payment providers, including subscription status, invoices, and transaction metadata.",
    ],
  },
  {
    title: "How We Use Information",
    body: [
      "We use information to provide, secure, maintain, and improve SourceWeft. We do not use your private workspace content to advertise to you.",
    ],
    items: [
      "Provide core product features, including source ingestion, retrieval, AI chat, citations, collaboration, billing, and account management.",
      "Process authentication, organization access, customer support requests, payments, and service communications.",
      "Monitor reliability, prevent abuse, debug errors, measure product performance, and protect the security of users and the service.",
      "Improve SourceWeft through aggregated analytics, product research, and user feedback. We use Google Analytics (via Google Tag Manager, which uses cookies) and Umami (cookieless) to measure product usage; analytics events contain no message content, file names, or email addresses.",
      "Comply with legal obligations and enforce our Terms of Service.",
    ],
  },
  {
    title: "AI Providers and Connected Services",
    body: [
      "SourceWeft may process your prompts, files, retrieved context, and generated outputs through AI model providers, embedding providers, search providers, storage providers, payment processors, authentication providers, and other infrastructure vendors that help us operate the service.",
      "When you connect third-party accounts or use your own API keys, the information exchanged with those services is governed by both this policy and the terms and privacy practices of the relevant third party.",
    ],
  },
  {
    title: "Memory and Past Chats",
    body: [
      "SourceWeft can remember lasting preferences and facts and use them in your later chats. Memories are saved by the assistant as you chat — by the same model you are chatting with, including a model on your own provider key — when it notices a lasting preference or fact you state about yourself, when you ask it to remember something, or when you add them in Settings. SourceWeft does not send your chats to any separate provider to extract memories. Saving memories on its own is on by default.",
      "To keep your memories tidy, SourceWeft may periodically send your saved memories — never any chat messages, and never a memory produced in a chat on your own provider key — to a memory model provider that SourceWeft designates, which merges duplicates and removes entries that others have replaced. This happens only while saving memories on its own is enabled.",
      "You can view, edit, and delete your memories, and turn off the assistant saving memories on its own or memory as a whole, in Settings. Memory can also be turned off for an individual chat or a workspace.",
      "When the assistant searches your earlier chats, the passages it finds are sent to the model provider of your current chat.",
    ],
  },
  {
    title: "Gmail Connection and Google User Data",
    body: [
      "If you connect Gmail, the connection is made through Composio, a third-party service that SourceWeft uses to connect Gmail. You authorize Composio with Google; Composio holds that authorization and relays SourceWeft's requests to Gmail. SourceWeft does not receive or store your Google password or your Gmail authorization tokens.",
      "Google's authorization screen names Composio and asks for access to your whole mailbox. That is broader than what SourceWeft does with it. Through this connection SourceWeft accesses message metadata (sender, recipients, date, subject, and labels) and the content of the messages and threads you ask about. SourceWeft does not modify, label, archive, or delete your mail, and it does not index or copy your mailbox into workspace sources.",
      "SourceWeft uses this data only to provide the features you see. A search reads message metadata, and SourceWeft fetches a message or thread only when you ask for it. Content used in a conversation becomes part of that conversation and follows the conversation's normal retention and AI processing settings.",
      "SourceWeft sends a new email through your connected Gmail account only after you review and approve that message's sender, recipients, subject, and body. It does not send automatically, in bulk, or on a schedule.",
      "To carry out a request, the request and Gmail's response pass through Composio. To produce an answer, SourceWeft sends the message content involved in your request to the AI model provider that runs the model for that conversation. These providers receive the content only to return the requested result. If you run a conversation on a model through your own provider account or API key, that conversation's content is sent to the provider you chose, under your agreement with it.",
      "Composio keeps a log of the requests it relays, including the mail content returned, for up to one year, and states that it does not use that content to train AI models. Composio's handling of this data is described in its own privacy policy.",
      "SourceWeft does not sell Google user data, does not transfer it to advertisers or data brokers, and does not use or transfer it for advertising or for credit or lending decisions. SourceWeft does not use Google user data to develop, improve, or train generalized AI or machine-learning models, and for the models SourceWeft provides, content from your Gmail account is sent only to providers that do not use it to train their models.",
      "SourceWeft does not allow people to read your Gmail data unless you ask us to look at specific content, it is necessary to investigate abuse or a security incident, or the law requires it.",
      "SourceWeft stores the reference to your Composio connection encrypted and does not send it to the web app or to an AI model.",
      "You can turn off live search or remove the connection at any time. Disabling the connection stops all Gmail access. Deleting the connection also removes it at Composio. Mail content that already appears in a conversation remains part of that conversation until you delete the conversation. You can also revoke access at any time in your Google Account under third-party connections, where the app is listed as Composio.",
      "SourceWeft's use of information received from Google Workspace APIs adheres to the Google API Services User Data Policy, including its Limited Use requirements.",
    ],
  },
  {
    title: "Browser Extension",
    body: [
      "The SourceWeft browser extension shows SourceWeft in the browser's side panel and works with web pages as described here.",
      "Apart from browser control, the extension reads a page only when you ask: when you attach a page's text, your selection, or a screenshot to a chat, or save a page or link as a source. It asks for your agreement the first time.",
      "Browser control is available in Chrome, where installing the extension grants it access to all websites. Browser control works once you connect the browser to your account: SourceWeft can then open pages, read them, scroll, and take screenshots in that browser, in the chats where you choose it, including on sites you are signed in to. By default it uses sites without asking you each time. In the extension's Browser settings you can instead choose to be asked before each new site. A browser connected while asking was the default keeps asking until you change that setting. Content that a page embeds from other sites is read along with that page.",
      "The text, address, and screenshots of those pages are sent to SourceWeft. To produce an answer, SourceWeft sends them to the AI model provider that runs the model for that conversation. Page content used in a conversation becomes part of that conversation and follows the conversation's normal retention and AI processing settings; a page saved as a source is kept like your other sources. If a conversation is shared with a workspace, its members can read what you attached to it, including text from pages that need your sign-in.",
      "Browser control leaves what is typed into password, one-time code, payment card, and identity number fields out of the page text it reads. Information a page displays, including in screenshots, can still be sent. Whichever you choose, it never reads or acts on sites you block yourself or sites on a built-in list of banking, payment, adult, and piracy sites.",
      "The extension keeps your choices in your browser: your agreement, the sites you allowed or blocked, your approval mode, the credential that connects that browser to your account, the account the browser was last connected to, and the state of the tabs and conversations browser control is using. Removing the extension deletes them. Your account lists each browser you connect until you disconnect it in Settings.",
      "You can stop browser control for the current reply from the page, from the browser's debugging notice, or by closing the tab it is using. You can also disconnect the browser or remove the extension at any time. The extension contains no advertising or analytics code.",
      "SourceWeft's use of information received through the browser extension adheres to the Chrome Web Store User Data Policy, including the Limited Use requirements.",
    ],
  },
  {
    title: "Data Retention",
    body: [
      "We retain information for as long as needed to provide the service, maintain business records, comply with legal obligations, resolve disputes, and enforce agreements. You may delete workspace content or request account deletion where available, subject to legal, security, and backup retention requirements.",
    ],
  },
  {
    title: "Security",
    body: [
      "We use technical and organizational safeguards designed to protect information against unauthorized access, loss, misuse, alteration, or disclosure. No internet service can be guaranteed to be completely secure, so you should use strong authentication practices and avoid storing content you are not authorized to process.",
    ],
  },
  {
    title: "Your Choices and Rights",
    body: [
      "Depending on where you live, you may have rights to access, correct, delete, export, or object to certain processing of your personal information. You can also manage account settings, connected services, and communication preferences within SourceWeft where those controls are available.",
      "To exercise privacy rights or ask questions about your data, contact us using the details below. We may need to verify your identity before completing a request.",
    ],
  },
  {
    title: "Contact",
    body: [
      "If you have questions about this Privacy Policy or SourceWeft privacy practices, contact us at support@sourceweft.com.",
    ],
  },
];

export default function PrivacyPolicyPage() {
  return (
    <LegalPage
      title="Privacy Policy"
      description="How SourceWeft collects, uses, protects, and handles information when you use the product."
      lastUpdated="December 17, 2026"
      sections={sections}
    />
  );
}
