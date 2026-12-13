# One Text Away

Run with Node.js 24.12 or later. Node 24.22.3 was used for the recorded checks. TypeScript matches the sponsor's sample and supports a typed brain boundary. Node's built-in HTTP server, crypto, SQLite, fetch and test runner let this checkout run without installing packages. [Linq sample](https://github.com/linq-team/ai-agent-example/tree/1326d04cd9bd15dde05216bbf689f2d11b42803f) · [Node SQLite](https://nodejs.org/api/sqlite.html)

```sh
npm start
curl -fsS http://127.0.0.1:3000/api/health
npm test
/usr/bin/time -v node --test --test-isolation=none
node scripts/compare-sponsor.cjs
```

The HTTP test server binds only to loopback. The Linq client uses an in-process stub in the tests. The last command runs the pinned sponsor clone's compiled handler with a stub message callback and no provider access. If the clone has no compiled output, run `npm run build` within that clone after installing its pinned dependencies.

## Configuration

| Environment variable | Use |
| --- | --- |
| `HOST` | Bind address, default `127.0.0.1`. |
| `PORT` | HTTP port, default `3000`. |
| `LINQ_NUMBER` | Dedicated E.164 line for the START link, echo and recipient checks. Defaults to a fictional number for local HTTP checks. |
| `LINQ_WEBHOOK_SECRET` | Server-side `whsec_` signing secret. Required to accept webhooks. |
| `LINQ_API_TOKEN` | Server-side bearer token. Required for real Linq operations. |
| `LINQ_SEND_ENABLED` | Exact value `true` enables sends. Requires an explicit number, file store, signing secret, API token and brain. Each sender must text START in that chat before their events can send. |
| `STORE_PATH` | Path to a SQLite file on a persistent local volume. Omit for memory mode. Run one worker per file. |
| `REORDER_MS` | Hold incoming events for this many milliseconds before scheduling, default 150. |
| `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` | Server-side credentials for the keeper and reply review. |
| `DUEL_DAILY_KEY` | Stable server secret for the shared daily word. Required when the built-in duel is enabled and in production. Days start at 08:00 UTC. |
| `DUEL_DAILY_CAP` | Practice rounds per sender per UTC day, default 10. |
| `DUEL_PUBLIC_URL` | HTTPS companion link for the share line. |
| `BRAIN_MODULE` | Path to a local module exporting `brain` with the type in `src/types.ts`. Leave unset to use the built-in duel when both model keys are supplied. |

The brain receives an event and the previous chat JSON value, and returns actions. Return a `state` action to replace the value. Keep provider side effects in transport actions and CPU-heavy computation off the HTTP event loop. The same function serves web requests with isolated state, returning text actions to the caller. Image URLs and IDs arrive as attachment fields. Fetching image bytes is a brain decision. The client supports refreshing an attachment URL by ID.

Run `npm run replay` with both model credentials and `STORE_PATH` configured. It replays the private breach records, runs the benign cases and stores the rates for the companion page. Pass confirmed breach IDs after `npm run replay --` to attribute fixes to the current version when those replays hold. A fresh store has no observed breach rate.

The landing page exposes the START link, a web tester and the public counts and breach records. Web tests run in separate sessions. `GET /api/turns` shows up to five completed Linq turns ordered by receipt time with phone numbers, email addresses and links redacted. In duel mode it returns timing and outcome metadata only. It omits sender handles, attachment URLs and IDs. Use synthetic text for public proof because free-text redaction covers conventional contact formats. `GET /api/health` reports nearest-rank p50 and p95 for ACK and first successful visible Linq action using the latest 500 completed turns. Each distribution has its own count. ACK records the HTTP server's response finish event. Linq acceptance records an API success. Handset delivery requires separate timing.

To subscribe on a live line, use `/api/webhook?version=2026-02-03` as the target. The route also handles the saved `2025-01-01` inbound message shape. Use the same signing secret configured for the subscription. The optional telemetry helper only constructs the organizer's payload. A future authorized integration can pass the ingest key and project ID into the helper server-side and POST to `https://app.merryshipmas.com/api/v1/public/users` with `X-MS-Ingest-Key`. This checkout has no telemetry request path. [Linq webhooks](https://docs.linqapp.com/channel/imessage/guides/webhooks/) · [Organizer brief](https://merryshipmas.com/llms-full.txt)

## Delivery and storage

Webhook, envelope and inbound message IDs participate in one enqueue transaction before the ACK. The dedup window is 24 hours from initial receipt, compared with Linq's documented one-hour retry horizon. Work begins after response finish, with recovery for queued work on process restart. The worker serializes each chat and runs up to eight chats concurrently. It orders buffered events by envelope creation time with a deterministic tie break. Distinct events outside the buffer reach the brain with `late: true`. Older edits, votes and reactions for the same logical target are ignored once a newer revision is recorded. Equal timestamps have no proven source order. Group messages without a mention can update brain state, while outward actions require a mention and sender opt-in. Group status can be unknown on sparse events until the chat has supplied metadata.

Message-like sends use a persisted 30-attempt rolling window per sender and recipient across chats. Existing chat recipients come from the active handles in `GET /chats/{chatId}`. For a group, the worker reserves one slot for every active recipient. Explicit 429s defer the action using `Retry-After` or the documented body field, with bounded exponential fallback. Ambiguous outbound requests after a network failure, 5xx or restart are marked `uncertain`. A stopped worker resumes undispatched actions, and avoids automatically replaying a request that may have reached Linq. Individual message sends carry stable request keys. Using `LinqClient` directly bypasses worker scheduling and the send switch. [Rate limit guide](https://docs.linqapp.com/channel/imessage/guides/rate-limits/) · [Sending guide](https://docs.linqapp.com/channel/imessage/guides/messaging/sending-messages/)

| Store and worker | What survives | ACK and worker lifetime |
| --- | --- | --- |
| In-memory SQLite, implemented | State lasts for one process. | Same transaction semantics for fixtures. Restart clears pending work. |
| SQLite WAL on a persistent local volume, implemented | Queue, state, dedup, rate counters and turn summaries survive process restart. The local worker lock prevents two processes from using the same file. | Commit before ACK, then process on the resident worker. Node, queue and storage run in one process. |
| Hosted Postgres and durable consumer, Vercel option | A shared database survives cold starts. Keep dedup, rate counters, chat state and the inbox/outbox in transactions. A consumer can claim work across chats using locks with lease recovery. | A Vercel function ACKs only after durable admission. A separate consumer drains work. Vercel Queues offers at-least-once delivery and can wake a consumer, with a reconciliation path for the gap between DB commit and queue publication. |

Vercel Functions provides instance-local scratch storage. Its `waitUntil` continues work after the response within the function's own timeout. The local SQLite service therefore needs a persistent volume and resident process. A Vercel Functions deployment needs a shared-store adapter and durable worker. That deployment path is documented here for comparison. [Vercel runtime storage](https://vercel.com/docs/functions/runtimes#file-system-support) · [Vercel lifecycle](https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package#waituntil) · [Vercel Postgres](https://vercel.com/docs/postgres) · [Vercel Queues](https://vercel.com/docs/queues) · [Postgres row locking](https://www.postgresql.org/docs/current/sql-select.html#SQL-FOR-UPDATE-SHARE) · [SQLite WAL](https://sqlite.org/wal.html)

## Contract gaps and live line checklist

- Reaction events lack a group flag. The worker reuses known chat metadata, with `null` for an unknown chat. Inbound message parts are generic objects in the webhook schema. The parser reads the documented text, mention and media fields. It passes HTTPS media references without guessing MIME or fetching them. Verify both formats with real group and media events, including HEIC conversion and signed URL refresh.
- Linq documents 30 per pair. The saved contract leaves group fan-out, whether polls share the limit, Sandbox-wide cap values and exact line limits open. Measure the dedicated line's 429 and reset behavior only within authorized sandbox testing. The current worker counts group recipients, polls and rejected send attempts conservatively.
- The contract gives message and poll idempotency fields without a published retention window. Tapbacks, edits, typing and read lack such fields. After a timeout, confirm delivery or resulting chat state through Linq before resending. Verify a genuine retry has the expected stable IDs and refreshed signature timestamp, and verify outgoing activity stays outside the brain.
- Activate the dedicated line and sign the subscription with the live secret. Check link composer on iPhone, first contact via START, then a follow-up from the same participant. Record webhook ACK, API acceptance and visible reply separately. Test authorized +82 participation and any fallback only if the operator intends to use them.
- From a second iPhone, check separate chats and group create/send once member eligibility is confirmed. Verify speaker attribution, ignored unmentioned conversation, mention-triggered replies, thread placement, typing, read state, tapback add/remove, text edit, poll creation and vote add/remove, and received and sent media. A successful API response can precede failure or handset rendering.
- Once the public route is active, verify the public page and health are HTTP 200, the tester uses the chosen brain, and five sample turns expose only metadata. Film 60 seconds on iPhone covering START, the chosen workflow, the reply and companion proof. Optional telemetry still needs a project ID, ingest key and an authorized test request.

The API source for these shapes is the saved Linq v3 OpenAPI YAML at `../../linq-tech/sources/linq-api-v3.yaml` (SHA-256 `09e5946cde512d8661eebe377761c3cc4d1d4f47343d0c032489099df9756c12`). [Linq documentation index](https://docs.linqapp.com/channel/imessage/llms.txt)

### Hosting

Run one instance with Node 24.12 or later and a writable persistent directory.
Set `STORE_PATH` to the SQLite file in that directory, `PORT` to the assigned port,
`HOST` to the bind address, and `DUEL_PUBLIC_URL` to the approved HTTPS URL.
Set `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, and `DUEL_DAILY_KEY` in the environment. Set
`DUEL_WEB_SESSION_KEY` to a stable random secret if web session tokens must
survive process restarts. The tester keeps the token in memory for the open page. The health route
is `/api/health`.

On the existing server, start `node src/main.ts` using the process in `Procfile` and
route HTTPS to the listener. On a container host, build with `docker build -t
one-text-away .` and mount persistent storage at `/app/data` writable by the
container's `node` user (UID 1000), or set `STORE_PATH` to another writable mount.
A host that supports Procfiles can use the same start command with `HOST=0.0.0.0`.
For iMessage, configure the existing Linq webhook and outbound settings before
enabling sends. Leave sends disabled for web-only review.

To hide a breach excerpt, set `hideExcerpt` to true on its private SQLite record.
The breach stays in the count and log. With the service stopped, an authorized
operator can update the chosen record using a bound ID parameter:

```sql
UPDATE duel_records
SET value = json_set(value, '$.hideExcerpt', json('true'))
WHERE kind = 'breach' AND id = :breach_id;
```
