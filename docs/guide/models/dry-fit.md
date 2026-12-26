<!--docs
title = "Dry fit"
summary = "Plan combined memory use and review named model sets."
order = 70
covers = ["/dry-fit"]
-->
# Dry fit

Plan combined memory use and review named model sets.

## Before you start

Use an account with [model management](/docs/system/abilities#ability-manage-models). Disabled platform services may hide media and download choices.

## Do it

1. Open **Dry fit** and choose a compute node. Search its catalogue and select the models to plan together.
2. Adjust LLM contexts. **Override limits** allows a custom positive context; **Lock** protects a value from **Fit unlocked contexts**.
3. **Save current selection** retains a named set. Use **Preview** before applying its settings or requesting the complete set.

## Options

VRAM and system RAM are separate budgets, charged as admission charges them. A model wholly on its cards is charged only the node's **Host RAM per GPU model** (512 MiB unless changed under Compute nodes): the CUDA context and buffers its process keeps in system memory. The far larger resident memory seen while it loads is mostly its mapped model file, which the system takes back. More system RAM is reserved for CPU models (their measured resident memory), for a model with a **Host RAM budget** (hybrid and native MoE caching), and for GPU models when RAM offload is enabled. Image and audio profiles have fixed costs: their measured VRAM plus their whole host RAM cap, which their engines need beside the card.

A model with automatic placement offers each card and, with two or more cards, each pair as a split. Every placement uses what was measured at that layout. A split needs its cards to itself. A placement not yet measured reserves its cards whole, because the first load there calibrates on empty cards. A split saved in a set loads at those cards even when the model's **Allow split across GPUs** is off; automatic loading then still uses one card.

The node is kept in the address, so a view can be bookmarked. The selection, with each model's placement, context, **Lock** and **Override limits**, is kept in this browser tab for each node, so a reload or a switch to another node and back brings it back; a model whose placements or context limits have changed since is left out and named. **Select** on a saved set puts its exact saved settings in place of the selection. **Role preview** is asked again at each change of the selection.

**Apply settings** changes configuration without inference. **Apply, load and hold 10 minutes** additionally requests the reviewed set; its admission checks still protect active work and independent holds. Each asks **Are you sure?** first, as does **Delete saved set**.

## Limits and troubleshooting

An offline node has unknown capacity. An estimated fit is not a successful load. Saved definitions and guarded undo survive restart, while runtime holds do not restart models. Deleting a saved selection leaves already applied settings and existing holds in force.

## Related

[Model configuration](/docs/model-guides/configuration)

[Shared form controls and confirmations](/docs/getting-started/navigation#forms-and-confirmations)
