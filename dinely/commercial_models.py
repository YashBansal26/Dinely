from typing import Literal

from pydantic import BaseModel, Field

from .models import Money, Note, Role, Short


class SlotInput(BaseModel):
    date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    time: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    party: int = Field(ge=1, le=20)


class Booking(SlotInput):
    tableIds: list[int] = Field(default_factory=list, max_length=2)
    name: Short
    guestToken: str = Field(default="", max_length=100)


class BookingUpdate(BaseModel):
    action: Literal["cancel", "no-show"]


class Supplier(BaseModel):
    name: Short
    email: str = Field(pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$", max_length=150)


class PurchasePlan(BaseModel):
    supplier: Short
    daily: float = Field(gt=0, le=1000000)
    leadDays: int = Field(ge=1, le=60)
    coverDays: int = Field(ge=1, le=90)
    reserve: float = Field(ge=0, le=1000000)
    pack: float = Field(gt=0, le=1000000)


class PurchaseRequest(BaseModel):
    ingredient: Short
    quantity: float = Field(gt=0, le=1000000)


class PurchaseUpdate(BaseModel):
    action: Literal["approve", "cancel", "receive"]
    quantity: float | None = Field(default=None, gt=0, le=1000000)
    expiry: str | None = None
    cost: Money | None = None


class NewOutlet(BaseModel):
    id: str = Field(pattern=r"^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$")
    name: Short
    area: Short
    city: Short
    licence: str = Field(pattern=r"^\d{14}$")
    phone: str = Field(pattern=r"^\+?[0-9 ]{10,17}$")
    postalCode: str = Field(pattern=r"^[1-9]\d{5}$")
    licenceExpiry: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")


class OutletAssignment(BaseModel):
    staff: Short
    outlet: Short
    role: Role
    days: list[int] = Field(default_factory=lambda: list(range(7)), min_length=1, max_length=7)
    endsAt: int | None = None


class ReservationPolicy(BaseModel):
    opens: int = Field(ge=0, le=22)
    closes: int = Field(ge=1, le=23)
    walkInPercent: int = Field(ge=0, le=100)
    joinableTables: list[tuple[int, int]] = Field(default_factory=list, max_length=20)


Purpose = Literal["points", "news", "calls"]


class Challenge(BaseModel):
    phone: str = Field(pattern=r"^(?:\+91)?[6-9]\d{9}$")


class Verify(Challenge):
    code: str = Field(pattern=r"^\d{6}$")
    name: str = Field(default="", max_length=80)
    consents: dict[Purpose, bool] = Field(default_factory=dict)


class Consent(BaseModel):
    choices: dict[Purpose, bool]


class Campaign(BaseModel):
    text: Short
    minVisits: int = Field(default=0, ge=0, le=100)
    inactiveDays: int = Field(default=0, ge=0, le=365)
