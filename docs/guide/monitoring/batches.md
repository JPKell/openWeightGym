<!--docs
title = "Batches"
summary = "Inspect durable batch progress, results and exact lifecycle history."
order = 40
covers = ["/batches"]
-->
# Batches

Inspect durable batch progress, results and exact lifecycle history.

## Do it

1. Open **Batches** and filter or sort the ledger. A search applies when you pause typing; a status, owner or order applies at once. The address keeps the view, so it can be bookmarked.
2. Select a batch's name to open its details: processed, successful and error counts, its files and its API record. The address names the open batch (`inspect=`), so the link opens it again.
3. Use the available **Answers** and **Errors** downloads, or **View history** for its exact Event log context. **Export list** downloads every matching batch as CSV.

The ledger refreshes every five seconds; it waits while you are typing a filter.

## Limits and troubleshooting

Downloads remain owner-only and expire with configured file retention. **Cancel** and **Stop all running** confirm before stopping remaining work; completed results stay available, and you come back to the same view with a notice saying what happened. If event history is missing, the saved batch record can still explain its state. Submitted API batches are described in [API reference](/docs/api).

Image batches follow the job ordering described in [Image generation](/docs/web-app/image-generation#review-images-and-runs).
