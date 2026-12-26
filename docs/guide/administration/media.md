<!--docs
title = "Media settings"
summary = "Configure image, audio and Voice policies without confusing them with model editors."
order = 80
covers = ["/settings/image", "/system/audio", "/system/voice"]
-->
# Media settings

Configure image, audio and Voice policies without confusing them with model editors.

## Do it

1. Choose **Settings → Image**, **Audio** or **Voice** for the service policy you intend to change.
2. Review the owning program/node, search the grouped fields and save the applicable form.
3. Check whether the change is live or pending a restart; test an authorized request after it becomes effective.

**Image settings** holds one policy: **Allow personal adult-preview opt-in**. Turn it on or off and press **Save image settings**; it applies at once, and **Changed** shows when it differs from the settings file. Each person must still turn on their own preference on Civitai. The card appears only when downloads are on, and the page only when image services are.

**Audio settings** chooses the default model offered on the Music, Sounds, Voice generation and Transcribe pages, one for each kind, from the installed models of that kind, or **First available model**. Press **Save default models**; the choice applies to new requests at once, and **Changed** marks a value that differs from the settings file. Personal choices stay under **My account → Audio**. **Runtime availability** lists each node and whether its audio runtime answered; a node that did not says why. The lyric choice offers chat models. The page appears only when music, sounds or speech services are on.

**Voice settings** lists each voice profile and **Gateway** in a navigator; the chosen one is kept in the address, and unsent changes stay while you switch. A profile holds **Conversation** and **Voice and greetings** (the greetings are global and sit with the default profile); the gateway holds **Recognition**, **Synthesis**, **Hermes** and **Capacity**. Each card saves on its own: a profile's settings on the voice node, the gateway's on the control node. **Revert to file** takes one change away. **Preview a voice** speaks a sample through compute without changing the chosen voice. **Recorded greetings** plays what the control node holds now, also while compute is off; after saving a speaker or greeting change, wait until Voice reports it, then press **Regenerate all greetings**, which is refused until then.

## Limits and troubleshooting

These policies do not install compatible model files. Use [Image models](/docs/model-guides/image-models) or [Audio models](/docs/model-guides/audio-models) for model setup. Voice profiles and recognition/synthesis choices need usable services and permitted models. [Shipped defaults and meanings](/docs/operations/settings-reference) are generated; current values remain in their owning settings page.

## Related

[Voice and media](/docs/web-app/voice) · [Telephone and Voice status](/docs/administration/telephone)
