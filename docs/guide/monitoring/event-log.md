<!--docs
title = "Event log"
summary = "Follow a trace through chronological events or a compact table."
order = 60
covers = ["/log"]
-->
# Event log

Follow a trace through chronological events or a compact table.

## Do it

1. Open **Event log** and search or use the account, model, node and time filters.
2. Select a trace to read its chronological timeline, or switch to the compact table.
3. Select an event to inspect metadata and its exact request, batch or task links; export the filtered CSV when needed.

## Options

Double-click or press Enter to inspect a compact row. **Group → (unknown)** selects retained events whose named account has no current membership, including deleted accounts. Historical paging uses timestamps. Refresh preserves the selected event, scroll position and chosen view.

Filters apply when you select **Apply filters**; until then a refresh never changes what you have typed. **From** and **Through** are in your own time zone (My account → Workspace), like every time on the page, and the address keeps them as exact instants, so a shared link means the same moment for everyone. **Copy view link** copies the address, which holds the filters, the view and the selected event. The page needs JavaScript.

## Limits and troubleshooting

An event's own page (`/log/NUMBER`) shows everything it recorded, links to the output and host telemetry around it and, for a model that failed to load, what llama-server printed last. **Ask a model about this** sends that output, or the lines you select in it, to a local chat model you may use, as a logged request of your own (`POST /api/v1/ask`). An entry about a request opens the request's page.

Counts and export remain permission-scoped. Trace/batch/task context is exact; similar text is not proof that two events belong to the same request. Retention can remove older events.
