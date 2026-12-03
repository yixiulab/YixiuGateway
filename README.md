# YixiuGateway

A small, auditable OpenAI-compatible routing gateway. One file, Node.js standard library only — no dependencies to audit, no telemetry, no update checks, no outbound calls except to the providers in your own config.

## Why

Big gateways (thousands of files) cannot be fully reviewed by their users. This gateway does only what a personal multi-provider setup needs:

- `POST /v1/chat/completions` — OpenAI-compatible, streaming passthrough supported
- `GET /v1/models` — lists your groups and models
- Routing groups with ordered fallback: try providers in order, move to the next on 429 / 5xx / timeout
- Optional gateway token (Bearer), required automatically when listening beyond localhost
- Usage log (JSONL) with metadata only — never prompt content, never API keys
- Optional redaction of emails and secret-looking strings before sending upstream

## Quick start

1. Copy `config.example.json` to `config.json` and fill in your providers (keys can come from environment variables via `apiKeyEnv`).
2. Run: `node gateway.js`
3. Point any OpenAI-compatible client at `http://127.0.0.1:3427/v1`, model `group/free-eco`.

## Windows desktop app

`desktop/` is a portable Windows app (Electron, no installer): double-click `YixiuGateway-Portable.exe` and it opens a dashboard while running the gateway locally. It adds multi-key pools per provider, sequential/balanced scheduling, Google Sheet key import, quota estimates, request logs, and a Cloudflare Quick Tunnel button for temporary external access. Full architecture, flows, sheet headers, API list, and build steps: [`desktop/README.md`](desktop/README.md).

## Docs and helpers

- `REGISTRATION.md` — free-tier registration steps, model notes, and quota rules for NVIDIA / Cohere / Cloudflare.
- `docs/GATEWAY-MANUAL.md` — how the gateway works, what each file does, manual and automatic deployment.
- `docs/TUTORIAL.md` — beginner tutorial with diagrams: local (Windows), server (Linux VPS), and external access through Cloudflare Tunnel; keys pasted in the settings page, no file editing.
- `install-server.sh` — one-click Linux server installer (systemd service + gateway token).
- `docs/architecture.svg` — architecture diagram.
- `install-windows.ps1` — Windows installer (local only, contains no keys).
- `chrome-helper/` — Chrome extension that opens the official registration pages with a checklist.

## Security notes

- Keep `config.json` private; prefer `apiKeyEnv` so keys stay out of files.
- For LAN access set `gatewayToken` and put it in your client's API-key field.
- Free provider tiers may log inputs for product improvement — never send passwords, documents, or other sensitive content through free tiers.

## License

MIT
