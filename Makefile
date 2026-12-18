.PHONY: help dev wasm build corpus-dev corpus_dev corpus-full corpus_full corpus-pd deploy deploy-check push-uploads push_uploads \
	test test-back test_back test-pipeline test_pipeline test-front test_front test-behavior test_behavior \
	patch minor-release major-release release release-patch release_patch release-minor release_minor release-major release_major release-dry

PYTHON ?= python

help:
	@echo "PianoSightRead Makefile Targets"
	@echo "-------------------------------"
	@echo "Development:"
	@echo "  make dev                  Build WASM and start frontend Vite dev server"
	@echo "  make wasm                 Compile Rust core engine to frontend/src/wasm-pkg"
	@echo "  make corpus-dev           Build starter offline frontend/public/corpus_dev.db"
	@echo "  make corpus-full          Build full lower-grade-focused frontend/public/corpus.db + QA report"
	@echo "  make corpus-pd            Build App-Store-safe corpus.db (--exclude-gpl --strict-us-pd)"
	@echo "  make build                Build Rust WASM + production frontend bundle"
	@echo ""
	@echo "Testing:"
	@echo "  make test                 Run ALL tests (backend, pipeline, frontend, behavior)"
	@echo "  make test-back            Rust fmt, clippy (-D warnings), and cargo test"
	@echo "  make test-pipeline        Python uv ruff check and pytest"
	@echo "  make test-front           Frontend TypeScript typecheck and Vitest unit tests"
	@echo "  make test-behavior        Cucumber / Playwright BDD browser tests"
	@echo "  (Underscore aliases also work: test_back, test_pipeline, test_front, test_behavior)"
	@echo ""
	@echo "iPad Deployment (portable CLI in .tools/, zero Windows daemons):"
	@echo "  make deploy               Download latest GitHub Release .ipa, sign & install over USB"
	@echo "  make deploy TAG=v0.1.0    Deploy a specific release tag to your USB-connected iPad"
	@echo "  make deploy IPA=file.ipa  Deploy a local .ipa file to your USB-connected iPad"
	@echo "  make deploy-check         Check iPad USB connection, Apple driver, and release status"
	@echo "  make push-uploads         Push personal MusicXML files from pipeline/local_custom/uploads/ to USB iPad Documents/Imports/"
	@echo ""
	@echo "SemVer Releases (updates versions, CHANGELOG.md, commits & tags vX.Y.Z):"
	@echo "  make patch                Cut a patch release (e.g. 0.1.0 -> 0.1.1)"
	@echo "  make minor-release        Cut a minor release (e.g. 0.1.0 -> 0.2.0)"
	@echo "  make major-release        Cut a major release (e.g. 0.1.0 -> 1.0.0)"
	@echo "  make release VERSION=x.y.z  Cut an explicit SemVer release"
	@echo "  make release-dry          Preview next patch release & changelog without modifying files"

# --- Development & Build ---

wasm:
	wasm-pack build engine --target web --out-dir ../frontend/src/wasm-pkg

corpus-dev:
	uv run --directory pipeline sightread-pipeline build-dev --output ../frontend/public/corpus_dev.db

corpus_dev: corpus-dev

corpus-full:
	uv run --directory pipeline sightread-pipeline build-full --output ../frontend/public/corpus.db --report .cache/corpus_qa.md

corpus_full: corpus-full

corpus-pd:
	uv run --directory pipeline sightread-pipeline build-full --exclude-gpl --strict-us-pd --output ../frontend/public/corpus.db --report .cache/corpus_qa.md

dev: wasm
	pnpm --dir frontend dev

build: wasm
	pnpm --dir frontend build

# --- Testing ---

test-back:
	cargo fmt --manifest-path engine/Cargo.toml -- --check
	cargo clippy --manifest-path engine/Cargo.toml --all-targets -- -D warnings
	cargo test --manifest-path engine/Cargo.toml

test_back: test-back

test-pipeline:
	uv run --directory pipeline ruff check .
	uv run --directory pipeline pytest

test_pipeline: test-pipeline

test-front:
	pnpm --dir frontend typecheck
	pnpm --dir frontend test

test_front: test-front

test-behavior:
	pnpm --dir frontend test:bdd

test_behavior: test-behavior

test: test-back wasm test-pipeline test-front test-behavior

# --- iPad USB Deployment ---

deploy:
	$(PYTHON) scripts/deploy_ipad.py $(if $(IPA),--ipa "$(IPA)") $(if $(TAG),--tag "$(TAG)") $(if $(UDID),--udid "$(UDID)")

deploy-check:
	$(PYTHON) scripts/deploy_ipad.py --check

push-uploads:
	$(PYTHON) scripts/push_uploads.py $(if $(DIR),--dir "$(DIR)") $(if $(BUNDLE_ID),--bundle-id "$(BUNDLE_ID)") $(if $(UDID),--udid "$(UDID)")

push_uploads: push-uploads

# --- SemVer Releases ---

patch:
	$(PYTHON) scripts/release.py patch

release-patch: patch
release_patch: patch

minor-release:
	$(PYTHON) scripts/release.py minor

release-minor: minor-release
release_minor: minor-release

major-release:
	$(PYTHON) scripts/release.py major

release-major: major-release
release_major: major-release

release:
	$(PYTHON) scripts/release.py $(VERSION)

release-dry:
	$(PYTHON) scripts/release.py patch --dry-run
