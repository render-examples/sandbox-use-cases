# ci-runner (Python). `make help` lists the targets.

# PG_PORT: the host port for the Postgres in compose.yaml, if 5432 is taken on your machine.
export PG_PORT ?= 5432
export DATABASE_URL ?= postgres://postgres:postgres@localhost:$(PG_PORT)/app
# Read by the runner (ci/config.py): PLAN, SANDBOX_GROUP, TIMEOUT_SECONDS, EGRESS.
export PLAN ?= 4c-8g

.DEFAULT_GOAL := help
.PHONY: help test test-remote warm clean-snapshots test-ci db-up

help: ## List targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-16s %s\n", $$1, $$2}'

# `uv run` installs from uv.lock on first use and is a no-op after that.
test: ## Run the whole suite here (needs Postgres at DATABASE_URL); JUnit goes to reports/
	rm -rf reports && mkdir -p reports
	uv run pytest --junitxml=reports/junit-pytest.xml --tracing=retain-on-failure --output=reports/test-results

test-remote: ## Run `make test` on this working tree in a sandbox (warms on first use)
	@uv run python -m ci.run test

warm: ## Rebuild the warm snapshot for PLAN now
	@uv run python -m ci.run warm

clean-snapshots: ## Delete this example's snapshots (they also expire after 7 days unused)
	@uv run python -m ci.run clean-snapshots

test-ci: ## Test the runner itself (fake SDK, no Render account needed) and type-check it against the real SDK
	uv run pytest ci/tests
	uv run pyright

db-up: ## Start Postgres from compose.yaml and wait until it is healthy
	docker compose up -d --wait
