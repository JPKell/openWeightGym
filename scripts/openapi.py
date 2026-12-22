#!/usr/bin/env python3
"""Write Turnstile's public OpenAPI document (`/v1`, `/owg`) to docs/api/openapi.json, or check it (--check).

The document is the one `GET /v1/openapi.json` serves (`turnstile.api_contract.openapi_document`):
generated from the routes and request validators in the code and the app-builder brief. The brief
stays the human contract; this file lets CI and app builders see a change to the endpoint index,
query parameters, headers or request fields in a diff (API-002).
"""

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
TARGET = ROOT / "docs/api/openapi.json"


def text() -> str:
    """The document as committed: sorted keys, one-space indent, a final newline."""
    from turnstile.api_contract import openapi_document

    return json.dumps(openapi_document(), indent=1, sort_keys=True, ensure_ascii=False) + "\n"


def main() -> int:
    """Write the document, or with --check fail when the committed one differs."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="fail if docs/api/openapi.json is not current")
    wanted = text()
    if parser.parse_args().check:
        if not TARGET.is_file() or TARGET.read_text() != wanted:
            print("docs/api/openapi.json is out of date: run scripts/openapi.py", file=sys.stderr)
            return 1
        return 0
    TARGET.write_text(wanted)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
