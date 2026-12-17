# Extension

Chrome extension (Manifest V3, WXT) that shows the SourceWeft web app in the
browser's side panel. There is no second frontend: the panel is an extension
page that frames the web app, and the web app runs on its ordinary session. The
only credential the extension holds is the browser gateway credential of browser
control (Chrome only); it holds no session token.

- `entrypoints/background.ts`: opens the side panel from the toolbar icon and
  records right-click requests
- `entrypoints/extract.ts`: the script injected into a page the user asked about
- `entrypoints/sidepanel/`: the frame, with loading, offline and retry states
- `entrypoints/browser-control/`: the browser settings page — connect or
  disconnect this browser, choose the approval mode, and list the user's sites
- `entrypoints/permission/`: the window that asks before a new site
- `entrypoints/stop-badge.ts`: the in-page marker with a Stop button, injected
  into a controlled tab
- `lib/actions.ts`: runs one read-only action, checking authorization before
  and after and honouring the stop signal
- `lib/read-page.ts`: turns the frames' accessibility trees into text with
  element refs, dropping every secret
- `lib/debugger-session.ts`: the only reader of a page, over `chrome.debugger`
- `lib/tab-group.ts`: the agent's tab group and the records of controlled tabs
- `lib/blocked-sites.ts`: sites browser control never uses
- `lib/targets.ts`: which web and API hosts a build may reach
- `public/_locales/`: the extension's own strings

## Build

Set the deployment at build time (`.env.example`):

```bash
VITE_WEB_BASE_URL=https://sourceweft.com VITE_API_BASE_URL=https://api.sourceweft.com pnpm --filter @sourceweft/extension build
```

Load `apps/extension/.output/chrome-mv3` from `chrome://extensions` with
Developer mode on.

## Submit a release to the Chrome Web Store

```bash
pnpm extension:publish
```

Builds the package with the production URLs, uploads it and submits it for
review. Raise `version` in `package.json` first. `--dry-run` only checks the
sign-in. The listing text, permission justifications and screenshots can only be
changed in the developer dashboard.

One-time setup: enable the Chrome Web Store API in a Google Cloud project, create
a service account with a JSON key, add the account's email under Account in the
developer dashboard, then write `apps/extension/.env.submit` (git ignores it):

```bash
CHROME_PUBLISHER_ID="<publisher id from the dashboard>"
CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL="<client_email from the key file>"
CHROME_SERVICE_ACCOUNT_PRIVATE_KEY="<private_key from the key file, \n and all, in double quotes>"
```

## Allow the extension to frame the app

Nothing may frame SourceWeft until the deployment names the extension. Set its
id (shown on `chrome://extensions`) as `AUTH_EXTENSION_ID` for **both** the API
and the web service, then restart them. The web service then sends
`frame-ancestors 'self' chrome-extension://<id>`, and the API allows the same
origin to frame artifact previews.

## Limits

- Host permissions must cover the web and the API host, or the framed app is
  signed out. The two hosts must be on the same site.
- Sign-in, connector consent and MCP authorization open in a tab.
- Voice dictation is hidden in the panel.

## Capturing pages

Buttons in the app's chat box, the right-click menu and the shortcut attach a
page's text, a selection or a screenshot to the chat, or save a link as a
source. The first capture asks for consent. The icon, menu and shortcut grant
`activeTab`. The chat box buttons send the extension a request naming only
"read" or "screenshot": it asks once for each site, in its own interface, and
reads only the active tab. The all-sites permission this needs is granted at
install on Chrome; other builds ask for it the first time a chat box button is
used.

## Browser control

Chrome 125 or later only; the Edge build has none of it. Its settings page is the
extension's options page: "Browser settings" in the icon's right-click menu opens
it, as does Chrome's own Options item. All sites are granted at install, so there
is no on/off switch: browser control is usable once this browser is paired and
still holds that access. Connecting pairs the browser with the signed-in account
(PKCE, through `chrome.identity`) from an extension page; the framed web app
cannot start it, but it can ask. The side panel tells the framed app whether
this browser is paired (its device id, whether site access is held, whether a
connection is under way or just failed; never the credential), and the chat's
browser menu offers "Connect this browser" when it is not. That item sends
`sourceweft:browser-connect`, with nothing in it, and the side panel runs the
same pairing as its own offer to connect (one at a time, whichever asked), with
Chrome's window and the account's confirmation as always; a connection started
from a chat then picks this browser for that chat. The app never makes the
extension ask for site access: if it is missing, the chat points to Restore
access at the top of the panel. The one-time offer covers the app until it is
answered, so the two are never on screen together; the chat's item is the way
in afterwards. The credential is kept in `storage.local` and is good only for
the browser gateway, a WebSocket the service worker holds open while control is
usable; otherwise there is no socket. Disconnecting deletes the local credential;
the account lists the browser until it is also disconnected in the web settings. If the user takes site access back
in Chrome, control is unusable until it is restored from the settings page.
Pairing and the gateway need the deployment's `AUTH_EXTENSION_ID`.

The approval mode decides what happens before a new site, and is chosen on the
settings page: by default ("skip") the agent may use any site that is not blocked
without asking; "ask" opens the per-site question. Going from "ask" back to
"skip" takes an in-page confirmation. A browser connected before "skip" became
the default, with no mode recorded, keeps asking. The block lists, the bar on
SourceWeft's own hosts and the Web Store, and the backend's own tool
confirmations all still hold in either mode.

### Sites

Access is granted per origin (scheme, host and port): once, until the reply
ends, or always. The question is a window of the extension's own showing the
action and the full address; closing it denies, and 150 seconds without an
answer times out. A blocked host, with its subdomains, wins over any grant,
whether it is on the built-in list or the user's. Only `http` and `https` can be
used, and never SourceWeft's own web and API hosts (by name and port, either
scheme, with or without `www.`) or the Chrome Web Store.

### Page actions

The agent can list its tabs, open or move a tab, read a page, scroll, wait,
screenshot, and hand a tab back to the user. Only `chrome.debugger` reads a
page; each action checks the site before acting and re-checks the tab's actual
URL afterwards, so a redirect to an unauthorized, blocked or own page returns
only an error. A read is laid out as text with an element reference per control,
paginated to 20,000 characters, unique across pages; scrolling by a reference
that no longer matches reports `STALE_REF`. Passwords, one-time codes, payment
cards and identity numbers are never in a read, and a screenshot of a filled
card, one-time-code or identity field asks for a hand-off instead. Cross-origin
frames are attached through flattened auto-attach; a blocked or own subframe is
left out of a read and stops a screenshot.

Agent tabs live in their own tab group, open in the background, and carry a
marker with a Stop button (a closed shadow root that reads nothing); the marker
reappears after a navigation while the agent still holds the tab. The user can
also right-click a tab to hand it to SourceWeft (only while this browser is
paired and has site access). A handed-over tab belongs to the user again: its marker is removed and
never returns on navigation. A run's end closes the intermediate tabs, keeps
the last one and any handed over, and detaches the debugger.

### Stopping

The in-page Stop button and clicking Cancel on Chrome's debugging banner stop
that conversation: its running calls abort at once, the debugger detaches, and
every later call in the same run returns `STOPPED_BY_USER`. A stop lasts only to
the end of the current run; the conversation's next run (a new message from the
user) is free to act again, and nothing the agent sends shortens or extends the
stop. Closing a controlled tab stops the conversation too, but only while it has
an active run (a call it has not yet ended); a page kept after the run ended is
simply tidied away. On a right-clicked tab that no conversation has used yet,
Stop only lets go of it: the marker goes, the tab stays open, and no
conversation can claim it.

Disconnecting, or a revoked credential, or site access taken back in Chrome
detaches every tab, clears all "once" grants, and forgets the controlled-tab
records and the agent group, so nothing carries into a later session. Pairing a
different account clears the always-allow list; the block list and the approval
mode stay.
