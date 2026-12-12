# App integration plan

Drafted **2026-12-11**; decisions settled with the owner on 2026-12-11 (see
[Decisions](#decisions)). Status: not started. It follows the
[single sign-on plan](single-sign-on-plan.md), whose phase 1 is in progress.

## Goal

Let the owner's independently deployed apps use OWG as their AI backend and identity provider.
The planned apps are:

- Chat;
- Image, Video, Music, Podcast, Presentation and Knowledge Studios;
- a Language Tutor;
- the existing Voice client;
- a few existing websites that want only sign-in.

When this plan is done, an app built only from the [app-builder brief](guide/api/app-builder.md)
can do the following:

- sign a person in;
- discover what it may use;
- send work;
- leave and come back later to the result;
- read the **same stored record** the console shows.

The app keeps only its own state: conversations, slides, timelines and knowledge graphs. It
stores IDs that point at OWG's records and files, not copies of them.

The owner's requirements brief ("AI Suite — Consumer Application Requirements") is the input.
This plan answers it with what exists, what changes and what is left out.

## Where things stand

### Already in place

- **An app contract.** [app-builder.md](guide/api/app-builder.md) is handed whole to app
  builders, and `tests/test_api_guide.py` fails when it drifts from the code. It covers:
  - `/v1/models` with `capabilities` and `context`;
  - chat, Responses, embeddings, rerank and the classifier;
  - images and image workflows;
  - video and audio, realtime voice, saved voices;
  - batches and extraction;
  - errors, headers and admission signals: `Not admitted`, `Retry-After`, estimated wait, holds.
- **Identity.** Each account has a stable `identity` (`users.identity`). Media, Responses and
  personal records are keyed on it. SSO phase 1 is under way in the working tree
  ([turnstile/sso.py](../turnstile/sso.py), [turnstile/sso_routes.py](../turnstile/sso_routes.py)):
  - OIDC discovery, JWKS, authorize with PKCE, token, refresh, userinfo and end-session;
  - the scopes `openid profile email groups owg-models owg-account`;
  - app registration (`sso_apps`).

  An access token is an ordinary session key made through the app's account (`keys.via`), so
  the app that made each request is known for certain.
- **Stored Responses.** [weightroom/response_store.py](../weightroom/response_store.py) keeps
  `POST /v1/responses` results on the control node, in the `responses` table of the accounts
  store:
  - the record holds the owner identity, sensitivity level, status, model, `previous`,
    `request_id`, request, response and a preview;
  - `GET`/`DELETE /v1/responses/{id}` and `input_items` read one record;
  - the console's Responses ledger lists records with filters (`listing()`);
  - a record that is missing, someone else's or above the caller's clearance returns the same
    404.
- **Media jobs over the batch executor.**
  - Image and audio jobs bind console generations to batches: `mirrorwall_jobs`,
    `mirrorwall_job_assets`, `soundroom_jobs`, `soundroom_job_assets`.
  - Video already exposes such jobs to apps: `/v1/videos` in
    [mirrorwall/video_api.py](../mirrorwall/video_api.py).
  - Files are kept on the control node with owner-scoped metadata: `mirrorwall_assets`,
    `soundroom_assets`.
- **Grouping and labels.** `X-LoadCoach-Trace` groups the calls of one piece of work in the
  Event log. `X-Suite-Application` labels requests in usage and observation spans; the app sets
  it itself, so it proves nothing.
- **Tools.** ToolLocker serves MCP tools by set. The administrator registers remote MCP
  servers ([toollocker/remote_settings.py](../toollocker/remote_settings.py)), each with one
  write-only credential. Responses can run ToolLocker tools on the server (`/mcp`, `/mcp/SET`).
- **Hosted models.** Hosted models are already marked (`owned_by`, `X-LoadCoach-Hosted`), but
  `/v1/models` does not say whether a model needs the internet.

### Gaps

| Gap | Where |
|---|---|
| Stored Responses expire (`response_keep_days`, 1–3650, no "keep") and are capped per account (`responses_max_records`, `responses_max_mib`, 409 `storage_limit`) | `prune`, `capacity` in [response_store.py](../weightroom/response_store.py), [setting_catalog.py](../loadcoach/setting_catalog.py) |
| A stream the client leaves is cancelled, and nothing is stored: `ClosingStream` closes the upstream and `on_done` never runs | `stream_response` in [turnstile/responses.py](../turnstile/responses.py) |
| `background` must be `false`; Responses has no cancel | `chat_request` in [turnstile/responses.py](../turnstile/responses.py) |
| Apps have no list of their records. Records carry no app, project, conversation or operation | `responses` table, [db/schemas.py](../db/schemas.py) |
| No `metadata` on Responses | same |
| Image and audio files are only reachable through console routes (`/mirrorwall/assets/{id}/content`, the audio equivalent). Workflow outputs return an `asset_id` that apps cannot fetch | [mirrorwall/front.py](../mirrorwall/front.py), soundroom front |
| Image and audio generation through `/v1` work only while connected, and have no record an app can poll | `/v1/images/*`, `/v1/audio/generations` |
| Media generations have no record listing their full settings, seed and output files that an app can read | `mirrorwall_jobs.payload` is internal |
| `/v1/models` gives no field bounds for media models, no local-or-internet flag, no live availability per model | [app-builder.md](guide/api/app-builder.md#app-models) |
| No OpenAPI document | — |
| Refresh tokens end with the shared sign-in, so an app cannot work while the person is away | `sso_refresh` (session-bound) |
| No web search or fetch tool | ToolLocker |
| A remote MCP server receives only its static credential, not who the request is for | `Remote` in [toollocker/servers.py](../toollocker/servers.py) |
| No administrator lookup of an account's `sub` for linking an existing site's users | Users page |

## Design

### Identity, attribution and working while away

**Attribution.** Every record this plan adds or changes stores:
- the owner identity (as today);
- `application`, the SSO app account that made the request, taken from the key's `via`.

An API key that was not made through an app records `application` from `X-Suite-Application`,
marked as self-declared (`application_declared = 1`). The console shows declared labels in
italics.

**Offline grants.** A new scope, `offline_access`:
- It may be asked for only by apps whose registration has the new **allows offline** box set.
- The person sees it on the consent screen. Trusted apps skip consent but still record the
  grant.
- It creates a refresh-token family that is not tied to the shared sign-in session. The family
  ends when:
  - the grant expires: `offline_days`, a new per-group setting (default 90, 0 means no offline
    grants), counted from when the person last signed in to that app;
  - the person revokes it in **My account → Sessions**, or an administrator does in Users;
  - the account is disabled or its password is reset;
  - the app's registration is removed or its offline box is cleared.
- Signing in to the app again renews the grant.
- Access tokens from an offline grant are the usual 5-minute session keys (`via` = the app), so
  the person's and the app's limits apply as usual.

**Linking existing sites.** On an account's Users page, administrators see its **Sign-in ID**
(`sub`) with a copy button. A new guide, `guide/api/link-existing-site.md`, gives an agent the
one-time recipe:

1. Create or confirm the OWG account.
2. Copy its `sub`.
3. Add an `owg_sub` column to the site's user table and write the value.
4. Register the site as an app without `owg-models`.
5. Switch the site's login to OIDC, looking users up by `sub`.
6. Remove the site's password column once the first sign-in works.

The suite stores nothing about the site's own users.

### Canonical records (text)

`/v1/responses` with storage on (the default) is the canonical record for text. Chat
completions stay stateless. The brief says plainly: "use Responses for anything you want to
read back".

**Retention.**
- `response_keep_days` accepts 0, meaning "keep until deleted", and 0 becomes the shipped
  default. It applies to existing installations too: one that never changed the setting moves
  to 0, and its current records stop expiring (the migration clears their `expires`). An
  installation where someone saved a value keeps it.
- `responses_max_records` and `responses_max_mib` accept 0, meaning "no limit", and 0 becomes
  their default. A group can still set a limit.
- Nothing is pruned except by a retention period someone set.

**Context fields.** Three new nullable, indexed columns on `responses`:

| Field | Meaning |
|---|---|
| `project` | The app's project, knowledge base, deck or episode |
| `conversation` | The app's conversation or thread |
| `operation` | One multi-step run, such as a research run or an episode build |

- Each is 1–128 characters of letters, digits and `.` `_` `:` `-`.
- They are sent as top-level request fields (`project`, `conversation`, `operation`), added to
  the Responses field allowlist as OWG extensions.
- `operation` doubles as the trace: when `X-LoadCoach-Trace` is absent, the operation is used
  as the trace, so the Event log groups the same calls. Sending both with different values is a
  400.
- `previous_response_id` continuations inherit `project` and `conversation` unless they are
  sent.

Also stored, with new columns:
- `application` (above);
- `request_id` (already there): the number shown under **Model requests**, now returned in the
  record;
- `completed` (time).

**Reading records.**
- `GET /v1/responses/{id}` returns the stored response object. OWG extras go in an `owg` member:
  `application`, `project`, `conversation`, `operation`, `request_id`, `created`, `completed`,
  `owner_name`, `level`.
- `GET /v1/responses` is new. It lists the caller's own records, newest first, with:
  - filters: `project`, `conversation`, `operation`, `application`, `model`, `status`, `since`,
    `until`;
  - paging: `after`, `limit` (1–100), `order`.

  Entries are the stored response objects, without input items. Any app the person uses sees
  all of that person's records, as the owner decided. The `owg.application` field tells them
  apart.
- The console ledger gains the same filters, and links each record to its Model request and
  Event log trace.

**Leaving and coming back.**
- A stored stream no longer cancels when the client leaves. It is detached: generation runs to
  the end and the final object is saved with `on_done`. This applies to every stored stream,
  including the console's own chat and docs help, not only SSO apps.
- `store: false` and unlogged streams keep today's behaviour (cancel on disconnect).
- `background: true` (needs `store`) answers at once with `status: "queued"`. The app then:
  - polls `GET /v1/responses/{id}`;
  - or re-attaches with `GET /v1/responses/{id}?stream=true&starting_after=N`: Responses events
    from sequence number N, then live, OpenAI-compatible.
- Events are buffered in memory for the life of a running response, bounded by a size cap; past
  the cap a reconnect gets the final object only.
- `POST /v1/responses/{id}/cancel` stops a queued or running response and saves it as
  `cancelled` with what was produced.
- Server-run tool loops and approvals keep working in the background. A pending approval leaves
  the record `incomplete` with the approval request, as today.
- **Durability:** a record exists from `queued` onward. Its final content is written once the
  status is `completed`, `failed`, `incomplete` or `cancelled`. A control-node restart marks
  running background responses `failed` with code `interrupted`.
- **Regenerate** is a new request with the same `previous_response_id`. Both records are kept,
  and the app picks one. Nothing is ever rewritten.

**Deletion.** Apps delete what they no longer need with `DELETE /v1/responses/{id}`. Nothing is
removed automatically. Deleting a record does not delete its continuations. A continuation
whose `previous` is gone still reads, and `previous_response_id` on it returns 404 from then on.

### Files

There is one file API for every kind. It is an OWG extension, so it sits beside the extraction
endpoints:

| Endpoint | Purpose |
|---|---|
| `GET /owg/assets` | The caller's files, newest first. Filters: `kind` (`image`, `audio`, `video`, `upload`), `project`, `conversation`, `operation`, `application`, `job`, `since`, `until`; paging `after`, `limit`, `order` |
| `POST /owg/assets` | Upload an input file (multipart `file`, plus optional context fields) |
| `GET /owg/assets/{id}` | Facts: kind, media type, size, dimensions or duration, sha256, created, context, the job that made it |
| `GET /owg/assets/{id}/content` | The bytes, with `Range` support. `?variant=thumbnail` for images and video |
| `DELETE /owg/assets/{id}` | Delete. A file a running job uses returns 409 |

- IDs keep their existing prefixes (`image_…`, audio and video IDs) so existing references stay
  valid. The API is a view over `mirrorwall_assets`, `soundroom_assets` and video storage, with
  the context columns added to each. No files move.
- Where a request already takes images or audio (`references`, `image`, `mask`,
  `input_reference`, `voice_audio` and so on), it also accepts `{"asset_id": "…"}`. Inline data
  stays supported. The caller must own the asset.
- Size and type limits are those of each kind today (20 MiB per image, PNG/JPEG/WebP; the audio
  and video limits already in the brief). The brief lists them per kind.
- `/v1/videos/{id}/content` and the extraction asset routes stay as they are. The console's
  libraries become views of the same rows, which they already are.
- Nothing expires unless the owner sets a retention period (today's `video_retention_days`
  stays). There is no storage limit. Instead:
  - My account and Users show each person's stored bytes by kind;
  - a new Alert fires when the control node's storage volume falls below a free-space threshold
    (setting, default 10%).

### Media jobs (image, audio)

- `POST /v1/images/generations`, `/v1/images/edits` and `/v1/audio/generations` accept
  `"background": true`, plus the context fields. The answer is a job object, as `/v1/videos`
  returns: `id`, `object`, `status: queued`, `model`.
- Direct and streamed calls stay as they are, and now also accept the context fields.
- Jobs reuse the console's image and audio job paths: `mirrorwall_jobs`/`soundroom_jobs` over
  the batch executor.
- A common job API serves every media kind, with video as one kind:

| Endpoint | Purpose |
|---|---|
| `GET /owg/jobs` | The caller's media jobs, with the same filters as assets plus `kind` and `status` |
| `GET /owg/jobs/{id}` | Status, progress (lines done of total, percent where the engine reports it), queue position, error, and the job record |
| `GET /owg/jobs/{id}/events` | Server-sent progress and preview events, re-attachable |
| `POST /owg/jobs/{id}/cancel` | Stop it. Finished outputs are kept |
| `DELETE /owg/jobs/{id}` | Delete the job record; its files stay until deleted |

**The job is the record.** A finished job keeps:
- `request`: the fields sent;
- `effective`: settings after defaults and family rules, the actual seed of each output, the
  size, and the workflow version;
- `model` (the requested name) and `application`;
- the context fields;
- `created`, `started`, `completed`;
- `usage`: GPU seconds, and cost when hosted;
- `request_id`s;
- `outputs`: one per image or clip, with `asset_id`, `seed` and the workflow `output`/`step`.

Each output asset links back to its job, so an app holding only an asset ID can find how it was
made. Direct (non-background) generations also write a job record, so the console and apps see
one history.

Model IDs, fingerprints and builds stay out of what apps see, as in the brief.

### Capability discovery

`/v1/models` entries gain three things:

- **`network`:** `local`, or `internet` for hosted models and anything that calls outside.
  Tools get the same mark in their MCP listing (`annotations`).
- **`parameters`, on image, video and audio models.** The accepted request fields with their
  bounds, built from the same profiles the server validates with, so they cannot disagree:
  - image: sizes and their step, steps, guidance, samplers and schedulers, adapters, mask and
    reference support, the most references;
  - video: seconds, fps, frames;
  - audio: modes, voices, languages, the longest output.

  A test sends each model's stated bounds and their edges and checks it is admitted or refused
  accordingly.
- **`availability`:** `ready` (loaded somewhere), `can_load`, `asleep` (its node must wake),
  `unavailable`, plus an advisory `estimated_wait`. It is a snapshot, like `loaded_context`.

`GET /v1/openapi.json` is new. It is generated from the same allowlists and route declarations
that `tests/test_api_guide.py` checks, so the brief, the OpenAPI document and the code agree. A
test fails when they drift.

### Tools and research

**Web research.** A new ToolLocker tool set, `web`, with two tools:
- `web_search(query, limit)`;
- `web_fetch(url)`: readable text with the final URL, title and fetch time, for citations.

The search provider is a setting:
- `searxng`, with an address;
- or `hosted`: a search API whose key is stored with the existing write-only credential forms.

The set is off until configured. It needs a new ability, `web-research`, and is marked
`network: internet`. Fetches refuse private, loopback and link-local addresses, and are bounded
in size and time. Every call goes to the Event log with the caller and the trace.

**Tools from apps.** The administrator registers an app's MCP endpoint through the existing
Remote MCP server form, in the tool set chosen there. To act on the person's behalf:
- ToolLocker sends, with each call, a short-lived (60 s) token signed by the issuer key:
  - `aud` is the app's client ID, and `sub` is the person;
  - `act` names ToolLocker and the calling app;
  - `trace` gives the trace.
- The remote app checks it against the JWKS and applies its own access rules.
- The static credential still authenticates ToolLocker itself.
- Registered app tools are then usable from Responses through `server_url: "/mcp/SET"`, like
  any set, within the caller's tool permissions.

### Documentation

- **Each phase updates [app-builder.md](guide/api/app-builder.md) in the same commit**, with
  `tests/test_api_guide.py` covering the new routes, fields, query parameters and headers.
- A new `guide/api/integration-overview.md` covers:
  - service boundaries and the deployment picture: the model API listener, the issuer host,
    reaching the control node from a Docker container (host address or reverse proxy; no
    compute-node ports);
  - environment variable names an app should use: `OWG_BASE_URL`, `OWG_ISSUER`,
    `OWG_CLIENT_ID`, `OWG_CLIENT_SECRET`;
  - which capabilities exist, are partial or are not offered;
  - three worked examples, each run against the live suite before it is published:
    - a site that only signs in;
    - a Chat turn stored and read back from both the app and the console;
    - a background image job recovered after a reload.
- The overview states the compatibility promise: best effort. `/v1` changes are announced in a
  dated "Changes" section of the brief, and the owner updates the apps.
- `guide/api/link-existing-site.md`, as above.

## Phases

Each phase ends with:
- the tests, `scripts/docs-coverage.py` and `rtk proxy .venv/bin/pytest tests/test_api_guide.py`;
- for UI, the component audit in `tests/test_ui_consistency.py` and the browser checks;
- a deployment through `owg update; owg restart`;
- the live verification listed for it.

### Phase 0: SSO phase 1

Finish and deploy [single sign-on plan](single-sign-on-plan.md) phase 1 as planned. Nothing
below starts until it is live, since attribution and app reads depend on its tokens.

### Phase 1: attribution, offline grants, linking sites

1. Migrations: `application`, `application_declared` and the context columns on `responses`.
   Add `offline` to `sso_apps`, and an offline flag and expiry on refresh families.
2. The `offline_access` scope, the `offline_days` group setting, Sessions and Users listing
   with revoke, and end-of-grant rules.
3. The Sign-in ID on the Users page, and the link-existing-site guide.

Tests:
- an offline refresh surviving sign-out of the shared session;
- an offline grant ending on revoke, account disable, expiry and registration change;
- attribution from `via` versus a declared header.

Live verification:
- one existing site linked with the recipe;
- one app refreshing overnight after its browser sign-in ended.

### Phase 2: canonical text records

1. Retention and limit settings accept 0, with the new defaults.
2. The context fields and the `owg` member; `GET /v1/responses` with filters; ledger filters
   and links.
3. Detached stored streams, `background: true`, re-attach, cancel, and `interrupted` after a
   restart.

Tests:
- a disconnect mid-stream still stores the complete record;
- re-attach from a sequence number;
- cancel saves the partial record;
- another person's ID gives 404;
- one app reads a record made by another app for the same person;
- the same record shows in the console ledger.

Live verification: a Responses stream killed mid-answer, then read back complete from the API
and in the console.

### Phase 3: files and media jobs

1. Context columns on the asset and job tables; the `/owg/assets` view and `asset_id` inputs.
2. `background: true` for image and audio, `/owg/jobs` (video included), and job records with
   effective settings and output links. Direct generations write records too.
3. Storage use in My account and Users, and the free-space Alert.

Tests:
- a job created, then the client gone, then its assets fetched;
- an asset ID reused as an edit reference;
- foreign asset and job IDs give 404;
- deleting a job keeps its files;
- range requests.

Live verification: a background SDXL job and a music job recovered after a page reload, and
their files fetched.

### Phase 4: discovery

1. `network`, `parameters` and `availability` on `/v1/models`, and `network` on tools.
2. `/v1/openapi.json`, with its drift test.

Live verification: a throwaway client that builds its image form only from `parameters`, and
is never refused on in-range values.

### Phase 5: tools and research

1. The `web` tool set, provider settings, the `web-research` ability, and fetch safeguards.
2. On-behalf tokens for remote MCP calls, and the app-side verification example in the overview.

Tests:
- private addresses refused;
- provider switching;
- an on-behalf token checked against JWKS;
- an expired or wrong-audience token refused by the example.

Live verification: a Responses request that searches, fetches and cites.

### Phase 6: the integration overview

Write `integration-overview.md`, verify all three worked examples live, and hand the brief and
the overview to the first app agent (Chat).

## Not in this plan

- Storing chat completions. Use Responses.
- Sharing records or files with other people. Records stay owner-only, and apps copy shared
  content into their own data.
- Running complex app workflows inside OWG. Apps orchestrate sequential and parallel requests
  themselves, grouped by `operation`. Batches and image workflows remain the server-side
  orchestration.
- A Collections API for apps. Knowledge Studio owns its own retrieval and can offer it to other
  apps as an app tool.
- Pronunciation assessment, stem separation, video interpolation and other models not installed
  today. `/v1/models` simply does not list them.
- Formal API versioning and deprecation windows.

## Decisions

Settled with the owner, 2026-12-11:

| Question | Decision |
|---|---|
| Canonical text records | Stored `/v1/responses` only; chat completions stay stateless |
| Retention | Records apps rely on are kept until deleted; no storage limit |
| Interrupted streams | Stored streams finish on the server and are saved; Responses also takes `background: true` and cancel |
| Across apps | Any app of the same person may read all that person's records; each shows the app that made it |
| Sharing with other people | Not now |
| Context | Fixed indexed fields `project`, `conversation`, `operation` (operation = trace) on records, jobs and files |
| Deletion | Apps delete explicitly; nothing is removed automatically |
| Files | One file API for every kind; existing video and extraction routes stay |
| Image and audio work | Opt-in background jobs; the job is the record, with full settings and output files |
| Discovery | Parameter limits per model, local or internet, live availability, and an OpenAPI document |
| Research | A web research tool with a pluggable provider (SearxNG or a hosted search API) |
| Tools from apps | Registered as remote MCP servers by the administrator, called on the person's behalf |
| Working while away | Offline grants per person and app, with a fixed administrator-set expiry renewed by signing in |
| Existing sites | A one-time agent recipe plus an administrator lookup of each account's `sub` |
| Order | SSO phase 1 first, then attribution, records, files and jobs, discovery, tools |
| Compatibility | Best effort; changes announced in the brief |
| Deliverable | Extend the app-builder brief, plus an integration overview guide; OpenAPI generated beside it |

| Route names | Files and jobs under `/owg/assets` and `/owg/jobs`, beside the extraction endpoints, so they don't shadow OpenAI names |
| Existing installations | "Keep until deleted" applies to installations that never changed `response_keep_days`; their existing records stop expiring |
| Detached streams | Every stored stream runs to the end after a disconnect, the console's included |

Defaults chosen in the plan, open to change: offline grants last 90 days; the free-space Alert
fires at 10%.
