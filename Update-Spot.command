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
[ "$(uname -m)" = x86_64 ] || fail 'Cette compilation cible les Mac Intel.'
source_root="$(cd "$(dirname "$0")" && pwd)"
cache_root="$HOME/Library/Caches/SlipSound-Monterey"
build_root="${1:-}"
if [ -z "$build_root" ]; then
  # Reuse the most recently packaged build, ignoring incomplete attempts.
  for candidate in "$cache_root"/build.*; do
    candidate_archive="$candidate/installer-stage/Slip Sound Beta.app/Contents/Resources/app.asar"
    [ -f "$candidate_archive" ] || continue
    [ -f "$candidate/ffmpeg-build/ffmpeg-6.1.1/ffmpeg" ] || continue
    [ -x "$candidate/toolchain/node-v22.23.5-darwin-x64/bin/node" ] || continue
    if [ -z "$build_root" ] || [ "$candidate_archive" -nt "$build_root/installer-stage/Slip Sound Beta.app/Contents/Resources/app.asar" ]; then
      build_root="$candidate"
    fi
  done
  [ -n "$build_root" ] || fail 'Aucun build complet en cache. Lancez Build-Monterey.command ou indiquez le dossier existant en argument.'
fi
[ -d "$build_root" ] || fail 'Le dossier de compilation demandé est introuvable.'
cache_root="$(cd "$cache_root" && pwd -P)"
build_root="$(cd "$build_root" && pwd -P)"
[ "$(dirname "$build_root")" = "$cache_root" ] || fail 'Le dossier doit être dans le cache SlipSound-Monterey.'
case "$(basename "$build_root")" in build.*) ;; *) fail 'Le dossier doit être un build Slip Sound.' ;; esac
application="$build_root/installer-stage/Slip Sound Beta.app"
ffmpeg="$build_root/ffmpeg-build/ffmpeg-6.1.1/ffmpeg"
[ -f "$ffmpeg" ] || fail 'FFmpeg compilé est introuvable.'
[ -x "$build_root/toolchain/node-v22.23.5-darwin-x64/bin/node" ] || fail 'La version locale de Node est introuvable.'
export PATH="$build_root/toolchain/node-v22.23.5-darwin-x64/bin:$PATH"
exec > >(tee "$build_root/update-spot.log") 2>&1
printf 'Mise à jour du build existant : %s\n' "$build_root"
# Remove obsolete source files when reusing a previous build directory.
/usr/bin/rsync -a --delete "$source_root/src/" "$build_root/src/"
tar -C "$source_root" -cf - ptsl-local build/beta/build-ffmpeg.sh build/beta/package-macos.py build/beta/verify-release.cjs build/entitlements.mac.plist \
  | tar -C "$build_root" -xf -
cp "$source_root/package.json" "$source_root/package-lock.json" "$build_root/"
cd "$build_root"
if ! "$ffmpeg" -hide_banner -filters 2>/dev/null | /usr/bin/grep -E '[[:space:]]join[[:space:]]' >/dev/null; then
  printf '\nActivation du support audio split : recompilation de FFmpeg (une seule fois).\n'
  export MACOSX_DEPLOYMENT_TARGET=12.0
  export CFLAGS="-mmacosx-version-min=12.0"
  export LDFLAGS="-mmacosx-version-min=12.0"
  (cd "$source_root/build/beta/source-archives" && shasum -a 256 -c "$source_root/build/beta/source-archives.sha256")
  bash build/beta/build-ffmpeg.sh "$source_root/build/beta/source-archives" "$build_root/ffmpeg-build"
fi
npm ci --ignore-scripts --no-audit --no-fund
node node_modules/electron/install.js
cp "$ffmpeg" node_modules/ffmpeg-static/ffmpeg
npm run typecheck
npm test
npx --no-install electron-vite build --outDir out-mac-beta
if [ ! -d "$application" ]; then
  mkdir -p "$build_root/installer-stage"
  python3 build/beta/package-macos.py "$build_root/installer-stage" "$ffmpeg"
else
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
fi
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
