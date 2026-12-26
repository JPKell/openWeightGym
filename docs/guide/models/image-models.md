<!--docs
title = "Image models"
summary = "Configure image components and versioned workflows."
order = 30
covers = ["/models/images"]
-->
# Image models

Configure image components and versioned workflows.

## Before you start

Use an account with [model management](/docs/system/abilities#ability-manage-models). Disabled platform services may hide media and download choices.

## Do it

1. Open **Models → Images** and choose **Add image model**. Select destination nodes and the diffusion file.
2. Complete the detected family's component checklist. Supply the required compatible encoders/VAE and optional upscaler, then select **Add model** below the fields. Existing installations use **Save model**; **Remove…** opens the model page, whose **Remove** (click twice) deletes that node's configuration and keeps its files. Type in the search field above a file list to narrow it; Enter chooses the first match. **Text encoder** lists every model file, including language models outside the image folders; the checklist says whether the chosen one fits. Each suggested **Use** button names its node. A copy on the diffusion file's node is offered first, so the bundle needs no transfer.
3. Select the model under **Workflows**, edit **Workflow settings**, name it and choose **Save workflow**.

## Options

To rename a model, change **Model name** in its editor and choose **Save model**. The name changes at once on every node where the model has that name, and only when every node answers and none already uses the new name; otherwise nothing changes. Callers, including the API, must then ask for it by the new name. Groups, accounts and roles that list the model follow, and so do presets and image workflows: each workflow that uses it gets a new version with the new name, published in place of the old one when the old was the published version. Earlier workflow versions keep the old name, so a version pinned with `workflow:NAME@VERSION` that used it stops running. Video models are renamed the same way in **Models → Video**.

Under **LoRAs**, **Add LoRA** adds a row whose **File** lists the library's LoRA adapters, labelled by node and folder like the component lists; choosing one fills an empty name from the file name. An existing model offers only copies on its own node. The checklist says whether each adapter fits the model's family. A request fails when any adapter tensor finds no match in the model, so a partly compatible LoRA is never applied silently.

**Duplicate** creates a separate workflow. **Version history → Saved version → Use settings as draft** loads an earlier version into the editor; saving creates a new version. Workflow limits bound the choices offered in Image generation. **Delete workflow** uses two-click confirmation and removes all its versions. You can delete your personal workflows; shared workflows require model-management permission. Saved jobs, resolved settings and outputs remain available. A concurrent edit requires reloading before deletion.

## MOSS-Image

Choose **MOSS-Image (Base / SFT)** for either variant. Supply its diffusion weights, **Qwen3.5 9B** text encoder, **Flux 2 VAE** and the external **Tokenizer JSON** from `OpenMOSS-Team/MOSS-Image-Base`, file `tokenizer/tokenizer.json`. The component checklist offers compatible local files and download links. The tokenizer is copied and verified with the rest of the model bundle; earlier Qwen tokenizers and text encoders do not fit.

Start with 1024 × 1024, 50 Euler steps, the discrete scheduler and CFG 3. Dimensions must be multiples of 16. These profiles generate from text and support negative prompts; set **Reference images** to 0. Prompt enhancement is not applied automatically. The existing native installer revision supports both variants; manual older engine builds may need updating through the existing image installer.

See the [native setup guide](https://github.com/leejet/stable-diffusion.cpp/blob/master/docs/moss_image.md) and [MOSS inference recommendations](https://github.com/OpenMOSS/MOSS-Image/blob/main/USERGUIDE.md).

## Krea 2

Choose **Krea 2 (Raw / Turbo)** for either variant; both share one architecture, so the checklist cannot tell them apart. Supply the diffusion weights, the **Qwen3-VL 4B** text encoder and the **Wan 2.1 VAE**. Comfy's `Comfy-Org/Krea-2` bundle ships that VAE as `vae/qwen_image_vae.safetensors`, and its `text_encoders/qwen3vl_4b_*` files fit. GGUF weights are in `realrebelai/KREA-2_GGUFs` (`BASE/` for Raw, `TURBO/` for Turbo) and `Qwen/Qwen3-VL-4B-Instruct-GGUF`. The text-only **Qwen3 4B** encoder used by Flux 2 klein does not fit.

Raw starts at 1024 × 1024, 20 Euler steps, the discrete scheduler and CFG 3.5. Turbo starts at 8 steps and CFG 1, where negative prompts have no effect. The setup dialog offers both suggestions; save a Turbo model's workflow with its own defaults. Turbo's native 2048 × 2048 output (4.2 megapixels) exceeds the default **Pixel budget** of 2,097,152; raise it in the model's limits to use that size. Dimensions must be multiples of 16. These profiles generate from text; set **Reference images** to 0. Reference editing needs a community editing LoRA and is not supported yet.

See the [native setup guide](https://github.com/leejet/stable-diffusion.cpp/blob/master/docs/krea2.md).

## Ming Image

Choose **Ming Image 0.1 Design**. Supply four files, all checked by the component checklist:

- the diffusion weights from `Comfy-Org/Ming-Image`, `diffusion_models/ming_image_0.1_design_bf16.safetensors` (or its `int8_convrot` file);
- the **BF16 Ling-mini-2.0** text encoder, `text_encoders/ming_image_0.1_ling_mini_2.0_bf16.safetensors` (34 GiB). The INT8 and W4A8 encoders do not load, and the checklist marks them as wrong;
- the **Ming Image VAE**, `vae/ming_image_vae_bf16.safetensors`. It decodes an alpha channel; the Wan 2.1 VAE does not fit;
- the **Ling tokenizer JSON** from `inclusionAI/Ming-Image-0.1-Design`, file `mllm/tokenizer.json`.

Ming Image's transformer has the same shape as Z-Image's, so the checklist recognizes it from the name its checkpoint records. A file without that record shows as a Z-Image or Lumina-style transformer, which is not supported.

Start with 1024 × 1024, 12 Euler steps, the discrete scheduler and CFG 1. Dimensions must be multiples of 16. These profiles generate from text; set **Reference images** to 0. Negative prompts have no effect on Ming Image, so requests that send one are refused. Results keep their transparency: they are RGBA PNGs, and a response reports `background` as `transparent` when any pixel is see-through. A model upscale enlarges the colour with the upscaler and the transparency with Lanczos. Advanced workflows flatten Ming results to RGB between steps.

See the [native setup guide](https://github.com/leejet/stable-diffusion.cpp/blob/master/docs/ming_image.md).

## Advanced workflows {#advanced-workflows}

Advanced workflows chain several steps (samplers, refine passes, upscaling and outputs) into one
versioned graph that callers run like a model. Creating, changing, publishing and removing them
needs the [manage-workflows](/docs/system/abilities#ability-manage-workflows) ability, which is
separate from model management.

- Each save is a new version. Saving fails when someone else saved first; reload and save again.
- One version is published at a time, and only a version without run problems (missing sources,
  uninstalled models, family limits, steps of later phases) can be published.
- Anyone allowed to use every model a published workflow uses may run it and sees only its
  inputs, overridable bounds and outputs. Drafts and history stay with workflow managers.
- Each Upscale step names an installed upscaler file (ESRGAN family, for example
  `4x-UltraSharp.pth`) and a factor; chain several to enlarge in stages, or feed one image to
  several into a Compare to choose between them. A Sampler's hires pass uses a latent method. A
  file no node has is a run problem.
- A Control image step needs a model entry with a [ControlNet](#controlnet); Tiled detail needs an SDXL model.
- The shipped samples are read-only templates; save a copy to change one.
- Removing a workflow keeps the images and job records it produced.

Build and publish them under **Models → Image workflows**; see
[Image workflows](/docs/model-guides/image-workflows). **Open as advanced** in a simple workflow's
actions converts a copy into a one-sampler graph. Test-run workflows there, or call a published
one through the API as `workflow:<name>`.

## ControlNet {#controlnet}

An SDXL model entry can load an optional **ControlNet** so image workflows can guide composition
with a control image. Choose the ControlNet file in the component checklist; it must be an SDXL
ControlNet (an SD 1.x one is refused), in the original or diffusers layout. The checklist offers
`diffusers/controlnet-canny-sdxl-1.0` for edge guidance. A ControlNet stays loaded beside the model
and adds its weights to the memory used, so only an exclusive entry (**Keep GPUs to itself**) may have one. Choosing a ControlNet turns
**Keep GPUs to itself** on and locks it until the ControlNet is cleared.
Make a separate exclusive entry for the same checkpoint when you also want a shared one. An entry
loads one ControlNet, so match the workflow's control kind to it: a canny ControlNet for edges, a
depth one for depth maps.

## Limits and troubleshooting

Parts from different model families are not interchangeable. Read the checklist's reason when a component is missing or incompatible. An upscaler is needed when a workflow must enlarge a reference. The editor's drafts remain in page memory across switches; reloading loses unsaved edits. Saving configuration does not establish image quality or memory fit on a node.

The chosen model and node (`model`, `model_node`), the node filter (`node`), the open workflow
(`workflow`) and **Add image model** (`new=1`, or `file=` to start from a Files entry) are kept in the
address, so a view can be bookmarked. Workflow drafts and an unfinished model setup stay in page
memory while you switch models; reloading loses them. A node that does not answer is retried a few
times before the page reports it, and keeps its last known models meanwhile.

## After a runtime change {#runtime-change}

Shared placement needs memory evidence from one run at the model's largest configured size,
references and upscale. That evidence belongs to the `sd-server`/`sd-cli` build and the
workflow contract version, not to the application's Python files, so an ordinary update keeps it.
After a runtime rebuild the model keeps the earlier evidence, flagged in the model studio, and an
idle node re-qualifies it once with one image at that largest size. The image itself is not kept.
A failure opens an alert; the rules are those of
[video models](/docs/model-guides/video-models#when-the-runtime-changes).

## Related

[Image generation](/docs/web-app/image-generation) · [Files](/docs/model-guides/files)
