"""LoadCoach's settings: reading the configuration file and refusing one that makes no sense.

Everything else is handed a `Config` and never reads the file itself.
"""

from __future__ import annotations

import logging
import os
import re
import sys
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

from db import DatabaseConfigurationError, DatabaseRegistry, DatabaseSource
from loadcoach.models import check_model, check_order, effective
from loadcoach.log import LEGACY
from loadcoach.devices import discover
from loadcoach.gpu_type import is_integrated
from engines import checked_installations
from loadcoach.settings import changed_for, comments, laid_over
from loadcoach.setting_names import current_names
from loadcoach.setting_catalog import validate_values, default_for

@dataclass
class Config:
    """Everything LoadCoach is told. One TOML file, one key per field.

    A few settings can be changed from the site while LoadCoach runs. Those are set on this one
    object, which everything holds, so a change is seen everywhere at once. See settings.py.
    """

    # The models written in the file. They are only where the models start from: the first time
    # LoadCoach runs they are taken over into the database, and from then on that is where models
    # are kept and changed. See models.py.
    models: dict[str, dict] = field(default_factory=dict)  # name -> {"flags": ..., "gpus": ...}
    model_defaults: dict = field(default_factory=dict)  # flags every model gets unless it sets its own
    # The places model files are kept: a name for each, and its folder. Left empty, the folders
    # that the models already added are in, each named by its own path.
    places: dict[str, str] = field(default_factory=dict)
    models_folder: str = ""  # this node's model storage: its llm, adapters, projectors, image and audio folders replace [places]
    models_storage_folder: str = ""  # retired second root; when set, its folders are ordinary places beside models_folder's
    # Where this node sees the Storage machine's model storage, such as a NAS mounted on both: copies from Storage are made from here.
    storage_mount: str = ""
    downloads_at_once: int = default_for("loadcoach", "downloads_at_once")
    hub_token_file: str = ""  # the file that holds the token of an account at Hugging Face, for repositories not open to all. Empty for none
    civitai_token_file: str = ""  # optional private Civitai download token; server-side file, never browser content
    gpus: tuple[str, ...] = ()  # the node's physical GPU inventory; independent of engine installation
    disabled_gpus: list[str] = field(default_factory=list)  # detected cards excluded under Compute nodes
    engine_gpus: dict[str, list[str]] = field(default_factory=dict)  # absent engine: all compatible enabled cards; []: CPU only
    gpu_details: list[dict] = field(default_factory=list)  # descriptions from device discovery
    machine_key_file: str = ""  # the key compute shares with the control node: turnstile signs what it sends on with it. Empty: only this machine may ask, as anyone
    machine_name: str = LEGACY  # the stable name this instance uses when it sends logs and asks control node for accounts
    former_machine_name: str = ""  # pre-peer name retained for historical links and stored references
    front: str = ""  # turnstile's address, such as http://192.168.1.10:8442, which compute asks for the accounts
    toollocker_runs_on_front: bool = False  # ToolLocker runs on the control node: this node refuses its settings and reports. Formerly front_toollocker
    database: DatabaseSource = ":memory:"  # resolved core store; a path remains accepted for compatibility
    databases: dict = field(default_factory=dict)  # named stores and logical bindings
    token_file: str = ""  # where a running LoadCoach leaves a token for the `loadcoach` command
    keep_days: float = 90  # how long event log entries are kept; 0 keeps them for ever
    batch_keep_days: float = 7  # days after a batch has ended that its files are kept: what was handed in, and the answers. 0 keeps them for ever
    keep_text: int = 50  # how many of the latest requests are kept in full, with what was sent and what came back; 0 keeps none
    unlogged: bool = False  # True lets those with the ability "unlogged" send a request that leaves nothing behind
    host: str = "127.0.0.1"
    port: int = 8442
    plain_hosts: tuple[str, ...] = ()  # the addresses plain HTTP listens on; empty: `host` alone
    tls_host: str = ""  # the address LoadCoach also serves TLS on, at `port`, for the control node (this node's LAN address); empty: none
    tls_cert_dir: str = ""  # this node's cert.pem, key.pem (made here) and ca.pem (the suite root, put here once); the control node issues cert.pem
    tls_client_names: tuple[str, ...] = ("turnstile.suite.internal",)  # certificate names let in over TLS: the control node's Turnstile
    front_tls_name: str = "turnstile.suite.internal"  # the name the control node's certificate must carry when `front` is https
    llama_server: str = "llama-server"  # compatibility alias for engines.llama_cpp.executable
    engines: dict = field(default_factory=dict)  # per-node engine enablement and executable paths
    nvidia_smi: str = "nvidia-smi"  # the program that says what each card holds and what each process uses of it
    card_margin: int = 1024  # MiB of each card that are kept free, on top of what the models on it measured
    model_idle_minutes: float = 0  # optional minimum idle time before making room; 0 replaces idle models immediately
    auto_qualify: bool = True  # re-qualify image/video models left stale by a runtime change, only while idle
    host_ram_headroom_mib: int = 512  # reserve host RAM; systemd memory ceilings still apply
    host_ram_limit_mib: int = 0  # optional CPU-model RAM budget; 0 uses host/service limits
    gpu_host_ram_mib: int = 512  # host RAM charged to each GPU model process (CUDA context, buffers) beside its cards
    disable_ram_offload: bool = True  # disable CUDA unified-memory spill for GPU model servers
    cpu_idle_minutes: float = 15  # unload idle CPU models; 0 disables the timer
    load_timeout: int = 300
    max_wait: int = 600
    max_queue: int = default_for("loadcoach","max_queue")
    max_loaded_models: int = default_for("loadcoach","max_loaded_models")
    max_estimated_wait: float = 0  # optional admission limit in seconds; 0 keeps existing admission
    data: str = "."  # the folder LoadCoach keeps its database and its token in, counted from the settings file
    path: str = ""  # the settings file itself
    file: dict = field(default_factory=dict)  # what the defaults and that file say, before anything changed on the site is laid over them
    says: dict = field(default_factory=dict)  # the comment above each setting in the file, shown beside it on the site


# How every program here sets up its command line, so that their help pages look alike. No
# offer to install shell completion, -h as well as --help, and no values of variables printed
# with an error, since a key or a password may be among them.
CLI = {"add_completion": False, "pretty_exceptions_show_locals": False, "context_settings": {"help_option_names": ["-h", "--help"]}}


def read_toml(path: Path) -> dict:
    """A settings file, read. One that is missing, or is not valid TOML, stops startup with one plain line saying where."""
    try:
        return tomllib.loads(path.read_text())
    except OSError as problem:
        raise SystemExit(f"{path}: cannot be read: {problem.strerror}") from None
    except tomllib.TOMLDecodeError as problem:  # a slip of the keyboard, such as a quote left open
        raise SystemExit(f"{path}: this is not valid TOML. {problem}") from None


def read_settings(path: Path) -> dict:
    """What a program is told: its defaults, with its own settings file laid over them.

    The settings file holds what belongs to the machine: addresses, ports, paths. The
    defaults are in a folder `defaults` beside it, in a file of the same name. They hold the
    starting value of everything that can be changed from the site, and for LoadCoach the
    first groups and models. A setting in both is the settings file's. A table in both has
    its keys put together, the settings file's winning. Environment variables named for the file
    are laid over both (loadcoach/suite_settings.py, suite-standards phase 6).
    """
    from loadcoach import suite_settings
    from loadcoach.settings import program_name
    defaults, told = path.parent / "defaults" / (program_name(path.stem) + path.suffix), read_toml(path)
    first = read_toml(defaults) if defaults.is_file() else {}
    both = {name: {**first[name], **told[name]} for name in first.keys() & told.keys() if isinstance(first[name], dict) and isinstance(told[name], dict)}
    suite_settings.refuse_plain(path)
    return suite_settings.overlay(path, {**first, **told, **both})


def said_in(path: Path) -> dict:
    """The comment above each setting, from the defaults and from the settings file. The settings file's is used where it has one."""
    from loadcoach.settings import program_name
    defaults = path.parent / "defaults" / (program_name(path.stem) + path.suffix)
    from loadcoach.suite_settings import env_comments
    first = comments(defaults.read_text()) if defaults.is_file() else {}
    own = {**comments(path.read_text()), **env_comments(path)}
    return {**first, **{name: says for name, says in own.items() if says or name not in first}}


def data_folder(path: Path, told: dict) -> Path:
    """Where a program keeps what it writes: the folder its settings name as `data`, counted from the settings file. Unsaid, beside that file."""
    return path.parent / told.get("data", ".")


def kept_by_loadcoach(path: Path) -> tuple[dict, DatabaseSource, str]:
    """For the programs that share LoadCoach's users and log: what LoadCoach's settings say, where its database is, and where it leaves its token."""
    told = read_settings(path)
    folder = data_folder(path, told)
    legacy = told.get("database") or str(folder / f"{path.stem}.db")
    if not isinstance(legacy, str):
        raise SystemExit(f"{path}: database must be a path; named stores belong under [databases]")
    try:
        source = (DatabaseRegistry.from_config(told.get("databases"), path.parent, {"loadcoach.core": legacy})
                  .database("loadcoach.core") if told.get("databases") else legacy)
    except DatabaseConfigurationError as problem:
        raise SystemExit(f"{path}: {problem}") from None
    return told, source, str(folder / f"{path.stem}.cli-token")


def load_config(path: Path) -> Config:
    """Read the TOML file, and lay over it what was changed on the site. Anything wrong with the file stops startup with a message naming the cause."""
    told, database, _ = kept_by_loadcoach(path)
    changed = changed_for("loadcoach", database)
    try:
        return config_from(path, laid_over(told, changed, "loadcoach"), told)
    except SystemExit as problem:
        if not changed:
            raise
        # Something changed on the site must never keep LoadCoach from starting. The file is what it falls back on.
        logging.getLogger("owg.config").warning("a setting changed on the site cannot be used: %s. Starting with the file's own "
                                                "settings. See the changes with: loadcoach settings", problem)  # fmt: skip
        return config_from(path, told, told)


def config_from(path: Path, data: dict, file: dict) -> Config:
    """The settings that `data` makes, checked. `file` is what the file itself says, kept to be shown."""
    try:
        data = current_names(data, str(path))  # renamed and retired keys (docs/peer-nodes-plan.md)
    except ValueError as problem:
        raise SystemExit(str(problem)) from None
    if data.get('front'):
        data['keep_days'] = 0  # Forwarded logs retain unsent events; SENT_KEPT bounds acknowledged copies.
    if "groups" in data:
        raise SystemExit(f"{path}: [groups] is kept on the control node since milestone 76. Remove it here; add groups there with: weightroom group add NAME")
    if "api_keys" in data:
        raise SystemExit(
            f"{path}: api_keys is gone. Remove it, define a group, and add users with: "
            f"weightroom user add NAME GROUP, on the control node"
        )
    if not isinstance(data.get("model_defaults", {}), dict) or not isinstance(data.get("models", {}), dict):
        raise SystemExit(f"{path}: [model_defaults] and [models] must be tables")
    machine_name = data.get("machine_name", LEGACY)
    if not isinstance(machine_name, str) or not (machine_name.isidentifier() or re.fullmatch(r"[a-z0-9][a-z0-9-]{0,30}", machine_name)):
        raise SystemExit(f"{path}: machine_name must be a stable identifier, matching [machines.NAME] on the control node")
    for gone in ("hosted", "keys"):  # outside services are the control node's since milestone 114: their keys are files there, and compute makes no outside calls
        if data.pop(gone, None) is not None:
            logging.getLogger("owg.config").warning("%s: [%s] is ignored. Outside services and their keys are the control node's: set them up "
                                                    "under System > Outside on the site, and put each key in a file NAME.key in its keys folder.", path, gone)
    try:
        data["places"] = model_places(data.get("models_folder", ""), data.get("places", {}), data.get("models_storage_folder", ""))
        checked_installations(data.get("engines", {}), data.get("llama_server", "llama-server"))
        options = data.get("engines", {}).get("llama_cpp", {})
        selected = options.get("executable", data.get("llama_server", "llama-server"))
        if "executable" in options and "llama_server" in data and data["llama_server"] != selected:
            raise ValueError("llama_server conflicts with engines.llama_cpp.executable; keep one path or matching values")
        data["llama_server"] = selected
        automatic = data.get("gpus", "auto") == "auto"
        detected = discover(selected if options.get("enabled", True) else '', nvidia_smi=data.get('nvidia_smi', 'nvidia-smi'),
                            include_integrated=True) if automatic or data.get('gpus') else []
        usable = [card for card in detected if not is_integrated(card)]
        excluded = {name for card in detected if is_integrated(card)
                    for name in (card['id'], card.get('llama_device'), card.get('uuid'),
                                 f"{card['vendor']}@{card['pci']}" if card.get('pci') else None) if name}
        if isinstance(data.get('disabled_gpus'), list):
            data['disabled_gpus'] = [card for card in data['disabled_gpus'] if card not in excluded]
        if isinstance(data.get('engine_gpus'), dict):
            data['engine_gpus'] = {engine: [card for card in cards if card not in excluded] if isinstance(cards, list) else cards
                                   for engine, cards in data['engine_gpus'].items()}
        if not automatic:
            data['gpus'] = [card for card in data.get('gpus', ()) if card not in excluded]
            # Preserve legacy names while attaching the exact matched device's classification.
            usable = [{**card, 'id': name} for name in data['gpus'] for card in usable
                      if name in (card['id'], card.get('llama_device'),
                                  f"{card['vendor']}@{card['pci']}" if card.get('pci') else None)]
        config = Config(
            **{
                **data,
                "gpus": tuple(card["id"] for card in usable) if automatic else tuple(data.get("gpus", ())),
                "gpu_details": usable,
                "hub_token_file": str(Path(path).parent / data["hub_token_file"]) if data.get("hub_token_file") else "",  # counted from the settings file
                "civitai_token_file": str(Path(path).parent / data["civitai_token_file"]) if data.get("civitai_token_file") else "",
                "machine_key_file": str(Path(path).parent / data["machine_key_file"]) if data.get("machine_key_file") else "",  # counted from the settings file
                "tls_cert_dir": str((Path(path).parent / data["tls_cert_dir"]).resolve()) if data.get("tls_cert_dir") else "",
                **{name: tuple(data[name]) for name in ("plain_hosts", "tls_client_names") if isinstance(data.get(name), list)},
                "database": kept_by_loadcoach(path)[1],  # in the data folder, unless the file names another place
                "token_file": kept_by_loadcoach(path)[2],
                "path": str(path),
                "file": file,
                "says": said_in(path),
            }
        )
    except (TypeError, ValueError) as problem:  # unknown or missing key, or a group that makes no sense
        raise SystemExit(f"{path}: {problem}") from None
    return checked(config, path)


MODEL_FOLDERS = ("llm", "adapters", "projectors", "image", "audio", "encoders", "classifier")


def root_folders(root: Path) -> tuple[str, ...]:
    """The standard model folders under a root, then every other folder already in it, such as video."""
    try:
        found = sorted(entry.name for entry in root.iterdir() if entry.is_dir() and not entry.name.startswith(".")
                       and entry.name not in MODEL_FOLDERS and entry.name != "lost+found")
    except OSError:
        found = []
    return MODEL_FOLDERS + tuple(found)


def model_places(models_folder, places, models_storage_folder="") -> dict[str, str]:
    """The node's model storage: the standard folders under its root, and every other folder already in it.

    There is one kind of model folder. Every file in one is the node's own copy, used where it is.
    `models_storage_folder` is retired: an installation that still sets it, to a folder other than
    `models_folder`, keeps its folders as further places named storage_NAME, so that nothing moves,
    and with no `models_folder` it is the root itself."""
    if models_storage_folder and (not isinstance(models_storage_folder, str) or not models_storage_folder.startswith("/")):
        raise ValueError("models_storage_folder must be a full path")
    if models_folder:
        if not isinstance(models_folder, str) or not models_folder.startswith("/"):
            raise ValueError("models_folder must be a full path")
        root = Path(models_folder)
        made = {name: str(root / name) for name in root_folders(root)}
    else:
        made = dict(places)
    if models_storage_folder and not (models_folder and os.path.realpath(models_storage_folder) == os.path.realpath(models_folder)):
        root = Path(models_storage_folder)
        made.update({f"storage_{name}": str(root / name) for name in root_folders(root)})
    return made


# Files from Hugging Face and Civitai go into the node's model storage, where models use them.
NO_STORAGE = ("Downloads from Hugging Face and Civitai go into model storage. "
              "Set a model storage folder in Settings → Model file locations first.")


def kind_of(place: str) -> str:
    """The kind of folder a place is (llm, adapters, image…), whichever root it is under."""
    return place.removeprefix("storage_")


def checked(config: Config, path) -> Config:
    """The same settings, if they make sense together. If not, SystemExit with a message that names the cause.

    Used for a file being read, and for a setting about to be changed from the site.
    """
    try:
        checked_installations(config.engines, config.llama_server)
        selected = config.engines.get("llama_cpp", {}).get("executable", config.llama_server)
        if selected != config.llama_server:
            raise ValueError("llama_server conflicts with engines.llama_cpp.executable")
    except ValueError as problem:
        raise SystemExit(f"{path}: {problem}") from None
    plain_taken = config.plain_hosts or (config.host,)
    if config.tls_host and not config.tls_cert_dir:
        raise SystemExit(f"{path}: tls_host needs tls_cert_dir, the folder for this node's certificate (the control node issues it)")
    if config.tls_host and (config.tls_host in plain_taken or "0.0.0.0" in plain_taken):
        raise SystemExit(f"{path}: tls_host must be an address plain HTTP does not take: set plain_hosts, such as [\"127.0.0.1\"]")
    if config.front.startswith("https:") and not (config.tls_cert_dir and config.machine_key_file):
        raise SystemExit(f"{path}: an https front needs tls_cert_dir (with the suite root, ca.pem) and machine_key_file")
    if type(config.toollocker_runs_on_front) is not bool or config.toollocker_runs_on_front and not config.front:
        raise SystemExit(f"{path}: toollocker_runs_on_front is a boolean and requires a control node address")
    try:
        validate_values('loadcoach', vars(config))
    except ValueError as problem:
        raise SystemExit(f"{path}: {problem}") from None
    if not all(isinstance(card, str) for card in config.gpus):
        raise SystemExit(f"{path}: gpus must be a list of card names")
    if not isinstance(config.places, dict) or not all(isinstance(folder, str) and folder.startswith("/") for folder in config.places.values()):
        raise SystemExit(f'{path}: [places] is a list of name = "/a/folder", each a full path')
    try:
        for name, model in config.models.items():
            if isinstance(model, dict):
                check_order(model.get("order"))
                model = {key: value for key, value in model.items() if key != "order"}
            # Checked with the defaults in place, so that a default is held to the same rules.
            flags = model.get("flags") if isinstance(model, dict) else None
            merged = effective(model, config.model_defaults) if isinstance(flags, dict) else model
            check_model(name, merged, config.gpus)
    except ValueError as problem:
        raise SystemExit(f"{path}: {problem}") from None
    return config
