#!/usr/bin/env bash
# Auto-commit everything whenever Claude Code finishes a task.
#
# Wired up as a "Stop" hook in .claude/settings.json. It stages every change and
# makes a timestamped commit if anything changed. It does NOT push — publishing
# stays a deliberate `git push` you run yourself. It never blocks Claude from
# stopping: on any problem it just exits 0.
#
# To disable: remove the "Stop" hook from .claude/settings.json (or delete this
# file). To review hooks interactively, run /hooks.
set -u

# Resolve the repo root from this script's own location, so it works no matter
# what directory the hook is invoked from.
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)" || exit 0
cd "$REPO" || exit 0

# Bail quietly if this somehow isn't a git repo.
git rev-parse --git-dir >/dev/null 2>&1 || exit 0

git add -A >/dev/null 2>&1

if git diff --cached --quiet; then
	# Nothing staged — nothing to do.
	printf '{"suppressOutput": true}\n'
	exit 0
fi

stamp="$(date '+%Y-%m-%d %H:%M:%S')"
if git commit -q -m "Auto-commit from Claude Code — $stamp" >/dev/null 2>&1; then
	branch="$(git rev-parse --abbrev-ref HEAD 2>/dev/null)"
	printf '{"systemMessage": "Auto-commit: changes committed on %s. Run: git push"}\n' "$branch"
else
	printf '{"suppressOutput": true}\n'
fi
exit 0
