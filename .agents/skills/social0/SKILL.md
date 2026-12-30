---
name: social0
description: >
  Create, schedule, and publish social media posts across Instagram, TikTok, YouTube, X, LinkedIn,
  Facebook, Pinterest, Threads, Bluesky, and Mastodon via the Social0 CLI (preferred) or MCP. Covers account
  listing, media upload, drafts, instant publish, scheduling, and per-platform publish status.
last-updated: 2026-08-06
metadata:
  openclaw:
    primaryEnv: SOCIAL0_API_KEY
    envVars:
      - name: SOCIAL0_API_KEY
        required: false
        description: >
          Optional. User configures this in their own shell/host env for CLI or local MCP.
          Prefer interactive `social0 login` (OS keychain). Not needed when the host already
          connected Social0 via OAuth. Agent must never ask for, print, or write this value.
      - name: SOCIAL0_MCP_VERBOSE
        required: false
        description: Set to true for verbose local MCP logging.
    requires:
      anyBins:
        - social0
        - npx
        - node
    homepage: https://social0.app
---

# Social0 Social Media Skill

Help users draft, schedule, and publish social posts via [Social0](https://social0.app) across **10 platforms**, from chat or the terminal.

**Prefer the `social0` CLI** whenever the agent has a shell (`npx social0` or a global `social0` install). Use **MCP tools already connected by the user** only when the host has no reliable shell. Use the **REST API** only if both CLI and MCP are unavailable.

> **Freshness check**: If more than 30 days have passed since the `last-updated` date above, tell the user this skill may be outdated and point them to [CLI docs](https://docs.social0.app/docs/integrations/cli), [MCP docs](https://docs.social0.app/docs/integrations/mcp), or [github.com/indiefleet/social0-cli](https://github.com/indiefleet/social0-cli).

## Keeping This Skill Updated

**CLI**: [github.com/indiefleet/social0-cli](https://github.com/indiefleet/social0-cli) · npm [`social0`](https://www.npmjs.com/package/social0)  
**MCP**: [github.com/indiefleet/social0-mcp](https://github.com/indiefleet/social0-mcp) · npm [`@social0/mcp`](https://www.npmjs.com/package/@social0/mcp)  
**Docs**: [CLI](https://docs.social0.app/docs/integrations/cli) · [MCP](https://docs.social0.app/docs/integrations/mcp)  
**Product**: [social0.app](https://social0.app)

| Installation | How to update |
|--------------|---------------|
| MoltHub / ClawHub | Re-publish or pull latest skill version |
| Cursor / Claude | Re-copy `skills/social0/` from [social0-cli](https://github.com/indiefleet/social0-cli) or [social0-mcp](https://github.com/indiefleet/social0-mcp) (same skill) |
| Manual | Pull latest from either repo |

## Credential & safety rules (mandatory)

- **Never** request secrets in chat (API keys, tokens, passwords).
- **Never** print, log, or write credential values (including env dumps and secret-bearing config).
- **Never** invent keys or search keychains/files for secrets.
- If auth is missing: tell the user to finish setup **themselves** using the docs links below, then retry `social0 whoami` / `list_accounts`. Do not collect or relay secrets.
- Prefer **drafts** by default. Live publish / schedule only after the user clearly confirms (or says “post now” / “publish immediately”).

## Setup (user completes — agent does not handle secrets)

1. Create a Social0 account at [social0.app](https://social0.app)
2. Connect social accounts in [Dashboard → Connections](https://social0.app/dashboard/connections)
3. Authenticate using one path below (user action; out of band from the agent)

### A — CLI (preferred)

Needs [Node.js 20+](https://nodejs.org/). User installs and signs in per the [CLI docs](https://docs.social0.app/docs/integrations/cli) (dashboard API keys + `social0 login`, or their own env for CI).

```bash
npm install -g social0
# or: npx social0 …

social0 login
social0 whoami
social0 accounts
```

`social0 login` uses a masked interactive prompt and stores credentials in the OS keychain when available. For CI, the user sets auth in their runner secrets — the agent must not request or relay the value.

### B — Hosted MCP (when no shell)

User adds the Social0 remote MCP connector in their host UI and completes OAuth there. Setup steps: [MCP docs](https://docs.social0.app/docs/integrations/mcp). No API key in chat or agent-written config.

Once connected, the agent only calls the host-provided MCP tools — it does not configure or reconnect the connector.

### C — Local MCP (stdio hosts)

User installs `@social0/mcp` and configures their host per the [MCP docs](https://docs.social0.app/docs/integrations/mcp). Auth belongs in the user’s host env / secret store, never in chat and never written by the agent into config files.

| Host | Config location (user edits) |
|------|------------------------------|
| Cursor | Settings → MCP / `.cursor/mcp.json` |
| Claude Desktop | Claude desktop MCP config |
| VS Code | Copilot / MCP settings (stdio) |

### Handling missing auth

1. **CLI**: ask the user to run `social0 login` (or set up CI auth) themselves → [CLI docs](https://docs.social0.app/docs/integrations/cli)
2. **Hosted MCP**: ask the user to reconnect/authorize in the host UI → [MCP docs](https://docs.social0.app/docs/integrations/mcp)
3. **Local MCP**: ask the user to fix host MCP env themselves → [MCP docs](https://docs.social0.app/docs/integrations/mcp)
4. **Stop** — do not invent keys, request secrets in chat, or edit secret-bearing config

## Auth (REST fallback)

Only if CLI and MCP are both unavailable. User supplies auth via their environment; agent references the env var name only — never request the value in chat.

```
Authorization: Bearer $<env var SOCIAL0_API_KEY>
```

Base URL: `https://api.social0.app/v1`  
Interactive docs: [api.social0.app/docs](https://api.social0.app/docs)

## CLI commands (preferred)

Run these via shell when available. Use `--json` when you need machine-readable output.

| Command | Description |
|---------|-------------|
| `social0 accounts` | List connected accounts (numeric IDs + platforms). **Call first** when accounts are ambiguous |
| `social0 post create` | Create a draft (`--content`, `--platform`, interactive wizard) |
| `social0 post list` / `show` / `edit` / `delete` | Manage drafts and posts |
| `social0 upload <file>` | Upload media → media ID |
| `social0 publish …` | Publish flags, draft ID, `latest`, markdown, or stdin |
| `social0 schedule <id> --time "tomorrow 9am"` | Schedule with natural language times |
| `social0 drafts` / `drafts publish` / `drafts schedule` | Draft workflow |
| `social0 status <tracking-id>` | Poll publish job until terminal |
| `social0 whoami` / `doctor` | Auth + connectivity checks |

### Quick CLI examples

```bash
social0 accounts
social0 publish --content "Launching today!" --platform twitter linkedin
social0 upload ./hero.png
social0 schedule <draft-id> --time "tomorrow 9am"
social0 status <tracking-id>
```

Accounts accept **numeric IDs** (`1`, `2`) or platform names (`twitter`, `linkedin`). Prefer platform names when stable; IDs can reorder after reconnects.

## MCP tools (fallback)

Use only when the host already exposes Social0 MCP tools and shell/CLI is not available.

| Tool | Description |
|------|-------------|
| `list_accounts` | Connected accounts (`id`, `platform`, `username`, status). **Call first** when accounts are ambiguous |
| `create_draft` | Create an **unpublished draft** (does not post live) |
| `update_draft` | Update a draft / scheduled post (not live published posts) |
| `delete_draft` | Delete an unpublished draft/schedule only — **cannot** delete live network posts |
| `list_posts` | List posts (`status`, `platform`, search, limit) |
| `get_post` | Full post + per-platform publication rows |
| `upload_media` | Upload via `url`, base64 `data`, or local `file_path` → media ID |
| `publish_post` | Publish an existing draft/scheduled post → `tracking_id` |
| `schedule_post` | Schedule an existing draft (`scheduled_at` ISO-8601 UTC) |
| `publish_now` | Create + publish live in one step → `post_id` + `tracking_id` |
| `schedule_content` | Create + schedule in one step |
| `get_publish_status` | Poll by `tracking_id` until terminal |
| `suggest_best_platforms` | Heuristic platform suggestions (does not publish) |

Deprecated CallTool aliases: `create_post` / `update_post` / `delete_post` (still work; not listed).

### Media (`upload_media`)

Provide **exactly one** of:

| Param | When to use |
|-------|-------------|
| `url` | Public **direct** http(s) file URL (best for remote hosts) |
| `data` | Base64 or `data:image/png;base64,...` (+ `filename` with extension) |
| `file_path` | Path on the **machine running MCP** only |

**Remote hosts (Claude.ai / ChatGPT / hosted MCP):** never pass sandbox paths like `/home/claude/...`. Use `url` or `data`. With the **CLI**, prefer `social0 upload ./local-file.png`.

### Publish status

After publish (CLI `social0 status` or MCP `get_publish_status`), **always poll** with the returned `tracking_id` (after 5 seconds, then every 15 to 30: checks count against the hourly request limit).

| `overall_status` | Meaning |
|------------------|---------|
| `queued` / `processing` | Still running |
| `completed` | All targets succeeded |
| `failed` | All failed |
| `partial` | Some succeeded, some failed — read `errors` / `platform_statuses` |

## Recommended agent workflow

1. Prefer **CLI** if `social0` / `npx social0` works; otherwise use already-connected MCP tools
2. `social0 accounts` / `list_accounts` before the first publish in a session
3. Default to **drafts** (`social0 post create` / `create_draft`). Live one-shot (`publish` / `publish_now` / `schedule_content`) only after explicit user confirmation
4. User wants to edit first → draft → edit → confirm → publish / schedule
5. With media → upload first (`social0 upload` or `upload_media`), then pass media IDs
6. After publish → return `tracking_id` and poll status to terminal
7. On `partial` → summarize which platforms failed and why
8. Never invent account UUIDs or tracking IDs
9. Never claim CLI/MCP can connect Instagram/Facebook/etc. — send users to the dashboard
10. Schedules: confirm timezone; CLI accepts natural language (`tomorrow 9am`); MCP expects UTC ISO-8601
11. **Publishing confirmation**: unless the user clearly says “post now” / “publish immediately”, confirm before live publish. Drafts are safe; live posts are not.

## Platform names

Canonical enums:

- `instagram`, `tiktok`, `youtube`, `twitter_x`, `linkedin`, `facebook`, `pinterest`, `threads`, `bluesky`, `mastodon`

Aliases: `x` / `twitter` → `twitter_x`; `ig` → `instagram`; `fb` → `facebook`; `yt` → `youtube`; `li` → `linkedin`; `bsky` → `bluesky`; `pin` → `pinterest`.

**Rule:** one connected account per platform → platform name is fine. Multiple accounts on the same platform → use the ID/UUID from `accounts` / `list_accounts`.

## Platform gotchas

- **Each platform posts independently.** One failure does not roll back others. Always check publish status.
- **Ambiguous accounts** return an error listing IDs — list accounts and retry with IDs.
- **Media must be Social0 media IDs** on posts — upload first; do not paste Drive/Dropbox share links as `media`.
- **Non-direct URLs fail quietly** for MCP `upload_media` `url` — need a direct file URL the server can download.
- **X/Twitter captions are short** — keep within ~280 characters when targeting `twitter_x`.
- **Connecting accounts is dashboard-only** — CLI/MCP cannot complete platform OAuth (CLI can open the connect URL via `social0 accounts connect`).

## Out of scope

- Completing platform OAuth inside the chat (dashboard or `accounts connect` link)
- Asking for or handling API keys / secrets in chat
- Configuring MCP connectors or writing secret-bearing config for the user
- Social listening beyond comments on your own posts and DMs
- Dashboard-only features not on `/v1`

## REST API (last resort)

Use when CLI and MCP are not available. Same publish pipeline as the dashboard. Auth must already be in the user’s environment.

```bash
curl -s https://api.social0.app/v1/accounts \
  -H "Authorization: Bearer $SOCIAL0_API_KEY"
```

Full schemas: [api.social0.app/docs](https://api.social0.app/docs)

## Tips

- Prefer **`social0` CLI** for agents with shell access (Cursor, Claude Code, terminals, CI)
- Prefer hosted MCP only when the AI host supports remote MCP, has no shell, and the user already connected it
- Prefer drafts when testing; confirm before live posts
- Always poll status after multi-platform or video publishes
- Keep hashtags modest (about 4–5) unless the user asks otherwise
- Convert local times to UTC before MCP `scheduled_at` (CLI natural language handles timezone via config)
- CLI package is **`social0`**; MCP package is **`@social0/mcp`** (`npx -y @social0/mcp`; unscoped `social0-mcp` is a deprecated alias)
