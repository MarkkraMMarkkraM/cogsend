---
name: cogsend
description: Draft, validate, and share social posts for review across Mastodon, Bluesky, Telegram, LinkedIn, Threads, Instagram, Facebook, YouTube, and X using a self-hosted CogSend instance via its MCP server or REST API. Scheduling and publishing need a signed-in human session.
---

# CogSend

Use this skill when working with a user's self-hosted CogSend instance to inspect connected accounts, draft or edit posts and threads, attach existing media, create preview links, and review delivery insights. Do not schedule or publish: those actions require a signed-in human session and are refused for an API key.

## Connection

CogSend authenticates agents with a personal API key created in **Settings → API & MCP**, sent only in the `Authorization: Bearer <key>` header (never in query strings).

- **Preferred (MCP):** Streamable HTTP endpoint at `<APP_URL>/api/mcp` (`POST` JSON).
- **Fallback (REST):** `<APP_URL>/api/...` with `Authorization: Bearer $COGSEND_API_KEY`.

Check key scope first: Read-only keys (`read`) can list connections, drafts, queue, media, preview links, insights, and validate text; Read + write keys (`read`, `write`) can mutate drafts, attach media, and manage preview links. Neither scope can publish, schedule, reschedule, retry, or cancel a delivery.

## Safety rules

- **Do not send or time a post:** `publish_draft`, `schedule_draft`, `retry_delivery`, `reschedule_delivery`, and `cancel_delivery` return a tool error for an API key. Leave sending and scheduling to the signed-in person. You may store a suggested time as `proposedAt` (ISO datetime) on `create_draft` or `update_draft`; it is never acted on.
- **Prefer draft + preview link for review:** When the user asks you to write a post, create or update a draft (`create_draft` / `update_draft`) and optionally offer a read-only preview link (`create_draft_share`). Confirm before `create_draft_share` or `delete_draft`.
- **Never leak secrets:** Keep `COGSEND_API_KEY` in environment variables; never print or commit it.

## Core workflows (MCP)

1. **Discover accounts:** Call `list_connections`.
   - Connection `status` values are `active`, `expired`, or `disconnected`. Only `active` connections can be scheduled or published to.
2. **Validate text before saving:** Call `validate_post` with `text` (and optional `platform` / `maxCharacters`).
   - Separate thread cards in `baseBody` with `\n---\n`.
   - LinkedIn, Instagram, Facebook, YouTube, and Telegram flatten threads into a single post; Instagram requires at least one image or video, and YouTube requires a single video.
3. **Create or edit a draft:** Call `create_draft` or `update_draft` with `title`, `baseBody`, `selectedConnectionIds`, and optional `proposedAt`. If the draft already has a scheduled, pending, or in-flight delivery, `update_draft`, variant changes, media reuse, and `delete_draft` are refused. Duplicate it instead; the copy has no schedule.
   - Use `set_draft_variant` for per-platform text overrides or options (`visibility`, `spoilerText`, `langs`, `poll`, `threadSegments`, `topicTag` for Threads, `youtubeTitle` / `youtubePrivacy` for YouTube).
   - Use `delete_draft_variant` to reset a platform back to the global text.
4. **Reuse existing media:** Call `list_media` to find previously uploaded R2 files, then `reuse_media` with `draftId`, `storageKey`, optional `segmentIndex` (0-based card index), and optional `altText`.
5. **Share a draft for feedback:** Call `create_draft_share` (default 14 days, max 30) to generate a read-only preview URL (`/p/<token>`). Use `get_draft_share` to check an existing link and `revoke_draft_share` to disable it. Preview links cannot be created after a post has already published.
6. **Stop at the draft:** Do not call `schedule_draft`, `publish_draft`, `retry_delivery`, `reschedule_delivery`, or `cancel_delivery`. Each returns an error for this key. Tell the person the draft id and any `proposedAt` so they can send it from the web UI.
7. **Read the queue & insights:**
   - `list_queue` lists waiting and recent delivery targets.
   - `get_insights` returns published/failed counts, trend series, and grouped failure reasons over `7`, `30`, or `90` days.

## REST API fallback

If MCP is unavailable, the same operations are available over HTTPS using `COGSEND_URL` and `COGSEND_API_KEY`:

- `GET /api/connections` — connected accounts
- `POST /api/validate` — validate text limits
- `GET|POST /api/drafts`, `GET|PATCH|DELETE /api/drafts/:id` — drafts
- `PUT|DELETE /api/drafts/:id/variants` — per-platform variants
- `GET /api/media`, `POST /api/drafts/:id/media/reuse` — media library and reuse
- `GET|POST|DELETE /api/drafts/:id/share` — draft preview links
- `GET /api/queue` — queue list (read). `POST /api/drafts/:id/schedule`, `POST /api/drafts/:id/publish`, and `POST /api/targets/:id/reschedule|cancel|retry` answer **403** for a bearer token; a signed-in session is required.
- `GET /api/insights?days=30` — delivery insights
