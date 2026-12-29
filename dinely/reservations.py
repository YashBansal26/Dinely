from datetime import datetime, timedelta

from .domain import IST, audit, check_date, require, uid
from .store import now

MINUTE = 60_000


def duration(party):
    return (70 if party <= 2 else 85 if party <= 4 else 110) * MINUTE


def slot(day, time, party, outlet):
    date = check_date(day)
    hour, minute = map(int, time.split(":"))
    start = datetime(date.year, date.month, date.day, hour, minute, tzinfo=IST)
    opens, closes = outlet.get("reservationHours", [12, 23])
    end = start + timedelta(milliseconds=duration(party))
    require(minute % 15 == 0 and start.hour >= opens and end <= start.replace(hour=closes, minute=0),
            422, "Choose a 15-minute slot within opening hours.")
    stamp = int(start.timestamp() * 1000)
    require(stamp > now(), 422, "Choose a future time.")
    return stamp


def table_options(state, start, party, online=True):
    end = start + duration(party)
    blocked = set()
    for booking in state["reservations"]:
        if "startAt" not in booking:
            if booking["status"] == "held" and start - now() < duration(party):
                blocked.add(booking["tableId"])
            continue
        if booking["status"] in ("confirmed", "held", "seated") and (
            booking["startAt"] < end and start < booking["endAt"]
        ):
            blocked.update(booking.get("tableIds", [booking["tableId"]]))
    tables = {row["id"]: row for row in state["floor"]}
    near = start - now() <= duration(party)
    choices = [[key] for key in tables]
    choices += state["outlet"].get("joinableTables", [])
    result = []
    for choice in choices:
        if any(key not in tables or key in blocked or near and tables[key]["status"] != "free" for key in choice):
            continue
        seats = sum(tables[key]["seats"] for key in choice)
        if seats >= party:
            result.append(dict(table=choice[0], tableIds=choice, seats=seats, startAt=start))
    if online and datetime.fromtimestamp(start / 1000, IST).hour >= 19:
        reserve = state["outlet"].get("walkInPercent", 20)
        capacity = sum(table["seats"] for table in tables.values())
        committed = sum(tables[key]["seats"] for key in blocked if key in tables)
        result = [choice for choice in result if (committed + choice["seats"]) * 100 <= capacity * (100 - reserve)]
    return sorted(result, key=lambda row: (row["seats"], len(row["tableIds"]), row["tableIds"]))


def book(state, start, party, name, table_ids, actor, online):
    options = table_options(state, start, party, online)
    chosen = next((row for row in options if row["tableIds"] == table_ids or not table_ids), None)
    if chosen is None:
        return None
    entry = dict(id=uid(), tableId=chosen["table"], tableIds=chosen["tableIds"], name=name, party=party,
                 status="confirmed", startAt=start, endAt=start + duration(party),
                 time=datetime.fromtimestamp(start / 1000, IST).strftime("%H:%M"))
    state["reservations"].append(entry)
    audit(state, actor, "Reservation confirmed", f"{entry['time']} · {party} guests", "reservation")
    hold_reservations(state)
    return entry


def due_holds(state, at):
    tables = {row["id"]: row for row in state["floor"]}
    for booking in state["reservations"]:
        if booking["status"] != "confirmed" or booking["startAt"] - at > 20 * MINUTE:
            continue
        rows = [tables[key] for key in booking["tableIds"]]
        if all(row["status"] == "free" for row in rows):
            yield booking, rows


def hold_reservations(state):
    at = now()
    for booking, rows in due_holds(state, at):
        for row in rows:
            row.update(status="held", since=at)
        booking["status"] = "held"
        audit(state, "Reservations", "Tables held", booking["time"], "reservation")


def cancel(state, booking, actor, no_show=False):
    require(booking["status"] in ("confirmed", "held"), 409, "Only an upcoming or held reservation can be changed.")
    require(not no_show or booking.get("startAt", now()) + 15 * MINUTE <= now(),
            409, "Wait 15 minutes after the reservation time before marking a no-show.")
    if booking["status"] == "held":
        for table in state["floor"]:
            if table["id"] in booking.get("tableIds", [booking["tableId"]]) and table["status"] == "held":
                table.update(status="free", since=now())
    booking["status"] = "no-show" if no_show else "cancelled"
    audit(state, actor, "Reservation " + booking["status"], booking["time"], "reservation")
    return booking


def alternatives(state, start, party, online):
    end_hour = state["outlet"].get("reservationHours", [12, 23])[1]
    result = []
    for step in range(1, 9):
        candidate = start + step * 15 * MINUTE
        end = datetime.fromtimestamp((candidate + duration(party)) / 1000, IST)
        if (end.hour, end.minute) > (end_hour, 0) or end.date() != datetime.fromtimestamp(start / 1000, IST).date():
            break
        options = table_options(state, candidate, party, online)
        if options:
            result.append(options[0])
        if len(result) == 3:
            break
    return result
