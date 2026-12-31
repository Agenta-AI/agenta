#!/usr/bin/env bash
set -euo pipefail

echo "🔧 Setting up Git hooks with pre-commit + gitleaks..."

# --- check dependencies ---
if ! command -v python3 >/dev/null 2>&1; then
  echo "❌ Python3 is required but not installed."
  exit 1
fi
if ! command -v pip3 >/dev/null 2>&1; then
  echo "❌ pip3 is required but not installed."
  exit 1
fi
if ! command -v pnpm >/dev/null 2>&1; then
  echo "❌ pnpm is required but not installed."
  exit 1
fi

# --- install pre-commit globally if missing ---
if ! command -v pre-commit >/dev/null 2>&1; then
  echo "📦 Installing pre-commit..."
  pip3 install pre-commit
fi

# --- install ruff globally if missing ---
if ! command -v ruff >/dev/null 2>&1; then
  echo "📦 Installing ruff..."
  pip3 install ruff
fi

# --- install gitleaks globally if missing ---
if ! command -v gitleaks >/dev/null 2>&1; then
  echo "📦 Installing gitleaks..."
  if command -v brew >/dev/null 2>&1; then
    brew install gitleaks
  else
    # fallback: go install (requires Go installed)
    go install github.com/zricethezav/gitleaks/v8@latest
    export PATH="$PATH:$(go env GOPATH)/bin"
    echo "----------------------------------------------------------------------"
    echo "⚠️⚠️ PLEASE ADD $(go env GOPATH)/bin TO YOUR PATH IN YOUR .bashrc OR .zshrc ⚠️⚠️"
    echo "----------------------------------------------------------------------"
  fi
fi

# --- install web workspace dependencies (prettier, eslint, etc.) ---
echo "📦 Installing web workspace dependencies..."
(cd web && pnpm install)

# --- install the hooks into .git/hooks/ (gitleaks on commit, all checks on push) ---
# pre-commit refuses to install while core.hooksPath is set. Older setups point it at .husky.
case "$(git config --local --get core.hooksPath || true)" in
  .husky | */.husky)
    echo "ℹ️  Unsetting core.hooksPath (.husky) so pre-commit can install the hooks."
    echo "   Other hooks kept in .husky/ (for example from GitButler or Entire) stop running. Reinstall them with their own tools."
    git config --local --unset core.hooksPath
    ;;
esac
echo "⚙️  Installing pre-commit and pre-push hooks..."
pre-commit install --install-hooks --hook-type pre-commit --hook-type pre-push

echo "✅ Setup complete! Commits scan staged changes for secrets. Other checks run on push, only on the files you changed."
