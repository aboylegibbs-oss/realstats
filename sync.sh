#!/bin/zsh
# Mac side: pull the latest play history from the private repo (logged hourly by GitHub
# Actions) and rebuild the stats page. Run every 30 min by launchd.
cd "${0:A:h}" || exit 1
git -C data pull -q --rebase && echo "$(date '+%Y-%m-%d %H:%M')  synced" || echo "$(date '+%Y-%m-%d %H:%M')  pull failed (offline?)"
/opt/homebrew/bin/uv run --no-project python page.py >/dev/null
