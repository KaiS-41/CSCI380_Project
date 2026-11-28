import logging

import psycopg
from fastapi import FastAPI, HTTPException

from .db import connect

app = FastAPI()
logger = logging.getLogger("uvicorn.error")


@app.get("/api/health/db")
def database_health():
    try:
        with connect() as conn:
            conn.execute("SELECT 1")
    except KeyError as exc:
        logger.exception("DATABASE_URL is missing")
        raise HTTPException(500, "Database configuration is missing") from exc
    except psycopg.Error as exc:
        logger.exception("Database health check failed")
        raise HTTPException(503, "Database unavailable") from exc

    return {"database": "ok"}