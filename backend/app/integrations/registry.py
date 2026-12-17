"""Portal name -> adapter. To add a portal, write its file and list it here."""

from typing import Type

from app.config import job_portal_enabled
from app.errors import ApiError
from app.integrations.base import JobBoardAdapter
from app.integrations.foundit import FounditAdapter
from app.integrations.internshala import InternshalaAdapter
from app.integrations.mock import MockAdapter
from app.integrations.zwayam import ZwayamAdapter

PORTALS: dict = {a.name: a for a in (ZwayamAdapter, FounditAdapter, InternshalaAdapter, MockAdapter)}


def adapter_class(portal: str) -> Type[JobBoardAdapter]:
    cls = PORTALS.get(portal)
    if not cls:
        raise ApiError(404, "Unknown job portal.")
    return cls


def enabled_class(portal: str) -> Type[JobBoardAdapter]:
    cls = adapter_class(portal)
    if not job_portal_enabled(portal):
        raise ApiError(403, f"{cls.label} is switched off on this server.")
    return cls
