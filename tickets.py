"""Shop tickets: desk -> mechanic -> desk review -> InvoMax. Model, status rules, cleaning, totals and the SQLite store."""
from __future__ import annotations
import json, re, sqlite3, threading
from dataclasses import dataclass, field, asdict, replace, fields as dc_fields
from datetime import date, datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from read import vin_valid

REQUIRED = ("first", "last", "phone", "year", "make", "model")
UPPER = ("first", "last", "make", "model", "plate")
TEXT = ("request", "mechanic", "odometer", "vin", "notes")
LONG = ("request", "notes")  # up to 2000 chars; other text fields 80
MECHANIC_KEYS = {"lines", "odometer", "vin", "notes"}
MAX_LINES, MAX_MONEY, MAX_QTY, MAX_DEPOSITS = 100, 1e6, 1e4, 50
METHODS = ("cash", "card", "check", "other")  # how a deposit was paid
DEPOSIT_DAYS = 366  # a deposit's date is at most about a year from today, either way
MOVES = {("waiting", "working"), ("working", "review"), ("review", "working"),
         ("review", "approved"), ("approved", "filled"),
         ("waiting", "approved"), ("working", "approved")}  # the desk enters the whole invoice and sends it itself
MECHANIC_EDITS = ("working", "approved")  # a mechanic changes their own job, and their invoice until it's filled


@dataclass
class Line:
    desc: str
    qty: float = 1
    price: float | None = None   # part price each; None = labor-only line
    labor: float | None = None   # labor charge (installing the part, or the service)
    code: str = ""               # catalog code when matched
    id: int = 0


@dataclass
class Deposit:
    amount: float
    method: str = "cash"
    date: str = ""       # ISO YYYY-MM-DD
    note: str = ""
    id: int = 0


@dataclass
class Ticket:
    id: int = 0
    status: str = "waiting"
    first: str = ""
    last: str = ""
    phone: str = ""
    year: str = ""
    make: str = ""
    model: str = ""
    plate: str = ""
    request: str = ""
    mechanic: str = ""
    odometer: str = ""
    vin: str = ""         # as typed, upper case without spaces; vin_warning says if it looks wrong
    notes: str = ""
    lines: list = field(default_factory=list)  # Line
    deposits: list = field(default_factory=list)  # Deposit; the desk's only, never shown to mechanics
    back_note: str = ""   # desk's note when sent back; cleared when the mechanic finishes again
    mech_edit: str = ""   # ISO time the mechanic last changed it after it was sent to InvoMax; cleared when the desk saves
    created: str = ""     # ISO time, seconds
    updated: str = ""
    version: int = 1
    deleted_at: str = ""    # the TS server's delete: ISO time; "" = not deleted (status "deleted" when set)
    deleted_by: str = ""    # "role#id"
    deleted_from: str = ""  # the status it had, which a restore puts back


# shop.py maps: Invalid -> 400, Refused / Stale -> 409, KeyError (unknown id) -> 404.
class Stale(Exception):
    """A save with an old version; .ticket is the stored one."""
    def __init__(self, ticket):
        super().__init__("changed on another device")
        self.ticket = ticket


class Refused(ValueError):
    """A status move or edit not allowed now; the message says why."""


class Invalid(Exception):
    """Bad fields; .errors is field -> message."""
    def __init__(self, errors):
        super().__init__("; ".join(f"{k}: {v}" for k, v in errors.items()))
        self.errors = errors


def now():
    return datetime.now().isoformat(timespec="seconds")


def squash(s):
    return " ".join(str(s or "").split())


def text(v, name, limit=80):
    """A typed value as a stripped string ('' for None); ValueError for lists/dicts or over limit chars."""
    if isinstance(v, (list, dict, tuple, set, bool)):
        raise ValueError(f"{name} must be text")
    v = "" if v is None else str(v).strip()
    if len(v) > limit:
        raise ValueError(f"{name} is too long (max {limit})")
    return v


def vin_warning(vin):
    """Why a VIN looks wrong ("" when empty or valid). Only ever a warning: the VIN is stored as typed."""
    if not vin or vin_valid(vin):
        return ""
    if not re.fullmatch(r"[A-Z0-9]+", vin):
        return "VIN has characters other than letters and digits"
    if len(vin) != 17:
        return f"VIN has {len(vin)} character{'s' if len(vin) != 1 else ''}, not 17"
    if re.search(r"[IOQ]", vin):
        return "VIN can't have I, O or Q (1 or 0?)"
    return "VIN check digit fails"


def cents(x):
    return Decimal(x).quantize(Decimal("0.01"), ROUND_HALF_UP)


def money(v, name, top=MAX_MONEY):
    """'12.5', '$1,200', 3 -> cents-rounded float; '' / None -> None. Raises ValueError with a message."""
    v = text(v, name, 40).replace("$", "").replace(",", "")
    if not v:
        return None
    try:
        x = Decimal(v)
    except InvalidOperation:
        x = Decimal("NaN")
    if not x.is_finite():
        raise ValueError(f"{name} must be a number")
    if x < 0:
        raise ValueError(f"{name} can't be negative")
    if x > top:
        raise ValueError(f"{name} must be {top:g} or less")
    return float(cents(x))  # half-up on the typed digits, not the binary float


def clean_line(d):
    if isinstance(d, Line):
        d = asdict(d)
    if not isinstance(d, dict):
        raise ValueError("bad line")
    desc = " ".join(text(d.get("desc"), "description", 200).split())
    if not desc:
        raise ValueError("description is required")
    qty = money(1 if d.get("qty") in (None, "") else d["qty"], "qty", MAX_QTY)
    if not qty:
        raise ValueError("qty must be more than 0")
    return Line(desc, int(qty) if qty == int(qty) else qty, money(d.get("price"), "price"),
                money(d.get("labor"), "labor"), text(d.get("code"), "code", 40).upper(), item_id(d))


def item_id(d):
    try:
        n = int(d.get("id") or 0)
    except (TypeError, ValueError, OverflowError):  # 1e400 in JSON is inf
        return 0
    return n if 0 < n <= 10 ** 9 else 0  # a silly id is renumbered


def clean_deposit(d, kept=()):
    """kept: ids of deposits already stored; only new ones must be dated within DEPOSIT_DAYS of today."""
    if isinstance(d, Deposit):
        d = asdict(d)
    if not isinstance(d, dict):
        raise ValueError("bad deposit")
    amount = money(d.get("amount"), "amount")
    if not amount:
        raise ValueError("amount must be more than 0")
    method = text(d.get("method"), "method", 20).lower() or "cash"
    if method not in METHODS:
        raise ValueError(f"method must be {', '.join(METHODS)}")
    day = text(d.get("date"), "date", 10) or date.today().isoformat()
    try:
        when = re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", day) and date.fromisoformat(day)
    except ValueError:
        when = None
    if not when:
        raise ValueError("date must be a real day, YYYY-MM-DD")
    did = item_id(d)
    if did not in kept and abs((when - date.today()).days) > DEPOSIT_DAYS:  # a typo in the year, not a real deposit
        raise ValueError("date must be within a year of today")
    return Deposit(amount, method, day, text(d.get("note"), "note", 200), did)


def renumber(items):
    """Keep each item's id; new (0) or repeated ones get the next free number, so ids stay stable."""
    top, seen = max((x.id for x in items if x.id > 0), default=0), set()
    for x in items:
        if x.id <= 0 or x.id in seen:
            top += 1
            x.id = top
        seen.add(x.id)
    return items


def normalize(fields, create=False, kept=()):
    """Typed fields -> (clean values, errors {field: message}). Only known keys are kept.
    At create, first/last/phone/year/make/model are required; on an edit they can't be blanked.
    kept: ids of the stored deposits (exempt from the date window)."""
    out, errors, raw = {}, {}, {}
    for k in UPPER + TEXT + ("phone", "year"):
        if k in fields:
            try:
                raw[k] = text(fields[k], k, 2000 if k in LONG else 80)
            except ValueError as e:
                errors[k] = str(e)
    for k, v in raw.items():
        if k in UPPER:
            out[k] = " ".join(v.split()).upper()
        elif k == "mechanic":
            out[k] = " ".join(v.split())
        elif k in TEXT:
            out[k] = v
    if "odometer" in out:
        out["odometer"] = out["odometer"].replace(",", "").replace(" ", "")
        if not re.fullmatch(r"[0-9]{0,7}", out["odometer"]):
            errors["odometer"] = "odometer must be up to 7 digits"
    if "vin" in out:
        out["vin"] = re.sub(r"[\s\ufeff]", "", out["vin"]).upper()  # no lookalike swaps: a person typed it
        if len(out["vin"]) > 80:  # upper() can lengthen: ß -> SS
            errors["vin"] = "vin is too long (max 80)"
    if "phone" in raw:
        digits = re.sub(r"[^0-9]", "", raw["phone"])
        if len(digits) == 10:
            out["phone"] = f"({digits[:3]}){digits[3:6]}-{digits[6:]}"
        elif digits:
            errors["phone"] = "phone needs 10 digits"
        else:
            out["phone"] = ""
    if "year" in raw:
        y = raw["year"]
        if not y:
            out["year"] = ""
        elif re.fullmatch(r"[0-9]{4}", y) and 1950 <= int(y) <= date.today().year + 1:
            out["year"] = y
        else:
            errors["year"] = f"year must be 1950 to {date.today().year + 1}"
    if "lines" in fields:
        lines = fields["lines"]
        if not isinstance(lines, list):
            errors["lines"] = "lines must be a list"
        elif len(lines) > MAX_LINES:
            errors["lines"] = f"at most {MAX_LINES} lines"
        else:
            clean = []
            for i, d in enumerate(lines, 1):
                try:
                    clean.append(clean_line(d))
                except ValueError as e:
                    errors["lines"] = f"line {i}: {e}"
                    break
            out["lines"] = renumber(clean)
    if "deposits" in fields:
        deps = fields["deposits"]
        if not isinstance(deps, list):
            errors["deposits"] = "deposits must be a list"
        elif len(deps) > MAX_DEPOSITS:
            errors["deposits"] = f"at most {MAX_DEPOSITS} deposits"
        else:
            clean = []
            for i, d in enumerate(deps, 1):
                try:
                    clean.append(clean_deposit(d, kept))
                except ValueError as e:
                    errors["deposits"] = f"deposit {i}: {e}"
                    break
            out["deposits"] = renumber(clean)
    for k in REQUIRED:
        if k not in errors and (create or k in out) and not out.get(k):
            errors[k] = f"{k} is required"
    return out, errors


def edit(ticket, fields, who):
    """Merge typed fields onto ticket in place. who: "desk" (any field until the ticket is filled) or
    "mechanic" (working or approved: lines, odometer, vin, notes). Unknown keys are ignored, as in
    normalize. Raises Refused (not allowed now / not theirs to change) or Invalid (bad values)."""
    known = set(fields) & set(UPPER + TEXT + REQUIRED + ("lines", "deposits"))
    if who == "desk":
        if ticket.status == "deleted":  # the TS server deletes and restores; nothing here changes one
            raise Refused("can't change a deleted ticket")
        if ticket.status == "filled":  # it's in InvoMax now
            raise Refused(f"the desk can't change a {ticket.status} ticket")
    elif who == "mechanic":
        if ticket.status not in MECHANIC_EDITS:
            raise Refused(f"the phone can't change a {ticket.status} ticket")
        bad = sorted(known - MECHANIC_KEYS)
        if bad:
            raise Refused(f"the phone can't change {', '.join(bad)}")
    else:
        raise ValueError(f"who must be desk or mechanic, not {who!r}")
    clean, errors = normalize(fields, kept={x.id for x in ticket.deposits})  # stored deposits keep their dates
    if "lines" in clean and not clean["lines"] and ticket.status in ("review", "approved"):
        errors.setdefault("lines", "keep at least one line")  # finishing needed one; don't bill an empty ticket
    sent = ticket.status == "approved"
    if sent and "mechanic" in clean and not clean["mechanic"]:
        errors.setdefault("mechanic", "an invoice needs its mechanic")
    if sent and who == "mechanic" and clean.get("lines") and totals(ticket)["total"] > 0 \
            and totals(replace(ticket, lines=clean["lines"]))["total"] == 0:
        errors.setdefault("lines", "the phone can't take every charge off a sent invoice; ask the desk")
    if errors:
        raise Invalid(errors)
    for k, v in clean.items():
        setattr(ticket, k, v)
    if who == "desk":
        ticket.mech_edit = ""  # the desk has it open and saved: seen
    elif sent:
        ticket.mech_edit = now()  # the desk and the shop PC show that the mechanic changed a sent invoice
    return ticket


def move(ticket, to, mechanic=None, note=""):
    """Change ticket.status in place, or raise Refused saying why not."""
    frm = ticket.status
    if (frm, to) not in MOVES:
        raise Refused(f"can't go from {frm} to {to}")
    if to == "approved":  # from waiting, working or review: an invoice needs who did it and what was done
        if not squash(ticket.mechanic):
            raise Refused("pick the mechanic before sending to InvoMax")
        if not ticket.lines:
            raise Refused("add at least one line before sending to InvoMax")
        ticket.back_note = ""
    elif frm == "waiting":
        mechanic = squash(mechanic)
        if not mechanic:
            raise Refused("pick a mechanic to accept")
        ticket.mechanic = mechanic
    elif frm == "working":
        if not ticket.lines:
            raise Refused("add at least one line before finishing")
        ticket.back_note = ""
    elif to == "working":
        note = str(note or "").strip()
        if not note:
            raise Refused("say what to fix when sending back")
        ticket.back_note = note
    ticket.status = to
    return ticket


def totals(ticket):
    """parts (sum of qty*price), labor, total (parts + labor) and deposits (paid), each line rounded half-up to cents.
    No tax or supplies: InvoMax adds those, so the balance due is InvoMax's total less the deposits."""
    d = lambda v: Decimal(str(v))
    parts = sum((cents(d(ln.qty) * d(ln.price)) for ln in ticket.lines if ln.price is not None), Decimal(0))
    labor = sum((cents(d(ln.labor)) for ln in ticket.lines if ln.labor is not None), Decimal(0))
    paid = sum((cents(d(x.amount)) for x in ticket.deposits), Decimal(0))
    return {"parts": float(parts), "labor": float(labor), "total": float(parts + labor), "deposits": float(paid)}


def to_draft(ticket, catalog, today=None):
    """Approved (or filled) ticket -> draft.Draft for the InvoMax fill. Header values come from the desk;
    year/make are also kept apart for the Vehicles dropdowns; a VIN that looks wrong is flagged. A part's code
    is the ticket's, else prices.match, else "". Lines with neither price nor labor go to notes, then a note
    per deposit (InvoMax takes them off its total)."""
    from draft import Draft, Value, Line as DLine
    from prices import match
    if ticket.status not in ("approved", "filled"):
        raise Refused(f"a {ticket.status} ticket isn't ready for InvoMax")
    t = ticket
    vals = {"first": t.first, "last": t.last, "phone": t.phone, "year_make": squash(f"{t.year} {t.make}"),
            "year": t.year, "make": t.make, "model": t.model, "plate": t.plate, "odometer": t.odometer,
            "tech": t.mechanic, "date": (today or date.today()).strftime("%m/%d/%y")}
    d = Draft(id=str(t.id), make=t.make.lower(), header={k: Value(v, "desk") for k, v in vals.items() if v})
    if t.vin:
        d.header["vin"] = Value(t.vin, "desk", flag=vin_warning(t.vin))
    d.notes = [s for s in (t.request and f"Customer: {t.request}", t.notes) if s]

    def add(ln):
        ln.id = len(d.lines) + 1
        d.lines.append(ln)
        return ln.id

    for ln in t.lines:
        desc = ln.desc.upper()
        if ln.price is not None:
            part = add(DLine(ln.code or match(ln.desc, catalog or {}) or "", desc, ln.price, qty=ln.qty))
            if ln.labor:
                add(DLine("INSTALL-PART", f"Remove & Install: {desc}", ln.labor, kind="labor", covers=[part]))
        elif ln.labor:
            add(DLine("LABOR", desc, ln.labor, kind="labor"))
        else:
            d.notes.append(desc)
    for x in t.deposits:
        d.notes.append(f"Deposit ${x.amount:,.2f} ({x.method}, {x.date})" + (f": {x.note}" if x.note else ""))
    return d


def from_dict(d):
    names = {f.name for f in dc_fields(Ticket)}
    t = Ticket(**{k: v for k, v in d.items() if k in names})
    # keys this server doesn't know (shop-web's line "note") are left out, so a rollback can still read the line
    known = {f.name for f in dc_fields(Line)}
    t.lines = [ln if isinstance(ln, Line) else Line(**{k: v for k, v in ln.items() if k in known}) for ln in t.lines]
    t.deposits = [x if isinstance(x, Deposit) else Deposit(**x) for x in t.deposits]
    return t


class Store:
    """Tickets in SQLite: id, indexed status, the rest as JSON. One connection behind a lock (server threads)."""

    def __init__(self, path):
        self.lock = threading.Lock()
        self.db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        with self.lock:
            self.db.execute("CREATE TABLE IF NOT EXISTS tickets "
                            "(id INTEGER PRIMARY KEY, status TEXT NOT NULL, data TEXT NOT NULL)")
            self.db.execute("CREATE INDEX IF NOT EXISTS tickets_status ON tickets (status)")

    def close(self):
        with self.lock:
            self.db.close()

    @staticmethod
    def _ticket(row):
        d = json.loads(row[2])
        d.update(id=row[0], status=row[1])
        return from_dict(d)

    @staticmethod
    def _data(t):
        d = asdict(t)
        del d["id"], d["status"]
        return json.dumps(d)

    def create(self, fields):
        """New waiting ticket from desk fields (the whole invoice if the desk typed it: lines, odometer, VIN,
        mechanic, notes); raises Invalid."""
        clean, errors = normalize(fields, create=True)
        if errors:
            raise Invalid(errors)
        t = Ticket(**clean)
        t.created = t.updated = now()
        with self.lock:
            t.id = self.db.execute("INSERT INTO tickets (status, data) VALUES (?, ?)",
                                   (t.status, self._data(t))).lastrowid
        return t

    def get(self, id):
        with self.lock:
            row = self.db.execute("SELECT id, status, data FROM tickets WHERE id = ?", (id,)).fetchone()
        return self._ticket(row) if row else None

    def list(self, statuses=None):
        """Newest first; statuses None = all but deleted ones (those only when asked for)."""
        sql, args = "SELECT id, status, data FROM tickets WHERE status != 'deleted'", ()
        if statuses:
            args = tuple(statuses)
            sql = f"SELECT id, status, data FROM tickets WHERE status IN ({','.join('?' * len(args))})"
        with self.lock:
            rows = self.db.execute(sql + " ORDER BY id DESC", args).fetchall()
        return [self._ticket(r) for r in rows]

    def save(self, ticket, version):
        """Write ticket if version is the stored one (else raise Stale); returns it with version + 1.
        Check and write are one transaction, so the PC app's process can't slip a save in between."""
        with self.lock:
            self.db.execute("BEGIN IMMEDIATE")  # takes the write lock first (waits up to 5 s for another process)
            try:
                row = self.db.execute("SELECT id, status, data FROM tickets WHERE id = ?", (ticket.id,)).fetchone()
                if row is None:
                    raise KeyError(ticket.id)
                cur = self._ticket(row)
                if cur.version != version:
                    raise Stale(cur)
                new = replace(ticket, version=version + 1, updated=now(), created=cur.created)
                self.db.execute("UPDATE tickets SET status = ?, data = ? WHERE id = ?",
                                (new.status, self._data(new), new.id))
                self.db.execute("COMMIT")
            except BaseException:
                if self.db.in_transaction:  # a failed COMMIT may have ended it already
                    self.db.execute("ROLLBACK")
                raise
        ticket.version, ticket.updated, ticket.created = new.version, new.updated, new.created
        return ticket
