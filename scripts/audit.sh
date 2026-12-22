#!/usr/bin/env bash
# DEP-002: audit the locked runtime dependencies (every extra) against the advisory database.
# Accepted findings are listed with their expiry in SECURITY.md; past its expiry one fails the audit again.
set -euo pipefail
cd "$(dirname "$0")/.."
# nltk 3.10.3: IFEval (benchmarks/suites/ifeval) refuses any other version so that its scores stay
# comparable with the saved ones. Fixed in 3.10.4; re-pin with its baselines before this date.
NLTK_ACCEPTED_UNTIL=2027-01-31
exclude='^$'
if [[ $(date +%F) < $NLTK_ACCEPTED_UNTIL ]]; then exclude='^nltk=='; else echo "nltk 3.10.3's accepted findings ran out on $NLTK_ACCEPTED_UNTIL" >&2; fi
requirements=$(mktemp)
trap 'rm -f "$requirements"' EXIT
uv export --frozen --no-dev --no-emit-project --no-hashes --all-extras 2>/dev/null | grep -Ev "$exclude" > "$requirements"
uvx pip-audit==2.10.1 --strict --disable-pip --no-deps -r "$requirements"
