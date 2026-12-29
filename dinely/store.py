import json
import sqlite3
import time
from contextlib import contextmanager
from contextvars import ContextVar
from copy import deepcopy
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
BRANCH = ContextVar("branch", default=None)
SHARED = ("staff", "sessions", "devices", "loyalty", "assistantAccess", "deliveryPools")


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
    state.setdefault("branches", {})
    state.setdefault("assignments", [])
    state.setdefault("purchasing", dict(suppliers={}, plans={}, orders=[], outbox=[]))
    state.setdefault("loyalty", dict(guests={}, challenges={}, campaigns=[]))
    state.setdefault("feeInvoices", {})
    state.setdefault("assistantAccess", dict(grants={}, drafts={}))
    state.setdefault("deliveryPools", {})
    state.setdefault("tableLinks", {})
    state["outlet"].setdefault("postalCode", "560034")
    for device in state["devices"]:
        device.setdefault("outletId", outlet_id)
    state["schemaVersion"] = 4


def new_branch(root, settings):
    branch = deepcopy(FIXTURE["state"])
    branch["outlet"].update(settings)
    for key in ("orders", "bills", "refunds", "settlements", "sessions", "reservations", "devices", "audit"):
        branch[key] = []
    branch["processed"] = {}
    branch["revision"] = 0
    branch["menu"] = deepcopy(root["menu"])
    for table in branch["floor"]:
        table.update(status="free", party=0, orderId=None, since=now())
    for ingredient in branch["ingredients"]:
        ingredient.update(movements=[], counted=None)
    upgrade(branch)
    return {key: value for key, value in branch.items() if key not in (*SHARED, "branches", "assignments")}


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
                if state.get("schemaVersion", 1) < 4:
                    for branch in state.get("branches", {}).values():
                        branch.setdefault("tableLinks", {})
                        branch["schemaVersion"] = 4
                    upgrade(state)
                    connection.execute("UPDATE outlet_state SET body = ? WHERE id = 1", (json.dumps(state),))
            connection.commit()

    def read_root(self):
        with self.connect() as connection:
            return json.loads(connection.execute("SELECT body FROM outlet_state WHERE id = 1").fetchone()[0])

    def read(self):
        root = self.read_root()
        return self._scope(root)

    def _scope(self, root, branch=None):
        branch = branch or BRANCH.get()
        if branch and branch != root["outlet"]["id"]:
            scoped = root["branches"][branch]
            return dict(scoped, **{key: root[key] for key in (*SHARED, "assignments", "branches")})
        return root

    @contextmanager
    def write(self, *, all_outlets=False):
        with self.connect() as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            root = json.loads(connection.execute("SELECT body FROM outlet_state WHERE id = 1").fetchone()[0])
            state = root if all_outlets else self._scope(root)
            yield state
            if state is not root:
                for key in SHARED:
                    root[key] = state[key]
                root["branches"][state["outlet"]["id"]] = {
                    key: value for key, value in state.items() if key not in (*SHARED, "assignments", "branches")
                }
            connection.execute("UPDATE outlet_state SET body = ? WHERE id = 1", (json.dumps(root),))


if __name__ == "__main__":
    store = Store()
    store.initialize()
    state = store.read()
    print(f"Database ready at {store.path} with {len(state['menu'])} dishes and {len(state['floor'])} tables.")

