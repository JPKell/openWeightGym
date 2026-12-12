<!--docs
title = "Stored responses"
summary = "Inspect retained Responses objects and their continuation chains."
order = 50
covers = ["/responses"]
-->
# Stored responses

Inspect retained Responses objects and their continuation chains.

## Do it

1. Open **Responses** and use its owner, model, status and text filters to find a record.
2. Read the **Application** column to see which app account the caller's key was issued through. Italics indicate a label supplied by the caller. Older records may have no application.
3. Open the record to inspect saved input/output, request links and previous/next chain links.
4. Use its JSON export for an authorized private copy; confirm deletion when removing a record.

## Limits and troubleshooting

Stored Responses and ordinary request records are separate stores. Current account identity and sensitivity clearance still apply. A request sent without storage has no stored Responses object; a missing or hidden ID does not reveal another owner's record. By default, stored Responses stay until deleted. The control node clears previous expiry dates when retention is set to zero. [Settings](/docs/operations/settings-reference) can set a retention period, record cap or size cap.
