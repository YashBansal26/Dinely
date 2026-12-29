from typing import Literal

from pydantic import BaseModel, Field

from .models import DirectQuote, Line, Money, Note, Short


class TableCart(BaseModel):
    items: list[Line] = Field(min_length=1, max_length=40)
    alert: Note = ""


class TableOrder(TableCart):
    review: str = Field(pattern=r"^[0-9a-f]{64}$")


class Grant(BaseModel):
    name: Short
    outlets: list[Short] = Field(min_length=1, max_length=20)
    maxPaise: Money = Field(gt=0)
    expiresAt: int = Field(gt=0)


class AgentCart(DirectQuote):
    model_config = {"extra": "forbid"}


class PoolSettings(BaseModel):
    enabled: bool
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    zones: list[str] = Field(max_length=12)


class PoolRequest(BaseModel):
    orders: list[Short] = Field(min_length=2, max_length=2)


class PoolAction(BaseModel):
    action: Literal["pickup", "deliver", "cancel"]
    orderId: Short | None = None
