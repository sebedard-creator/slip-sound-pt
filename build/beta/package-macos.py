#!/usr/bin/env python3
"""Stage Slip Sound PT using the local Electron runtime and the matching FFmpeg build."""
import argparse
import json
import plistlib
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MODULES = ROOT / "node_modules"
ELECTRON = MODULES / "electron" / "dist"
HELPER = ROOT / "ptsl-local" / "spot.cjs"
APP_NAME = json.loads((ROOT / "package.json").read_text())["productName"]
BUNDLE_ID = "org.slipsound.beta"  # Stable identity retains existing macOS permissions.
REQUIRED_COMPILED = (
    "main/index.js", "main/catalogQuery.js", "main/similarityWorker.js", "main/timeStretchWorker.js",
    "preload/index.js", "renderer/index.html",
)


def verify_monterey_binary(binary):
    subprocess.run(["lipo", str(binary), "-verify_arch", "x86_64"], check=True)
    commands = subprocess.check_output(["otool", "-l", str(binary)], text=True)
    versions = []
    for command in re.split(r"(?m)^Load command \d+\s*$", commands):
        field = "minos" if re.search(r"\bcmd LC_BUILD_VERSION\b", command) else (
            "version" if re.search(r"\bcmd LC_VERSION_MIN_MACOSX\b", command) else None)
        if field:
            version = re.search(rf"(?m)^\s*{field}\s+(\d+)\.(\d+)(?:\.(\d+))?", command)
            if version:
                versions.append(version.groups())
    if not versions or any(tuple(int(part or 0) for part in version) > (12, 0, 0) for version in versions):
        raise RuntimeError(f"Binary requires a macOS version newer than Monterey: {binary}")


def copy_dependencies(stage, package):
    copied = set()
    pending = [(ROOT, name, False) for name in package["dependencies"]]
    while pending:
        parent, name, optional = pending.pop()
        source = next((directory / "node_modules" / name for directory in (parent, *parent.parents)
                       if (directory / "node_modules" / name / "package.json").is_file()), None)
        if source is None and optional:
            continue
        if source is None:
            raise RuntimeError(f"Missing runtime dependency: {name} (from {parent.name})")
        relative = source.relative_to(ROOT)
        if relative in copied:
            continue
        copied.add(relative)
        metadata = json.loads((source / "package.json").read_text())
        ignored = ["node_modules", ".git"]
        if name == "ffmpeg-static":
            ignored.extend(["ffmpeg", "ffmpeg.README", "ffmpeg.LICENSE"])
        if name == "onnxruntime-node":
            ignored.extend(["linux", "win32", "arm64"])
        shutil.copytree(source, stage / relative, ignore=shutil.ignore_patterns(*ignored))
        pending.extend((source, key, False) for key in metadata.get("dependencies", {}))
        pending.extend((source, key, True) for key in metadata.get("optionalDependencies", {}))


def stage_app(output, compiled):
    output.mkdir(parents=True, exist_ok=True)
    app = output / f"{APP_NAME}.app"
    if app.exists():
        raise RuntimeError(f"Output already exists: {app}")
    shutil.copytree(ELECTRON / "Electron.app", app, symlinks=True)
    contents = app / "Contents"
    resources = contents / "Resources"
    plist = contents / "Info.plist"
    info = plistlib.loads(plist.read_bytes())
    info.update(
        CFBundleIdentifier=BUNDLE_ID,
        CFBundleName=APP_NAME,
        CFBundleDisplayName=APP_NAME,
        CFBundleExecutable=APP_NAME,
        CFBundleIconFile="slip-sound.icns",
        LSMinimumSystemVersion="12.0",
        NSDocumentsFolderUsageDescription=f"{APP_NAME} opens local sound libraries.",
        NSDownloadsFolderUsageDescription=f"{APP_NAME} opens local sound libraries.",
        NSAppleEventsUsageDescription=f"{APP_NAME} sends prepared audio to the selected track and edit insertion in Pro Tools.",
    )
    plist.write_bytes(plistlib.dumps(info))
    (contents / "MacOS" / "Electron").rename(contents / "MacOS" / APP_NAME)
    (resources / "default_app.asar").unlink(missing_ok=True)
    shutil.copy2(ROOT / "build" / "icon.icns", resources / "slip-sound.icns")
    shutil.copy2(HELPER, resources / "pro-tools-spot.cjs")
    shutil.copy2(ROOT / "LICENSE", resources / "Slip-Sound-GPL.txt")
    shutil.copy2(ROOT / "src/renderer/src/assets/fonts/OFL.txt", resources / "Fonts-OFL.txt")
    for name in ("LICENSE", "LICENSES.chromium.html"):
        shutil.copy2(ELECTRON / name, resources / f"Electron-{name}")

    return pack_application(app, compiled)


def update_app_identity(app, package):
    """Rename a staged legacy bundle, retaining its identity and refusing collisions."""
    plist = app / "Contents" / "Info.plist"
    info = plistlib.loads(plist.read_bytes())
    if info.get("CFBundleIdentifier") != BUNDLE_ID:
        raise RuntimeError("The staged application has an unexpected bundle identifier")
    renamed = app.with_name(f"{APP_NAME}.app")
    if renamed != app and renamed.exists():
        raise RuntimeError(f"The renamed application already exists: {renamed}")
    executable = info.get("CFBundleExecutable")
    if executable not in ("Slip Sound Beta", APP_NAME):
        raise RuntimeError("The staged application has an unexpected executable")
    previous = app / "Contents" / "MacOS" / executable
    current = previous.with_name(APP_NAME)
    if not previous.is_file() or (current != previous and current.exists()):
        raise RuntimeError("The staged application executable is missing or conflicts with its new name")
    if previous != current:
        previous.rename(current)
    info.update(CFBundleName=APP_NAME, CFBundleDisplayName=APP_NAME, CFBundleExecutable=APP_NAME,
                CFBundleShortVersionString=package["version"], CFBundleVersion=package["version"],
                NSDocumentsFolderUsageDescription=f"{APP_NAME} opens local sound libraries.",
                NSDownloadsFolderUsageDescription=f"{APP_NAME} opens local sound libraries.",
                NSAppleEventsUsageDescription=f"{APP_NAME} sends prepared audio to the selected track and edit insertion in Pro Tools.")
    plist.write_bytes(plistlib.dumps(info))
    if renamed != app:
        app.rename(renamed)
    return renamed


def pack_application(app, compiled):
    missing = [name for name in REQUIRED_COMPILED if not (compiled / name).is_file()]
    if missing:
        raise RuntimeError("Missing compiled application files: " + ", ".join(missing))
    package = json.loads((ROOT / "package.json").read_text())
    app = update_app_identity(app, package)
    resources = app / "Contents" / "Resources"
    with tempfile.TemporaryDirectory(dir=app.parent) as temporary:
        stage = Path(temporary)
        shutil.copytree(compiled, stage / "out")
        shutil.copytree(ROOT / "resources", stage / "resources")
        copy_dependencies(stage, package)
        package.update(name="slip-sound-beta")  # Keep the internal package identifier stable.
        (stage / "package.json").write_text(json.dumps(package))
        archive = resources / "app.asar.partial"
        subprocess.run([str(MODULES / ".bin" / "asar"), "pack", str(stage), str(archive),
                        "--unpack", "**/*.{node,dylib,so,dll}"],
                       check=True)
        unpacked = resources / "app.asar.partial.unpacked"
        target = resources / "app.asar.unpacked"
        if unpacked.is_dir():
            if target.is_symlink() or not target.resolve().is_relative_to(resources.resolve()):
                raise RuntimeError("Unexpected native runtime directory")
            if target.exists():
                shutil.rmtree(target)
            unpacked.replace(target)
        archive.replace(resources / "app.asar")
        plist = app / "Contents" / "Info.plist"
        info = plistlib.loads(plist.read_bytes())
        info.update(CFBundleShortVersionString=package["version"], CFBundleVersion=package["version"])
        plist.write_bytes(plistlib.dumps(info))
    return app


def finalize_app(app, ffmpeg):
    resources = app / "Contents" / "Resources"
    shutil.copy2(ROOT / "ptsl-local/media-identity.cjs", resources / "media-identity.cjs")
    verify_monterey_binary(ffmpeg)
    for binary in (resources / "app.asar.unpacked").rglob("*"):
        if binary.suffix in (".node", ".dylib"):
            verify_monterey_binary(binary)
    verify_monterey_binary(app / "Contents" / "MacOS" / APP_NAME)
    verify_monterey_binary(app / "Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework")
    libraries = subprocess.check_output(["otool", "-L", str(ffmpeg)], text=True).splitlines()[1:]
    if any(not line.strip().startswith(("/usr/lib/", "/System/Library/")) for line in libraries if line.strip()):
        raise RuntimeError("FFmpeg depends on libraries outside macOS; rebuild it with the provided script")
    shutil.copy2(ffmpeg, resources / "ffmpeg")
    for label, license_file in {
        "FFmpeg-LGPL.txt": ffmpeg.parent / "COPYING.LGPLv2.1",
        "libogg-COPYING.txt": ffmpeg.parent.parent / "libogg-1.3.5" / "COPYING",
        "libvorbis-COPYING.txt": ffmpeg.parent.parent / "libvorbis-1.3.7" / "COPYING",
    }.items():
        shutil.copy2(license_file, resources / label)
    native = resources / "pro-tools-spot-legacy.partial"
    subprocess.run(["xcrun", "clang", "-fobjc-arc", "-arch", "x86_64", "-mmacosx-version-min=12.0",
                    str(ROOT / "ptsl-local/spot-legacy.m"), "-framework", "AppKit",
                    "-framework", "CoreServices", "-o", str(native)], check=True)
    verify_monterey_binary(native)
    native.replace(resources / "pro-tools-spot-legacy")
    subprocess.run(["xattr", "-cr", str(app)], check=True)
    subprocess.run(["codesign", "--force", "--deep", "--sign", "-", str(app)], check=True)
    with tempfile.TemporaryDirectory(prefix="spot-file-reference-", dir=app.parent) as temporary:
        fixture = Path(temporary) / 'écho & "test".wav'
        fixture.write_bytes(b"alias fixture")
        result = json.loads(subprocess.check_output(
            [str(resources / "pro-tools-spot-legacy"), "--check-file", str(fixture)], text=True))
        if result.get("fileReference") is not True or result.get("status") != 0:
            raise RuntimeError(f"The native Pro Tools file reference check failed: {result}")
        print("Pro Tools filesystem Alias check: OK")
    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("ffmpeg", type=Path)
    parser.add_argument("--compiled", type=Path, default=ROOT / "out-mac-beta")
    arguments = parser.parse_args()
    app = stage_app(arguments.output.resolve(), arguments.compiled.resolve())
    print(finalize_app(app, arguments.ffmpeg.resolve()))
