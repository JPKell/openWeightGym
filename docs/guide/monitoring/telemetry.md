<!--docs
title = "Telemetry"
summary = "Inspect host sensors and retained resource history."
order = 100
covers = ["/telemetry"]
-->
# Telemetry

Inspect host sensors and retained resource history.

## Do it

1. Open **Telemetry**. The fleet overview shows every physical host, its GPUs and how fresh its readings are.
2. Choose a host in **Physical hosts**, or a GPU in a host's card. The host's address
   (`/telemetry/FINGERPRINT`) can be bookmarked; Back returns to the previous host.
3. Under **Resource history**, pick a device tab and a sensor. **Compare GPUs** draws one line per GPU.
   Choose a range, or type **Hours** and **Until** (read in your account's zone; empty means now)
   and press **Show**. The range is kept in the address.
4. Point at a graph to read a moment, in your zone and in UTC. With the graph focused, the arrow keys
   move the readout, and + and − zoom. Drag across a graph to zoom to that span; **Reset zoom**
   shows the whole range again. **Expand** opens a larger copy.
5. The right column lists the host's models, its installed services and engines (with `manage-settings`),
   its devices and disks, and **Wake** for each of its nodes (with `front-wake`).

The page asks again every few seconds. It waits while you drag across a graph, while the larger
copy is open, and while the range has changes you have not shown.

## Limits and troubleshooting

An absent sensor reading is unknown, not zero. Missing history does not establish inactivity. Host physical identity and compute-node names can have different lifetimes; compare the recorded host and time range when investigating a change.

When a refresh fails, the last snapshot stays on the page with a notice, and the page keeps trying.
A host outside the current inventory, reached from an Event log entry, shows retained history only.
Heat colours run from the palette's success colour to its danger colour.
