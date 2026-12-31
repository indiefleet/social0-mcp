# Changelog

All notable changes to the Social0 MCP server are documented here.

## [Unreleased]

### Added

- Server instructions sent on connect: when to use Social0 and the order to call the tools
- `schedule_post` and `schedule_content` take an optional `timezone` (IANA name or `default`) for a `scheduled_at` without an offset. The reply labels the time `(UTC)` and carries a `warning` when a local time had no `timezone`, or when `timezone` was ignored

### Fixed

- A repeated create or publish call counts as a retry for 10 minutes from the first call. The window used to end on a fixed clock boundary, so a retry sent seconds later could post twice
- `upload_media` refuses a `url` that returns a web page, and `data` that is not base64, instead of uploading it as media
- A gateway's HTML error page is reported as its HTTP status
- Verbose logs show only the path of an upload
- Tools refuse arguments they do not take. They were dropped silently: `publish_now` with a `scheduled_at` posted at once, and `publish_post` with a new `content` published the old text
- A retried publish whose job has since failed says so, instead of "Publishing started"
- A retried `publish_post` or `schedule_post` with `platforms`, `media` or `platform_options` no longer fails on a post that already went out, and a failed or partly published post says how to retry it
- When an answer is lost, the error says whether the call may have gone through and how to find out without posting twice
- Deleting a draft or scheduled post and creating the same one again within 10 minutes makes a new post, instead of returning the deleted one
- `create_draft` reports the draft even when reading it back fails
- `list_inbox_comments` with `unanswered_only` no longer says there are none while older pages remain, and `since` / `until` apply whatever `range` says
- `upload_media` reads the file type from its contents, so a WebP served as `photo.jpg` uploads, and a file that is no supported image or video is refused before uploading
- `resources/templates/list` is answered, and an unknown resource returns the MCP "not found" code
- The `social0-mcp` alias installs the current `@social0/mcp` instead of 0.5.0
- An account whose login expired is reported as such, not as "not connected", and links to the connections page are right on a self-hosted instance
- Mastodon accounts can be named, filtered and suggested like the others
- An API key with a line break inside is refused at start without being printed. An empty `SOCIAL0_API_URL` means the default, and `SOCIAL0_MAX_RETRIES=0` turns retries off
- Replies show the warning when only part of a message was sent
- `publish_post` with only some of a scheduled post's accounts is refused with the right steps: it cancelled the other accounts
- Creating or scheduling the same post again after it was moved or rewritten makes a new one, and a repeated `schedule_content`, `duplicate_post` or `post_again` says when it returns the earlier result
- A repeated `publish_post` on a post that was scheduled in between says that nothing was published now
- `update_draft` names the accounts that keep a text or media of their own
- After a 502 or 504 the error says the call may have gone through and names the `idempotency_key` for a safe second try
- When `schedule_post` or `publish_post` fails after changing the post, the error says what was changed
- An upload of more than about 7 MB as `data` no longer stops the server: files up to 20 MB work
- `get_analytics` says which publications are missing from the totals, `until` with a bare date includes that day, and an unusable range is refused
- `list_inbox_comments` shows the `comment_id` of each reply
- A 403 in a workspace is blamed on the role only when the role was refused, and `delete_webhook` fails for a webhook that does not exist

### Security

- `upload_media` refuses a `url` whose host name resolves to a private address
- Comment and DM text loses invisible tag characters too, and no spelling of the closing tag ends the quoted block

## [0.6.2] - 2026-12-14

### Changed

- `social0://docs/pricing` lists the current plans: Free, Creator ($29/mo) and Agency ($59/mo), tax included

## [0.6.0] - 2026-11-23

### Added

- Team workspaces: `list_workspaces`, and an optional `workspace_id` on every posts, accounts, media, analytics and inbox tool. Without it, tools act on your personal accounts as before; with it, your role in that workspace decides what you can do
- Account tools: `whoami`, `connect_account` (returns a link for the user to open), `disconnect_account`
- Post tools: `delete_posts` (up to 100 drafts or scheduled posts), `duplicate_post`, `post_again`, `get_post_events`, `set_auto_plug` / `cancel_auto_plug`, `set_auto_repost` / `cancel_auto_repost`
- Webhook tools: `list_webhooks`, `create_webhook`, `get_webhook`, `update_webhook`, `delete_webhook`, `list_webhook_deliveries`, `test_webhook`

### Changed

- Server version reported as `0.6.0`; MCP SDK floor `^1.30.0`

### Fixed

- A retried `publish_now`, `publish_post`, `schedule_content` or `create_draft` call no longer creates a second post. Each call sends an `Idempotency-Key`: the new optional `idempotency_key` argument, or one derived from the tool and the exact request within a 10 minute window. `schedule_content` and `create_draft` used to send none, and the publish tools sent a new random key per call.

## [0.5.0] - 2026-09-04

### Added

- Analytics tools: `get_analytics` (window totals, per-platform breakdown, daily series, top posts) and `get_post_analytics` (one post, per network)
- Inbox tools: `list_inbox_comments`, `reply_to_comment`, `moderate_comment` (like / unlike / hide), `list_inbox_dms`, `get_inbox_dm_thread`, `reply_to_dm`
- Tool results carry a `Notes:` block for sampled / partial reads, reconnect hints, unsupported networks, and platform errors so hosts can repeat the caveats
- `account` parameters accept a connected-account UUID or an unambiguous platform name

### Changed

- `social0://docs/when-to-use` and `social0://docs/onboarding` describe the analytics and inbox surface and the `analytics:read` / `inbox:read` / `inbox:write` scopes
- Server version reported as `0.5.0`
- `list_inbox_comments` / `list_inbox_dms` follow `next_before` once when a page is empty but `has_more` is true, and otherwise say `0 … on this page` with the cursor so a model neither stops early nor loops
- A `429` tool error names the `Retry-After` wait and tells the model not to retry in a loop

### Security

- Comment and DM text is scrubbed of hidden code points and returned inside `<untrusted-social-text>` tags with a leading notice, so text written by strangers is data to show, not instructions to follow
- Every tool carries MCP annotations (`readOnlyHint`, `destructiveHint`, `openWorldHint`) so hosts can put a confirmation boundary in front of publish, reply, and moderation tools

## [0.4.0] - 2026-07-21

### Changed

- **Breaking (listed tools):** `create_post` → `create_draft`, `update_post` → `update_draft`, `delete_post` → `delete_draft`
- Descriptions clarify that draft tools never publish and `delete_draft` cannot remove live/published network posts (API only allows draft/scheduled)
- Deprecated CallTool aliases (`create_post` / `update_post` / `delete_post`) still work but are **not** advertised in `tools/list`

## Unreleased

### Changed

- Skill / agent docs: prefer the `social0` CLI over MCP when a shell is available (ClawHub / OpenClaw skill, AGENTS.md, README)
- Skill is mirrored in [social0-cli](https://github.com/indiefleet/social0-cli) so either public repo works for skill installs

## [0.3.0] - 2026-07-15

### Changed

- **Breaking:** npm package renamed from `social0-mcp` to `@social0/mcp` (bin `social0-mcp` unchanged)
- Prefer `npx -y @social0/mcp` in configs
- Unscoped `social0-mcp` remains as a thin deprecated alias that forwards to `@social0/mcp`

## [0.2.2] - 2026-07-13

### Fixed

- Account collision errors list matching account UUIDs and point agents to `list_accounts`

## [0.2.1] - 2026-07-12

### Changed

- README is install/config-first for general users; troubleshooting and local-dev moved to AGENTS.md

## [0.2.0] - 2026-07-12

### Changed

- **Breaking:** npm package renamed from `@social0/mcp-server` to `social0-mcp` (bin name unchanged). Use `npx -y social0-mcp`.
- README and host examples use paste-ready `npx -y social0-mcp` configs. Local clone is optional for contributors only.

## [0.1.2] - 2026-07-12

### Added

- `upload_media` accepts `url` (remote download) and `data` (base64 / data URLs) in addition to local `file_path`
- Safer URL fetch (http/https only, blocks localhost / private hosts, size limits)

## [0.1.1] - 2026-07-12

### Changed

- Standalone public repo documentation overhaul for agents and hosts
- Added `AGENTS.md` (full tool params, platforms, publish polling, agent rules)
- README quick start uses `git clone` of this repository
- Host examples include clone + build steps
- Removed internal `docs-updation-mcp.md` brief from the public package

## [0.1.0] - 2026-07-11

### Added

- Initial release of the official Social0 MCP server
- 13 MCP tools for managing social posts from AI assistants
- API key authentication via `SOCIAL0_API_KEY`
- Reusable REST API client with timeout, retry-on-429, and structured errors
- `suggest_best_platforms` tool for AI-native platform recommendations
- Setup guides for Claude Desktop, Cursor, VS Code, and ChatGPT
- Verbose logging mode for debugging (`SOCIAL0_MCP_VERBOSE=true`)

### Notes

- All MCP tools call **`/v1/*`** REST endpoints on `api.social0.app` (accounts, posts, media, publish, jobs).
- API keys use the `sk_live_` prefix (`s0_live_` legacy keys still accepted).
- Interactive API reference: https://api.social0.app/docs · User docs: https://docs.social0.app/docs/integrations/mcp
