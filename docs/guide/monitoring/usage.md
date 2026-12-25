<!--docs
title = "Usage and costs"
summary = "Review scoped activity, token totals and recorded or estimated costs."
order = 10
covers = ["/usage"]
-->
# Usage and costs

Review scoped activity, token totals and recorded or estimated costs.

## Do it

1. Open **Usage**, set **Date range**, and narrow **Users and Groups**, **Node**, **Model**, **Source**, **Outcome** or **Level**.
2. Select **Apply**. Compare **Over time**, **By model** or another chart view with the report tables.
3. Inspect the cost categories and **Missing counts** before interpreting a total.

## Options

**Recorded USD**, **Model-rate USD** and **Mock fallback USD** distinguish the cost basis. **Mock input rate / M tokens** and its output counterpart change fallback estimates at once, without asking the server again; they do not rewrite recorded charges. **Reset** returns to the default filters. Choosing a group leaves out the users who are not in it, and clears a chosen user who is not.

**Metric** switches the chart between tokens, cost by source and the all-mock comparison; **Lines** and **View** (per day or cumulative) apply to **Over time**, and **Stack by model** to **By user**. Drag across the trend to zoom into some days, and use **Reset zoom** to see the whole range; with the chart focused, the arrow keys step through the days. **Table breakdown** chooses the table's dimension; select a column heading to sort by it.

Filters, mock rates, the breakdown and the chart's view stay in the page's address, so a bookmark or a shared link opens the same report. Calendar days use your account's time zone (My account → Workspace), or the browser's when none is set.

Video work adds a resource band for completed clips, output seconds, frames and GPU-seconds.
GPU-seconds count reserved cards multiplied by generation elapsed time. Video does not report
language tokens; clip resolution and resolved settings remain in its private result and request
metadata. The same owner, model, date and outcome filters apply.

## Limits and troubleshooting

The account's reporting permissions scope every result. Missing usage is not zero usage. Estimated cost is not a provider invoice, and unlogged work leaves no retained usage evidence.
