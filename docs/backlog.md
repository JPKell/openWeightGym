# Backlog

Everything planned, proposed or found but not done, in one place. Gathered on 2026-12-13 from
the plan documents, the agent status ledger, the usability and walkthrough checklists, and the
browser QA audit of 2026-11-15 to 2026-11-24 (`qa/`, ignored locally). Plans that were finished
have been removed; [Retired documents](#retired-documents) says how to read them.

Nothing here is approved work. Before starting an item, check it still reproduces against the
current code, agree its scope with the owner, then remove it from this page when it ships.
Milestones and delivery history stay in [agent status](agent-status.md).

## Worth thinking about

My picks for what to add next, with the reason for each.

| Item | Why now |
|---|---|
| [Single sign-on phase 3](single-sign-on-plan.md#phase-3-off-the-shelf-apps-alerts-hardening): security review against RFC 9700, signing-key rotation, Alerts for repeated refusals and refresh-token reuse | `auth.jpk.sh` is public and more apps now depend on it. The review and Alerts protect what is already live. |
| [Single sign-on phase 2](single-sign-on-plan.md#phase-2-permissions-keep-me-signed-in-invites): app abilities, claim rules, "keep me signed in", invite links | The landing page and app list are in place. Invites and "keep me signed in" are what people meet next. |
| `/v1/moderations`, routed to a permitted Classifier model (Llama Guard, ShieldGemma) | Held in 2026-11 because everyone had an account. Apps built on OWG may now face people without one. |
| Clean reinstall acceptance | Planned "near application completion". The installer has changed a lot since its acceptance contract was written in [application sweep](application-sweep-2026-10-20.md#clean-install-acceptance). |
| QA-105: a T5 text encoder is shown as a chat model | Small, contained fix. It is the one open finding from the browser QA. |
| Image workflow cluster: link stages to their model requests, preview composed prompts, show tile counts, upload a reference beside run inputs, local bindings for samples | Five QA proposals on one page. Together they make test runs explainable. |
| [Advanced workflows phase 6](advanced-workflow-plan.md): video graphs (Video sampler, Last frame, Wan two-expert and clip-extension samples) | Marked "next" when phase 5 shipped on 2026-11-17, and never started. |
| [Kubernetes](kubernetes-plan.md): go or no-go | Proposed 2026-12-11; nothing is built. A decision keeps it from sitting half-open. |

## Open in active plans

- **Single sign-on** ([plan](single-sign-on-plan.md)). Phase 1 is live. Phase 2 is permissions,
  "keep me signed in" and invites; phase 3 is off-the-shelf apps (Gitea), Alerts and hardening.
- **App integration** ([plan](app-integration-plan.md), milestone 167 in
  [agent status](agent-status.md#milestones)). Deployed 2026-12-12. Still open: the overnight
  offline-refresh probe (scheduled 2026-12-13 06:00 Pacific) and handing the brief to the Chat
  app agent once it has a destination.
- **Kubernetes** ([plan](kubernetes-plan.md)). Proposed; nothing implemented.

## Open from finished work

| Area | Open item |
|---|---|
| Realtime voice | Whether the chat model may co-reside with the voice models on jpk-main. Left for an owner decision on 2026-12-01. |
| Hosted classifier | A live TypeSafe/Featherless classifier request, waiting on a configured provider key. |
| Image generation | Owner visual quality review; native klein 4B qualification; partial-image streaming (decision R11, never scoped). |
| Video generation | WAN 2.2 S2V (audio-driven) and audio/video references are deferred (decision V6); `sd-cli` supports them, `vid_gen` does not. Seven qualification targets need weights that are not installed. |
| Audio | A streaming recognizer for live partial transcripts (decision A40: `nemotron_asr` streaming, `vibevoice_asr_streaming` or `voxtral_realtime`). Spoken chat has not been tried by a person. |
| Second GPU host | C11: qualify a second physical GPU host once one is supplied: network loss, ownership, recovery, streaming, cancellation and accounting. Renting one needs separate scope. |
| Organization identity | C12: OIDC group mapping, recovery-admin access, upgrade/restore/rollback and offline install, only for a concrete need. Keep SQLite-only operation. |
| Benchmarks | Image and audio benchmarks are very low priority (owner, 2026-10-26). Consider task-specific evaluations only if chosen. |
| Logging setting | Controls over reliability monitoring (from the walkthrough's "possible future settings"). |

## Browser QA proposals

From `qa/improvements.md` (2026-11-23). Four of the 31 were built; these 27 remain. Impact and
effort are as the audit rated them (S small, M medium).

| Page | Proposal | Impact · effort |
|---|---|---|
| Image workflows | Give users with limited access an actionable empty state | Low · S |
| Image workflows | Upload a private reference beside the run inputs | Medium · M |
| Image workflows | Offer local model bindings for workflow samples | Medium · M |
| Image workflows | Show tile counts in workflow execution | Medium · M |
| Image workflows | Link workflow stages to their model requests | Medium · M |
| Image workflows | Preview composed prompts before a test run | Medium · M |
| Image workflows | Distinguish current and historical publication | — |
| Image generation | Label workflow images by their output, not "Generated image" | Medium · S |
| Image extraction | Distinguish saving a new preset from updating one | Medium · S |
| Classifier | Identify the source of the developer examples | Medium · S |
| Stored Responses | Explain how stored Responses appear | Low · S |
| Schedules | Explain invalid timing in plain language | Low · S |
| Voice desktop | Link setup directly to API keys | Low · S |
| Benchmark results | Fit narrow classifier score tables to their columns | Medium · S |
| Workflows | Group prompt versions and distinguish current choices | Medium · M |
| Model requests | Label trace search and operational metrics scopes separately | Medium · S |
| Reliability | Offer an explicit Direct requests role filter | Medium · S |
| Telemetry | Export the selected host's history | Medium · M |
| System logs | Show pending log-analysis progress and request controls | Medium · M |
| Image models | Explain LoRA name rules and a blank strength | — |
| Sampler comparison | Offer a small pilot selection | Medium · S |
| Files | Keep the file library ahead of completed transfer history | Medium · S |
| Files | Undo unsaved file-matrix changes | Medium · S |
| Audio models | Check speech task compatibility against the installed checkpoint | Medium · M |
| Civitai search | Explain whitespace-only searches | Low · S |
| Models | Keep model details reachable without JavaScript | Low · S |
| Roles | Explain role evidence refresh failures | Medium · S |

The one open finding, QA-105, is in [Worth thinking about](#worth-thinking-about). Every other
finding (QA-001 to QA-110) is recorded as fixed.

## Pages not yet walked through

From the owner's page-by-page walkthrough checklist (formerly `app-walkthrough.md`). Every other
page was ticked.

- **System:** Voice, Alerts, Database migration preview, Restore preview.
- **Settings:** Compute nodes, Users and a user's page, Groups and a group's page, Spending
  allowances, Tools, Plugins (list, plugin page, new instance, instance), Voice, Audio, Image,
  General.
- **My account:** Sign in.

## Conditional maintenance candidates

Do these only if the problem is reproduced and the item is chosen. Moved here from agent status.

| Area | Candidate |
|---|---|
| Scheduling/admission | Per-card controls, fairness, compatible spare capacity, bounded stuck work/drains and fresher memory sampling; preserve active work/holds. |
| Request observation | Expand bounded live peek/retained output only when current limits obstruct diagnosis. |
| Audit/capture | Independent chain anchoring; bounded sensitive buffering; agreed encryption/retention; deduplication and failed-final-write handling without claiming delivery was undone. |
| Keys/sessions | Last-use/expiry, durable guessing/replay limits, session revocation/lifetime, password rules, authenticator QR/recovery codes. |
| Store concurrency | Offload measured DB/password stalls and detect concurrent model-edit conflicts. |
| Tool access/discovery | Schema-change approval, private environment references, permission-scoped find/call discovery when catalog size warrants it. Shell execution needs an isolation contract; web tools use approved external packages. |
| Tool execution | Safe concurrency, bounded streaming, client batch compatibility, cancellation and known-outcome retries; visible startup state and bounded authenticated web-chat calls. |
| Model files | Recursive/orphan discovery, cancellable atomic cross-drive moves, multipart/projector association, descriptions/manual overrides and reload-now; trash requires revisiting permanent deletion. |
| Downloads | Pagination/branches, collision-safe paths, shared-drive reservations, cancellable hashing, failure/rate reporting and optional model creation. |
| Measurements/fingerprints | Unlike-device measurements, CLI calibration, explicit calibration progress, optional pre-admission hashing and agreed same-size/same-date detection costs. |
| Adapters/projectors | Manual association when metadata fails, clearer shared-server ownership, consistent missing-projector errors; qualify concurrency/CUDA-graphs changes. External training requires scope. |
| Batches | Interrupted-state clarity, bounded parallelism/window, effect-aware retries, blocked-work wake policy and optional P5 completion notices. |
| Providers | Required native formats, endpoint/key preflight, hosted benchmark provenance, CLI management, pricing and hard reservations. |
| Roles | Explicit hosted capabilities, two-role comparison, CLI management; explainable capability/context-first auto choice and bounded busy-role policies without another scheduler. |
| Console | Partial outage results, accessible chart equivalents and fuller retained reasoning/output when justified. |
| Accounts/groups | Rename/copy groups, model-reference validation and clearer effective abilities; page-access audit requires a privacy/retention decision. |
| Diagnostics | Configurable failure retention, better service/time context, prompt limits, GPU failure snapshots and journal-wide search. |
| Chat | Office/OCR, folders/tags/export, syntax/formulas/diagrams, branching and hosted reasoning controls; preserve selection/streaming and bound temporary resources/readiness. |
| Settings | Field-level safety, control node restart controls, reset propagation/follower delay and unavailable/prior values. |
| Spotter/power | Activity/burst detection, drain/action accuracy, service/polkit recovery, peaks/other GPUs and private HTTPS; physical transitions require renewed authorization. |
| Turnstile | Service-down waits, cancellation during wake waits, private HTTPS and interruption-aware deployment. |
| No-log | Visible safe controls; anonymous usage requires explicit policy change and must preserve no retained evidence. |
| App sessions | App-specific concurrency/priority/budget without bypassing user restrictions or guessing limits. |
| Plugin portability | Native Windows/macOS installers only if needed; qualify reasoning events only where the adapter exposes them. |
| C04 case imports | Label standard-task subsets; keep imports data-only and historical versions immutable. |
| C05 model setup | Additional coexistence/eviction cost controls require measured avoidable reloads; never override admission, active work or holds. |
| C07 allowances | Hard ceilings require defined retry/cancellation/missing-usage/reservation/app-budget policies; current allowances remain soft. |
| C08 collections | Sharing, OCR, embedder prefixes and larger vector stores need selected scope; preserve caller-authenticated inference. |
| C10 workflows | General editing, external research/tool effects, shared prompts and model rebinding need selected scope; keep native-agent sessions independent. |

## Optional voice extensions

- **C06:** recognition alternatives, speech chunking or stricter latency against the
  [accepted baseline](voice.md#h1-owner-latency-acceptance--2026-10-16); retain generated/device checks.
- An approval UI before broader Hermes tools; runs that need approval currently stop.
- Optional telephone mode selection. A change mid-session must cancel the old owner, clear
  playback, close its history and start and announce a new permitted session; never silently mix
  modes or history.
- WebRTC network transport, only for a concrete need. Local echo cancellation is not network
  transport. Keep bounded queues, ordering, cancellation and signed, authenticated ingress.

## Retired documents

These were finished, and their open items are above. Read any of them with
`git show 177d12a5:<path>`.

| Path | What it was |
|---|---|
| `makeBetter.md` | Console usability V1–V16 (milestone 164), all done |
| `app-walkthrough.md` | Owner's page-by-page walkthrough checklist |
| `docs/agent-walkthrough.md` | How an agent tests each walkthrough page |
| `docs/user_notes.md` | Empty |
| `docs/decision-model-plan.md` | Classifier models and routing |
| `docs/documentation-plan.md` | The Docs library, M1–M5 |
| `docs/image-extraction-plan.md` | Image extraction desk and APIs |
| `docs/image-generation-plan.md` | Mirror Wall image generation |
| `docs/observability-work-plan.md` | Observability and traceability (milestone 151) |
| `docs/openai-api-plan.md`, `docs/openai-api-work.md`, `docs/openai-tools-work.md` | OpenAI-compatible Responses, batches and tools |
| `docs/realtime-voice-plan.md` | Public realtime voice API (milestone 165) |
| `docs/settings-plan.md` | Settings catalogue, pages and missing settings |
| `docs/soundroom-plan.md` | SoundRoom audio (milestone 154) |
| `docs/video-generation-plan.md` | Video generation |
| `docs/voice-telephone-plan.md` | Telephone voice and Voice status |

Kept because code or scripts still point to them: [peer nodes](peer-nodes-plan.md) (setting
renames and migrations), [advanced workflows](advanced-workflow-plan.md) (graph rules) and
[model and image settings](model-image-settings-plan.md) (read by the Dry fit preview).
