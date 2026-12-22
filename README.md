# openWeightGym

Run open-weight models on your own hardware, with a web console, an OpenAI-compatible API, tools
for models over MCP, and voice. One machine or several: a console, and GPU machines that join it.
It is the core of the suite: every app signs in through its issuer and calls models through Turnstile.

## Screenshot

![The console's Settings → Telephone page, with the section menu on the left](docs/assets/voice/telephone-desktop.png)

## What you get


- **A web console** for chat, compare runs, private document collections, workflows, image
  generation, music, sound and speech, with accounts, groups and per-model permissions.
- **One OpenAI-compatible API** in front of every model on every machine. Models load when asked for
  and share graphics cards by measured memory; roles such as `chat:fast` pick a model for you.
- **Benchmarks** with saved evidence and comparisons across machines and models.
- **Tools over MCP** for files and code, on this machine or others, with levels and audit.
- **Voice** in the browser, on the desktop or by phone.
- **Logs** of usage, costs, requests and traces, and **telemetry** for every machine's cards and memory.

## Run it locally

```bash
curl -fsSL https://raw.githubusercontent.com/JPKell/openWeightGym/main/install.sh | bash
```

The installer checks your machine, asks a few questions (Enter takes the defaults), fetches a
prebuilt [llama.cpp](https://github.com/ggml-org/llama.cpp) for your graphics card, and finishes
with the console open. Download a model from the console afterwards (Models → HuggingFace). It needs Linux with systemd
and nothing else installed first: Python comes with it.

To work on the code, use the checks that CI runs: `make help` lists them and `make ci` runs them all
(`uv`, the locked dependencies in `uv.lock`, lint, type check, tests, the API brief and a dependency audit).
`.venv` is the environment a service runs from; the checks use their own, `.venv-ci`.

## Configure it

Settings live in `settings/*.toml` (explained in `settings/examples/` and `settings/defaults/`) and in
Settings in the console; keys live in `keys/`. Nothing secret goes in a settings file. See
[Settings](docs/guide/operations/settings.md) and [Installation](docs/installation.md).

## Deploy it

`owg update; owg restart` is the only deployment route, on the console machine and on every GPU machine.
Check the running source and `/health/ready` afterwards (`owg status`, `owg doctor`).

```bash
owg              # what is running, then a menu
owg status       # programs and addresses
owg logs -f      # follow the logs (one JSON object per line)
owg update       # the latest openWeightGym, settings and data kept
owg doctor       # check everything and say what to fix
owg uninstall    # remove it, choosing what to keep
```

To add a GPU machine, run `owg pair` on the console (or **Settings → Compute nodes → Make a pairing
code**) and run the command it prints on the GPU machine. It joins with a one-time code; no keys to
copy by hand. `./install.sh --system` installs for the whole machine instead.

## Backups and restore

Each machine backs up itself (**Backups** in the console, or the schedule in **Schedules**), and a backup is
checked with `suite-backup-verify`. Keys are not in backups: keep your own copy. See
[Backups](docs/guide/data/backups.md) and [Installation](docs/installation.md#uninstalling).

## Documentation

- [Installation](docs/installation.md): requirements, choices, ports, pairing, system installations,
  `owg`, the engine, uninstalling, unattended installs and troubleshooting.
- [Guide](docs/README.md): using the console, the API, roles, models and where things run.
- [Operations and release log](docs/operations.md): delivery notes, runtime pins and recovery.
- [LoadCoach](docs/loadcoach.md), [voice](docs/voice.md), [benchmarks](benchmarks/README.md),
  [databases](docs/database-storage.md), [plugins](plugins/README.md), [tools](toollocker/README.md).
- [Security](SECURITY.md), [decisions](docs/adr/), [contracts](docs/contracts.md), [changelog](CHANGELOG.md).

## The parts

| Program | Runs on | Does |
|---|---|---|
| WeightRoom | the console | the web console, chat, collections, workflows and benchmarks |
| Turnstile | the console | the way in: keys, accounts, model placement and signed routing to GPU machines |
| LoadCoach | each GPU machine | starts llama-server for each model, schedules requests, shares the cards |
| ToolLocker | the console | the authenticated MCP gateway; tool servers run on their owning hosts |
| Spotter | each GPU machine | telemetry, and the service and power controls it is allowed |
| Voice and voice gateway | GPU machine and console | speech recognition and voices, and the browser, desktop and phone connections |

## Owner

Jordan Kell (JPKell). Part of the jpk.sh suite; the standards are in `galaxy-standards` (see `standards.lock`).
