"""Check staged application renaming without macOS tools or personal profiles."""
import json
import plistlib
import runpy
import tempfile
import unittest
from pathlib import Path

PACKAGER = runpy.run_path(str(Path(__file__).with_name("package-macos.py")))
NAME = PACKAGER["APP_NAME"]
VERSION = json.loads((PACKAGER["ROOT"] / "package.json").read_text())["version"]


class ApplicationIdentityTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.addCleanup(self.temporary.cleanup)

    def fixture(self, name="Slip Sound Beta", identifier=PACKAGER["BUNDLE_ID"]):
        app = self.root / f"{name}.app"
        executable = app / "Contents" / "MacOS" / name
        executable.parent.mkdir(parents=True)
        executable.write_bytes(b"existing Electron executable")
        resources = app / "Contents" / "Resources"
        resources.mkdir()
        (resources / "app.asar").write_bytes(b"existing archive")
        (app / "Contents" / "Info.plist").write_bytes(plistlib.dumps({
            "CFBundleIdentifier": identifier, "CFBundleExecutable": name,
            "CFBundleName": name, "CFBundleVersion": "1.0.1"}))
        return app

    def test_upgrades_legacy_bundle_without_a_second_application(self):
        previous = self.fixture()
        current = PACKAGER["update_app_identity"](previous, {"version": VERSION})
        self.assertEqual(current, self.root / f"{NAME}.app")
        self.assertFalse(previous.exists())
        info = plistlib.loads((current / "Contents" / "Info.plist").read_bytes())
        self.assertEqual(info["CFBundleIdentifier"], PACKAGER["BUNDLE_ID"])
        for key in ("CFBundleName", "CFBundleDisplayName", "CFBundleExecutable"):
            self.assertEqual(info[key], NAME)
        self.assertEqual(info["CFBundleVersion"], VERSION)
        self.assertEqual(info["CFBundleShortVersionString"], VERSION)
        self.assertEqual((current / "Contents" / "MacOS" / NAME).read_bytes(), b"existing Electron executable")
        self.assertFalse((current / "Contents" / "MacOS" / "Slip Sound Beta").exists())
        self.assertEqual((current / "Contents" / "Resources" / "app.asar").read_bytes(), b"existing archive")
        self.assertEqual(PACKAGER["update_app_identity"](current, {"version": VERSION}), current)

    def test_accepts_an_already_renamed_bundle(self):
        app = self.fixture(NAME)
        self.assertEqual(PACKAGER["update_app_identity"](app, {"version": VERSION}), app)

    def test_refuses_to_overwrite_another_application(self):
        app = self.fixture()
        destination = self.root / f"{NAME}.app"
        destination.mkdir()
        with self.assertRaisesRegex(RuntimeError, "already exists"):
            PACKAGER["update_app_identity"](app, {"version": VERSION})
        self.assertTrue((app / "Contents" / "MacOS" / "Slip Sound Beta").is_file())

    def test_refuses_an_unrelated_bundle(self):
        app = self.fixture(identifier="org.other.application")
        with self.assertRaisesRegex(RuntimeError, "bundle identifier"):
            PACKAGER["update_app_identity"](app, {"version": VERSION})
        self.assertTrue(app.exists())

    def test_refuses_an_executable_collision_before_renaming(self):
        app = self.fixture()
        (app / "Contents" / "MacOS" / NAME).write_bytes(b"another executable")
        with self.assertRaisesRegex(RuntimeError, "conflicts"):
            PACKAGER["update_app_identity"](app, {"version": VERSION})
        self.assertTrue((app / "Contents" / "MacOS" / "Slip Sound Beta").is_file())


if __name__ == "__main__":
    unittest.main()
