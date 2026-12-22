# 1. Adopt suite-standards

Date: 2026-12-21

## Context

openWeightGym is the suite's core: Weight Room and the issuer, Turnstile, ToolLocker and the model servers. Every
other app calls it. It grew before the suite's standards, so it differs in stack, logs, configuration, database,
runtime and tests (`audit/migrate-openweightgym.md` in galaxy-standards lists each).

## Decision

openWeightGym moves onto suite-standards 0.1.9 in 15 phases, each shipped through `owg update; owg restart`, each
keeping every feature and able to be rolled back alone. The Turnstile API (`/v1`, `/owg`) keeps its paths, fields
and error shapes (suite decision 43). The version it meets is in `standards.lock`.

## Consequences

Updates follow the suite-standards changelog. The conformance check runs in CI and reports where the move stands;
it becomes a required check in phase 14. Departures from a standard are recorded in `standards.lock` and in an ADR
here (ADR 2).
