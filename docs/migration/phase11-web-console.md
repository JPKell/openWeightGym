# The React console (phase 11)

Weight Room's pages moved from Jinja + HTMX to a React app, one page at a time; since wave 6 every page is
React, and the Jinja frame, htmx and the old style sheets and scripts are gone. The owner's
decisions and the page order are in galaxy-standards `audit/openweightgym-phase11-plan.md`.
This file is how the app is built, served and extended.

## Where things are

| Part | Where |
|---|---|
| The app | `web/`: Vite, React 19, TypeScript strict, Tailwind 4 with the suite tokens (layout sizes named in `web/src/layout.css`, no arbitrary values), `@jpkell/ui`, `@jpkell/icons`, `@jpkell/auth-client`, TanStack Query |
| Its pages | `web/src/pages/`, listed by address in `web/src/routes.tsx` |
| The frame | `web/src/shell/`: categories, section rail, account menu, banner, node notices, connection notice, telemetry strip, mobile menu |
| Hooks | `web/src/hooks/address.ts` (state kept in the address) and `polling.ts` (polling that pauses while hidden or while a draft is held) |
| Server side | `weightroom/web_console.py`: `MIGRATED` (addresses the app answers), the page with its nonce and policy, `data_page` (a server-made page's values in a JSON data block: `issuer_page`, `notice_page`), the shell payload, the strip meters |
| Routes | `weightroom/app.py`: `GET /api/v1/shell?path=`, `GET /api/v1/strip/stream`, each page's `/api/v1/…`, each `MIGRATED` address, `/web/assets/*` |

`/api/v1/*` is the console's own API. It answers in the suite's error shape (API-003,
`loadcoach/suite_errors.py`) through `for_api`: 401 `unauthenticated` (the app goes to sign-in),
503 `dependency_unavailable` with `details.dependency` (the app waits and retries), 403 with `details.reason = "csrf"` (the
app fetches a new token and tries once more). It is not for outside apps and is not in the
app-builder brief.

## How a page is served

A `MIGRATED` address answers with `web/dist/index.html`, with a fresh style nonce in place of
`__CSP_NONCE__` and the suite's strict Content-Security-Policy (SECURITY-006): no inline scripts or
style attributes. Every other answer (the API, assets, icons, downloads, a plain-text refusal) gets the
suite's default policy from `suite_app.finish`; a page that sets its own keeps it. Sign-in is phase 10's: the session cookie, `/auth/*`, and the safety token
that `apiFetch` reads from `/auth/session`. A plain form posted from a React page (the Wake button)
carries it as `csrf_token`. Without single sign-on, `/auth/session` answers for the console's own
sign-in with an empty token: no token is checked then, only where the request came from.

Themes: each account's choice in this browser is kept in `weightroom-theme-v2:<identity>`, beside the
suite's `suite-theme:weight-room`. The shell follows the account's choice when it loads and writes every
change to both (`web/src/shell/theme.ts`). A choice saved before the suite themes
(`weightroom-theme-v1:` or `frontdesk-theme-v1:`) moves once by `LEGACY`; an old palette with no suite
theme keeps its light or dark on the site's default theme.

## Moved pages

| Page | Address | React | Its API |
|---|---|---|---|
| Event log | `/log` | `web/src/pages/EventLog.tsx`, `web/src/pages/event-log/` | `GET /api/v1/log` (the result window, the selected event and its trace; `export=csv` or `json`), `GET /api/v1/log/choices` (filter values) |
| General settings | `/settings` | `web/src/pages/Settings.tsx`, `web/src/pages/settings/` | `GET /api/v1/settings` (sections, rows, Model file locations for `file_machine`), `POST /api/v1/settings/{program}` (`values`, `services` or `reset`), `POST /api/v1/settings/model-files` |
| Text chat | `/chat`, `/chat/NUMBER` (`tNUMBER` for a temporary one) | `web/src/pages/Chat.tsx`, `web/src/pages/chat/` | `GET /api/v1/chat` (the rail, offered models and roles, preferred model, Temporary, attachment limits), `POST /api/v1/chat` (start), `GET`/`POST`/`DELETE /api/v1/chat/{ref}` (read with `peek=1`, options or title, delete), `POST /api/v1/chat/{ref}/messages` (`do`: say, again, edit, continue), `POST /api/v1/chat/{ref}/stop`, `GET /api/v1/chat/{ref}/stream` (server-sent events) |
| Apps | `/apps` | `web/src/pages/Apps.tsx` | `GET /api/v1/apps` (rows, counts by state, catalogue problems; needs `manage-settings`) |
| Voice status | `/system/voice/status` | `web/src/pages/VoiceStatus.tsx` | `GET /api/v1/voice/status` (ways in, calls, profiles, latency, recent turns, numbers, facts), `POST /api/v1/voice/calls/{call_id}/end`; both need `manage-settings` |
| Voice desktop app | `/voice/desktop` | `web/src/pages/VoiceDesktop.tsx` | none: the guide is static, the download is `/static/LoadCoach-Voice.zip`; `front-voice` or `superuser` (`REQUIRES` names either as `front-voice\|superuser`) |
| Components | `/system/components` | `web/src/pages/Components.tsx` | `GET /api/v1/components` (nodes with their services, engines and tools, `may_restart`, `control_restarts`; needs `manage-settings`); restarts post to the existing `/machine/services/{name}/restart` through `TwoClickSubmit` |
| Plugin logs | `/plugins/activity` | `web/src/pages/PluginLogs.tsx` | `GET /api/v1/plugins/activity` (the page's own query: records, the inspected record, filters, choices, summary, paging; `export=csv` or `json`); `front-plugins`, `front-manage-plugins` or `see-log` |
| Fingerprints | `/fingerprints` | `web/src/pages/Fingerprints.tsx`, `web/src/pages/fingerprints/archive.ts` | `GET /api/v1/fingerprints` (every archived record on every node the caller may see, and `may_see_log`); the page searches, filters, sorts, pages and exports in the browser, with the rules `fingerprint_views.py` had |
| Status | `/status` (the landing page; `/` goes there) | `web/src/pages/Status.tsx` | `GET /api/v1/status` (lanes with each row's stop, totals, arrival counts, nodes with capacity, loaded models, RAM, lock and drain, `may` for the controls); the controls post to the existing `/control`, `/requests/{id}/stop` and `/requests/unlogged/stop`, which come back with `said` |
| Telemetry | `/telemetry`, `/telemetry/FINGERPRINT` (and `?node=` for a host without one) | `web/src/pages/Telemetry.tsx`, graphs by `web/src/components/LineChart.tsx` | `GET /api/v1/telemetry` (`identity`, `hours`, `until`: hosts, fleet totals, the chosen host with components and uptime, history groups, `poll`, `may_wake`); Wake posts to the existing `/telemetry/nodes/{name}/wake`, which comes back with `said` |
| Alerts | `/alerts` | `web/src/pages/Alerts.tsx` | `GET /api/v1/alerts` (`scope`, `source`, `q`, `page`, `selected`: episodes with instants in UTC, deliveries, investigation with `allowed` steps, timeline, counts, sources, threshold; `format=json` export), needs `manage-settings`; acknowledgement and review post to the existing `/alerts/{id}`, which comes back with `said` |
| Usage | `/usage` | `web/src/pages/Usage.tsx`, bars by `web/src/components/BarChart.tsx`, trend by `LineChart.tsx` | `GET /api/v1/usage` (the page's filters and `timezone`, passed to `/loadcoach/usage`: totals, daily rows, every breakdown, user-by-model rows, choices, mock pricing, `everyone`, `keep_days`); the page prices the report with the rates in its address |
| Reliability | `/reliability` | `web/src/pages/Reliability.tsx` (outcome bars, candidate table, issue requests, evidence dialog in the ui `Modal`) | `GET /api/v1/reliability` (filters, summary, rows, attention, quality, issues, models; `export=csv`), from `/loadcoach/reliability`, `/loadcoach/quality` and `/loadcoach/event-choices` through `weightroom/reliability_views.py`; actions still `POST /reliability` |
| Model requests, one request, one log entry | `/requests`, `/requests/NUMBER`, `/log/NUMBER` | `web/src/pages/Requests.tsx` (filter rail, ledger, trace search, operational metrics, client access), `Request.tsx` (outcome, facts, evidence views, feedback, stop), `LogEntry.tsx` with `web/src/components/AskModel.tsx`, shared types in `web/src/pages/requests/api.ts` | `GET /api/v1/requests` (filters, page, rows, stats, choices, accesses, `observe` trace search and metrics; `export=csv`, `jsonl`, `receipt`), `GET /api/v1/requests/NUMBER` (`summary=1` once for the distribution; `export=metadata`), `GET /api/v1/log/NUMBER`, `POST /api/v1/ask`; shaped by `weightroom/request_views.py`; feedback and stop still post to `/requests/{id}/feedback` and `/requests/{id}/stop` |
| Batches | `/batches` | `web/src/pages/Batches.tsx` (overview, filters, ledger with progress and actions, batch dialog, API guide) | `GET /api/v1/batches` (`q`, `status`, `owner`, `sort`, `limit`, `page`; `export=csv` for every matching batch), shaped by `weightroom/batch_views.py` (`row` gives UTC instants and `may_cancel`, `may_download`, `may_history`); cancellation still posts to `POST /batches`, which now always redirects (`said`, `failed=1`); downloads stay at `/batches/FILE_ID` |
| Responses, one stored response | `/responses`, `/responses/ID` | `web/src/pages/Responses.tsx` (filters, KPIs, ledger, paging), `StoredResponse.tsx` (facts, usage, chain, input and output items, settings) | `GET /api/v1/responses` (`scope`, `user`, `group`, `model`, `status`, `application`, `project`, `conversation`, `operation`, `q`, `since`, `until` as ISO instants, `limit`, `page`), `GET /api/v1/responses/ID` (record, `previous`, `following`, `can_delete`), both in `weightroom/response_views.py`; `?format=json` and `POST /responses/ID` (`do=delete`) unchanged |
| Databases | `/databases` | `web/src/pages/Databases.tsx` (KPIs, node strip, inventory and table details, export and maintenance dialogs, recent operations, diagnostics, store health, migration, discovered files) | `/api/v1/databases/snapshot`, `migrations`, `jobs`, `jobs/ID`, `jobs/ID/download`, `POST jobs/ID/cancel`, `POST export`, `POST preview`, `POST execute` (formerly `/databases/api/…`); the offline migration's Check and preview is `POST /api/v1/databases/migrations/{profile}/preview` (formerly the Jinja `/databases/migrations/{profile}` page), and its Start stays a native post; table details and dumps at `/databases/MACHINE/DB/details` and `/dump`; the migration preview stays a Jinja page posted from the desk |
| Results | `/benchmarks/results` | `web/src/pages/BenchmarkResults.tsx` (family pills, KPIs, heatmap, filters, findings, measurements, leaders), `web/src/pages/benchmarks/format.tsx` | `GET /api/v1/benchmarks/results` (`kind`, `benchmark`, `q`, `baseline`, `evidence`), built from `benchmark_context` (shared with the Jinja Runs, Manage and run pages) by `benchmark_views.results_payload`; the ECharts heatmap is replaced by the coloured score table, since the strict policy refuses ECharts' inline styles |
| Node measurements | `/benchmarks/node-measurements` | `web/src/pages/NodeMeasurements.tsx` (counts, node cards, type and resource pills, Display, sortable matrix, legend), `web/src/pages/benchmarks/RunWorkspace.tsx` (Start a run, Running now, Benchmark queue; shared with Runs in wave 3) | `GET /api/v1/benchmarks/node-measurements` (`kind`, `benchmark`) by `benchmark_views.measurements_payload`/`workspace_payload`; queueing and run controls keep their POSTs to `/benchmarks/node-measurements` and `/benchmarks/control` |
| Compare | `/benchmarks/compare` | `web/src/pages/BenchmarkCompare.tsx` (Choose models, Recorded fingerprints, benchmark choices, Comparison) | `GET /api/v1/benchmarks/compare` (`selection`, `model`, `run`, `bench`, `history_filter`) by `benchmark_views.compare_payload`; repeated names through `setAddressParams` |
| System logs | `/output` | `web/src/pages/SystemLogs.tsx` (filters, overview and Output over time, journal, entry inspector, journal command, `AskModel`) | `GET /api/v1/output` (`node`, `source`, `lines`, `at`, `before`, `after`) by `output_api`; entries from `system_log_views.workspace`; asks through `POST /api/v1/ask`; the view in the address |
| Settings groups | `/settings/requests`, `retention`, `alerts`, `security`, `limits`, `video` | `web/src/pages/Settings.tsx` (General's page, chosen by address through `GROUPS`) with `web/src/pages/settings/Groups.tsx` (Per-node settings, Prune the event log, Notifications, Security); `CredentialForms`, `MachineValues` | `GET /api/v1/settings?page=…` by `general_settings_api` (`nodes`, `prune_days`, `notifications`, `proxy_warning`, `machine_values`); saves through `POST /api/v1/settings/{program}`; credentials, tests and pruning keep their Jinja POSTs |
| Machine configuration | `/settings/machine` | `web/src/pages/MachineSettings.tsx` on `MachineValues` | `GET /api/v1/settings/machine` (`machine`) by `machine_settings_api`; node, `q` and `changed` in the address |
| Settings history | `/settings/history` | `web/src/pages/SettingsHistory.tsx` | `GET`/`POST /api/v1/settings/history` by `settings_history_api` and `settings_transfer`; Export JSON stays `GET /settings/history?export=json` |
| Image settings | `/settings/image` | `web/src/pages/ImageSettings.tsx` | `GET`/`POST /api/v1/settings/image` by `image_settings_api`; gated by `manage-settings` and image services |
| Downloads and credentials | `/settings/downloads` | `web/src/pages/Settings.tsx` with `Downloads` in `settings/Groups.tsx` | `GET /api/v1/settings?page=downloads&machine=` by `general_settings_api`; node saves through `POST /api/v1/settings/{program}` with `node`; credential forms post to `download_views.routes` |
| Compute nodes | `/compute-nodes` | `web/src/pages/ComputeNodes.tsx` with `compute-nodes/Panels.tsx` | `GET /api/v1/compute-nodes` by `compute_nodes_api`; `POST /api/v1/compute-nodes/{gpus,engines,lifecycle,machine-key,pair}`; node settings through `POST /api/v1/settings/{program}` with `node` |
| Users and Groups | `/users`, `/users/NAME`, `/groups`, `/groups/NAME` | `web/src/pages/Users.tsx`, `Groups.tsx` with `users/Account.tsx`, `users/Policy.tsx`, `users/Parts.tsx` | `GET /api/v1/users` (`users_api`), `/api/v1/groups` (`groups_api`); `POST /api/v1/users`, `/api/v1/users/NAME`, `/api/v1/groups`, `/api/v1/groups/NAME`; the `ACCOUNT` and `GROUP` address patterns |
| Spending allowances | `/allowances` | `web/src/pages/Allowances.tsx`; the settings sections shared with Settings in `settings/Sections.tsx` | `GET /api/v1/allowances` and `POST /api/v1/allowances` (`allowances_api`); settings saves through `POST /api/v1/settings/{program}` |
| Tools | `/tools` | `web/src/pages/Tools.tsx`; `components/ToolArguments.tsx` (for Tool chat too) | `GET`/`POST /api/v1/tools` (`tools_api`), `POST /api/v1/tools/message` (`tools_message_api`, replaces `/tools/message`), `POST /api/v1/tools/remotes` (replaces `/tools/remotes[/NAME]`); the web search key keeps its form post |
| Plugins | `/plugins`, `/plugins/NAME`, `/plugins/NAME/instances/INSTANCE` (`new` for a new one) | `web/src/pages/Plugins.tsx` | `GET /api/v1/plugins`, `GET`/`POST /api/v1/plugins/NAME`, `GET`/`POST /api/v1/plugins/NAME/instances/INSTANCE` in `weightroom/plugin_pages.py`; the `PLUGIN` address pattern and `web_console.requirement`; the installer download stays a server route |
| Audio settings | `/system/audio` | `web/src/pages/AudioSettings.tsx` | `GET /api/v1/system/audio` in `soundroom/ui.py`; saves through `POST /api/v1/settings/weightroom` |
| Voice settings | `/system/voice` (`profile`, `machine`) | `web/src/pages/VoiceSettings.tsx`, `web/src/pages/voice/VoiceTabs.tsx` | `GET /api/v1/system/voice`, `POST /api/v1/system/voice/preview` and `/regenerate` in `weightroom/app.py`; saves through `POST /api/v1/settings/voice` (with `node`) and `/voice-gateway`; recordings stay `GET /system/voice/recordings` |
| Telephone | `/system/voice/telephone` (`number`: a number, `setup` or `tools`) | `web/src/pages/Telephone.tsx`, `web/src/pages/voice/VoiceChoice.tsx` | `GET`/`POST /api/v1/system/voice/telephone` (`{action, …}`) in `weightroom/app.py`, passing the gateway's `/admin/telephone` |
| Schedules | `/schedules` (`view`, `new`, `find`, `status`, `function`, `page`) | `web/src/pages/Schedules.tsx` | `GET`/`POST /api/v1/schedules`, `GET /api/v1/schedules/timing`, `POST /api/v1/schedules/{id}` (`{do: save, pause, resume or delete}`) in `weightroom/app.py` |
| Backups | `/backups` (`node`), `/backups/ID?node=` | `web/src/pages/Backups.tsx`, `web/src/pages/BackupPreview.tsx` | `GET`/`POST /api/v1/backups` (`{nodes}`), `POST /api/v1/backups/retention`, `GET /api/v1/backups/{id}?node=` in `weightroom/app.py` |
| Cloud APIs | `/cloud-apis` (`account`, `section`, `find`, `state`, `open`, `offers`) | `web/src/pages/CloudApis.tsx` | `GET`/`POST /api/v1/cloud-apis` (`{do, name, …}`), `GET /api/v1/cloud-apis/{name}/models` in `weightroom/app.py` |
| Roles | `/roles` (`role`) | `web/src/pages/Roles.tsx` | `GET`/`POST /api/v1/roles` (`{do, name, models, …}`) in `weightroom/app.py` |
| Models | `/models` (`kind`, `node`, `search`, `status`, `sort`, `install`, `add_to`, `file`, `said`) | `web/src/pages/Models.tsx` | `GET`/`POST /api/v1/models`, `GET /api/v1/models/editor`, `POST /api/v1/models/measure`, `POST /api/v1/model-installations/{id}/retry` in `weightroom/app.py` |
| Model configuration | `/models/NAME` (`node`, `benchmark`, `said`, `failed`) | `web/src/pages/ModelConfiguration.tsx`, `web/src/pages/model-configuration/` | `GET`/`POST /api/v1/models/{name}?node=` (`part=state`; `{do, form}`) in `weightroom/app.py` |
| Audio models | `/models/audio` (`node`, `model`, `new`) | `web/src/pages/AudioModels.tsx`, `web/src/pages/audio-models/studio.ts` | `GET /api/v1/audio-models` in `soundroom/ui.py`, with `GET`/`POST /soundroom-models?node=`, `GET /soundroom-installations` and `GET /model-files` |
| Images and Video models | `/models/images`, `/models/images/workflows`, `/models/video` (`model`, `model_node`, `node`, `workflow`, `new`, `file`) | `web/src/pages/MediaModels.tsx`, `web/src/pages/media-models/` (`Setup.tsx`, `Editor.tsx`, `FileSelect.tsx`, `setup.ts`, `workflows.ts`, `profiles.ts`) | `GET /api/v1/media-models?kind=` in `mirrorwall/ui.py`, with `GET`/`POST /mirrorwall-models?node=` and `/video-models?node=` (and their `rename`, `check`), `GET /model-files`, the workflow presets and `POST /video-api/jobs` |
| Files and a file | `/files` (`type`, `machine`, `search`, `from`, `sort`), `/file` (`path`) | `web/src/pages/Files.tsx`, `web/src/pages/FilePage.tsx`, `web/src/pages/files/api.ts`, `web/src/components/Downloads.tsx` | `GET`/`POST /api/v1/files`, `GET`/`POST /api/v1/file` and `GET`/`POST /api/v1/downloads` in `weightroom/app.py`, over `/turnstile/artifacts/files` and the artifact routes |
| Dry fit | `/dry-fit` (`machine`) | `web/src/pages/DryFit.tsx`, `web/src/pages/dry-fit/` (`Loadouts.tsx`, `plan.ts`) | `GET`/`POST /api/v1/dry-fit` and `GET /api/v1/dry-fit/roles` in `weightroom/app.py`, over `/turnstile/models`, the node's control status and `/turnstile/machines/{name}/control/loadouts` |
| Hugging Face and Civitai | `/hub` (`q`, `kind`, `sort`, `direction`, `cursor`, `repository`), `/civitai` (`q`, `kind`, `base`, `format`) | `web/src/pages/Hub.tsx`, `web/src/pages/Civitai.tsx`, `web/src/pages/discovery/parts.tsx` | `GET`/`POST /api/v1/hub` in `weightroom/app.py`; `GET /api/v1/civitai` and `GET`/`POST /mirrorwall-discovery` in `mirrorwall/ui.py`; `GET`/`POST /api/v1/downloads` |
| Benchmark Runs | `/benchmarks/runs` (`benchmark`, `pick_model`, `pick_node`, `q`, `history_node`, `outcome`, `per_page`, `page`, `said`) | `web/src/pages/BenchmarkRuns.tsx`, `web/src/pages/benchmarks/RunWorkspace.tsx` | `GET /api/v1/benchmarks/runs` (`benchmarks_api`, `benchmark_views.runs_payload`) in `weightroom/app.py`; `POST /benchmarks/runs` and `POST /benchmarks/control` forms |
| A benchmark run | `/benchmarks/run/ID` (`baseline`, `find`, `outcome`, `budget`, `columns`, `order`; `#sample-N`) | `web/src/pages/BenchmarkRun.tsx`, `web/src/pages/benchmark-run/run.ts` | `GET /api/v1/benchmarks/run/{number}` (`benchmark_run_api`, `benchmark_views.run_payload`) in `weightroom/app.py` |
| Manage benchmarks | `/benchmarks/manage` (`benchmark`) | `web/src/pages/BenchmarkManage.tsx` | `GET`/`POST /api/v1/benchmarks/manage` (`benchmarks_api`, `benchmark_manage_api`, `benchmark_views.manage_payload`) in `weightroom/app.py` |
| Collections | `/collections` (`q`, `state`, `new`), `/collections/ID`, `/collections/ID/sources/CHUNK` | `web/src/pages/Collections.tsx` | `GET`/`POST /api/v1/collections`, `/api/v1/collections/{collection}`, `GET /api/v1/collections/{collection}/sources/{chunk}` in `weightroom/app.py` |
| Workflows | `/workflows` (`q`, `state`, `new`, `collection`), `/workflows/ID` | `web/src/pages/Workflows.tsx` | `GET`/`POST /api/v1/workflows`, `/api/v1/workflows/{workflow}` in `weightroom/app.py` |
| Tool chat | `/chat/tools`, `/chat/tools/NUMBER` | `web/src/pages/ToolChat.tsx` | `GET /api/v1/chat/tools`, `POST /api/v1/chat/tools`, `GET`/`POST /api/v1/chat/tools/{operation}` (`tools`, `NUMBER`, `NUMBER/actions`) in `weightroom/app.py` |
| Classifier | `/chat/classifier` (`model`, `node`) | `web/src/pages/Classifier.tsx` | `GET /api/v1/chat/classifier/models`, `POST /api/v1/chat/classifier/run`, `…/starter`, `…/install-starters` in `weightroom/classifier_views.py` |
| Image generation | `/chat/images` (`view`) | `web/src/pages/ImageStudio.tsx`, `web/src/pages/images/`, `web/src/components/ComparisonGrid.tsx` | `/mirrorwall-api/state`, `…/assets…`, `…/jobs…`, `…/presets` in `mirrorwall/ui.py` and `mirrorwall/front.py` |
| Image extraction | `/chat/extraction` | `web/src/pages/Extraction.tsx`, `web/src/pages/extraction/api.ts` | `/chat/extraction/api/{models,assets,jobs,presets}…` in `weightroom/extraction_views.py` (models also carry `max_mib`) |
| Video generation | `/chat/video` | `web/src/pages/VideoStudio.tsx`, `web/src/pages/video/api.ts` | `/video-api/state` (also `samplers`, `schedulers`), `…/jobs…`, `…/assets…` in `mirrorwall/ui.py` |
| Transcribe | `/chat/transcribe` | `web/src/pages/Transcribe.tsx`, `web/src/pages/audio/api.ts` | `/soundroom-api/state` (also `defaults`, `upload_mib`), `…/assets`, `…/transcribe` in `soundroom/ui.py` |
| Music, Sounds and Voice generation | `/chat/music`, `/chat/sounds`, `/chat/speech` | `web/src/pages/AudioStudio.tsx`, `web/src/pages/audio/studio.ts`, `audio/Player.tsx`, `audio/Voices.tsx` | `/soundroom-api/state` (also `defaults`, `upload_mib`), `…/jobs`, `…/assets`, `…/voices`, `…/lyrics`, `…/transcribe` in `soundroom/ui.py` |
| Voice chat | `/voice` | `web/src/pages/VoiceChat.tsx`, `web/src/pages/voice/settings.ts`, `voice/call.ts` | `/voice/browser/config`, `/voice/browser/sessions`, `/voice/browser/sessions/{id}/stream` in `weightroom/app.py` |
| Sampler comparison | `/models/images/samplers` | `web/src/pages/SamplerComparison.tsx`, `web/src/pages/images/References.tsx`, `components/ComparisonGrid.tsx` | `/mirrorwall-api/state` (also `comparison_images`), `…/jobs`, `…/jobs/{id}/lines`, `…/comparisons`, `…/assets` in `mirrorwall/front.py` |
| Image workflows | `/models/image-workflows` | `web/src/pages/ImageWorkflows.tsx`, `web/src/pages/image-workflows/Editor.tsx`, `image-workflows/graph.ts` | `/mirrorwall-api/graphs` (also `graphs/{id}`, `…/publish`, `…/run`, `graphs/draft/run`), `/mirrorwall-api/graph-runs/{id}` (and `…/stop`), `…/workflows`, `…/assets?kind=reference` in `mirrorwall/front.py` |
| Docs | `/docs`, `/docs/{section}`, `/docs/{section}/{topic}`, `/docs/ask`, `/docs/gaps` | `web/src/pages/Docs.tsx`, `web/src/pages/DocsHelp.tsx`, `web/src/pages/docs/Library.tsx`, `docs/api.ts`, `docs/article.css` | `/api/v1/docs` (also `/{section}`, `/{section}/{topic}`; `q`, `scope`, `module`) in `weightroom/docs_views.py` `documentation_api`; `/api/v1/docs/ask` (GET status, POST streamed answer), `/api/v1/docs/gaps` in `weightroom/docs_help.py`; articles stay server-rendered (`docs_article.html`) |
| My account | `/account`, `/account/keys`, `/account/appearance`, `/account/workspace`, `/account/privacy`, `/account/logs`, `/account/audio` | `web/src/pages/account/Account.tsx`, `account/Preferences.tsx`, `account/Logs.tsx`, `account/Desk.tsx`, `account/api.ts`; shared `web/src/components/Deliveries.tsx` | `GET /api/v1/account`, `POST /api/v1/account` (`do`), `GET /api/v1/account/logs` in `weightroom/app.py`; `GET /api/v1/account/{appearance,workspace,privacy}`, `POST /api/v1/account/preferences/{section}`, `/api/v1/account/images`, `/api/v1/account/notices/read` in `weightroom/account_views.py`; audio over `/soundroom-api/`; the shell's `preferences` carry text size and motion |
| Issuer pages (signed out) | `/sign-in`, the issuer's `/oauth/authorize` (its own sign-in form and consent), `/oauth/sign-in`, `/oauth/consent`, `/oauth/end-session` (Signed out), its errors (Sign-in problem); `/` redirects to Status | `web/src/issuer/Issuer.tsx`, chosen in `web/src/main.tsx` by the page's `#owg-issuer` data block, without the console's frame or session | `issuer_view` in `weightroom/app.py` (called with the old template names by `sign_in_page`, `sign_in` and `weightroom/sso_views.py`), `web_console.issuer_page` and `ISSUER_POLICY` (the strict policy without `form-action`, since the forms' answers redirect to the app); the forms stay native posts to the same handlers |
| Notices | any address that answers not found, refused or failed (`refused.html`), or whose service is not answering (`off.html`) | `Notice` in `web/src/issuer/Issuer.tsx`, inside the console's frame (`ConsoleShell`) for someone signed in and alone otherwise (`web/src/main.tsx`) | `notice_view` in `weightroom/app.py` (`page()` keeps the old template names for the handlers), `web_console.notice_page` with the full strict policy; a server error carries its request ID (`x-request-id`) |

A moved page reads the address the Jinja page did, so links from other pages (`/log?trace=…`,
`/log?selected=…`) and old bookmarks open the same view. Its API reads that same query string.
Parts it needed that `@jpkell/ui` lacks are in `web/src/components/` (decision P5), to promote with
the next ui release: `NativeSelect` (grouped options and an empty "All" choice), `Labelled` (Field's
label for a control that keeps its own id), `ButtonLink`, `ViewLink` and `Pills` (links that change
the view in place), `SessionForm` (a plain form posted to a Jinja handler with the safety token),
`TwoClickSubmit` (such a form whose button asks once more), `TwoClickButton` (a button that asks once
more before it calls the page, as `confirm_two` did), and `DisclosureCard` (a Card that folds away). A page that needs an ability names it in `web_console.REQUIRES`, so someone without it gets the
shared Access denied page, as on the Jinja page.

General settings is the editor pattern: a draft per field (`program:name`), kept across refetches and
in other sections until that section is saved; only changed fields are sent; the field a service
refuses gets its message (`details.fields`); filters live in the address; native limits (`min`,
`max`, `step`) are checked before anything is sent. The settings pages still on Jinja (wave 3) post
to the same handlers, which share their checks with the API.
Text chat is the streaming pattern. The chat API passes the conversation service's own bodies through
(`weightroom/conversations.py`), with its refusals in the suite's shape; its stream is the service's
stream unchanged, JSON with all of the answer so far at each step and `event: done` when it is kept.
The page follows it with `EventSource` while the conversation says an answer is `pending`, keeps the
reader at the end only when they were there, and reads the conversation again (`peek=1`, so it keeps its
place in the rail) on `done`. Markdown is made in the browser by `@jpkell/ui` `Markdown` (GitHub-flavoured,
sanitised, no raw HTML), so each step is sent as text. Moving between conversations changes the address
in place (Back and Forward follow); each conversation keeps its unsent message, model and options while
others are open, and options are saved to the conversation a moment after they change. A page that
changes its own path keeps the shell's query by naming `SHELL_PATH` (`web/src/shell/path.ts`).
The Markdown renderer sits in `@jpkell/ui`'s `data` module with Badge and the other data parts, so it is
in the console's main bundle; splitting Text chat into its own chunk saved only 30 kB. A separate
`Markdown` module is a note for the next ui release.
Times are shown in the account's zone, clock and date style (`web/src/time.ts`, from the shell's
`preferences`).

Each moved page's browser tests drive the built app (`web/dist`); they are skipped when it is not
built. `/web/shell`, the empty frame used to check wave 0, went when Event log moved.

## Building

The image builds the app in its `web` stage (`Dockerfile`), so `owg update; owg restart` deploys it
like everything else. The `@jpkell` packages come from GitHub's npm registry, which needs a token
that may read packages. `owg update` passes `NODE_AUTH_TOKEN` to the build as a compose secret
(never a layer or an argument) and, when it is not set, takes it from `gh auth token`; without
either it stops before building and says so.

Locally:

```bash
cd web
NODE_AUTH_TOKEN="$(gh auth token)" npm ci   # never a token on the command line
npm run lint && npm test && npm run build
npm run dev                                 # with Weight Room on :8440; Vite forwards the rest
```

`make web` runs the same checks and `make ci` includes it. CI's `web` job uses the
`SUITE_NPM_TOKEN` repository secret.

## Moving a page

The definition of done is in the phase 11 plan. In short, in one commit: the `/api/v1/<page>`
endpoints (from the page's `*_views.py` presentation), the page in `web/src/pages/` and its entry
in `routes.tsx`, the address in `MIGRATED`, tests (pytest, vitest, Playwright against the phase 0
baseline), and the Jinja template, its CSS/JS, fragments and proposal files deleted. Components
`@jpkell/ui` lacks are built in `web/src/` first and promoted to the package later (decision P5).
