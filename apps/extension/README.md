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
- `entrypoints/browser-control/`: the page that turns browser control on,
  connects this browser to an account, lists the user's sites, and stops or
  resumes the conversations driving this browser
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
"read" or "screenshot": it asks once for the optional all-sites permission and
once for each site, in its own interface, and reads only the active tab.

## Browser control

Chrome 125 or later only; the Edge build has none of it. Its page is the extension's
options page: "Browser control" in the icon's right-click menu opens it, as does
Chrome's own Options item. Turning it on asks for the optional all-sites
permission, and connecting pairs the browser with the signed-in account (PKCE, through
`chrome.identity`). The credential is kept in `storage.local` and is good only
for the browser gateway, a WebSocket the service worker holds open while browser
control is on; while it is off there is no socket. Disconnecting deletes the
local credential; the account lists the browser until it is also disconnected in
the web settings. Pairing and the gateway need the deployment's
`AUTH_EXTENSION_ID`.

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
also right-click a tab to hand it to SourceWeft (only while control is on and
paired). A handed-over tab belongs to the user again: its marker is removed and
never returns on navigation. A run's end closes the intermediate tabs, keeps
the last one and any handed over, and detaches the debugger.

### Stopping

The Stop button, the control page, and clicking Cancel on Chrome's debugging
banner stop that conversation: its running calls abort at once, the debugger
detaches, and every later call returns `STOPPED_BY_USER` until the user resumes
it on the control page. Closing a controlled tab stops the conversation too,
but only while it has an active run (a call it has not yet ended); a page kept
after the run ended is simply tidied away. Nothing the agent sends resumes a
stop.

Turning control off, disconnecting, or a revoked credential detaches every tab,
clears all "once" grants, and forgets the controlled-tab records and the agent
group, so nothing carries into a later session. Pairing a different account
also clears the always-allow list (the block list and any stops stay).
