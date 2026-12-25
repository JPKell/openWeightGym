<!--docs
title = "Model requests"
summary = "Find a request and inspect its timing, content and related activity."
order = 30
covers = ["/requests"]
-->
# Model requests

Find a request and inspect its timing, content and related activity.

## Do it

1. Open **Model requests** and narrow the retained list by its offered identity, model, node, time and outcome filters.
2. Open a request for **Diagnostics**, **Request & response**, **Related activity** or **Raw metadata**.
3. Use **Copy link** or **Export metadata** to share authorized diagnostic context.

## Options

A choice in the filters applies at once; a search or a range applies with **Apply filters**, and the first page keeps refreshing every five seconds only while nothing typed is waiting. The address keeps the filters, the page, the column the page is sorted by and, on a request, the evidence view, so a bookmark opens the same view. Dates are read and shown in your own time zone (My account → Workspace) and kept in the address as exact instants. **Back to model requests** returns to the ledger as you left it in this tab. While a request is under way its page follows it every second, showing the end of what it has been answered so far. The pages need JavaScript.

## Limits and troubleshooting

Captured text needs current owner/sensitivity permission and may have expired. Metadata export excludes retained prompts, replies and tool arguments. **Stop this request** appears only for authorized active work and needs confirmation. No-log work has no retained request record; a missing ending is distinct from a recorded failure.

**Export page CSV** downloads the current filtered page from `/api/v1/requests?…&export=csv`, through the console's own address, including behind an HTTPS proxy. Trace search's **Export metadata** and **Failure receipt** use the same address with `export=jsonl` and `export=receipt`; a request's **Export metadata** is `/api/v1/requests/NUMBER?export=metadata`.

History uses the retained request-parent index on SQLite and PostgreSQL. Reports still have a bounded deadline; narrow the date range if a large filtered query times out.
