import {
  BookOpen,
  BookOpenText,
  BookMarked,
  Box,
  Cloud,
  Code,
  FileText,
  FolderGit2,
  Ghost,
  HardDrive,
  ListChecks,
  Mail,
  MessagesSquare,
  Newspaper,
  Rss,
  Server,
  SquareKanban,
} from "lucide-react";
import type { ConnectorCatalogCategory, ConnectorCatalogItem } from "./types";

export const connectorCatalog: ConnectorCatalogItem[] = [
  {
    id: "notion",
    name: "Notion",
    category: "Knowledge & Docs",
    description: "Sync pages, comments, webhooks, and write approved outputs.",
    capabilities: ["Pages", "Webhooks", "Write actions"],
    postOAuthMode: "auto_create",
    icon: FileText,
    logoIconName: "notion",
    logoIconTone: "brand",
    isIndexable: true,
    supportsActions: true,
    supportsPeriodicSync: true,
    supportsWebhook: true,
    webhookSupportNote:
      "Notion API version 2026-03-11. Page events use targeted sync; data source events rediscover currently shared pages.",
  },
  {
    id: "gmail",
    name: "Gmail",
    category: "Communication",
    description:
      "Search and read mail, optionally index it, and send reviewed messages.",
    capabilities: ["Search", "Optional indexing", "Approved sending"],
    postOAuthMode: "auto_create",
    requiresBackendRegistration: true,
    icon: Mail,
    isIndexable: true,
    supportsActions: true,
    supportsPeriodicSync: true,
    supportsWebhook: false,
  },
  {
    id: "google_drive",
    name: "Google Drive",
    category: "Knowledge & Docs",
    description:
      "Pick Drive files to index and keep them in sync on a schedule.",
    capabilities: ["Selected files", "Scheduled sync"],
    postOAuthMode: "auto_create",
    requiresBackendRegistration: true,
    icon: HardDrive,
    isIndexable: true,
    supportsActions: false,
    supportsPeriodicSync: true,
    supportsWebhook: false,
  },
  {
    id: "dropbox",
    name: "Dropbox",
    category: "Knowledge & Docs",
    description:
      "Choose Dropbox files and folders to index and keep them in sync.",
    capabilities: ["Files & folders", "Scheduled sync"],
    postOAuthMode: "auto_create",
    requiresBackendRegistration: true,
    icon: Box,
    isIndexable: true,
    supportsActions: false,
    supportsPeriodicSync: true,
    supportsWebhook: false,
  },
  {
    id: "github",
    name: "GitHub",
    category: "Knowledge & Docs",
    description:
      "Let agents search and read issues, pull requests and discussions in the repositories you choose.",
    capabilities: ["Issues & pull requests", "Discussions", "Live search"],
    postOAuthMode: "auto_create",
    requiresBackendRegistration: true,
    icon: FolderGit2,
    logoIconName: "github",
    logoIconTone: "mono",
    isIndexable: false,
    supportsActions: true,
    supportsPeriodicSync: false,
    supportsWebhook: false,
  },
  {
    id: "linear",
    name: "Linear",
    category: "Knowledge & Docs",
    description:
      "Search and read Linear issues and projects from the teams you choose.",
    capabilities: ["Issues & projects", "Live search"],
    postOAuthMode: "auto_create",
    requiresBackendRegistration: true,
    // No Linear logo file is added yet, so `logoIconName` is omitted and this
    // icon shows instead.
    icon: ListChecks,
    isIndexable: false,
    supportsActions: true,
    supportsPeriodicSync: false,
    supportsWebhook: false,
  },
  {
    id: "jira",
    name: "Jira",
    category: "Knowledge & Docs",
    description:
      "Let the agent search and read issues in the Jira projects you choose.",
    capabilities: ["Live search", "Issues & projects"],
    postOAuthMode: "auto_create",
    requiresBackendRegistration: true,
    icon: SquareKanban,
    // No Atlassian artwork is shipped, so this entry has no logoIconName
    // (unlike Notion/Dropbox's logoIconName/logoIconTone).
    isIndexable: false,
    supportsActions: true,
    supportsPeriodicSync: false,
    supportsWebhook: false,
  },
  {
    id: "confluence",
    name: "Confluence",
    category: "Knowledge & Docs",
    description:
      "Let the agent search and read pages in the Confluence spaces and pages you choose.",
    capabilities: ["Live search", "Spaces & pages"],
    postOAuthMode: "auto_create",
    requiresBackendRegistration: true,
    icon: BookOpenText,
    // No Atlassian artwork is shipped, so this entry has no logoIconName.
    isIndexable: false,
    supportsActions: true,
    supportsPeriodicSync: false,
    supportsWebhook: false,
  },
  {
    id: "rss",
    name: "RSS / Atom",
    category: "Knowledge & Docs",
    description:
      "Index posts from any public RSS or Atom feed and keep them in sync.",
    capabilities: ["Feeds", "Scheduled sync"],
    requiresBackendRegistration: true,
    icon: Rss,
    isIndexable: true,
    supportsActions: false,
    supportsPeriodicSync: true,
    supportsWebhook: false,
    addMode: "feed_url",
  },
  {
    id: "webdav",
    name: "WebDAV",
    category: "Knowledge & Docs",
    description:
      "Index documents from a WebDAV server (Nextcloud, ownCloud and more) and keep them in sync.",
    capabilities: ["Folders", "Scheduled sync"],
    requiresBackendRegistration: true,
    icon: Server,
    isIndexable: true,
    supportsActions: false,
    supportsPeriodicSync: true,
    supportsWebhook: false,
    addMode: "credential",
  },
  {
    id: "nextcloud",
    name: "Nextcloud",
    category: "Knowledge & Docs",
    description:
      "Sign in to Nextcloud in your browser, then index the folders you choose and keep them in sync.",
    capabilities: ["Folders", "Scheduled sync"],
    requiresBackendRegistration: true,
    // A generic Lucide cloud mark (no Nextcloud artwork is shipped), per the
    // icon rules; WebDAV uses the lucide `Server` glyph the same way.
    icon: Cloud,
    isIndexable: true,
    supportsActions: false,
    supportsPeriodicSync: true,
    supportsWebhook: false,
    addMode: "login_flow",
  },
  {
    id: "zotero",
    name: "Zotero",
    category: "Knowledge & Docs",
    description:
      "Index your Zotero library, with its notes and annotations, and keep it in sync using a read-only API key.",
    capabilities: ["Collections", "Notes and annotations", "Scheduled sync"],
    requiresBackendRegistration: true,
    icon: BookMarked,
    isIndexable: true,
    supportsActions: false,
    supportsPeriodicSync: true,
    supportsWebhook: false,
    addMode: "api_key",
  },
  {
    id: "discourse",
    name: "Discourse",
    category: "Knowledge & Docs",
    description:
      "Index the categories and topics of a public Discourse forum, with links to the exact posts, and keep them in sync.",
    capabilities: [
      "Categories and topics",
      "Post-level links",
      "Scheduled sync",
    ],
    requiresBackendRegistration: true,
    icon: MessagesSquare,
    isIndexable: true,
    supportsActions: false,
    supportsPeriodicSync: true,
    supportsWebhook: false,
    addMode: "forum_url",
  },
  {
    id: "wordpress",
    name: "WordPress",
    category: "Knowledge & Docs",
    description:
      "Index the posts and pages of a WordPress site, by content type, category or single item, and keep them in sync.",
    capabilities: ["Posts and pages", "Categories", "Scheduled sync"],
    requiresBackendRegistration: true,
    // A generic Lucide newspaper mark, per the icon rules: no WordPress
    // artwork is shipped.
    icon: Newspaper,
    isIndexable: true,
    supportsActions: false,
    supportsPeriodicSync: true,
    supportsWebhook: false,
    addMode: "site_url",
  },
  {
    // The Application Password connector has no picker card of its own: the one
    // `wordpress` card creates it when the member chooses the login option.
    // This hidden entry only resolves the name, icon, readiness copy and
    // rotate (reconnect) dialog for existing `wordpress_login` rows. `credential`
    // addMode routes reconnect to the rotate dialog; it never shows an add card.
    id: "wordpress_login",
    name: "WordPress",
    category: "Knowledge & Docs",
    description:
      "Index the posts and pages of a WordPress site with an Application Password, including drafts and private posts when chosen.",
    capabilities: ["Posts and pages", "Categories", "Scheduled sync"],
    requiresBackendRegistration: true,
    hiddenInPicker: true,
    icon: Newspaper,
    isIndexable: true,
    supportsActions: false,
    supportsPeriodicSync: true,
    supportsWebhook: false,
    addMode: "credential",
  },
  {
    id: "ghost",
    name: "Ghost",
    category: "Knowledge & Docs",
    description:
      "Index the published posts and pages of a Ghost site, by type, tag or single item, with its Content API key, and keep them in sync.",
    capabilities: ["Posts and pages", "Tags", "Scheduled sync"],
    requiresBackendRegistration: true,
    // A generic Lucide mark, per the icon rules: no Ghost artwork is shipped.
    icon: Ghost,
    isIndexable: true,
    supportsActions: false,
    supportsPeriodicSync: true,
    supportsWebhook: false,
    addMode: "api_key",
  },
  {
    id: "bookstack",
    name: "BookStack",
    category: "Knowledge & Docs",
    description:
      "Index the books, chapters and pages of a BookStack site that an API token can read, and keep them in sync.",
    capabilities: ["Books, chapters and pages", "Scheduled sync"],
    requiresBackendRegistration: true,
    // A generic Lucide mark, per the icon rules: no BookStack artwork is shipped.
    icon: BookOpen,
    isIndexable: true,
    supportsActions: false,
    supportsPeriodicSync: true,
    supportsWebhook: false,
    addMode: "api_key",
  },
  {
    id: "dev",
    name: "DEV Community",
    category: "Knowledge & Docs",
    description:
      "Index the published articles of the DEV users and organizations you choose, or your own articles with an API key, and keep them in sync.",
    capabilities: ["Articles", "Scheduled sync"],
    requiresBackendRegistration: true,
    // One card for the public and the account type; either registration shows it.
    alsoAvailableWith: ["dev_account"],
    // A generic Lucide mark, per the icon rules: no DEV artwork is shipped.
    icon: Code,
    isIndexable: true,
    supportsActions: false,
    supportsPeriodicSync: true,
    supportsWebhook: false,
    addMode: "api_key",
  },
  {
    // The API-key connector has no picker card of its own: the one `dev` card
    // creates it when the member turns on "Use my DEV account". This hidden
    // entry only resolves the name, icon, readiness copy and rotate (reconnect)
    // dialog for existing `dev_account` rows. `credential` addMode routes
    // reconnect to the rotate dialog; it never shows an add card.
    id: "dev_account",
    name: "DEV Community",
    category: "Knowledge & Docs",
    description:
      "Index your own published DEV articles with an API key, and keep them in sync.",
    capabilities: ["Articles", "Scheduled sync"],
    requiresBackendRegistration: true,
    hiddenInPicker: true,
    icon: Code,
    isIndexable: true,
    supportsActions: false,
    supportsPeriodicSync: true,
    supportsWebhook: false,
    addMode: "credential",
  },
];

// Some connectors ship behind a backend rollout gate; hide each until the API
// registers its type as available. A `hiddenInPicker` entry is never a picker
// card (it exists only to resolve rows of a product's second backend type, e.g.
// `wordpress_login`), so it is filtered out whether or not it is registered.
// A card that fronts two backend types (`dev`, `dev_account`) lists the second
// in `alsoAvailableWith` and shows once either one is registered.
export function connectorCatalogForAvailableTypes(
  availableConnectorTypes: readonly string[],
): ConnectorCatalogItem[] {
  return connectorCatalog.filter(
    (item) =>
      !item.hiddenInPicker &&
      (!item.requiresBackendRegistration ||
        availableConnectorTypes.includes(item.id) ||
        (item.alsoAvailableWith ?? []).some((type) =>
          availableConnectorTypes.includes(type),
        )),
  );
}

// The catalog lists "Optional indexing" statically, but a deployment can run
// a connector type with no sync resources at all (e.g. a tools-only,
// Composio-brokered Gmail). Drop that one chip in that case; every other
// capability still applies. `supportsIndexing` is `undefined` when the
// manifest for this type has not loaded yet, which keeps today's chips.
export function connectorCatalogCapabilities(
  item: ConnectorCatalogItem,
  supportsIndexing: boolean | undefined,
): string[] {
  if (supportsIndexing === false) {
    return item.capabilities.filter(
      (capability) => capability !== "Optional indexing",
    );
  }
  return item.capabilities;
}

export const connectorCatalogCategories: ConnectorCatalogCategory[] = [
  "Knowledge & Docs",
  "Communication",
];
export const connectorSyncFrequencyOptions = [
  { label: "Manual", value: "manual" },
  { label: "15 min", value: "15" },
  { label: "1 hour", value: "60" },
  { label: "6 hours", value: "360" },
  { label: "12 hours", value: "720" },
  { label: "Daily", value: "1440" },
  { label: "Weekly", value: "10080" },
  { label: "Custom", value: "custom" },
] as const;
export const connectorSyncFrequencyPresetValues = new Set(
  connectorSyncFrequencyOptions
    .map((option) => option.value)
    .filter((value) => value !== "manual" && value !== "custom"),
) as Set<string>;
