# API

The browser UI uses the `cog_session` cookie after TOTP. Scripts, Shortcuts and cron use a personal API key instead, with no login and no cookies. Manage it in **Settings → API & MCP** (generate, rotate, revoke). Only one key is active at a time: the raw key is shown once, only its hash is stored, and generating a replacement revokes the old one at once. If a key ever touches a log or screenshot, rotate it. AI agents connect through the [MCP server](mcp.md).

## Authentication

Export your instance URL and a key from **Settings → API & MCP**:

```sh
export APP_URL=https://cogsend.<account>.workers.dev
export COGSEND_API_KEY=cog_...

curl -s "$APP_URL/api/connections" -H "Authorization: Bearer $COGSEND_API_KEY"
```

`X-API-Key` works as an alternative header; never put the key in the URL. The key
acts as you on drafts, variants, media, the queue list, settings, and reads.
It can never publish, schedule, reschedule, retry, or cancel a delivery, and it
can never connect, re-verify or disconnect accounts, or create, rotate, or
revoke keys. Those stay with a signed-in browser session. The global
`API_TOKEN` Worker secret still works as a bearer for backwards compatibility, on
exactly the same routes as a personal key. It cannot reach the session-only ones
either, but prefer the personal key for scripts: it is revocable without
touching the scheduler.

A key is either **Read-only** or **Read + write**, chosen when you generate it. Read-only can list and fetch connections, drafts and the queue and validate text; anything that creates, changes or deletes drafts needs Read + write. Scheduling and publishing are refused for every key, Read + write included: they need a signed-in session, and a bearer call answers **403**.

## Errors

A failed request answers a JSON object with an `error` property.

## Endpoints

### With any key

- `GET /api/connections`: account ids, platforms, statuses, and which platforms this deployment can connect.
- `GET /api/drafts`: list drafts with their variants, media and targets, most recently edited first. See [Lists](#lists) for paging and search.
- `GET /api/drafts/:id`: one draft.
- `GET /api/drafts/:id/share`: the draft's preview link, see [Preview links](#preview-links).
- `GET /api/queue`: upcoming deliveries, soonest first, then recent ones, newest first. See [Lists](#lists).
- `POST /api/validate`: check a post against each platform's rules.
- `GET /api/insights`: delivery stats. `?days=` and `?tz=` are optional. `totals.scheduled` counts waiting deliveries, one per account, and `totals.scheduledPosts` counts the posts they belong to.
- `GET /api/media`: the files your drafts use, see [Media](#media).
- `GET /api/settings`: read settings.

### With a Read + write key

- `POST /api/drafts`: `{"title?", "baseBody?", "selectedConnectionIds?"}` answers `201` with `{draft}`.
- `PATCH /api/drafts/:id`: edit the title, body or `selectedConnectionIds`. **409** while publishing. **403** when the draft has a scheduled, pending, or in-flight delivery: a key cannot change what that delivery will send.
- `DELETE /api/drafts/:id`: delete a draft. **403** when the draft has a delivery that can still go out, because deleting it would cancel that delivery.
- `PUT /api/drafts/:id/variants`: `{"platform", "body?", "options?"}` sets one platform's copy. For `threads`, `options.topicTag` sets the post's topic tag: up to 50 characters, without `.` or `&`. `options` replaces what was stored, so send everything you want kept. **403** while a delivery of that draft can still go out.
- `DELETE /api/drafts/:id/variants?platform=`: remove that copy. **403** while a delivery of that draft can still go out.
- `POST /api/drafts/:id/media`: upload files, see [Media](#media). **403** while a delivery of that draft can still go out.
- `PATCH /api/drafts/:id/media`: `{"mediaId", "altText?", "segmentIndex?"}` changes an attachment. Alt text keeps up to 1,500 characters here and wherever `altText` is sent; anything longer is cut. **403** while a delivery of that draft can still go out.
- `DELETE /api/drafts/:id/media?mediaId=`: remove an attachment. **403** while a delivery of that draft can still go out.
- `POST /api/drafts/:id/media/reuse`: attach a file another draft already uses, see [Media](#media). **403** while a delivery of that draft can still go out.
- `POST /api/drafts/:id/duplicate`: copy a draft, media included, into a new draft. The copy's attachments point at the same stored files, which are deleted only with the last draft that uses them. The copy has no deliveries, so a key may duplicate a scheduled draft and then edit the copy.
- `POST` and `DELETE /api/drafts/:id/share`: make or turn off a preview link.
- `POST /api/drafts` and `PATCH /api/drafts/:id` accept an optional `proposedAt` (ISO datetime). It is stored on the draft and returned with it, and nothing sends the post at that time.
- `PATCH /api/settings`: change settings.

### With a signed-in session

Publishing, scheduling, and any change to when a post goes out require the browser session (`cog_session` after TOTP). A personal API key or `API_TOKEN` is refused with **403** and `{"error":"Scheduling and publishing require a signed-in session. …"}`, on the REST routes and on the matching MCP tools. The scheduler tick still delivers a post a session has already scheduled.

- `POST /api/drafts/:id/publish`: `{"connectionIds": []}` answers `{results, draft}`, with one result per account.
- `POST /api/drafts/:id/schedule`: `{"connectionIds": [], "runAt": "<ISO date>"}` answers `{targets}`. `proposedAt` on the draft is not used.
- `POST /api/targets/:id/cancel`: cancel one delivery.
- `POST /api/targets/:id/retry`: retry one delivery.
- `POST /api/targets/:id/reschedule`: `{"runAt": "<ISO date>"}` moves one delivery.
- `POST /api/targets/bulk`: `{"op", "ids", "runAt?"}` acts on up to 10 deliveries at once. `op` is `cancel`, `retry` or `reschedule`.
- `POST /api/scheduler/test`: run one tick now. It can send posts that are already due.

### Lists

`GET /api/drafts` answers 200 drafts at a time and `GET /api/queue` 100 deliveries, or up to 500 with `?limit=`. Each answer has `hasMore` and a `next` cursor: send `next` back as `?before=` for the page after, until `next` is `null`. The queue lists what is waiting first, soonest first, then its published and failed deliveries, newest first, and its pages follow that order. When a page ends partway through a post's waiting deliveries, `waitingTotals` maps that post's draft id to how many of its deliveries are waiting in all. `?q=` keeps only posts whose text contains it, ignoring the case of A to Z, up to 200 characters, and combines with `?before=`. A malformed cursor or a longer search answers **400**.

## MCP server

The MCP server has its own page: [MCP server](mcp.md).

## Examples

Create a draft from a key. `proposedAt` is stored for the person who will send it. Publishing that draft is done from the signed-in web UI; the same `POST` with a bearer token answers **403**.

```sh
curl -s -X POST "$APP_URL/api/drafts" \
  -H "Authorization: Bearer $COGSEND_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"title":"Hello","baseBody":"from a script","proposedAt":"2026-12-14T15:00:00.000Z"}'
```

## Media

`POST /api/drafts/:id/media` takes a `multipart/form-data` body with one or more `files`, the card's `segmentIndex` (0 for the first) and an optional `altText`. Images go up to 16 MB (48 MB total per draft across all images), an MP4 to 32 MB. An optional `preview-<n>`, a JPEG of at most 1 MB, is shown in place of the n-th file in the app; the original is what gets published. An optional `thumb-<n>`, a JPEG of at most 200 KB, is what **Your media** shows for it. An optional `jpeg-<n>`, a JPEG at the n-th file's full size of at most 8 MB, is what Instagram gets for a PNG or WebP; without one, such an image cannot go to Instagram unless the deployment has the Images binding, which makes the copy when the draft is scheduled or published to Instagram. If one request cannot make every copy within its call budget, it answers 503 and the next try picks up the rest.

A larger video goes up in parts, up to 300 MB:

1. `POST /api/drafts/:id/media/uploads` with `{"size": <bytes>, "mime": "video/mp4", "segmentIndex": 0}`. Every check that can refuse the video runs here, before any bytes move. The answer carries `key`, `uploadId`, `size`, `segmentIndex` and `token`, which the next calls send back unchanged, plus `partSize` and `parts`.
2. `PUT /api/drafts/:id/media/uploads/part` for each part `n` from 1 to `parts`, with those five values and `n` in the query string and the bytes as the body. Every part is exactly `partSize` bytes except the last. Each answers `{ "partNumber": n, "etag": "…" }`.
3. `POST /api/drafts/:id/media/uploads/complete` with the five values, `parts` (every answer from step 2, in order) and an optional `altText`. It answers `201` with the stored `media`.

`DELETE /api/drafts/:id/media/uploads` with the five values abandons an upload. The server converts nothing: it takes an MP4 it can read and refuses anything else, and a video must be the only media on its card.

A video's `meta` holds what the server read from it (`durationMs`, `videoCodec`, `audioCodec`, `fps`, and `faststart`, whether its index comes first) and its `cover` once one is set. `PUT /api/drafts/:id/media/cover?mediaId=…` with a JPEG body of at most 8 MB sets the cover, and `DELETE` with the same query removes it. On a video that another draft shares, `PUT` first gives this draft its own copy of the video, so the attachment's `storageKey` in the response changes.

`GET /api/media` lists every stored file your drafts use, once each, the most recently attached first: `{"items": [{"storageKey", "mime", "size", "width", "height", "altText", "meta", "lastUsedAt"}], "next"}`, where `altText` and `meta` come from the file's newest attachment. It answers 60 files at a time, or up to 100 with `?limit=`; send `next` back as `?before=` for the files after, until `next` is `null`. A file leaves the list with the last draft that uses it.

`POST /api/drafts/:id/media/reuse` with `{"storageKey", "segmentIndex?", "altText?"}` attaches one of those files to a card without storing it again, and answers `201` with the new `media`. Without `altText` it takes the file's newest alt text, and `null` leaves it without one. It runs the same checks as an upload, and answers **404** for a file none of your drafts uses or one no longer in storage.

## Preview links

`POST /api/drafts/:id/share` makes a read-only link to the draft that works without signing in, answering `201` with `{"share": {"url", "expiresAt"}}`. An optional `{"expiresInDays": n}` sets how long it lasts, from 1 to 30 days, 14 by default. A draft has one link, so a second `POST` replaces the first. `GET` answers the current link, or `{"share": null}` when there is none or it has expired, and `DELETE` turns it off. A draft that has published to any account answers **409**, and its link stops working. Reading needs the `read` scope; making or turning off a link needs `write`. [Preview links](posts.md#preview-links) covers what the page shows.

## Limits

- A body is capped at 100,000 characters, and a variant may carry at most 100 explicit `threadSegments`.
- Each platform's own text and media limits are checked again at publish, so what the API accepts is not necessarily what a platform will take.

## Publishing behaviour

- Publishing the same draft and account twice reuses the row. Already-published accounts come back `skipped: true`.
- A publish that is still running on that account answers **409** with `inFlight` (the connection ids). Wait, then try again.
- A retried segment carries the same platform-side id as its first attempt, so a thread that failed half-way does not double-post what already went out (Mastodon remembers the id for an hour, Bluesky refuses to overwrite the record).
- X, LinkedIn, Threads and Instagram take no such id. When one of them gets the request that creates a post but no answer comes back, or it answers with a server error, the target fails with an error saying the post "may have been published" and is never retried automatically: check the platform first, and only then retry.
- Sending several connection ids in one request publishes them in order. The first always runs; each further one runs only if it fits in what is left of the request's Cloudflare call budget (50 on Workers Free, see `SUBREQUEST_LIMIT` in [Configuration](configuration.md#secrets)). The ones that don't fit come back with `status: "pending"` and `deferred: true`. They are already due and go out on the next scheduler tick, so don't send them again. For the fastest results, send one connection id per request. If a request still runs out, it answers `200` with `stopped: true`, `stoppedError`, and the results it did get. The accounts after the last entry were not completed and are still due (a target the failure interrupted is left retryable, never `publishing`), so send those ids again. A `500` means nothing was recorded; check the draft before retrying.
- Do not call `/api/targets/:id/retry` unless the row is `failed` (or a stuck `publishing` older than 7 minutes).
- Publish and schedule answer **400** with `platform: "instagram"` and `issues` when the request includes an Instagram account and the post cannot go there, such as one with no photo or video. Nothing is scheduled or sent for any account; drop the Instagram account or fix the media and send it again.
- Schedule returns **409** if that account is already published or still publishing. Check `error`, `alreadyPublished`, and `inFlight` instead of treating HTTP 200 as "it was scheduled".
- Schedule adds the accounts it is sent and leaves the draft's other accounts as they are. Send `"cancelOthers": true` to make the list the whole set: the draft's other accounts that are still waiting (`scheduled` or `pending`, not yet being sent) are cancelled, and the response lists their connection ids in `cancelled`.
- Once every account of a draft is published (cancelled ones aside), changing its text, variants or media answers **409** and asks the caller to duplicate the draft before posting again. `POST /api/drafts/:id/duplicate` copies it into a new draft. A draft that failed on some accounts stays editable. A draft that is scheduled, pending, or publishing answers **403** to a key that tries to change its text, variants, media, or to delete it. A signed-in session can still edit it.
