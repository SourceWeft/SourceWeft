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
  connects this browser to an account and lists the user's sites
- `entrypoints/permission/`: the window that asks before a new site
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

The panel's toolbar, the right-click menu and the shortcut attach a page's text,
a selection or a screenshot to the chat, or save a link as a source. The first
capture asks for consent. Pages are read only on a user action: the icon, menu
and shortcut grant `activeTab`; the toolbar buttons ask for the optional
all-sites permission the first time. Content flows one way, from the extension
to the app, which has no message that asks for a page to be read.

## Browser control

Chrome 125 or later only; the Edge build has none of it. The panel's toolbar
opens its page. Turning it on asks for the optional all-sites permission, and
connecting pairs the browser with the signed-in account (PKCE, through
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
used, and never SourceWeft's own web and API origins or the Chrome Web Store.

Page actions are not implemented yet: every call is answered `NOT_ALLOWED`.
