<!--docs
title = "Components"
summary = "Inspect installed services and engines and use scoped lifecycle controls."
order = 110
covers = ["/system/components"]
-->
# Components

Inspect installed services and engines and use scoped lifecycle controls.

## Do it

1. Open **Components** and identify the control node or compute node you intend to inspect.
2. Review installed, missing and unknown service/engine evidence, including its recorded version-check time.
3. For an authorized lifecycle action, inspect its named service and node and confirm the existing control.

The page refreshes every 30 seconds (paused while its tab is hidden). A machine that did not answer shows every row as **Unknown**, with why it could not be asked. With **restart-services**, an installed service has **Restart NAME**: the first click asks *Restart NAME? Active work may be interrupted.*, the second restarts it, and the answer shows at the top of the page. On the control node only the console's own services (weightroom, turnstile, toollocker, voice-gateway) can be restarted from here.

## Limits and troubleshooting

A reported version is evidence from its recorded check, not a new runtime qualification. Restart success alone does not establish the running source or live behavior. Preserve the established [installation and update workflow](/docs/operations/installation) and verify the affected service after an authorized change.

## Related

[System logs](/docs/monitoring/system-logs) · [Settings policies and restarts](/docs/operations/settings-policy)
