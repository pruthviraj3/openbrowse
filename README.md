# Browser AI

Minimal WXT-based browser extension with a single side panel chat UI.

## What remains

- Basic assistant chat
- Saved OpenRouter API key, model, and system prompt
- No browser tools
- No page automation
- No extra permissions beyond `sidePanel` and `storage`

## Run

```bash
bun install
bun run dev
```

Set `OPENROUTER_API_KEY` in `.env.local` or `.env` before starting the extension.

Load `.output/chrome-mv3-dev` from `chrome://extensions`.
