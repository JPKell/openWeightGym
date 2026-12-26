<!--docs
title = "Design previews"
summary = "Render standalone sample workspaces for local interface review."
order = 90
covers = []
-->
# Design previews

Render sample proposals locally without contacting live services.

## Do it

For the desktop Voice client proposals, run `.venv/bin/python scripts/preview-voice-designs.py` and open `build/voice-designs/index.html`. Simulated calls stay in page memory; nothing reaches the network or the microphone. The console's pages have moved to React and no longer have proposals; repository `AGENTS.md` lists the owning components.

## Related

[Find your way](/docs/getting-started/navigation), [Voice desktop app](/docs/web-app/voice-desktop).
