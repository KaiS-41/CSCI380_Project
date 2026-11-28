import os

import psycopg
from dotenv import load_dotenv

load_dotenv()


def connect():
    return psycopg.connect(os.environ["DATABASE_URL"], connect_timeout=5)