#!/usr/bin/env bash
# Lint and format check (CI-002): the same steps CI runs.
#   ruff check            the rules in pyproject.toml (real bugs: syntax, undefined names)
#   ruff format --check   every tracked Python file that is not in scripts/format-baseline.txt;
#                         the baseline lists old files not yet formatted. It only shrinks: a file
#                         that now formats cleanly must be removed from it, and a new file must be formatted.
set -euo pipefail
cd "$(dirname "$0")/.."
ruff=(ruff)
command -v ruff >/dev/null || ruff=(python -m ruff)
"${ruff[@]}" check .
mapfile -t tracked < <(git ls-files '*.py')
mapfile -t baseline < <(grep -v '^#' scripts/format-baseline.txt)
checked=()
for file in "${tracked[@]}"; do
  [[ -f $file ]] || continue
  grep -qxF -- "$file" scripts/format-baseline.txt || checked+=("$file")
done
"${ruff[@]}" format --check "${checked[@]}"
stale=()
for file in "${baseline[@]}"; do
  [[ -f $file ]] || { stale+=("$file (gone)"); continue; }
  "${ruff[@]}" format --check --quiet "$file" >/dev/null 2>&1 && stale+=("$file (now formatted)")
done
if ((${#stale[@]})); then
  printf 'Remove these from scripts/format-baseline.txt:\n'; printf '  %s\n' "${stale[@]}"; exit 1
fi
echo "format: ${#checked[@]} files checked, ${#baseline[@]} old files in the baseline"
