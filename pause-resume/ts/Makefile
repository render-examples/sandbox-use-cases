# pause-resume (TypeScript). `make help` lists the targets.
.DEFAULT_GOAL := help
.PHONY: help e2e verify test typecheck lint

help: ## List targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-12s %s\n", $$1, $$2}'

node_modules:
	npm ci

e2e: | node_modules ## Suspend, wake and check a real sandbox (E2E_IDLE=1 adds the idle check)
	@node e2e/run.ts

verify: ## Install, run offline checks, then the e2e check; prints PASS, COMMIT and VERIFIED_AT
	@bash scripts/verify.sh

test: | node_modules ## Unit tests against a fake SDK. No Render account needed.
	npx vitest run

typecheck: | node_modules ## Type-check with tsc
	npx tsc --noEmit

lint: | node_modules ## Check formatting and lint rules (Biome)
	npx biome check .
