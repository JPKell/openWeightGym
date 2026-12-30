<!--docs
title = "Schedules"
summary = "Create recurring node backups or benchmark work and review occurrences."
order = 100
covers = ["/schedules"]
-->
# Schedules

Create recurring node backups or benchmark work and review occurrences.

## Do it

1. Open **Schedules**, choose **＋ New schedule**, and select its function and target node/model scope.
2. Review local time, time zone, selected weekdays and the displayed next occurrences before **Create schedule** or **Save schedule**.
3. Inspect **Recent runs** and **Open work**. Use **Pause**, **Resume** or **Delete schedule** for ordinary saved schedules; **Delete schedule** asks **Are you sure?** before it stops future runs, and keeps history and submitted work.

The search, status and function filters and the open schedule are kept in the address, so a filtered view can be bookmarked or shared. Unsent changes stay with each schedule while you switch between them, marked **Unsaved changes**; **Discard** returns a schedule to its saved settings, and leaving the page with unsent changes asks first.

Only a schedule's owner may change it, with an online sign-in; other administrators see it read only. A schedule cannot be saved while one of its occurrences is claimed: wait for it to finish, or cancel submitted benchmarks from Runs.

## Limits and troubleshooting

A scheduled occurrence rechecks its owner's current permissions. The built-in control-node backup row uses **Backup policy** under **Retention and privacy** rather than independent schedule editing. Missed-work behavior is explicit in the editor. A backup that cannot finish is retried until the next one is due, which replaces it; the unfinished one is recorded as failed. Missing/outdated benchmark selection freezes an eligible pair per occurrence; unavailable evidence can defer selection.

## Related

[Backups and restore](/docs/data/backups) · [Benchmarks](/docs/benchmarks)

[Shared form controls and confirmations](/docs/getting-started/navigation#forms-and-confirmations)
