<!--docs
title = "System logs"
summary = "Read and inspect journal output from the selected node and source."
order = 80
covers = ["/output"]
-->
# System logs

Read and inspect journal output from the selected node and source.

## Do it

1. Open **System logs** and choose the node, the log source and how many of the last lines to read. To read around a moment instead, set **Around this moment** (in your account's time zone) and the seconds before and after; × clears it.
2. Find a message, request ID or phrase, or choose a level. Click an entry, or move with the arrow keys, to inspect its original output and the entries around it. **±60 s around entry** reads the journal around that entry; a bar of **Output over time** reads its window.
3. **Export filtered logs** saves the entries shown, as they were printed. **Refresh** reads the journal again and keeps your search and question.
4. To ask a local model, select text in the log or press **Ask a local model** on an entry, type a question and press **Ask**. **Use whole log** sends the whole log instead. Only the log's last 40,000 characters, from where a line begins, are sent. The answer is a separate inference request.

The search, level, order, line wrapping and page are kept in the address, so a view can be bookmarked or shared.

## Limits and troubleshooting

This page requires [service-output access](/docs/system/abilities#ability-restart-services). Inferred log levels are presentation hints, not authoritative application outcomes. Offline snapshots are private to the account and exact filter; reconnect for fresh journal evidence. Missing output can mean an unavailable node or source. Links from Model requests and other pages that give a moment with a UTC offset now open that moment; before, the page read every moment in the server's zone.
