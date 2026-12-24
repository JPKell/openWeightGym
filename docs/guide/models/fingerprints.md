<!--docs
title = "Fingerprints"
summary = "Read immutable file and configuration evidence for recorded model identities."
order = 90
covers = ["/fingerprints"]
-->
# Fingerprints

Read immutable file and configuration evidence for recorded model identities.

## Before you start

Use an account with [model management](/docs/system/abilities#ability-manage-models). Disabled platform services may hide media and download choices.

## Do it

1. Open **Fingerprints** and search by how a fingerprint begins, or by part of a model name or file path. Narrow it with **Model** and **Context**, sort by any column and choose 12, 24 or all rows a page. The address keeps the search, filters, sort, rows and page, so a bookmark opens the same view.
2. Select a row for **At a glance**, or open the permanent record for full file hashes and settings evidence. **← All fingerprints** returns to the view the record was opened from; Back does too.
3. **Export results ↓** saves every matching record as JSON; on a record, **Download JSON ↓** saves that one and **Copy record link** copies its address. In a download, `first` is the instant the fingerprint was first seen, in UTC.

## Limits and troubleshooting

A fingerprint is a saved snapshot. A current file or model can differ from its historical record; changing a display name does not rewrite old evidence. On screens narrower than 900 pixels, a row opens the full record. The page needs JavaScript. Each node keeps its own record of a fingerprint, so the same snapshot on three nodes is three rows, each marked with its node; a row, its preview and its record link open that node's copy, and a full fingerprint without a node lists every copy. Retain the recorded hashes and identities when comparing benchmark results.

## Related

[Model configuration](/docs/model-guides/configuration) · [Files](/docs/model-guides/files)
