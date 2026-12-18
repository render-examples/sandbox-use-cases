# run-ai-code-safely (TypeScript). `make help` lists the targets.

# The server reads ../.env if it exists (see ../.env.example). Variables already in your shell win.
PORT ?= 3000

.DEFAULT_GOAL := help
.PHONY: help dev test typecheck lint e2e

help: ## List targets
	@grep -E '^[a-z0-9-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-12s %s\n", $$1, $$2}'

# Order-only (|): install when missing, but never re-install because of file timestamps.
node_modules:
	npm ci

dev: | node_modules ## Run the API on localhost:PORT (default 3000), restarting on changes (sandboxes run on Render)
	PORT=$(PORT) node --env-file-if-exists=../.env --watch app/src/main.ts

test: | node_modules ## Unit tests (fake SDK, no Render account needed)
	npx vitest run

typecheck: | node_modules ## Type-check against the real SDK's types
	npx tsc --noEmit

lint: | node_modules ## Check formatting and lint rules (Biome, see biome.json)
	npx biome check .

e2e: ## Run scripts/e2e.sh against E2E_BASE_URL (default: localhost:PORT); needs RUNNER_TOKEN, RENDER_API_KEY
	E2E_BASE_URL="$${E2E_BASE_URL:-http://localhost:$(PORT)}" bash ../scripts/e2e.sh
