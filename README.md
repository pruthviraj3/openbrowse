# OpenBrowse

OpenBrowse is a minimal browser extension that puts an AI assistant in the browser side panel. It can chat about the current page, inspect visible content, search page text, navigate, scroll, click, type into page elements, and point out useful on-screen targets.

![OpenBrowse extension side panel screenshot](docs/assets/openbrowse-extension.png)

## Features

- Side panel chat built with WXT.
- OpenRouter-powered assistant responses.
- Browser tools for page context, text search, screenshots, navigation, scrolling, clicking, and typing.
- Focus Lock for keeping a chat attached to a specific tab.
- Local chat history in browser storage.

## Run locally

```bash
bun install
bun run dev
```

Set `OPENROUTER_API_KEY` in `.env.local` or `.env` before starting the extension.

Load `.output/chrome-mv3-dev` from `chrome://extensions`.

## Build

```bash
bun run compile
bun run build
```

Do not publish builds created with a personal `OPENROUTER_API_KEY`; the key is injected at build time.
