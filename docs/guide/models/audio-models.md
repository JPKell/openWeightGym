<!--docs
title = "Audio models"
summary = "Install audio files and edit their node-specific task settings."
order = 40
covers = ["/models/audio"]
-->
# Audio models

Install audio files and edit their node-specific task settings.

## Before you start

Use an account with [model management](/docs/system/abilities#ability-manage-models). Disabled platform services may hide media and download choices.

## Do it

1. Open **Audio** under **Models**. Choose an installed model and node, or **Add audio model**.
2. In **01 · Model & files**, select **Audio task**, **Model file in storage**, **Model family** and **Model name**.
3. Review **02 · Hardware**, **03 · Output** and **Advanced**. Choose the intended **Install on compute nodes** targets for a new model, then submit the editor.

## Options

**System RAM budget** (Hardware) is main memory, not GPU memory: a model on a GPU still uses system RAM for its process, CUDA buffers, audio processing and file cache, and the whole budget is reserved while it is loaded. Set it above the engine's real use with room to spare; an engine at its limit slows down as its cache is reclaimed. GPU memory is measured automatically. Node pills switch between installed copies. Choosing another model or node discards unsaved changes to an installed model, so returning to it shows its saved settings; an unfinished new model keeps its draft. **Additional generation defaults (JSON)** preserves extra saved keys; **Session options (JSON)** follows the selected family's contract. **Discard changes** restores the saved editor state.

## Limits and troubleshooting

The model, the node and **Add audio model** (`new=1`) are kept in the address, so a view can be bookmarked. A node that does not answer keeps its last known models, marked **Node unavailable**; **Retry** reads every node again and keeps what you typed. Installation progress is checked every second until each copy is installed or has failed, without touching the form you are filling in; **Retry progress** reconnects if progress cannot be read. Leaving the page with an unfinished draft asks first.

Families advertise different music, speech, transcription, translation and diarization capabilities. Choose a family matching the actual files. Required runtime components must be installed on each selected node. Review real installation progress before using the model.

## Related

[Voice generation](/docs/web-app/speech) · [Transcribe](/docs/web-app/transcribe) · [Music and sounds](/docs/web-app/music-sounds)

[Shared form controls and confirmations](/docs/getting-started/navigation#forms-and-confirmations)
