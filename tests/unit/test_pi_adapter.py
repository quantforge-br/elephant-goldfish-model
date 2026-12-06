# SPDX-License-Identifier: Apache-2.0

"""Offline Pi package contracts, not native workflow or isolation proof."""

import json
from pathlib import Path
import shutil
import subprocess

import pytest

from .test_harnesses import EXPECTED_SKILLS, frontmatter

ROOT = Path(__file__).resolve().parents[2]
ADAPTER = ROOT / "adapters/pi"
MANIFEST = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
HOST_PACKAGES = {
    "@earendil-works/pi-ai",
    "@earendil-works/pi-coding-agent",
    "@earendil-works/pi-tui",
    "typebox",
}
# Node runs TypeScript without a build step from this release on.
NODE_TYPE_STRIPPING = (22, 18)


def test_manifest_loads_the_extension_and_the_canonical_skills() -> None:
  resources = MANIFEST["pi"]
  # Listing one resource type turns Pi's discovery off for the others, so
  # the skills must be listed too.
  assert set(resources) == {"extensions", "skills"}
  assert resources["extensions"] == ["./adapters/pi/extension/index.ts"]
  assert (ROOT / resources["extensions"][0]).is_file()
  assert [(ROOT / path).resolve() for path in resources["skills"]] == [
      ROOT / "skills"
  ]
  names = {
      frontmatter(skill)["name"] for skill in (ROOT / "skills").glob("*/SKILL.md")
  }
  assert names == EXPECTED_SKILLS


def test_manifest_borrows_host_packages_and_follows_the_egm_version() -> None:
  # The gallery at pi.dev/packages lists npm packages with this keyword.
  assert "pi-package" in MANIFEST["keywords"]
  assert MANIFEST["type"] == "module"
  assert MANIFEST["peerDependencies"] == dict.fromkeys(HOST_PACKAGES, "*")
  assert "dependencies" not in MANIFEST
  canonical = json.loads((ROOT / "plugin.json").read_text(encoding="utf-8"))
  assert MANIFEST["version"] == canonical["version"]
  assert MANIFEST["license"] == canonical["license"]


def test_npm_package_ships_what_the_skills_read() -> None:
  # The skills read agents/, resources/ and the harness guides at run time.
  assert MANIFEST["files"] == [
      "adapters/pi/extension/", "agents/", "resources/", "skills/", "docs/*.md"
  ]
  npm = shutil.which("npm")
  if npm is None:
    pytest.skip("npm is not installed")
  result = subprocess.run(
      [npm, "pack", "--dry-run", "--json", "--ignore-scripts"],
      capture_output=True, text=True, timeout=120, cwd=ROOT,
  )
  assert result.returncode == 0, result.stderr
  packed = {entry["path"] for entry in json.loads(result.stdout)[0]["files"]}
  expected = {"package.json", "LICENSE", "docs/harnesses.md", "docs/pi.md"}
  for folder in ("agents", "resources", "skills", "adapters/pi/extension"):
    expected |= {
        path.relative_to(ROOT).as_posix()
        for path in (ROOT / folder).rglob("*") if path.is_file()
    }
  assert expected <= packed
  outside = ("tests/", "adapters/pi/tests/", "adapters/opencode/", "site/",
             "scripts/", "docs/designs/", ".")
  assert not [path for path in packed if path.startswith(outside)]


def test_adapter_copies_no_persona_or_skill_text() -> None:
  files = [path for path in ADAPTER.rglob("*") if path.is_file()]
  assert files
  assert not [path for path in files if path.suffix == ".md"]
  source = "\n".join(
      path.read_text(encoding="utf-8")
      for path in (ADAPTER / "extension").glob("*.ts")
  )
  # The personas are read from the shared folder at run time.
  assert '"agents"' in source
  assert "Core Mandates" not in source


def test_extension_modules_use_the_scoped_host_packages() -> None:
  for path in (ADAPTER / "extension").glob("*.ts"):
    text = path.read_text(encoding="utf-8")
    assert "@mariozechner/" not in text, path.name
    assert "@sinclair/typebox" not in text, path.name


def test_node_unit_tests() -> None:
  node = shutil.which("node")
  if node is None:
    pytest.skip("node is not installed")
  version = subprocess.run(
      [node, "--version"], capture_output=True, text=True, check=True, timeout=30
  ).stdout.strip().lstrip("v")
  if tuple(int(part) for part in version.split(".")[:2]) < NODE_TYPE_STRIPPING:
    pytest.skip(f"node {version} cannot run TypeScript directly")
  tests = sorted(str(path) for path in (ADAPTER / "tests").glob("*.test.ts"))
  assert tests
  result = subprocess.run(
      [node, "--test", *tests],
      capture_output=True, text=True, timeout=120, cwd=ROOT,
  )
  assert result.returncode == 0, result.stdout + result.stderr
