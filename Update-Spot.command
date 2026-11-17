#!/bin/bash
set -euo pipefail
finish() {
  status=$?
  if [ "$status" -ne 0 ]; then
    printf '\nLa mise à jour a échoué. Conservez le journal affiché ci-dessus.\n'
  fi
  printf '\nAppuyez sur Entrée pour fermer cette fenêtre.\n'
  read -r answer || true
  exit "$status"
}
trap finish EXIT
fail() { printf '\nErreur : %s\n' "$*" >&2; exit 1; }
[ "$(uname -s)" = Darwin ] || fail 'Lancez ce script sur le Mac.'
source_root="$(cd "$(dirname "$0")" && pwd)"
build_root="$HOME/Library/Caches/SlipSound-Monterey/build.ZrFGGJ"
application="$build_root/installer-stage/Slip Sound Beta.app"
ffmpeg="$build_root/ffmpeg-build/ffmpeg-6.1.1/ffmpeg"
[ -f "$application/Contents/Resources/app.asar" ] || fail 'Le build validé build.ZrFGGJ est introuvable.'
[ -f "$ffmpeg" ] || fail 'FFmpeg compilé est introuvable.'
export PATH="$build_root/toolchain/node-v22.23.5-darwin-x64/bin:$PATH"
exec > >(tee "$build_root/update-spot.log") 2>&1
printf 'Mise à jour du build existant : %s\n' "$build_root"
tar -C "$source_root" -cf - src ptsl-local build/beta/package-macos.py build/entitlements.mac.plist \
  | tar -C "$build_root" -xf -
cp "$source_root/package.json" "$source_root/package-lock.json" "$build_root/"
cd "$build_root"
npm ci --ignore-scripts --no-audit --no-fund
node node_modules/electron/install.js
cp "$ffmpeg" node_modules/ffmpeg-static/ffmpeg
npm run typecheck
npx --no-install vitest run src/main/proToolsCompatibility.test.ts src/main/proToolsTransfer.test.ts src/main/processing.integration.test.ts
npx --no-install electron-vite build --outDir out-mac-beta
python3 - "$application" "$ffmpeg" <<'PY'
import plistlib
import runpy
import shutil
import sys
from pathlib import Path

packager = runpy.run_path("build/beta/package-macos.py")
app = Path(sys.argv[1])
plist = app / "Contents/Info.plist"
info = plistlib.loads(plist.read_bytes())
if info.get("CFBundleIdentifier") != "org.slipsound.beta":
    raise RuntimeError("The staged application is not Slip Sound Beta")
info["NSAppleEventsUsageDescription"] = "Slip Sound sends prepared audio to the selected track and edit insertion in Pro Tools."
plist.write_bytes(plistlib.dumps(info))
shutil.copy2("ptsl-local/spot.cjs", app / "Contents/Resources/pro-tools-spot.cjs")
packager["pack_application"](app, Path("out-mac-beta"))
packager["finalize_app"](app, Path(sys.argv[2]))
PY
codesign --verify --deep --strict "$application"
ELECTRON_RUN_AS_NODE=1 "$application/Contents/MacOS/Slip Sound Beta" \
  -e 'const {DatabaseSync}=require("node:sqlite"); const db=new DatabaseSync(":memory:"); db.close(); console.log("Electron / SQLite OK")'
if [ ! -e "$build_root/installer-stage/Applications" ] && [ ! -L "$build_root/installer-stage/Applications" ]; then
  ln -s /Applications "$build_root/installer-stage/Applications"
fi
mkdir -p "$HOME/Downloads"
version="$(node -p 'require("./package.json").version')"
image="$HOME/Downloads/Slip-Sound-Seb-$version-macOS-Intel-$(date +%Y%m%d-%H%M%S).dmg"
hdiutil create -volname 'Slip Sound Spot 2024 Intel' -srcfolder installer-stage -format UDZO "$image"
shasum -a 256 "$image" > "$image.sha256"
printf '\nImage créée : %s\nJournal : %s/update-spot.log\n' "$image" "$build_root"
if ! (mkdir -p "$source_root/Resultats-Mac" && \
  cp "$image" "$image.sha256" "$build_root/update-spot.log" "$source_root/Resultats-Mac/"); then
  printf 'Le résultat reste disponible dans Téléchargements ; la copie vers le partage a échoué.\n'
fi
open -R "$image"
