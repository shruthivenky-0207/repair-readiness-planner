"""Command line entry points: seed, train, benchmark."""

from __future__ import annotations

import argparse
import json


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="python -m rrp.cli")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("seed", help="Load fixtures and saved results into SQLite")
    args = parser.parse_args(argv)
    if args.cmd == "seed":
        from rrp.data.store import Store

        store = Store()
        print(json.dumps({"db": str(store.path), **store.seed()}, indent=2))


if __name__ == "__main__":
    main()
