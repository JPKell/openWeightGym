<!--docs
title = "Model configuration and presets"
summary = "Edit per-node settings, presets and placement."
order = 20
covers = []
-->
# Model configuration and presets

Edit per-node settings, presets and placement.

## Before you start

Use an account with [model management](/docs/system/abilities#ability-manage-models). Disabled platform services may hide media and download choices.

## Do it

1. Open a model from **Models** and choose **Configuration**.
2. Expand a group with **Edit**. Tick the node pills you intend to edit together, review the fields and save the form.
3. Use **Compute nodes** for placement and **Copy or move…**. Review **File & benchmarks** for file evidence and **Maintenance** for operational actions.

## Options

**Name → Rename** gives the model a new name at once on every node where it has that name, and only when every node answers and none already uses the new name; otherwise nothing changes. Callers, including the API, must then ask for it by the new name. Groups, accounts and roles that list the model follow; the confirmation names them. A copy with a different name on another node keeps its own.

**Adapters → Remove from draft** removes one adapter on Save without deleting its file. **Discard changes** restores saved rows.

**Presets** reuses compatible settings. **Load preset** fills the editor; saving applies it. **Save preset** retains a named configuration. Shared presets can affect compatible quantizations; **Same file only** and **This entry only** identify narrower scopes. The target retains its own file, projector and adapters.

### Built-in architecture settings (Qwen4)

Some GGUF architectures cannot load on llama.cpp's defaults. OWG recognises them from the file's own `general.architecture`, so every quant and fine-tune is covered from the moment it is added, with nothing to set up. The Configuration view names the architecture and lists the flags added at launch. The flags are not written into the saved settings, so they don't count as changes.

**Qwen4 architecture** (`qwen4exp`: Qwen4-35B-A3B, Qwen3.8-Flash-Next and their quants) carries a per-layer n-gram embedding table, also called the engram, of roughly 11–100 GB. With `gpu-layers = all`, llama.cpp would place that table on the first card, and every load would fail out of memory. OWG adds two flags at launch: `override-tensor = per_layer_token_embd=CPU` and `lazy-mode = on`. Together they keep the table on the processor and read its rows from the memory-mapped file on demand. Your own `override-tensor` placements are kept, with this one first; to place the table yourself, name `per_layer_token_embd` in your own override. Setting either flag to null removes it.

These files also get built-in presets: **Qwen · Thinking** (Qwen's recommended sampling with reasoning on), **Qwen · Instant** (reasoning off with Qwen's non-thinking sampling) and, when the file has a multi-token prediction head, **Qwen · Faster decoding (MTP)** (`spec-type = draft-mtp`, `spec-draft-n-max = 2`). Each preset changes only the flags it names. Built-in presets cannot be deleted; a saved preset with the same name replaces one. Qwen4-35B-A3B needs llama.cpp v1.1.1 (build 12977) or newer. Install it with `owg upgrade --llama-build v1.1.1 llama.cpp`, then `owg restart loadcoach`. Flash-Next also loads on earlier builds.

A model split over several files (`…-00001-of-0000N.gguf`) is configured by its first file. OWG treats every part as one of the model's files, so copying or moving the model brings all of its parts, and they keep their deletion protection.

### Native MoE caching and host RAM

For a llama.cpp GPU model that keeps experts or other weights in host RAM, set **Hardware → Host RAM budget (MiB)** on each node. This reserves the full budget before loading and caps the whole process in the worker's existing memory controls. Include weights, context, work buffers and loading overhead; the GPU cache size alone does not describe host RAM use. A positive budget is required when native caching is enabled. With caching disabled, blank or zero retains existing admission. CPU-only models use measured RAM admission and reject a nonzero Host RAM budget.

With llama.cpp 1.0, **Advanced loading flags** can set `cpu-moe = true` (keep all expert weights in host RAM), or `n-cpu-moe` (the first N layers), together with `moe-cache-mib` (the GPU expert cache) and `moe-cache-cpu-share` (the fraction of cache misses computed on the CPU, from 0 to 1). These flags require an installed runtime that advertises them. The cache helps small decode batches; large prompt batches still upload their experts. Both host RAM and measured VRAM must fit. CUDA unified memory stays governed by the existing node policy; CPU expert placement is a separate choice.

To configure an existing llama.cpp MoE entry, select GPU placement, set its host RAM budget, then add `cpu-moe = true`, `gpu-layers = all`, a positive `moe-cache-mib`, and initially `moe-cache-cpu-share = 0`. Save and use the normal model request path. Alternatively, choose `n-cpu-moe` or an explicit expert `override-tensor` placement. A cache without host experts, a positive CPU share without a cache, invalid numeric values or a missing RAM budget is rejected before loading. Cache size is GPU memory in addition to attention, KV and work buffers; choose it to leave room for those allocations.

Compare cache sizes and CPU shares using the same model, quantization, context and prompt/output workload through OWG's existing benchmarks. Record prompt processing, time to first token, decode throughput, peak RAM/VRAM and concurrent-call behavior. Upstream's [MoE cache guide](https://github.com/ggml-org/llama.cpp/blob/v1.0.0/docs/moe-cache.md) explains hardware-dependent tuning; its standalone tuner starts servers outside OWG admission, so do not run it alongside managed workloads.

Native caching overlaps Strata's hybrid expert execution. Keep Strata available until equivalent workloads establish native performance, memory fit and output quality; matching options alone do not establish a replacement.

## Limits and troubleshooting

View switches keep one edit form, and unsaved changes stay while you switch views, nodes or groups; **Discard changes** puts back what is saved. A refused save says why at the top of the page and keeps everything you typed. Leaving the page with unsaved changes asks first. The node and the benchmark shown under **Benchmark results** are kept in the address, so a view can be bookmarked; the model's state at the top refreshes itself every five seconds without touching the form. Check the selected nodes before saving. Unknown measurements do not establish fit, and changing configured context is different from loading a model with that capacity.

An image or audio model's page shows its profile read-only, with **Edit settings** opening its studio. **Compute locations** turns each copy on or off and adds the model to another node; **Danger zone → Remove** removes it from this node and leaves its file in place.

Without an explicit `parallel` setting, OWG launches llama-server with one slot, matching its one-request admission default. Explicit counts and `-1` (server auto) remain available in **Context and requests**.

A positive host RAM budget requires delegated cgroup-v2 memory controls with the worker's existing finite `MemoryMax` and `MemorySwapMax=0`. If unavailable, loading fails before the model starts. Use the established `owg update; owg restart` route to install current service definitions; manual service requirements appear in the error. A too-small budget can terminate the child process and must be remeasured after adjustment.

## Related

[Dry fit](/docs/model-guides/dry-fit) · [Fingerprints](/docs/model-guides/fingerprints)
