"""
Module access from the official HRMS role matrix (Roles PDF; mirrored in
frontend/src/types/rbac.ts as HRMS_ACCESS_MATRIX). Keep the two in step.

READ_WRITE roles may change data in a module; READ_ONLY roles may view it.
The legacy "ADMIN" role is not in the matrix and keeps full access everywhere.
"""

from typing import Callable

from fastapi import Request

from app.auth.security import require_auth
from app.errors import ApiError

FULL_ACCESS = ("ADMIN",)

# Every role, in the order the Admin > Roles screen lists them
ROLE_ORDER = ("SUPER_ADMIN", "ADMIN", "ADMIN_1", "ADMIN_2", "HR", "FINANCE", "ACCOUNTS", "AUDITORS", "IT", "MANAGER", "EMPLOYEE")

# module id -> (read & write roles, read-only roles)
MATRIX = {
    "core_hr": (("SUPER_ADMIN", "ADMIN_1", "HR"), ("ADMIN_2", "FINANCE", "AUDITORS")),
    "asset": (("SUPER_ADMIN", "ADMIN_1", "ADMIN_2", "HR", "IT"), ("FINANCE", "ACCOUNTS", "AUDITORS")),
    "employee_adv_loan": (("SUPER_ADMIN", "ADMIN_1", "FINANCE", "ACCOUNTS"), ("ADMIN_2", "HR", "AUDITORS")),
    "report_analytics": (("SUPER_ADMIN", "ADMIN_1", "ADMIN_2"), ("FINANCE", "HR", "ACCOUNTS", "AUDITORS")),
    "audit_log": (("SUPER_ADMIN",), ("ADMIN_1", "ADMIN_2", "HR", "AUDITORS")),
    "ticketing": (("SUPER_ADMIN", "ADMIN_1", "ADMIN_2", "FINANCE", "HR", "ACCOUNTS"), ("AUDITORS",)),
    "announcements": (("SUPER_ADMIN", "ADMIN_1", "ADMIN_2", "HR"), ("FINANCE", "ACCOUNTS", "AUDITORS")),
    "leave": (("SUPER_ADMIN", "ADMIN_1", "ADMIN_2", "HR"), ("FINANCE", "AUDITORS")),
    "attendance": (("SUPER_ADMIN", "ADMIN_1", "ADMIN_2", "HR"), ("FINANCE", "AUDITORS")),
    "self_onboarding": (("SUPER_ADMIN", "ADMIN_1", "ADMIN_2", "HR"), ("AUDITORS",)),
    # HR prepares (maker), Finance approves / releases (checker); admins get no salary data
    "payroll": (("HR", "FINANCE"), ("ACCOUNTS", "AUDITORS")),
    "recruitment": (("SUPER_ADMIN", "ADMIN_1", "ADMIN_2", "HR"), ("FINANCE", "AUDITORS")),
    "performance": (("SUPER_ADMIN", "ADMIN_1", "ADMIN_2", "HR"), ("AUDITORS",)),
    "learning": (("SUPER_ADMIN", "ADMIN_1", "ADMIN_2", "HR"), ("FINANCE", "AUDITORS")),
    "insurance": (("SUPER_ADMIN", "ADMIN_1", "ADMIN_2", "FINANCE", "HR"), ("ACCOUNTS", "AUDITORS")),
    "timesheet": (("SUPER_ADMIN", "ADMIN_1", "ADMIN_2", "HR"), ("FINANCE", "ACCOUNTS", "AUDITORS")),
    "exit_mgmt": (("SUPER_ADMIN", "ADMIN_1", "ADMIN_2", "FINANCE", "HR"), ("ACCOUNTS", "AUDITORS")),
    "accounting": (("SUPER_ADMIN", "ACCOUNTS"), ("ADMIN_1", "ADMIN_2", "FINANCE", "AUDITORS")),
    # not in the Roles PDF: modules the app added, with the access the code gives by default
    "expense_claims": (("FINANCE",), ("ACCOUNTS", "AUDITORS")),
    "policies": (("SUPER_ADMIN", "ADMIN_1", "HR"), ("AUDITORS",)),
    "system_config": (("SUPER_ADMIN",), ()),
}


# Modules even the legacy full-access ADMIN does not get (salary data stays with HR / Finance)
NO_ADMIN_MODULES = ("payroll",)


def default_write_roles(module: str) -> tuple:
    return (() if module in NO_ADMIN_MODULES else FULL_ACCESS) + MATRIX[module][0]


def default_read_roles(module: str) -> tuple:
    return default_write_roles(module) + MATRIX[module][1]


def write_roles(module: str) -> tuple:
    """Roles that may change the module now: the matrix with the settings of Admin > Roles applied."""
    from app.auth.role_sets import module_allows
    return tuple(r for r in ROLE_ORDER if module_allows(module, default_write_roles(module), r, "write"))


def read_roles(module: str) -> tuple:
    from app.auth.role_sets import module_allows
    return tuple(r for r in ROLE_ORDER if module_allows(module, default_read_roles(module), r, "read"))


def can_write(user: dict, module: str) -> bool:
    from app.auth.role_sets import module_allows
    return module_allows(module, default_write_roles(module), user.get("role"), "write")


def can_read(user: dict, module: str) -> bool:
    from app.auth.role_sets import module_allows
    return module_allows(module, default_read_roles(module), user.get("role"), "read")


def module_guard(module: str) -> Callable:
    """require_role for a route file of `module`: its plain role lists follow the module's settings.
    Use as `require_role = module_guard("leave")` after the imports."""
    from app.auth.security import require_role

    def guard(*roles) -> Callable:
        return require_role(*roles, module=module)

    return guard


def _require(module: str, write: bool) -> Callable:
    def check(request: Request) -> dict:
        user = require_auth(request)
        if not (can_write(user, module) if write else can_read(user, module)):
            raise ApiError(403, f"Your role ({user.get('role')}) {'cannot change' if write else 'has no access to'} this module.")
        return user

    return check


def require_write(module: str) -> Callable:
    """FastAPI dependency: the signed-in user, if their role may change this module."""
    return _require(module, write=True)


def require_read(module: str) -> Callable:
    """FastAPI dependency: the signed-in user, if their role may view this module."""
    return _require(module, write=False)
