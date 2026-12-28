import json
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

from argon2 import PasswordHasher
from argon2.exceptions import VerificationError

from . import setting

ROOT = Path(__file__).resolve().parent.parent
FIXTURE = json.loads(Path(__file__).with_name("fixture.json").read_text(encoding="utf-8"))
MODIFIERS = FIXTURE["modifiers"]
MODIFIERS["medium"] = {"id": "medium", "name": "Medium spice", "price": 0}
ROLES = FIXTURE["roles"]
DEMO_PASSWORD = "DinelyDemo!"
HASHER = PasswordHasher()


def now():
    return int(time.time() * 1000)


def verify(encoded, value):
    try:
        return HASHER.verify(encoded, value)
    except VerificationError:
        return False


def seed():
    state = json.loads(json.dumps(FIXTURE["state"]))
    shift = now() - max(table["since"] for table in state["floor"])
    for entry in state["floor"] + state["audit"]:
        for field in ("since", "at"):
            if field in entry:
                entry[field] += shift
    for order in state["orders"]:
        order["created"] += shift
        for item in order["items"]:
            item["startAt"] += shift
            item["readyAt"] += shift
    for ingredient in state["ingredients"]:
        for movement in ingredient["movements"]:
            movement["at"] += shift
    for index, user in enumerate(state["staff"]):
        user["passwordHash"] = HASHER.hash(DEMO_PASSWORD)
        user["pinHash"] = HASHER.hash("6817" if index == 1 else str(7350 + index))
    upgrade(state)
    return state


def upgrade(state):
    """Populate missing service fields without changing the lines on existing bills."""
    outlet_id = state["outlet"]["id"]
    state.setdefault("partnerEvents", {})
    state.setdefault("menuHistory", [])
    state.setdefault("liveEvents", [])
    state.setdefault("settingsHistory", [])
    for record in state["orders"] + state["bills"]:
        record.setdefault("outletId", outlet_id)
    for ingredient in state["ingredients"]:
        if ingredient.get("counted") is not None:
            ingredient.setdefault("countExpected", sum(row["qty"] for row in ingredient["movements"]))
    for dish in state["menu"]:
        if dish["version"] == 1 and dish["id"] in ("dal", "soda"):
            dish["minutes"] = {"dal": 8, "soda": 2}[dish["id"]]
        if dish["id"] == "biryani" and dish["version"] == 1:
            dish["options"] = ["less-spicy", "medium", "extra-spicy"]
        dish.setdefault("spiceRequired", False)
    state["schemaVersion"] = 2


class Store:
    def __init__(self, path=None):
        self.path = Path(path or setting("DB", ROOT / "data" / "dinely.sqlite"))
        self.path.parent.mkdir(parents=True, exist_ok=True)

    @contextmanager
    def connect(self):
        connection = sqlite3.connect(self.path, timeout=5)
        try:
            yield connection
        finally:
            connection.close()

    def initialize(self):
        with self.connect() as connection:
            connection.execute("PRAGMA journal_mode = WAL")
            connection.execute("CREATE TABLE IF NOT EXISTS outlet_state (id INTEGER PRIMARY KEY CHECK(id = 1), body TEXT NOT NULL)")
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute("SELECT body FROM outlet_state WHERE id = 1").fetchone()
            if not row:
                connection.execute("INSERT OR IGNORE INTO outlet_state VALUES (1, ?)", (json.dumps(seed()),))
            else:
                state = json.loads(row[0])
                if state.get("schemaVersion", 1) < 2:
                    upgrade(state)
                    connection.execute("UPDATE outlet_state SET body = ? WHERE id = 1", (json.dumps(state),))
            connection.commit()

    def read(self):
        with self.connect() as connection:
            return json.loads(connection.execute("SELECT body FROM outlet_state WHERE id = 1").fetchone()[0])

    @contextmanager
    def write(self):
        with self.connect() as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            state = json.loads(connection.execute("SELECT body FROM outlet_state WHERE id = 1").fetchone()[0])
            yield state
            connection.execute("UPDATE outlet_state SET body = ? WHERE id = 1", (json.dumps(state),))


if __name__ == "__main__":
    store = Store()
    store.initialize()
    state = store.read()
    print(f"Database ready at {store.path} with {len(state['menu'])} dishes and {len(state['floor'])} tables.")

