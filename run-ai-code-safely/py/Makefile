# run-ai-code-safely (Python). `make help` lists the targets.

# The server reads ../.env if it exists (see ../.env.example).
PORT ?= 3000
ENV_FILE := $(wildcard ../.env)

.DEFAULT_GOAL := help
.PHONY: help dev test typecheck lint e2e

help: ## List targets
	@grep -E '^[a-z0-9-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-12s %s\n", $$1, $$2}'

# `uv run` installs from uv.lock on first use and is a no-op after that.
dev: ## Run the API on localhost:PORT (default 3000), restarting on changes (sandboxes run on Render)
	uv run $(if $(ENV_FILE),--env-file $(ENV_FILE)) uvicorn app.main:app --reload --port $(PORT)

test: ## Unit tests (fake SDK, no Render account needed)
	uv run pytest -q

typecheck: ## Type-check against the real SDK's types
	uv run pyright

lint: ## Lint and check formatting (ruff)
	uvx ruff check .
	uvx ruff format --check .

e2e: ## Run scripts/e2e.sh against E2E_BASE_URL (default: localhost:PORT); needs RUNNER_TOKEN, RENDER_API_KEY
	E2E_BASE_URL="$${E2E_BASE_URL:-http://localhost:$(PORT)}" bash ../scripts/e2e.sh
