<!--docs
title = "Stored responses"
summary = "Inspect retained Responses objects and their continuation chains."
order = 50
covers = ["/responses"]
-->
# Stored responses

Inspect retained Responses objects and their continuation chains.

## Do it

1. Open **Responses**, set the filters (owner, model, status, input text, application, app context or a time range) and choose **Apply filters**. Times are in your account's zone. The address keeps the filters, so the view can be bookmarked.
2. Read the **Application** column to see which app account the caller's key was issued through. Italics indicate a label supplied by the caller. Older records may have no application.
3. Open the record to inspect saved input/output, app context, links to Model requests and the Event log, and previous/next chain links.
4. Use **Export JSON** for an authorized private copy. **Delete** asks once more before it removes the record, then returns to the ledger.

## Limits and troubleshooting

Stored Responses and ordinary request records are separate stores. Current account identity and sensitivity clearance still apply. A request sent without storage has no stored Responses object; a missing or hidden ID does not reveal another owner's record. By default, stored Responses stay until deleted. The control node clears previous expiry dates when retention is set to zero. [Settings](/docs/operations/settings-reference) can set a retention period, record cap or size cap.

A stored stream continues after the client disconnects. Its record appears after the generation finishes.
Background submissions are visible from the queued state. Use the [app-builder API](/docs/api/app-builder#app-chat) to follow events or cancel a running background response.
