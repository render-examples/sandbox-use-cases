# ci-runner (TypeScript). `make help` lists the targets.

export DATABASE_URL ?= postgres://postgres:postgres@localhost:5432/app

.DEFAULT_GOAL := help
.PHONY: help test db-up

help: ## List targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-16s %s\n", $$1, $$2}'

node_modules: package-lock.json
	npm ci
	@touch node_modules

test: node_modules ## Run the whole suite here (needs Postgres at DATABASE_URL); JUnit goes to reports/
	rm -rf reports && mkdir -p reports
	npx vitest run app --reporter=default --reporter=junit --outputFile.junit=reports/junit-vitest.xml
	npx playwright test

db-up: ## Start Postgres from compose.yaml and wait until it is healthy
	docker compose up -d --wait
