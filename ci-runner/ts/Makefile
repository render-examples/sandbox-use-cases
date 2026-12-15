# ci-runner (TypeScript). `make help` lists the targets.

# PG_PORT: the host port for the Postgres in compose.yaml, if 5432 is taken on your machine.
export PG_PORT ?= 5432
export DATABASE_URL ?= postgres://postgres:postgres@localhost:$(PG_PORT)/app
# Read by the runner (ci/config.ts): PLAN, SANDBOX_GROUP, TIMEOUT_SECONDS, EGRESS.
export PLAN ?= 4c-8g

.DEFAULT_GOAL := help
.PHONY: help test test-remote warm clean-snapshots test-ci db-up typecheck lint

help: ## List targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-16s %s\n", $$1, $$2}'

# Order-only (|): install when missing, but never re-install because of file timestamps.
node_modules:
	npm ci

test: | node_modules ## Run the whole suite here (needs Postgres at DATABASE_URL); JUnit goes to reports/
	rm -rf reports && mkdir -p reports
	npx vitest run app --reporter=default --reporter=junit --outputFile.junit=reports/junit-vitest.xml
	npx playwright test

test-remote: | node_modules ## Run `make test` on this working tree in a sandbox (warms on first use)
	@node ci/run.ts test

warm: | node_modules ## Rebuild the warm snapshot for PLAN now
	@node ci/run.ts warm

clean-snapshots: | node_modules ## Delete this example's snapshots (they also expire after 7 days unused)
	@node ci/run.ts clean-snapshots

test-ci: | node_modules ## Test the runner itself (fake SDK, no Render account needed)
	npx vitest run ci

typecheck: | node_modules ## Type-check app and runner
	npx tsc --noEmit

lint: | node_modules ## Check formatting and lint rules (Biome, see biome.json)
	npx biome check .

db-up: ## Start Postgres from compose.yaml and wait until it is healthy
	docker compose up -d --wait
