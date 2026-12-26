#!/bin/bash
# Double-click to save a checked backup in the "backups" folder.
cd "$(dirname "$0")/backup" || exit 1
export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin"
node --disable-warning=ExperimentalWarning backup.mjs
echo; echo "A line with 'OK  This PC' means the backup is saved in the backups folder."
echo "'CHECK pCloud' only means there is no extra pCloud copy."
