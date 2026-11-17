#!/bin/bash
set -euo pipefail
source_root="$(cd "$(dirname "$0")" && pwd)"
status=0
/bin/bash "$source_root/build/beta/build-monterey.sh" || status=$?
if [ "$status" -ne 0 ]; then
  printf '\nLa compilation a échoué. Conservez le journal affiché ci-dessus.\n'
fi
printf '\nAppuyez sur Entrée pour fermer cette fenêtre.\n'
read -r answer || true
exit "$status"
