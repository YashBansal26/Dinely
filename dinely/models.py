from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

Short = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
Note = Annotated[str, StringConstraints(strip_whitespace=True, max_length=240)]
Money = Annotated[int, Field(ge=0, le=100000000)]
Role = Literal["owner", "manager", "waiter", "cashier", "kitchen", "store", "accountant"]
Pin = Annotated[str, StringConstraints(pattern=r"^\d{4,6}$")]


class Login(BaseModel):
    email: Short
    password: str = Field(min_length=1, max_length=180)


class PinLogin(BaseModel):
    email: Short
    pin: Pin


class Demo(BaseModel):
    role: Role = "owner"


class TableAction(BaseModel):
    action: Literal["seat", "clean", "bill", "move", "release"]
    party: int | None = Field(default=None, ge=1, le=20)
    target: int | None = None


class Reservation(BaseModel):
    tableId: int
    name: Short
    party: int = Field(ge=1, le=20)
    time: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")


class Line(BaseModel):
    menuId: Short
    quantity: int = Field(ge=1, le=50)
    options: list[Short] = Field(default_factory=list, max_length=5)
    note: Note = ""
    version: int | None = Field(default=None, ge=1)


class OrderInput(BaseModel):
    items: list[Line] = Field(min_length=1, max_length=40)
    tableId: int | None = None
    orderId: str | None = None
    channel: Literal["dine-in", "takeaway"] = "dine-in"
    alert: Note = ""
    tableSince: int | None = None


class Reason(BaseModel):
    reason: Short
    pin: Pin | None = None


class KitchenAction(BaseModel):
    action: Literal["accept", "reject", "ack", "start", "ready", "blocked", "void-ack", "picked-up", "delivered", "collected"]
    reason: Note = ""
    itemIds: list[Short] = Field(default_factory=list, max_length=60)
    minutes: int = Field(default=20, ge=5, le=120)


class BillQuote(BaseModel):
    discount: Money = 0
    discountBps: int | None = Field(default=None, ge=0, le=10000)
    shares: int = Field(default=1, ge=1, le=20)
    guestId: Short | None = None
    loyaltyPoints: int = Field(default=0, ge=0, le=100000)


class Payment(BillQuote):
    method: Literal["cash", "upi", "card"]
    amount: Money
    tendered: Money | None = None
    reason: Note = ""
    pin: Pin | None = None
    itemIds: list[Short] = Field(default_factory=list, max_length=500)
    gstin: str = Field(default="", pattern=r"^(?:[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])?$")
    expectedTotal: Money | None = None
    expectedBalance: Money | None = None


class PaymentResult(BaseModel):
    outcome: Literal["confirmed", "failed"]


class Availability(BaseModel):
    soldOut: bool


class Dish(BaseModel):
    id: Short | None = None
    version: int | None = None
    publishTo: list[Short] = Field(default_factory=list, max_length=20)
    spiceRequired: bool = False
    name: Short
    category: Short
    price: int = Field(gt=0, le=100000000)
    station: Literal["Tandoor", "Curry", "Drinks"]
    minutes: int = Field(ge=1, le=90)
    veg: bool
    allergen: Note = ""
    options: list[Literal["extra-paneer", "less-spicy", "extra-spicy", "medium"]] = Field(max_length=4)
    recipe: dict[str, Annotated[int, Field(gt=0, le=100000)]] = Field(default_factory=dict, max_length=50)


class StockAction(BaseModel):
    action: Literal["count", "receive", "waste", "correct"]
    qty: int = Field(ge=0, le=10000000)
    reason: Short
    expiry: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")


class DirectQuote(BaseModel):
    items: list[Line] = Field(min_length=1, max_length=40)
    distance: float = Field(default=3.2, ge=0, le=50)
    fulfilment: Literal["delivery", "pickup"] = "delivery"


class Checkout(DirectQuote):
    total: Money
    name: Short
    phone: str = Field(pattern=r"^[+\d][\d\s-]{7,18}$")
    address: Note = ""
    guestToken: str = Field(default="", max_length=100)
    approvalId: str = Field(default="", max_length=100)
    approvalToken: str = Field(default="", max_length=100)
    poolZone: str = Field(default="", pattern=r"^(?:[1-9]\d{5})?$")


class AssistantText(BaseModel):
    text: str = Field(min_length=2, max_length=300)
    language: Literal["en", "hi", "kn"] = "en"


class Suggestion(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    items: list[Line] = Field(max_length=40)
    version: Literal["local-menu-v1"]
    message: Note
    alternatives: list[Short] = Field(default_factory=list, max_length=3)
    question: Note = ""


class Issue(BaseModel):
    item: Short
    message: Short


class Refund(BaseModel):
    orderId: Short
    amount: int = Field(gt=0, le=100000000)
    reason: Short
    itemId: Short | None = None


class SettlementImport(BaseModel):
    csv: str = Field(default="", max_length=200000)
    sample: bool = False


class SettlementAction(BaseModel):
    action: Literal["sent", "corrected", "accepted"]
    note: Short
    amount: Money | None = None


class DayClose(BaseModel):
    day: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    counted: Money
    note: Note = ""


class OutletSettings(BaseModel):
    direct: bool
    licenceExpiry: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    licence: str = Field(pattern=r"^\d{14}$")
    radius: float = Field(ge=1, le=30)
    minimum: Money
    dinerFee: Money
    restaurantFee: Money
    taxBps: int = Field(ge=0, le=5000)


class StaffInput(BaseModel):
    name: Short
    email: str = Field(pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$", max_length=120)
    role: Role
    pin: Pin
    password: str = Field(min_length=10, max_length=180)


class StaffAction(BaseModel):
    action: Literal["end", "restore", "sign-out"]


class Device(BaseModel):
    name: Short


class PaymentEvent(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    event_id: Short
    order_id: Short
    payment_id: Short
    amount_paise: Money
    status: Literal["confirmed", "failed"]


class DeliveryEvent(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    event_id: Short
    order_id: Short
    status: Literal["picked-up", "delivered", "collected", "accepted", "arrived", "rider-cancelled"]
    reference: Short | None = None


class RiderUpdate(BaseModel):
    status: Literal["accepted", "arrived", "rider-cancelled"]

