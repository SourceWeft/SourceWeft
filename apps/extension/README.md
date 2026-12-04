# Extension

Chrome extension (Manifest V3, WXT) that shows the SourceWeft web app in the
browser's side panel. There is no second frontend: the panel is an extension
page that frames the web app, and the web app runs on its ordinary session. The
extension holds no tokens.

- `entrypoints/background.ts`: opens the side panel from the toolbar icon and
  records right-click requests
- `entrypoints/extract.ts`: the script injected into a page the user asked about
- `entrypoints/sidepanel/`: the frame, with loading, offline and retry states
- `lib/targets.ts`: which web and API hosts a build may reach
- `public/_locales/`: the panel's own strings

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
