import type { Metadata } from "next";

import { LegalPage } from "../_landing/legal/legal-page";
import { OG_IMAGE, SITE_NAME, SITE_URL } from "../seo";

const title = "Terms of Service | SourceWeft";
const description =
  "The terms that govern SourceWeft accounts, organizations, workspace content, subscriptions, credits, AI outputs, and third-party services.";
const canonicalUrl = `${SITE_URL}/terms`;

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
      "These Terms of Service govern your access to and use of SourceWeft, including our website, applications, APIs, and related services. By using SourceWeft, you agree to these Terms.",
      "If you are using SourceWeft on behalf of an organization, you represent that you have authority to accept these Terms for that organization.",
    ],
  },
  {
    title: "Using SourceWeft",
    body: [
      "You may use SourceWeft only in compliance with these Terms, applicable laws, and any product policies or documentation we make available. You are responsible for the information you upload, connect, submit, generate, or share through the service.",
    ],
    items: [
      "Do not use SourceWeft to violate laws, infringe rights, distribute malware, abuse systems, or attempt unauthorized access.",
      "Do not submit content you do not have the right to process or share.",
      "Do not interfere with service integrity, rate limits, billing systems, security controls, or other users.",
      "Do not use generated output as a substitute for professional legal, medical, financial, or safety advice.",
    ],
  },
  {
    title: "Accounts and Organizations",
    body: [
      "You are responsible for keeping your account credentials secure and for all activity under your account. You must provide accurate account and billing information and keep it current.",
      "Organization administrators may manage members, access, workspaces, billing, and related settings. If your account is part of an organization, your use may also be subject to that organization's policies.",
    ],
  },
  {
    title: "Your Content",
    body: [
      "You retain ownership of the files, prompts, messages, outputs, and other content you submit to SourceWeft. You grant SourceWeft the rights needed to host, process, transmit, display, and otherwise use your content solely to provide, maintain, secure, and improve the service.",
      "You are responsible for reviewing AI-generated output before relying on it. AI systems can produce inaccurate, incomplete, or unexpected results.",
    ],
  },
  {
    title: "Subscriptions, Credits, and Billing",
    body: [
      "Some SourceWeft features may require a paid subscription, credits, usage limits, or third-party provider costs. Pricing, included usage, billing cycles, renewals, taxes, and cancellation terms are shown in the product or during checkout.",
      "Unless otherwise stated, fees are non-refundable except where required by law. We may change pricing or plan features with reasonable notice.",
      "A subscription bought in our iOS app is sold and billed by Apple through your Apple Account. It renews automatically until you cancel it in your App Store account settings, and Apple handles its payments and refund requests under Apple's own terms. Deleting your SourceWeft account does not cancel it.",
    ],
  },
  {
    title: "Third-Party Services",
    body: [
      "SourceWeft may integrate with third-party services, including model providers, storage services, search tools, authentication services, payment processors, and user-connected accounts. Your use of those services may be governed by separate terms and privacy policies.",
      "We are not responsible for third-party services outside our control, but we use commercially reasonable care when selecting infrastructure providers for SourceWeft.",
    ],
  },
  {
    title: "Third-Party Skills and Indexed Content",
    body: [
      "The SourceWeft skill directory indexes skills that their authors have published in public repositories. Those skills remain the property of their original authors and are offered under the licenses their authors chose. SourceWeft displays them with attribution to the source repository and the indexed commit, and does not claim ownership of them.",
      "Review a skill's license and contents before you install or rely on it. We do not author indexed skills or guarantee that they are accurate, safe, or fit for your purpose.",
      "If you hold rights in an indexed skill and want it removed, contact us at support@sourceweft.com with the skill's name or URL. We will remove it and will not list it again.",
    ],
  },
  {
    title: "Intellectual Property",
    body: [
      "SourceWeft and its software, design, trademarks, documentation, and service materials are owned by SourceWeft or its licensors. These Terms do not grant you any ownership rights in SourceWeft.",
      "Subject to your compliance with these Terms, we grant you a limited, non-exclusive, non-transferable right to access and use SourceWeft for your internal personal or business purposes.",
    ],
  },
  {
    title: "Service Changes and Termination",
    body: [
      "We may modify, suspend, or discontinue parts of SourceWeft as the product evolves. We may suspend or terminate access if you violate these Terms, create risk for the service, fail to pay amounts due, or use SourceWeft in a way that could harm other users or third parties.",
      "You may stop using SourceWeft at any time. Where reasonably possible, we will provide ways to export or delete your content, subject to legal, security, and technical limitations.",
    ],
  },
  {
    title: "Disclaimers and Limitation of Liability",
    body: [
      'SourceWeft is provided on an "as is" and "as available" basis. To the maximum extent permitted by law, we disclaim warranties of merchantability, fitness for a particular purpose, non-infringement, and uninterrupted or error-free operation.',
      "To the maximum extent permitted by law, SourceWeft will not be liable for indirect, incidental, special, consequential, exemplary, or punitive damages, or for lost profits, revenues, data, or goodwill.",
    ],
  },
  {
    title: "Contact",
    body: [
      "If you have questions about these Terms, contact us at support@sourceweft.com.",
    ],
  },
];

export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of Service"
      description="The rules and responsibilities that apply when you access or use SourceWeft."
      lastUpdated="December 29, 2026"
      sections={sections}
    />
  );
}
