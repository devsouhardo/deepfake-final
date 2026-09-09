from __future__ import annotations

import argparse
import os

from .server import run_server


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="deepfake-agent", description="Run the deepfake batch agent service")
    subparsers = parser.add_subparsers(dest="command")

    serve_parser = subparsers.add_parser("serve", help="Start the HTTP agent service")
    serve_parser.add_argument("--host", default=os.getenv("AGENT_HOST", "127.0.0.1"))
    serve_parser.add_argument("--port", type=int, default=int(os.getenv("AGENT_PORT", "8002")))
    serve_parser.add_argument("--model-version", default=os.getenv("AGENT_MODEL_VERSION", "gemini-v1"))

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    if args.command is None:
        # `deepfake-agent` with no subcommand means serve. Re-parse rather than
        # reading flags off a namespace the serve subparser never populated.
        args = parser.parse_args(["serve"])
    elif args.command != "serve":
        parser.error(f"Unknown command: {args.command}")
        return 2

    run_server(args.host, args.port, model_version=args.model_version)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
