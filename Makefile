BUN := $(shell which bun 2>/dev/null || echo $(HOME)/.bun/bin/bun)
RUFF_VERSION := 0.15.1
RUFF_VENV ?= $(HOME)/.local/share/taxharness/ruff-venv
RUFF := $(shell ([ -x "$(RUFF_VENV)/bin/ruff" ] && echo "$(RUFF_VENV)/bin/ruff") || ([ -x "$(HOME)/.local/bin/ruff" ] && echo "$(HOME)/.local/bin/ruff") || command -v ruff 2>/dev/null || echo "$(HOME)/.local/bin/ruff")
Q := $(if $(filter 1,$(VERBOSE)),,@)
BUN_RUN := $(BUN) run $(if $(filter 1,$(VERBOSE)),,--silent)
BUILD_ARGS := $(if $(filter 1,$(VERBOSE)),,--logLevel warn)

GITLEAKS_VERSION := 8.30.1
GITLEAKS_INSTALL_DIR ?= $(HOME)/.local/bin
SEMGUARD_TAG := v0.11
SEMGUARD_VERSION := 0.11.0
SEMGUARD_INSTALL_DIR ?= $(HOME)/.local/bin
SEMGUARD := $(shell ([ -x "$(SEMGUARD_INSTALL_DIR)/semguard" ] && echo "$(SEMGUARD_INSTALL_DIR)/semguard") || command -v semguard 2>/dev/null || echo "$(SEMGUARD_INSTALL_DIR)/semguard")

.PHONY: install install-hooks install-ruff install-gitleaks install-semguard secret-scan secret-scan-staged typecheck check-biome lint lint-python lint-semguard format format-check lint-comments lint-duplicates lint-filesize lint-filesize-near lint-exports lint-schema-reachability lint-app-mount lint-wall-clock anchored-files build bundle-budget build-release test golden check check-static check-fast check-active-docs check-coverage-tracker check-proof-sync-gate evidence-rollover verify-all verify-release verify-export-gates verify-formal-states-txf verify-formal-z3 verify-formal-mutation eval eval-tcb serve dev e2e stage-forms fetch-forms cleanup-worktrees oracle-taxsim audit-pdf-visuals

install:
	$(BUN) install
	$(MAKE) install-hooks

install-hooks:
	git config core.hooksPath .githooks

install-ruff:
	$(Q)python3 -m venv "$(RUFF_VENV)"
	$(Q)"$(RUFF_VENV)/bin/pip" install --disable-pip-version-check "ruff==$(RUFF_VERSION)"
	$(Q)printf 'installed %s at %s\n' "$$("$(RUFF_VENV)/bin/ruff" --version)" "$(RUFF_VENV)/bin/ruff"

typecheck:
	$(Q)$(BUN_RUN) typecheck

check-biome:
	$(Q)$(BUN_RUN) check:biome

lint:
	$(Q)$(BUN_RUN) lint

format:
	$(Q)$(BUN_RUN) format

format-check:
	$(Q)$(BUN_RUN) format-check

lint-comments:
	$(Q)$(BUN_RUN) lint:comments

lint-duplicates:
	$(Q)$(BUN_RUN) lint:duplicates

lint-filesize:
	$(Q)$(BUN_RUN) lint:filesize

lint-filesize-near:
	$(Q)$(BUN) scripts/lint/lint-filesize.ts --near $(or $(NEAR),10)

anchored-files:
	$(Q)PYTHONDONTWRITEBYTECODE=1 python3 -S -c 'import sys; sys.path.insert(0, "formal/z3"); from coverage_ratchet_map import ANCHORED_FILE_VERIFICATION; print("\n".join(sorted(ANCHORED_FILE_VERIFICATION)))'

lint-exports:
	$(Q)$(BUN_RUN) lint:exports

lint-schema-reachability:
	$(Q)$(BUN_RUN) lint:schema-reachability

lint-app-mount:
	$(Q)$(BUN_RUN) lint:app-mount

lint-wall-clock:
	$(Q)$(BUN_RUN) lint:wall-clock

install-gitleaks:
	$(Q)set -eu; \
	os="$$(uname -s)"; arch="$$(uname -m)"; \
	case "$$os" in Linux) os=linux ;; Darwin) os=darwin ;; *) echo "install-gitleaks: unsupported OS $$os" >&2; exit 1 ;; esac; \
	case "$$arch" in x86_64|amd64) arch=x64 ;; arm64|aarch64) arch=arm64 ;; *) echo "install-gitleaks: unsupported arch $$arch" >&2; exit 1 ;; esac; \
	asset="gitleaks_$(GITLEAKS_VERSION)_$${os}_$${arch}.tar.gz"; \
	case "$$asset" in \
		gitleaks_$(GITLEAKS_VERSION)_linux_x64.tar.gz) sha=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;; \
		gitleaks_$(GITLEAKS_VERSION)_linux_arm64.tar.gz) sha=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080 ;; \
		gitleaks_$(GITLEAKS_VERSION)_darwin_x64.tar.gz) sha=dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709 ;; \
		gitleaks_$(GITLEAKS_VERSION)_darwin_arm64.tar.gz) sha=b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5 ;; \
		*) echo "install-gitleaks: no pinned checksum for $$asset" >&2; exit 1 ;; esac; \
	tmp="$$(mktemp -d)"; trap 'rm -rf "$$tmp"' EXIT; \
	curl -fsSL -o "$$tmp/$$asset" "https://github.com/gitleaks/gitleaks/releases/download/v$(GITLEAKS_VERSION)/$$asset"; \
	if command -v sha256sum >/dev/null 2>&1; then printf '%s  %s\n' "$$sha" "$$tmp/$$asset" | sha256sum -c - >/dev/null; \
	else printf '%s  %s\n' "$$sha" "$$tmp/$$asset" | shasum -a 256 -c - >/dev/null; fi; \
	tar -xzf "$$tmp/$$asset" -C "$$tmp" gitleaks; \
	mkdir -p "$(GITLEAKS_INSTALL_DIR)"; install -m 0755 "$$tmp/gitleaks" "$(GITLEAKS_INSTALL_DIR)/gitleaks"; \
	printf 'installed %s at %s\n' "$$("$(GITLEAKS_INSTALL_DIR)/gitleaks" version)" "$(GITLEAKS_INSTALL_DIR)/gitleaks"

install-semguard:
	$(Q)set -eu; \
	if [ -x "$(SEMGUARD_INSTALL_DIR)/semguard" ] && [ "$$("$(SEMGUARD_INSTALL_DIR)/semguard" --version 2>/dev/null || true)" = "semguard $(SEMGUARD_VERSION)" ]; then \
		printf 'semguard %s already installed at %s\n' "$(SEMGUARD_VERSION)" "$(SEMGUARD_INSTALL_DIR)/semguard"; \
		exit 0; \
	fi; \
	os="$$(uname -s)"; arch="$$(uname -m)"; \
	case "$$os/$$arch" in \
		Linux/x86_64) target=x86_64-unknown-linux-musl; sha=5689f73c8351928634df1c2d0d3bec90dbe1f6509ef04c1c5a6f7450b4d11148 ;; \
		Linux/aarch64|Linux/arm64) target=aarch64-unknown-linux-musl; sha=2e525bfce34b6c3de9ddfa84788bc8db04aa013b3c46e7d3b7adbc6d052e1eb1 ;; \
		Darwin/arm64) target=aarch64-apple-darwin; sha=90fc6c81a859b7ee10d3918c148fc0a1c161a271da45b3b69505b7178766d0da ;; \
		Darwin/x86_64) target=x86_64-apple-darwin; sha=64fddc5eb89cb9606cbbbe6516fd1a25228217c9a6734fde315d951f16b6a350 ;; \
		*) echo "install-semguard: unsupported $$os/$$arch" >&2; exit 1 ;; esac; \
	asset="semguard-$${target}.tar.gz"; \
	tmp="$$(mktemp -d)"; trap 'rm -rf "$$tmp"' EXIT; \
	curl -fsSL -o "$$tmp/$$asset" "https://github.com/leostera/semguard/releases/download/$(SEMGUARD_TAG)/$$asset"; \
	if command -v sha256sum >/dev/null 2>&1; then printf '%s  %s\n' "$$sha" "$$tmp/$$asset" | sha256sum -c - >/dev/null; \
	else printf '%s  %s\n' "$$sha" "$$tmp/$$asset" | shasum -a 256 -c - >/dev/null; fi; \
	tar -xzf "$$tmp/$$asset" -C "$$tmp"; \
	mkdir -p "$(SEMGUARD_INSTALL_DIR)"; install -m 0755 "$$tmp/semguard-$$target/semguard" "$(SEMGUARD_INSTALL_DIR)/semguard"; \
	printf 'installed %s at %s\n' "$$("$(SEMGUARD_INSTALL_DIR)/semguard" --version)" "$(SEMGUARD_INSTALL_DIR)/semguard"

lint-semguard:
	$(Q)bin="$$(command -v "$(SEMGUARD)" 2>/dev/null || true)"; \
	if [ -z "$$bin" ] || [ ! -x "$$bin" ]; then \
		printf 'error: semguard %s is required; install with: make install-semguard\n' "$(SEMGUARD_VERSION)" >&2; \
		exit 1; \
	fi; \
	version=$$("$$bin" --version) && [ "$$version" = "semguard $(SEMGUARD_VERSION)" ] || { \
		printf 'error: expected semguard %s; run make install-semguard\n' "$(SEMGUARD_VERSION)" >&2; exit 1; \
	}; \
	"$$bin" check --no-server && $(BUN) scripts/lint/lint-semguard-baseline.ts

# Prefer a gitleaks binary (pinned rules in .gitleaks.toml); fall back to the
# zero-dependency Bun scanner on offline machines unless REQUIRE_GITLEAKS=1.
# The working-tree scan uses `.gitleaks.worktree.toml` (which extends
# `.gitleaks.toml`) so untracked local `.env`/private files are ignored; pass
# GITLEAKS_LOG_OPTS (e.g. "<base>..HEAD") to also scan commit history with the
# history-safe `.gitleaks.toml`.
secret-scan:
	$(Q)set -eu; \
	bin="$$(command -v gitleaks 2>/dev/null || true)"; \
	if [ -z "$$bin" ] && [ -x "$(GITLEAKS_INSTALL_DIR)/gitleaks" ]; then bin="$(GITLEAKS_INSTALL_DIR)/gitleaks"; fi; \
	if [ -n "$$bin" ]; then \
		$(BUN_RUN) scripts/lint/lint-secrets.ts --filenames-only; \
		"$$bin" detect --source . --config .gitleaks.worktree.toml --redact --no-banner --no-git; \
		if [ -n "$(GITLEAKS_LOG_OPTS)" ]; then \
			"$$bin" git --config .gitleaks.toml --redact --no-banner --log-opts="$(GITLEAKS_LOG_OPTS)" .; \
		fi; \
	elif [ "$(REQUIRE_GITLEAKS)" = "1" ]; then \
		printf 'error: gitleaks %s is required (REQUIRE_GITLEAKS=1); install with: make install-gitleaks\n' "$(GITLEAKS_VERSION)" >&2; \
		exit 1; \
	else $(BUN_RUN) scripts/lint/lint-secrets.ts; fi

secret-scan-staged:
	$(Q)set -eu; \
	bin="$$(command -v gitleaks 2>/dev/null || true)"; \
	if [ -z "$$bin" ] && [ -x "$(GITLEAKS_INSTALL_DIR)/gitleaks" ]; then bin="$(GITLEAKS_INSTALL_DIR)/gitleaks"; fi; \
	if [ -n "$$bin" ]; then \
		$(BUN_RUN) scripts/lint/lint-secrets.ts --staged --filenames-only; \
		"$$bin" protect --staged --source . --config .gitleaks.toml --redact --no-banner; \
	else $(BUN_RUN) scripts/lint/lint-secrets.ts --staged; fi

lint-python:
	$(Q)ruff_bin="$$(command -v "$(RUFF)" 2>/dev/null || true)"; \
	if [ -z "$$ruff_bin" ] || [ ! -f "$$ruff_bin" ] || [ ! -x "$$ruff_bin" ]; then \
		printf 'error: ruff %s is required for Python linting, but "%s" was not found or is not executable.\n' "$(RUFF_VERSION)" "$(RUFF)" >&2; \
		printf 'Install the pinned version with:\n  make install-ruff\n(or: pip install ruff==%s / uv tool install ruff==%s)\n' "$(RUFF_VERSION)" "$(RUFF_VERSION)" >&2; \
		exit 1; \
	fi; \
	ruff_version="$$("$$ruff_bin" --version 2>/dev/null || true)"; \
	case "$$ruff_version" in \
		"ruff $(RUFF_VERSION)"|"ruff $(RUFF_VERSION) "*) ;; \
		*) \
			printf 'error: ruff %s is required for Python linting, but "%s" reports "%s".\n' "$(RUFF_VERSION)" "$$ruff_bin" "$$ruff_version" >&2; \
			printf 'Install the pinned version with:\n  make install-ruff\n(or: pip install ruff==%s / uv tool install ruff==%s)\n' "$(RUFF_VERSION)" "$(RUFF_VERSION)" >&2; \
			exit 1;; \
	esac; \
	"$$ruff_bin" check formal scripts

build:
	$(Q)$(BUN_RUN) build $(BUILD_ARGS)
	$(Q)printf 'build ok\n'
	$(Q)$(BUN_RUN) stage:forms

build-release:
	$(Q)$(BUN_RUN) build:release

bundle-budget:
	$(Q)$(BUN_RUN) bundle-budget

# TEST_SHARD=<index>/<count> (e.g. 2/3) runs only that Vitest shard; unset runs the whole suite.
test:
	$(Q)$(BUN) scripts/verify/run-tests-cached.ts $(if $(TEST_SHARD),--shard=$(TEST_SHARD))

golden:
	$(Q)$(BUN_RUN) golden

check-active-docs:
	$(Q)$(BUN) --no-env-file scripts/verify/check-active-docs.ts

check-coverage-tracker:
	$(Q)$(BUN_RUN) check:coverage-tracker

check-proof-sync-gate:
	$(Q)PYTHONDONTWRITEBYTECODE=1 python3 -S formal/z3/proof_sync_gate.py --self-test

evidence-rollover:
	$(BUN) --no-env-file scripts/e2e/evidence.ts rollover

check-static:
	$(Q)RUFF="$(RUFF)" SEMGUARD="$(SEMGUARD)" BUN="$(BUN)" VERBOSE="$(VERBOSE)" $(BUN) scripts/verify/run-graph.ts check-static

check-fast:
	$(Q)RUFF="$(RUFF)" SEMGUARD="$(SEMGUARD)" BUN="$(BUN)" VERBOSE="$(VERBOSE)" REQUIRE_GITLEAKS="$(REQUIRE_GITLEAKS)" GITLEAKS_LOG_OPTS="$(GITLEAKS_LOG_OPTS)" GITLEAKS_INSTALL_DIR="$(GITLEAKS_INSTALL_DIR)" $(BUN) scripts/verify/run-graph.ts check-fast

check: check-fast test

verify-all:
	$(Q)$(BUN) scripts/verify/verify-all.ts

verify-release:
	$(Q)set -e; \
	run() { stage="$$1"; shift; printf '\n=== verify-release: %s ===\n' "$$stage"; "$$@" || { printf '\nverify-release FAILED at stage: %s\n' "$$stage" >&2; exit 1; }; }; \
	run e2e $(MAKE) e2e; \
	run mcp-live $(BUN_RUN) test:mcp:live; \
	run replay-parity $(BUN) scripts/dev/replay-parity.ts; \
	run eval $(MAKE) eval; \
	run export-gates $(MAKE) verify-export-gates

FORMAL_DIR := formal
FORMAL_PY := $(if $(wildcard $(FORMAL_DIR)/.venv/bin/python),$(FORMAL_DIR)/.venv/bin/python,python3)

audit-pdf-visuals:
	$(Q)$(BUN) scripts/verify/audit-pdf-visuals.ts

verify-export-gates:
	$(Q)$(BUN) scripts/verify/run-export-gates.ts --formal-dir $(FORMAL_DIR) --bun $(BUN) $(if $(SPECS),--spec $(SPECS))

verify-formal-states-txf:
	$(Q)$(BUN) scripts/verify/run-formal-states-txf.ts --formal-dir $(FORMAL_DIR) --bun $(BUN) $(if $(SPECS),--spec $(SPECS))

verify-formal-z3:
	$(Q)PYTHONDONTWRITEBYTECODE=1 $(BUN) scripts/verify/run-formal-z3.ts --formal-dir $(FORMAL_DIR) --bun $(BUN) --python $(FORMAL_PY)

# TS-side mutation fidelity: mutate src/tax/ operators on isolated temp copies; every live mutant must
# fail the certified Z3 replay semantically (0 anchor-only kills; src/ is never modified).
verify-formal-mutation:
	$(Q)PYTHONDONTWRITEBYTECODE=1 $(BUN) $(FORMAL_DIR)/mutation/coverage-manifest.ts --python $(FORMAL_PY)
	$(Q)PYTHONDONTWRITEBYTECODE=1 $(BUN) $(FORMAL_DIR)/mutation/check-mutation-fidelity.ts --python $(FORMAL_PY)
	$(Q)PYTHONDONTWRITEBYTECODE=1 $(BUN) $(FORMAL_DIR)/mutation/federal-conservation.ts $(FORMAL_PY)

# Domain tax-extraction eval harness. Offline by default; pass flags via EVAL_ARGS,
# e.g. make eval EVAL_ARGS="--input cases.jsonl --json reports/eval.json"
eval:
	$(Q)$(BUN) scripts/eval/eval-synthetic-colab.ts --smoke $(EVAL_ARGS)

eval-tcb:
	$(Q)$(BUN) scripts/eval/taxcalcbench/run-tcb.ts --tcb "$(TCB)" $(TCB_ARGS)

serve: build
	$(BUN) src/server/local-server.ts

dev: build
	$(BUN) src/server/local-server.ts

stage-forms:
	$(Q)$(BUN_RUN) stage:forms

e2e: $(if $(TAXHARNESS_URL),,$(if $(filter 1,$(E2E_PREBUILT)),stage-forms,build))
	@if [ -n "$$TAXHARNESS_URL" ]; then \
		bash scripts/e2e/e2e-agent-browser.sh; \
	else \
		set -e; \
		tmp=$${TMPDIR:-/tmp}; \
		log=$$tmp/taxharness-e2e-server-$$$$.log; \
		hub=$$(mktemp -d "$$tmp/taxharness-e2e-hub.XXXXXX"); \
		server=; \
		trap 'if [ -n "$$server" ]; then kill $$server 2>/dev/null || true; fi; rm -rf -- "$$hub" "$$log"' EXIT; \
		TAXHARNESS_WORKSPACE_DIR=$$hub TAXHARNESS_PORT=0 $(BUN) src/server/local-server.ts >$$log 2>&1 & server=$$!; \
		url=; \
		i=0; \
		while true; do \
			if ! kill -0 "$$server" 2>/dev/null; then \
				printf 'e2e server exited before becoming healthy; log: %s\n' "$$log" >&2; \
				cat "$$log" >&2 || true; \
				exit 1; \
			fi; \
			if [ -z "$$url" ]; then \
				url=$$(awk '/^TaxHarness local server running at http:\/\/[^[:space:]]+$$/ { print $$NF; exit }' "$$log" || true); \
			fi; \
			if [ -n "$$url" ] && curl -fsS "$$url/health" >/dev/null 2>&1; then \
				break; \
			fi; \
			i=$$((i+1)); \
			if [ $$i -ge 100 ]; then \
				printf 'e2e server failed to start; log: %s\n' "$$log" >&2; \
				cat "$$log" >&2 || true; \
				exit 1; \
			fi; \
			sleep 0.1; \
		done; \
		TAXHARNESS_URL="$$url" bash scripts/e2e/e2e-agent-browser.sh; \
	fi

# TAXSIM-35 differential. Default is --dry-run (offline). For a comparison pass the TAXSIM output and the
# same seed/count, e.g. make oracle-taxsim ORACLE_TAXSIM_ARGS="--input taxsim-out.csv --seed 20260101 --count 120"
oracle-taxsim:
	$(BUN) scripts/taxsim/oracle-taxsim.ts $(ORACLE_TAXSIM_ARGS)

fetch-forms:
	bash scripts/dev/fetch-forms.sh

cleanup-worktrees:
	$(Q)bash scripts/dev/cleanup-worktrees.sh $(if $(filter 1,$(DRY_RUN)),--dry-run,)

