import argparse
from pathlib import Path

import uvicorn

from .db import connect


SQL_DIR = Path(__file__).resolve().parent / "sql"
SQL_FILES = {
    "prod": ("schema.sql",),
    "dev": ("dev_reset.sql", "schema.sql", "seed_dev.sql"),
}


def main():
    parser = argparse.ArgumentParser(description="Initialize MyTime's database and start Uvicorn.")
    parser.add_argument(
        "--mode",
        choices=SQL_FILES,
        required=True,
        help="prod creates missing tables; dev drops and recreates the calendar tables and seeds mock data",
    )
    parser.add_argument("--reload", action="store_true", help="Reload Uvicorn when source files change")
    args = parser.parse_args()

    with connect() as conn:
        for filename in SQL_FILES[args.mode]:
            conn.execute((SQL_DIR / filename).read_text(encoding="utf-8"))

    uvicorn.run("backend.main:app", reload=args.reload)


if __name__ == "__main__":
    main()
