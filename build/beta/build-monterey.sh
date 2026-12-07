#!/bin/bash
set -euo pipefail

fail() { printf '\nErreur : %s\n' "$*" >&2; exit 1; }
[ "$(uname -s)" = Darwin ] || fail 'Ce script doit être lancé sur le Mac.'
[ "$(uname -m)" = x86_64 ] || fail 'Cette compilation cible les Mac Intel.'
os_major="$(sw_vers -productVersion | cut -d. -f1)"
[ "$os_major" -ge 12 ] || fail 'macOS 12 ou ultérieur est nécessaire.'
xcode-select -p >/dev/null 2>&1 || fail 'Installez les outils Apple avec xcode-select --install, puis relancez le script.'
command -v python3 >/dev/null || fail 'Python 3 est nécessaire ; installez les outils de ligne de commande Apple.'

source_root="$(cd "$(dirname "$0")/../.." && pwd)"
cache="$HOME/Library/Caches/SlipSound-Monterey"
mkdir -p "$cache"
build_root="$(mktemp -d "$cache/build.XXXXXX")"
printf 'Copie locale : %s\n' "$build_root"
# Build on a local disk: SMB shares do not preserve every executable or symlink property.
tar -C "$source_root" --exclude='./.git' --exclude='./node_modules' --exclude='./work' \
  --exclude='./outputs' --exclude='./out' --exclude='./out-*' --exclude='./dist' \
  --exclude='./dist-*' --exclude='./toolchain' --exclude='./ffmpeg-build' \
  --exclude='./installer-stage' --exclude='./Resultats-Mac' -cf - . | tar -C "$build_root" -xf -
cd "$build_root"
exec > >(tee "$build_root/build-monterey.log") 2>&1
printf 'Cible : macOS 12.7.6, Intel x64, Pro Tools Ultimate 2024.3.1\n'

# A local Node toolchain avoids requiring Homebrew or Bun on the older Xeon.
node_version=v22.23.5
node_archive="node-$node_version-darwin-x64.tar.gz"
node_hash=c53383238206b9ae4db23c5d8a63645e2e753bec8ab51a49cc81939aa64e9422
mkdir -p "$cache/downloads"
if [ ! -f "$cache/downloads/$node_archive" ]; then
  curl --fail --location --retry 2 "https://nodejs.org/dist/$node_version/$node_archive" \
    --output "$cache/downloads/$node_archive.partial"
  mv "$cache/downloads/$node_archive.partial" "$cache/downloads/$node_archive"
fi
printf '%s  %s\n' "$node_hash" "$cache/downloads/$node_archive" | shasum -a 256 -c -
mkdir toolchain
tar -xzf "$cache/downloads/$node_archive" -C toolchain
export PATH="$build_root/toolchain/node-$node_version-darwin-x64/bin:$PATH"
node --version
npm ci --ignore-scripts --no-audit --no-fund
npm rebuild sharp --no-audit --no-fund
node node_modules/electron/install.js

archives="$cache/source-archives"
mkdir -p "$archives"
download_source() {
  name="$1"
  url="$2"
  if [ ! -f "$archives/$name" ]; then
    bundled="$build_root/build/beta/source-archives/$name"
    if [ -f "$bundled" ]; then
      printf 'Source fournie : %s\n' "$name"
      cp "$bundled" "$archives/$name.partial"
    else
      curl --fail --location --retry 2 "$url" --output "$archives/$name.partial"
    fi
    mv "$archives/$name.partial" "$archives/$name"
  fi
}
download_source pkgconf-2.3.0.tar.xz https://distfiles.ariadne.space/pkgconf/pkgconf-2.3.0.tar.xz
download_source libogg-1.3.5.tar.xz https://downloads.xiph.org/releases/ogg/libogg-1.3.5.tar.xz
download_source libvorbis-1.3.7.tar.xz https://downloads.xiph.org/releases/vorbis/libvorbis-1.3.7.tar.xz
download_source ffmpeg-6.1.1.tar.xz https://ffmpeg.org/releases/ffmpeg-6.1.1.tar.xz
(cd "$archives" && shasum -a 256 -c "$build_root/build/beta/source-archives.sha256")

export MACOSX_DEPLOYMENT_TARGET=12.0
export CFLAGS='-arch x86_64 -mmacosx-version-min=12.0'
export LDFLAGS='-arch x86_64 -mmacosx-version-min=12.0'
bash build/beta/build-ffmpeg.sh "$archives" "$build_root/ffmpeg-build"
ffmpeg="$build_root/ffmpeg-build/ffmpeg-6.1.1/ffmpeg"
"$ffmpeg" -version
# Integration tests generate their source signals through lavfi / aevalsrc.
"$ffmpeg" -hide_banner -loglevel error -f lavfi -i 'aevalsrc=0:d=0.01:s=48000' \
  -c:a pcm_f32le -f null -
# The package excludes ffmpeg-static's prebuilt executable. Tests and the app use this build instead.
cp "$ffmpeg" node_modules/ffmpeg-static/ffmpeg
npm run typecheck
npm test
npx --no-install electron-vite build --outDir out-mac-beta
python3 build/beta/test-package-macos.py

mkdir installer-stage
python3 build/beta/package-macos.py "$build_root/installer-stage" "$ffmpeg"
app_name="$(node -p 'require("./package.json").productName')"
application="$build_root/installer-stage/$app_name.app"
codesign --verify --deep --strict "$application"
ELECTRON_RUN_AS_NODE=1 "$application/Contents/MacOS/$app_name" \
  -e 'const {DatabaseSync}=require("node:sqlite"); const db=new DatabaseSync(":memory:"); db.close(); console.log("Electron / SQLite OK")'
ln -s /Applications installer-stage/Applications
mkdir -p "$HOME/Downloads"
version="$(node -p 'require("./package.json").version')"
image="$HOME/Downloads/${app_name// /-}-$version-macOS-Intel-$(date +%Y%m%d-%H%M%S).dmg"
hdiutil create -volname "$app_name" -srcfolder installer-stage -format UDZO "$image"
shasum -a 256 "$image" > "$image.sha256"
printf '\nImage créée : %s\nJournal : %s/build-monterey.log\n' "$image" "$build_root"
mkdir -p "$source_root/Resultats-Mac"
cp "$image" "$image.sha256" "$build_root/build-monterey.log" "$source_root/Resultats-Mac/" \
  || printf 'Le résultat reste disponible dans Téléchargements ; la copie vers le partage a échoué.\n'
if [ "${CI:-}" != true ]; then open -R "$image"; fi
