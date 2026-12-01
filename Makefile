PNPM ?= pnpm

.PHONY: dev run build test

dev run:
	$(PNPM) dev

build:
	$(PNPM) build

test:
	$(PNPM) test
	cargo test --workspace
