"""
Complete every employee profile with realistic dummy data (development and demo data only).

    cd backend
    .venv\\Scripts\\python scripts\\fill_profile_data.py --dry-run   # show what would change
    .venv\\Scripts\\python scripts\\fill_profile_data.py             # write it

Data is loaded and saved exactly like the server does (MongoDB when MONGODB_URI is set, else
data/hrms_store.json). Only empty fields are filled; a value already on a profile is kept.
Exceptions: bank and statutory sections that hold only a masked placeholder (no real number)
get real-format numbers, keeping the bank name, IFSC and branch that are there.
Before writing, the original employee records are saved to data/backups/.

Generated values are valid in format (PAN, Aadhaar with its check digit, UAN, IFSC, PIN) and
unique, but they are not real people's numbers. Each employee gets the same values on every run.
"""

import argparse
import asyncio
import json
import random
import re
import sys
from datetime import date, datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.auth.employee_access import mask_pan, mask_tail  # noqa: E402
from app.config import DATA_FILE  # noqa: E402  (also loads .env)
from app.database import persistence  # noqa: E402
from app.stores.db_store import db_store  # noqa: E402
from app.utils.jsutil import add_months_date, now_iso  # noqa: E402

INACTIVE = ("TERMINATED", "EXITED", "INACTIVE")
ESI_MONTHLY_CEILING = 21000

CITIES = {
    "Bengaluru": ("Karnataka", "560", ["14, 4th Cross, Koramangala 5th Block", "221, 12th Main, HSR Layout Sector 6", "No. 7, 2nd Stage, Indiranagar",
                                       "38, Jakkur Main Road, Yelahanka", "502, Brigade Gardenia, JP Nagar 7th Phase", "17, 9th A Main, Jayanagar 4th Block"]),
    "Mumbai": ("Maharashtra", "400", ["602, Sea Breeze CHS, Bandra West", "B-14, Kailash Tower, Powai", "11, Shivaji Park Road, Dadar West",
                                      "1203, Lodha Amara, Thane West", "C-7, Gokul Dham, Goregaon East"]),
    "Pune": ("Maharashtra", "411", ["A-304, Kumar Pebble Park, Hadapsar", "12, Prabhat Road, Erandwane", "B-901, Rohan Mithila, Viman Nagar",
                                    "45, Baner Road, Baner", "702, Megapolis Sparklet, Hinjawadi Phase 3"]),
    "Hyderabad": ("Telangana", "500", ["Flat 401, My Home Abhra, Madhapur", "8-2-293, Road No. 12, Banjara Hills", "203, Aparna Sarovar, Nallagandla",
                                       "16, Kondapur Main Road, Kondapur"]),
    "Gurugram": ("Haryana", "122", ["H-112, DLF Phase 2", "1704, Tower B, Ireo Victory Valley, Sector 67", "C-21, South City 1",
                                    "302, Vipul Greens, Sector 48"]),
    "Chennai": ("Tamil Nadu", "600", ["12, 3rd Avenue, Besant Nagar", "Flat 5B, Ceebros Garden, Adyar", "44, Velachery Main Road, Velachery",
                                      "7, Kamarajar Salai, Mylapore"]),
    "Kolkata": ("West Bengal", "700", ["BG-118, Sector II, Salt Lake", "22/1, Gariahat Road, Ballygunge", "Flat 3C, Uniworld City, New Town"]),
    "Kochi": ("Kerala", "682", ["Kakkanad Road, Thrikkakara", "18/442, Panampilly Nagar", "Villa 9, Skyline Meadows, Edappally"]),
}
HOMETOWNS = [("Nagpur", "Maharashtra", "440"), ("Mysuru", "Karnataka", "570"), ("Lucknow", "Uttar Pradesh", "226"), ("Jaipur", "Rajasthan", "302"),
             ("Indore", "Madhya Pradesh", "452"), ("Coimbatore", "Tamil Nadu", "641"), ("Thrissur", "Kerala", "680"), ("Bhubaneswar", "Odisha", "751"),
             ("Patna", "Bihar", "800"), ("Nashik", "Maharashtra", "422"), ("Vadodara", "Gujarat", "390"), ("Guwahati", "Assam", "781")]
HOME_LINES = ["House No. 23, Civil Lines", "Plot 56, Shastri Nagar", "12, Gandhi Chowk, Station Road", "Near Ram Mandir, Tilak Nagar",
              "47, Nehru Colony", "Flat 2, Sai Krupa Apartments, MG Road"]
BANKS = [  # name, IFSC prefix, account number: (length, prefix)
    ("HDFC Bank", "HDFC", 14, "50100"), ("ICICI Bank", "ICIC", 12, "0"), ("State Bank of India", "SBIN", 11, "3"),
    ("Axis Bank", "UTIB", 15, "91"), ("Kotak Mahindra Bank", "KKBK", 10, "")]
FIRST = {"Male": ["Rakesh", "Suresh", "Anil", "Vikram", "Amit", "Rajiv", "Sanjay"], "Female": ["Sunita", "Meena", "Anjali", "Kavita", "Pooja", "Ritu", "Lakshmi"]}

# Verhoeff tables (Aadhaar check digit)
_D = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6], [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
      [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1], [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
      [8, 7, 6, 5, 9, 3, 2, 1, 0, 4], [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]]
_P = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2], [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
      [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1], [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8]]
_INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9]


def verhoeff_digit(number: str) -> str:
    c = 0
    for i, ch in enumerate(reversed(number)):
        c = _D[c][_P[(i + 1) % 8][int(ch)]]
    return str(_INV[c])


def digits(rng: random.Random, n: int) -> str:
    return "".join(rng.choice("0123456789") for _ in range(n))


def blank(v) -> bool:
    return v in (None, "", [], {})


def city_of(location: str) -> str:
    text = (location or "").lower()
    for city in CITIES:
        if city.lower() in text:
            return city
    if "bangalore" in text:
        return "Bengaluru"
    if "delhi" in text or "ncr" in text or "gurgaon" in text:
        return "Gurugram"
    return "Pune"


def phone(rng: random.Random) -> str:
    return f"+91 {rng.choice('6789')}{digits(rng, 4)} {digits(rng, 5)}"


class Filler:
    def __init__(self) -> None:
        emps = list(db_store.employees.values())
        st = [e.get("statutory") or {} for e in emps]
        self.used = {
            "pan": {s["panNumber"] for s in st if s.get("panNumber")},
            "aadhaar": {s["aadhaarNumber"] for s in st if s.get("aadhaarNumber")},
            "uan": {s["uanNumber"] for s in st if s.get("uanNumber")},
            "account": {(e.get("bankInfo") or {}).get("accountNumber") for e in emps} - {None},
            "ext": {e.get("extension") for e in emps} - {None},
        }

    def unique(self, kind: str, make) -> str:
        for _ in range(1000):
            v = make()
            if v not in self.used[kind]:
                self.used[kind].add(v)
                return v
        raise RuntimeError(f"Could not make a unique {kind}")

    def fill(self, emp: dict) -> dict:
        """The fields to set on this employee (empty when the profile is already complete)."""
        rng = random.Random(f"profile:{emp['_id']}")
        first, last = emp.get("firstName") or "", emp.get("lastName") or ""
        full = f"{first} {last}".strip()
        out: dict = {}

        city = city_of(emp.get("location"))
        state, pin3, lines = CITIES[city]
        current = {"line": rng.choice(lines), "city": city, "state": state, "country": "India", "postalCode": pin3 + digits(rng, 3)}
        if blank(emp.get("currentAddress")):
            out["currentAddress"] = current
        if blank(emp.get("permanentAddress")):
            if rng.random() < 0.4:
                out["permanentAddress"] = dict(emp.get("currentAddress") or current)
            else:
                town, home_state, home_pin = rng.choice(HOMETOWNS)
                out["permanentAddress"] = {"line": rng.choice(HOME_LINES), "city": town, "state": home_state, "country": "India",
                                           "postalCode": home_pin + digits(rng, 3)}

        ec = dict(emp.get("emergencyContact") or {})
        if not ec.get("name"):
            dob_year = int((emp.get("dob") or "1990")[:4])
            relation = rng.choice(["Spouse", "Father", "Mother", "Brother", "Sister"]) if dob_year < 1995 else rng.choice(["Father", "Mother", "Brother", "Sister"])
            gender = {"Father": "Male", "Brother": "Male", "Mother": "Female", "Sister": "Female"}.get(
                relation, "Female" if (emp.get("gender") or "").lower().startswith("m") else "Male")
            ec.update({"name": f"{rng.choice(FIRST[gender])} {last}".strip(), "relationship": relation})
        if not ec.get("phone"):
            ec["phone"] = phone(rng)
        if not ec.get("alternatePhone"):
            ec["alternatePhone"] = phone(rng)
        if not ec.get("address"):
            home = out.get("permanentAddress") or emp.get("permanentAddress") or current
            ec["address"] = f"{home['line']}, {home['city']}, {home['state']} {home['postalCode']}"
        if ec != (emp.get("emergencyContact") or {}):
            out["emergencyContact"] = ec

        if blank(emp.get("alternatePhone")):
            out["alternatePhone"] = phone(rng)
        if blank(emp.get("extension")):
            out["extension"] = self.unique("ext", lambda: str(rng.randint(2001, 2999)))
        if blank(emp.get("bio")):
            out["bio"] = f"{emp.get('designation') or 'Team member'} in {emp.get('department') or 'the company'}, based in {city}."

        if blank(emp.get("subdepartment")):
            dept = next((d for d in db_store.departments.values() if (d.get("name") or "").lower() == (emp.get("department") or "").lower()), None)
            if dept and dept.get("subdepartments"):
                out["subdepartment"] = rng.choice(dept["subdepartments"])

        if (emp.get("status") or "").upper() == "PROBATION":
            months = emp.get("probationMonths") or 6
            if blank(emp.get("probationMonths")):
                out["probationMonths"] = months
            if blank(emp.get("probationEndDate")) and emp.get("joiningDate"):
                out["probationEndDate"] = add_months_date(emp["joiningDate"][:10], months)

        bank = dict(emp.get("bankInfo") or {})
        if not bank.get("accountNumber"):
            name, prefix, length, start = next((b for b in BANKS if b[0] == bank.get("bankName")), None) or rng.choice(BANKS)
            if bank.get("ifsc") and re.fullmatch(r"[A-Z]{4}0[A-Z0-9]{6}", bank["ifsc"]):
                prefix = bank["ifsc"][:4]
            tail = re.sub(r"\D", "", bank.get("accountNumberMasked") or "")[-4:]
            number = self.unique("account", lambda: (start + digits(rng, length - len(start) - len(tail)) + tail)
                                 if len(tail) == 4 else start + digits(rng, length - len(start)))
            bank.update({"bankName": bank.get("bankName") or name, "accountHolder": bank.get("accountHolder") or full,
                         "accountNumber": number, "accountNumberMasked": mask_tail(number),
                         "ifsc": bank.get("ifsc") if prefix == (bank.get("ifsc") or "")[:4] else f"{prefix}0{digits(rng, 6)}",
                         "branch": bank.get("branch") or f"{city} Main Branch",
                         "verifiedBy": "Demo data setup", "verifiedAt": now_iso()})
            out["bankInfo"] = bank

        st = dict(emp.get("statutory") or {})
        before = dict(st)
        if not st.get("panNumber"):
            initial = (re.sub(r"[^A-Za-z]", "", last)[:1] or "X").upper()
            letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
            st["panNumber"] = self.unique("pan", lambda: "".join(rng.choice(letters) for _ in range(3)) + "P" + initial + digits(rng, 4) + rng.choice(letters))
            st["panMasked"] = mask_pan(st["panNumber"])
        if not st.get("aadhaarNumber"):
            st["aadhaarNumber"] = self.unique("aadhaar", lambda: (lambda b: b + verhoeff_digit(b))(rng.choice("23456789") + digits(rng, 10)))
            st["aadhaarMasked"] = mask_tail(st["aadhaarNumber"])
        if not st.get("uanNumber"):
            st["uanNumber"] = self.unique("uan", lambda: "10" + digits(rng, 10))
            st["uanMasked"] = mask_tail(st["uanNumber"])
        if st.get("esiMasked") and not st.get("esiNumber"):
            st.pop("esiMasked")  # placeholder without a number
        if not st.get("esiNumber") and (emp.get("annualSalary") or 0) / 12 <= ESI_MONTHLY_CEILING and emp.get("annualSalary"):
            st["esiNumber"] = digits(rng, 10)
            st["esiMasked"] = mask_tail(st["esiNumber"])
        if st != before:
            out["statutory"] = st
        return out


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--dry-run", action="store_true", help="show what would be filled, write nothing")
    args = parser.parse_args()

    await persistence.connect()
    target = "MongoDB" if persistence.is_connected() else str(DATA_FILE)
    print("Target:", target)

    filler = Filler()
    changes = {}
    for emp in sorted(db_store.employees.values(), key=lambda e: e.get("employeeCode") or ""):
        fields = filler.fill(emp)
        if fields:
            changes[emp["_id"]] = fields
            print(f"  {emp.get('employeeCode'):8} {emp.get('firstName')} {emp.get('lastName')}: {', '.join(sorted(fields))}")
    print(f"{len(changes)} of {len(db_store.employees)} profiles to complete.")
    if args.dry_run or not changes:
        await persistence.flush_and_close()
        return

    backup_dir = DATA_FILE.parent / "backups"
    backup_dir.mkdir(parents=True, exist_ok=True)
    backup = backup_dir / f"employees_before_profile_fill_{datetime.now():%Y%m%d_%H%M%S}.json"
    backup.write_text(json.dumps({i: db_store.employees[i] for i in changes}, indent=2, ensure_ascii=False), encoding="utf-8")
    print("Backup of the original records:", backup)

    actor = {"_id": "system_profile_fill", "email": "system", "role": "SYSTEM"}
    for emp_id, fields in changes.items():
        db_store.update_employee(emp_id, fields)
        db_store.auditLogs.insert(0, {  # own ids: several entries are written in the same millisecond
            "_id": f"aud_profilefill_{emp_id}_{datetime.now():%Y%m%d%H%M%S}", "userId": actor["_id"], "userEmail": actor["email"],
            "role": actor["role"], "action": "PROFILE_DEMO_DATA_FILLED", "module": "EMPLOYEE", "entity": "Employee", "entityId": emp_id,
            "details": {"fields": sorted(fields), "source": "scripts/fill_profile_data.py", "date": date.today().isoformat()},
            "ipAddress": "system", "timestamp": now_iso()})
    await persistence.flush_and_close()
    print(f"Saved {len(changes)} profiles to {target}.")


if __name__ == "__main__":
    asyncio.run(main())
