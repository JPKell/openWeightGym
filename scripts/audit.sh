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
# Pillow 13.0.0, GHSA-rr9w-vmjp-9cg9 (CVE-2026-137940): ImageMath integer division or modulo can raise a
# hardware exception. No release fixes it yet; OWG's only ImageMath use (mirrorwall/control_image.py) adds,
# subtracts and multiplies float images, never divides. Upgrade Pillow when a fix ships, before this date.
PILLOW_ACCEPTED_UNTIL=2027-01-31
ignore=()
if [[ $(date +%F) < $PILLOW_ACCEPTED_UNTIL ]]; then ignore=(--ignore-vuln GHSA-rr9w-vmjp-9cg9); else echo "Pillow's accepted finding ran out on $PILLOW_ACCEPTED_UNTIL" >&2; fi
requirements=$(mktemp)
trap 'rm -f "$requirements"' EXIT
# The suite's own packages come from git at a locked commit (JPKell/suite-packages): pip-audit cannot pin a
# URL requirement, and no advisory database lists them. Their own dependencies are in the export and audited.
uv export --frozen --no-dev --no-emit-project --no-hashes --all-extras 2>/dev/null | grep -Ev "$exclude" | grep -v ' @ git+' > "$requirements"
uvx pip-audit==2.10.1 --strict --disable-pip --no-deps "${ignore[@]}" -r "$requirements"
