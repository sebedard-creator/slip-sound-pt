# Slip Sound Beta for macOS

For the macOS 12.7.6 Intel / Pro Tools Ultimate 2024.3.1 build, follow
[MONTEREY.md](MONTEREY.md). The root `Build-Monterey.command` automates the
native build without requiring Bun, Homebrew, or a preinstalled Node runtime.
The manual build instructions below describe the original beta workflow.

Install the dependencies in the `phase2` directory using the provided Bun lockfile. The Pro Tools helper is included at `ptsl-local/spot.cjs` in the repository. Use an Intel macOS build host with Xcode Command Line Tools, Python 3.9+, Node 22, and Electron 39.8.10 in `node_modules/electron/dist`.

From `phase2`:

```sh
npm run typecheck
node_modules/.bin/electron-vite build --outDir out-mac-beta
MACOSX_DEPLOYMENT_TARGET=12.0 bash build/beta/build-ffmpeg.sh ../ffmpeg-sources ../ffmpeg-build
stage="$(mktemp -d /tmp/slip-sound-beta.XXXXXX)"
python3 build/beta/package-macos.py "$stage" ../ffmpeg-build/ffmpeg-6.1.1/ffmpeg
codesign --verify --deep --strict "$stage/Slip Sound Beta.app"
ln -s /Applications "$stage/Applications"
hdiutil create -volname "Slip Sound Beta" -srcfolder "$stage" -format UDZO ../Slip-Sound-Beta-macOS-Intel.dmg
```

The application uses the GPL-3.0-or-later license. The bundled FFmpeg is compiled from the included FFmpeg, libogg and libvorbis source archives with the script above. The beta uses FFmpeg's built-in speed and pitch processing fallback in place of Rubber Band. The installer is ad hoc signed and is not notarized. Keep the corresponding source archive available with the disk image when sharing the beta.
