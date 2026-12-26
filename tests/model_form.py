"""The fields a model's Configuration page sends, built from what its API shows (`Form`)."""

import json


PRESET_FLAGS = (
    "temp",
    "top-p",
    "top-k",
    "min-p",
    "repeat-penalty",
    "presence-penalty",
    "frequency-penalty",
    "repeat-last-n",
    "seed",
    "predict",
    "reasoning",
    "reasoning-effort",
    "reasoning-budget",
)
OWNED = ("model", "ctx-size", "mmproj", "embedding", "reranking", "parallel", "kv-unified", "kv-unified-per-slot", "no-kv-unified")


def typed(value):
    """A kept value as its box shows it (`shown`), empty for none."""
    return "" if value is None else value if isinstance(value, str) else json.dumps(value)


class Form:
    """The fields the model Configuration page's form sends as it opens (web/src/pages/model-configuration), in order:
    built from `GET /api/v1/models/NAME`, as the page renders them. test_model_configuration checks the two agree."""

    def __init__(self, view):
        self.fields = []
        add = lambda name, value: self.fields.append([name, value])  # noqa: E731
        columns, strata = view["columns"], view["engine"]["id"] == "strata"
        lead = next(column for column in columns if column["selected"])
        kept = lead["showing"]["flags"]
        add("engine", view["engine"]["id"])
        if strata:
            for column in columns:
                add(column["prefix"] + "ctx", typed(column["showing"]["flags"].get("ctx-size")))
            for column in columns:
                add(column["prefix"] + "min_context", typed(column["showing"].get("min_context")))
            for column in columns:
                gpus = column["showing"].get("gpus")
                add(column["prefix"] + "gpu_card", gpus[0] if isinstance(gpus, list) and len(gpus) == 1 else "")
            for column in columns:
                if column["showing"].get("alone"):
                    add(column["prefix"] + "alone", "yes")
            add("order", typed(lead["showing"].get("order")))
            for key, value in (
                ("file", lambda c: c["showing"]["flags"].get("model")),
                ("tokenizer", lambda c: (c["showing"].get("strata") or {}).get("tokenizer")),
            ):
                for column in columns:
                    add(column["prefix"] + key, typed(value(column)))
            add("preset", "")
            return
        classifier = (view["model"].get("capabilities") or {}).get("classifier")
        for column in columns:
            add(column["prefix"] + "min_context", typed(column["showing"].get("min_context")))
            add(column["prefix"] + "ctx", typed(column["showing"]["flags"].get("ctx-size")))
        for column in columns:
            add(column["prefix"] + "parallel_controls", "yes")
            if column["parallel"]["enabled"]:
                add(column["prefix"] + "parallel_enabled", "yes")
        for key in ("count", "context"):
            for column in columns:
                if column["parallel"]["enabled"]:
                    add(column["prefix"] + "parallel_" + key, typed(column["parallel"][key]))
        for column in columns:
            if column["parallel"]["enabled"] and column["parallel"]["shared"]:
                add(column["prefix"] + "parallel_shared", "yes")
        if not classifier:
            rows = [(flag, kept.get(flag), flag in kept) for flag in PRESET_FLAGS]
            rows += [(flag, value, True) for flag, value in kept.items() if flag in view["global_flags"] and flag not in PRESET_FLAGS]
            for flag, value, present in rows:
                add("flag", flag)
                add("value", typed(value))
                if present and value is None:
                    add("suppress_flag", flag)
        for column in columns:
            gpus, prefix = column["showing"].get("gpus"), column["prefix"]
            pinned = gpus if isinstance(gpus, list) else []
            mode = "cpu" if gpus == 0 else "pin" if pinned else "auto"
            add(column["idp"] + "model-mode", mode)
            add(prefix + "placement_controls", "yes")
            add(prefix + ("cpu" if mode == "cpu" else "gpu"), "yes")
            if type(gpus) is int and gpus > 0:
                add(prefix + "keep_gpu_count", str(gpus))
            if gpus is None:
                add(prefix + "keep_default_gpus", "yes")
            if mode == "pin":
                for card in dict.fromkeys([*column["cards"], *pinned]):
                    if card in pinned:
                        add(prefix + "gpu_card", card)
            if mode == "auto" and column["showing"].get("allow_split"):
                add(prefix + "allow_split", "yes")
            if column["showing"].get("alone"):
                add(prefix + "alone", "yes")
        for column in columns:
            add(column["prefix"] + "host_ram_mib", typed(column["showing"].get("host_ram_mib")))
        add("projector", typed(kept.get("mmproj")))
        if "mmproj" in kept and kept["mmproj"] is None:
            add("suppress_flag", "mmproj")
        add("order", typed(lead["showing"].get("order")))
        if not classifier:
            for mode in ("embedding", "reranking"):
                value = kept.get(mode, "absent")
                add(mode + "_controls", "none" if value is None else "false" if value is False else "yes")
                if mode in kept and value:
                    add(mode, "yes")
        for column in columns:
            add(column["prefix"] + "file", typed(column["showing"]["flags"].get("model")))
        if not classifier:
            for short, adapter in (lead["showing"].get("adapters") or {}).items():
                add("adapter", short)
                add("adapter_file", adapter["file"])
                add("adapter_scale", typed(adapter.get("scale")))
        skip = {*OWNED, *PRESET_FLAGS, *view["global_flags"], *view["unusable_flags"]}
        flags = list(dict.fromkeys(flag for column in columns for flag in column["showing"]["flags"] if flag not in skip))
        for flag in flags:
            for column in columns:
                own = column["showing"]["flags"]
                add(column["prefix"] + "flag", flag)
                add(column["prefix"] + "value", typed(own.get(flag)))
                if flag in own and own[flag] is None:
                    add(column["prefix"] + "suppress_flag", flag)
        for column in columns:
            add(column["prefix"] + "flag", "")
            add(column["prefix"] + "value", "")
        add("preset", "")

    def set(self, name, value, nth=0):
        """Type `value` into the nth field called `name`."""
        [field for field in self.fields if field[0] == name][nth][1] = value
        return self

    def value_of(self, name, flag):
        """The value sent beside a flag row: flag rows are the `flag` and `value` fields in step."""
        prefix = name.removesuffix("flag")
        pairs = zip([v for k, v in self.fields if k == name], [i for i, (k, _) in enumerate(self.fields) if k == prefix + "value"])
        return next(index for one, index in pairs if one == flag)

    def data(self, **more):
        sent = {}
        for name, value in [*self.fields, *more.items()]:
            sent.setdefault(name, []).append(value)
        return sent
