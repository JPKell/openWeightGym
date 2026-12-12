<!--docs
title = "Alerts"
summary = "Investigate operational episodes and distinguish acknowledgment from recovery."
order = 110
covers = ["/alerts"]
-->
# Alerts

Investigate operational episodes and distinguish acknowledgment from recovery.

## Do it

1. Open **Alerts**, choose an episode and inspect its timeline and investigation steps.
2. Select **Acknowledge** to record that it has been seen.
3. Follow the permitted investigation links. Use **Mark incident reviewed** for an incident requiring manual review.

## Options

**Media storage free below** watches the control node's storage volume for retained media.
Set it under **Settings → Platform → Alerts and notifications**. Zero disables the threshold.

The offered scopes distinguish open episodes, history, unacknowledged items, manual review and unknown recovery. Delivery status is shown alongside an episode when retained.

## Limits and troubleshooting

Acknowledgment does not resolve a condition. Missing telemetry can mean sleep, disconnection or a stopped service; it establishes neither failure nor recovery. Spending episodes use recorded costs and exclude unknown/in-flight costs. Configure notification policy under **Settings → Alerts**.
