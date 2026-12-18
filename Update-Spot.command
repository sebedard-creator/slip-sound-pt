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
app_name="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["productName"])' "$source_root/package.json")"
cache_root="$HOME/Library/Caches/SlipSound-Monterey"
build_root="${1:-}"
latest_archive=""
if [ -z "$build_root" ]; then
  # Reuse the most recently packaged build, ignoring incomplete attempts.
  for candidate in "$cache_root"/build.*; do
    candidate_archive="$candidate/installer-stage/$app_name.app/Contents/Resources/app.asar"
    if [ ! -f "$candidate_archive" ]; then
      candidate_archive="$candidate/installer-stage/Slip Sound Beta.app/Contents/Resources/app.asar"
    fi
    [ -f "$candidate_archive" ] || continue
    [ -f "$candidate/ffmpeg-build/ffmpeg-6.1.1/ffmpeg" ] || continue
    [ -x "$candidate/toolchain/node-v22.23.5-darwin-x64/bin/node" ] || continue
    if [ -z "$build_root" ] || [ "$candidate_archive" -nt "$latest_archive" ]; then
      build_root="$candidate"
      latest_archive="$candidate_archive"
    fi
  done
  [ -n "$build_root" ] || fail 'Aucun build complet en cache. Lancez Build-Monterey.command ou indiquez le dossier existant en argument.'
fi
[ -d "$build_root" ] || fail 'Le dossier de compilation demandé est introuvable.'
cache_root="$(cd "$cache_root" && pwd -P)"
build_root="$(cd "$build_root" && pwd -P)"
[ "$(dirname "$build_root")" = "$cache_root" ] || fail 'Le dossier doit être dans le cache SlipSound-Monterey.'
case "$(basename "$build_root")" in build.*) ;; *) fail 'Le dossier doit être un build Slip Sound PT.' ;; esac
application="$build_root/installer-stage/$app_name.app"
legacy_application="$build_root/installer-stage/Slip Sound Beta.app"
if [ -d "$application" ] && [ -d "$legacy_application" ]; then
  fail 'Deux applications sont présentes dans installer-stage. Conservez un seul build avant de relancer.'
fi
ffmpeg="$build_root/ffmpeg-build/ffmpeg-6.1.1/ffmpeg"
[ -f "$ffmpeg" ] || fail 'FFmpeg compilé est introuvable.'
[ -x "$build_root/toolchain/node-v22.23.5-darwin-x64/bin/node" ] || fail 'La version locale de Node est introuvable.'
export PATH="$build_root/toolchain/node-v22.23.5-darwin-x64/bin:$PATH"
exec > >(tee "$build_root/update-spot.log") 2>&1
printf 'Mise à jour du build existant : %s\n' "$build_root"
# Remove obsolete source files when reusing a previous build directory.
/usr/bin/rsync -a --delete "$source_root/src/" "$build_root/src/"
/usr/bin/rsync -a --delete "$source_root/resources/" "$build_root/resources/"
tar -C "$source_root" -cf - ptsl-local build/timeStretchPlugin.ts build/beta/build-ffmpeg.sh build/beta/package-macos.py build/beta/test-package-macos.py build/beta/verify-release.cjs build/entitlements.mac.plist \
  | tar -C "$build_root" -xf -
cp "$source_root/package.json" "$source_root/package-lock.json" \
  "$source_root/electron.vite.config.ts" "$source_root/tsconfig.json" \
  "$source_root/tsconfig.node.json" "$source_root/tsconfig.web.json" "$build_root/"
cd "$build_root"
if ! "$ffmpeg" -hide_banner -filters 2>/dev/null | /usr/bin/grep -E '[[:space:]]join[[:space:]]' >/dev/null ||
   ! "$ffmpeg" -hide_banner -filters 2>/dev/null | /usr/bin/grep -E '[[:space:]]volume[[:space:]]' >/dev/null ||
   ! "$ffmpeg" -hide_banner -filters 2>/dev/null | /usr/bin/grep -E '[[:space:]]showspectrum[[:space:]]' >/dev/null ||
   ! "$ffmpeg" -hide_banner -filters 2>/dev/null | /usr/bin/grep -E '[[:space:]]vstack[[:space:]]' >/dev/null ||
   ! "$ffmpeg" -hide_banner -encoders 2>/dev/null | /usr/bin/grep -E '[[:space:]]rawvideo[[:space:]]' >/dev/null ||
   ! "$ffmpeg" -hide_banner -encoders 2>/dev/null | /usr/bin/grep -E '[[:space:]]pcm_f64le[[:space:]]' >/dev/null ||
   ! "$ffmpeg" -hide_banner -encoders 2>/dev/null | /usr/bin/grep -E '[[:space:]]flac[[:space:]]' >/dev/null ||
   ! "$ffmpeg" -hide_banner -muxers 2>/dev/null | /usr/bin/grep -E '[[:space:]]flac[[:space:]]' >/dev/null ||
   ! "$ffmpeg" -hide_banner -demuxers 2>/dev/null | /usr/bin/grep -E '[[:space:]]f32le[[:space:]]' >/dev/null ||
   ! "$ffmpeg" -hide_banner -muxers 2>/dev/null | /usr/bin/grep -E '[[:space:]]rawvideo[[:space:]]' >/dev/null; then
  printf '\nActivation des fonctions audio requises (Time Compress/Expand et Duplicate Finder) : recompilation de FFmpeg une seule fois.\n'
  export MACOSX_DEPLOYMENT_TARGET=12.0
  export CFLAGS="-mmacosx-version-min=12.0"
  export LDFLAGS="-mmacosx-version-min=12.0"
  (cd "$source_root/build/beta/source-archives" && shasum -a 256 -c "$source_root/build/beta/source-archives.sha256")
  bash build/beta/build-ffmpeg.sh "$source_root/build/beta/source-archives" "$build_root/ffmpeg-build"
fi
npm ci --ignore-scripts --no-audit --no-fund
npm rebuild sharp --no-audit --no-fund
node node_modules/electron/install.js
cp "$ffmpeg" node_modules/ffmpeg-static/ffmpeg
npm run typecheck
npm test
npx --no-install electron-vite build --outDir out-mac-beta
python3 build/beta/test-package-macos.py
if [ ! -d "$application" ] && [ ! -d "$legacy_application" ]; then
  mkdir -p "$build_root/installer-stage"
  python3 build/beta/package-macos.py "$build_root/installer-stage" "$ffmpeg"
else
existing_application="$application"
if [ ! -d "$existing_application" ]; then existing_application="$legacy_application"; fi
python3 - "$existing_application" "$ffmpeg" <<'PY'
import runpy
import shutil
import sys
from pathlib import Path

packager = runpy.run_path("build/beta/package-macos.py")
app = Path(sys.argv[1])
app = packager["pack_application"](app, Path("out-mac-beta"))
shutil.copy2("ptsl-local/spot.cjs", app / "Contents/Resources/pro-tools-spot.cjs")
packager["finalize_app"](app, Path(sys.argv[2]))
PY
fi
codesign --verify --deep --strict "$application"
ELECTRON_RUN_AS_NODE=1 "$application/Contents/MacOS/$app_name" \
  -e 'const {DatabaseSync}=require("node:sqlite"); const db=new DatabaseSync(":memory:"); db.close(); console.log("Electron / SQLite OK")'
if [ ! -e "$build_root/installer-stage/Applications" ] && [ ! -L "$build_root/installer-stage/Applications" ]; then
  ln -s /Applications "$build_root/installer-stage/Applications"
fi
mkdir -p "$HOME/Downloads"
version="$(node -p 'require("./package.json").version')"
image="$HOME/Downloads/${app_name// /-}-$version-macOS-Intel-$(date +%Y%m%d-%H%M%S).dmg"
hdiutil create -volname "$app_name" -srcfolder installer-stage -format UDZO "$image"
shasum -a 256 "$image" > "$image.sha256"
printf '\nImage créée : %s\nJournal : %s/update-spot.log\n' "$image" "$build_root"
if ! (mkdir -p "$source_root/Resultats-Mac" && \
  cp "$image" "$image.sha256" "$build_root/update-spot.log" "$source_root/Resultats-Mac/"); then
  printf 'Le résultat reste disponible dans Téléchargements ; la copie vers le partage a échoué.\n'
fi
open -R "$image"
