# Commands for working on openWeightGym (galaxy-standards docs/docker.md, CI-002). `make help` lists them.
# Deployment is not here: `owg update; owg restart` is the only route (AGENTS.md).
SHELL := bash
# A separate environment, so the one a service runs from (.venv) is never touched by a check.
export UV_PROJECT_ENVIRONMENT := .venv-ci
EXTRAS := --extra dev --extra benchmarks --extra postgresql --extra knowledge --extra console --group lint

.PHONY: help sync lint typecheck history test browser audit check docs web ci
help:
	@grep -E '^[a-z-]+:.*?## ' $(MAKEFILE_LIST) | awk -F':.*?## ' '{printf "  %-10s %s\n", $$1, $$2}'

sync: ## install the locked dependencies into .venv-ci
	uv sync --frozen $(EXTRAS)

lint: sync ## ruff check and format check (old files are in scripts/format-baseline.txt)
	uv run --frozen scripts/lint.sh

typecheck: sync ## mypy: no file worse than scripts/mypy-baseline.json
	uv run --frozen python scripts/mypy-baseline.py

history: sync ## the Alembic history: one linear branch per stream (ADR 0004)
	uv run --frozen python -m db.alembic_history --check

test: sync ## the tests, without the browser ones
	uv run --frozen pytest -q

browser: sync ## all tests, including the ones that drive Chromium
	uv run --frozen pytest -q --browser

docs: sync ## the app-builder brief and documentation coverage
	uv run --frozen pytest -q -n 0 tests/test_api_guide.py
	uv run --frozen python scripts/docs-coverage.py

web: ## the React console: locked install, types, tests, build, npm audit (needs NODE_AUTH_TOKEN; see web/.npmrc)
	cd web && npm ci --no-audit --no-fund && npm run lint && npm test && npm run build && npm audit --omit=dev --audit-level=high

audit: ## pip-audit on the locked runtime dependencies
	scripts/audit.sh

check: ## suite conformance (reports where the move stands; needs read access to galaxy-standards)
	uvx --from "git+https://github.com/JPKell/galaxy-standards@conformance-v0.1.11#subdirectory=tools/conformance" suite-conformance .

ci: lint typecheck history test docs web audit ## the CI steps, locally: run before every push (CI-002)
