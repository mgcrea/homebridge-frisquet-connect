#!/usr/bin/env python3
"""Turn a Charles session export into scrubbed test fixtures.

    python3 scripts/build-fixtures.py .idea/fcutappli.frisquet.com.chlsj.json

Writes test/fixtures/login.json and test/fixtures/site.json.

A raw capture holds the account password, a live session token, the boiler id,
the postal address and a phone number. None of that may reach the repository, so
this runs two passes: a structural walk that rewrites known-sensitive keys, then
a shape-based sweep that catches anything the walk missed. Replacements are
memoised, so regenerating a fixture from a fresh capture produces a readable
diff instead of a wall of renamed identifiers.

What is deliberately preserved: every temperature, mode, selector, schedule and
enum table. Those are the part under test — scrubbing them would make the
fixtures useless.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "test" / "fixtures"

# Keys whose values identify a person or a session, wherever they appear.
SCRUB_KEYS = {
    "email": "user@example.com",
    "prenom": "Jane",
    "civilite": "Mme",
    "telephone": "+33100000000",
    "rue": "Rue de la Paix",
    "ville": "Paris",
    "code_postal": "75000",
    "token": "0" * 32,
    "password": "REDACTED",
}

# Keys that mean something different depending on where they sit. `nom` is a
# surname under `utilisateur`, a label under `sites`/`zones`, and an enum name
# under `modes_ecs`/`alarmes` — the last of which must survive verbatim, since
# the enum tables are exactly what the schema tests assert against. `numero` is
# a street number under `utilisateur` and a zone index (an int, and the suffix
# every order key is built from) under `zones`.
PERSON_PARENT = "utilisateur"
LABEL_PARENTS = {"sites", "zones", None}

# Boiler and equipment identifiers: same length and shape, no real value.
ID_KEYS = ("identifiant_chaudiere", "sigmacom", "agi")

LIST_KEYS = ("emails_alerte", "telephones_alerte")

TOKEN_RE = re.compile(r"^[0-9a-f]{32}$", re.IGNORECASE)
EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+")

_ids: dict[str, str] = {}
_names: dict[str, str] = {}

ZONE_NAMES = ["Living room", "Bedrooms", "Zone three", "Zone four"]


def fake_id(value: str) -> str:
    """Stable synthetic replacement, preserving length and character class."""
    if value not in _ids:
        n = len(_ids) + 1
        if value.isdigit():
            _ids[value] = str(n).rjust(len(value), "0")
        else:
            _ids[value] = f"FAKE{n:05d}"
    return _ids[value]


def fake_name(value: str) -> str:
    if value not in _names:
        _names[value] = ZONE_NAMES[len(_names) % len(ZONE_NAMES)]
    return _names[value]


def scrub(node, key: str | None = None):
    if isinstance(node, list):
        return [scrub(item, key) for item in node]

    if isinstance(node, dict):
        out = {}
        for k, v in node.items():
            if k in SCRUB_KEYS:
                out[k] = SCRUB_KEYS[k]
            elif k in ID_KEYS and isinstance(v, str):
                out[k] = fake_id(v)
            elif k in LIST_KEYS:
                out[k] = []
            elif k == "nom" and isinstance(v, str) and key == PERSON_PARENT:
                out[k] = "Doe"
            elif k == "nom" and isinstance(v, str) and key in LABEL_PARENTS:
                out[k] = fake_name(v)
            elif k == "numero" and key == PERSON_PARENT:
                out[k] = "1"
            else:
                out[k] = scrub(v, k)
        return out

    if isinstance(node, str):
        if TOKEN_RE.match(node):
            return "0" * 32
        return EMAIL_RE.sub("user@example.com", node)

    return node


def find_bodies(node, predicate, found: list[str]) -> None:
    if isinstance(node, list):
        for item in node:
            find_bodies(item, predicate, found)
    elif isinstance(node, dict):
        path = node.get("path")
        if isinstance(path, str) and predicate(path):
            body = node.get("response", {}).get("body", {}).get("text")
            if body:
                found.append(body)
        for value in node.values():
            find_bodies(value, predicate, found)


def extract(capture, predicate, label: str):
    found: list[str] = []
    find_bodies(capture, predicate, found)
    if not found:
        sys.exit(f"error: no {label} response found in the capture")
    return json.loads(found[0])


def assert_clean(payload) -> None:
    """Refuse to write a fixture that still looks like it holds real data."""
    text = json.dumps(payload)
    for match in EMAIL_RE.findall(text):
        if match != "user@example.com":
            sys.exit(f"error: fixture still contains an email address: {match}")
    for match in re.findall(r'"([0-9a-f]{32})"', text, re.IGNORECASE):
        if set(match) != {"0"}:
            sys.exit("error: fixture still contains something shaped like a session token")


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit(f"usage: {sys.argv[0]} <capture.chlsj>")

    capture = json.loads(Path(sys.argv[1]).read_text())

    login = scrub(extract(capture, lambda p: "authentifications" in p, "login"))
    site = scrub(
        extract(
            capture,
            lambda p: p.startswith("/api/v1/sites/") and "conso" not in p,
            "site",
        )
    )

    for payload in (login, site):
        assert_clean(payload)

    FIXTURES.mkdir(parents=True, exist_ok=True)
    for name, payload in (("login", login), ("site", site)):
        target = FIXTURES / f"{name}.json"
        target.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n")
        print(f"wrote {target.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
