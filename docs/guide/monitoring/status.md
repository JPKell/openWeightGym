<!--docs
title = "Status"
summary = "Inspect live request lanes and node capacity before taking an operational action."
order = 90
covers = ["/status"]
-->
# Status

Inspect live request lanes and node capacity before taking an operational action.

## Do it

1. Open **Status**, the page you land on after signing in, and inspect the request lanes (**Processing now**, **Waiting to start**), active batch groups and node capacity ledger. It refreshes every two seconds. **Find a request, model, user or node** narrows the lanes and nodes and is kept in the address.
2. Follow a visible request link to its diagnostics rather than inferring a failure from queue position.
3. Choose the node, then **Pause intake** (with a reason), **Clear queue** or **Unload models**. Each asks once more (**Confirm …**) before it acts. **Stop** on a request row and **Lock**/**Unlock** on a loaded model act on that request or model only. What a control did is said at the top of the page.

## Limits and troubleshooting

The page scopes caller details by permission. An unavailable node has unknown current capacity. Held or locked models and active work have separate protections; a model can remain resident while idle. Controls are shown only when the current account and node allow them. While a reason to pause intake is being typed, the page does not refresh, so the reason is not lost. The page needs JavaScript.
