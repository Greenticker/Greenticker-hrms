"""Excel templates and reading of uploaded .xlsx / .csv files (used by routes/bulk_upload.py).

A template is described by a list of Column. The same list builds the workbook (headers, drop-downs,
an instructions sheet) and reads it back, so a downloaded template always matches what is accepted.
"""
import csv
import io
import re
import zipfile
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Any, Callable, Optional, Union

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

from app.errors import ApiError

MAX_ROWS = 1000
MAX_FILE_BYTES = 4 * 1024 * 1024
MAX_UNZIPPED_BYTES = 60 * 1024 * 1024
HEADER_SEARCH_ROWS = 10
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


@dataclass(frozen=True)
class Column:
    key: str
    header: str
    required: bool = False
    # text | id (digits / codes that Excel must not turn into numbers) | number | date | month | time | yesno
    type: str = "text"
    hint: str = ""
    example: str = ""
    choices: Union[tuple, Callable[[], list], None] = None  # drop-down; only these values are accepted
    aliases: tuple = ()

    def options(self) -> list:
        if self.type == "yesno":
            return ["Yes", "No"]
        values = self.choices() if callable(self.choices) else self.choices
        return list(dict.fromkeys(str(v) for v in values or [] if v))


TYPE_HINTS = {
    "date": "Date as YYYY-MM-DD or DD-MM-YYYY.",
    "month": "Month as YYYY-MM.",
    "time": "24-hour time, HH:MM.",
    "number": "Number only.",
    "yesno": "Yes or No.",
}
CELL_FORMATS = {"date": "yyyy-mm-dd", "number": "General"}  # everything else is stored as text


# ------------------------------------------------------------------ template

def _put(ws, row: int, col: int, value: Any, **style: Any):
    cell = ws.cell(row=row, column=col, value=value)
    if isinstance(value, str):
        cell.data_type = "s"  # a name starting with "=" must stay text, never become a formula
    for k, v in style.items():
        setattr(cell, k, v)
    return cell


def build_template(title: str, columns: list, notes: list, lists: Optional[dict] = None, max_rows: int = MAX_ROWS) -> bytes:
    """`lists` adds reference sheets: {sheet name: (headers, rows)}."""
    head = {"font": Font(bold=True, color="FFFFFF"), "alignment": Alignment(vertical="center", wrap_text=True)}
    navy, grey = PatternFill("solid", fgColor="023B77"), PatternFill("solid", fgColor="64748B")
    wb = Workbook()
    ws = wb.active
    ws.title = "Data"
    ws.freeze_panes = "A2"
    ws.row_dimensions[1].height = 32
    options_ws = None
    for i, c in enumerate(columns, start=1):
        letter = get_column_letter(i)
        _put(ws, 1, i, f"{c.header} *" if c.required else c.header, fill=navy if c.required else grey, **head)
        ws.column_dimensions[letter].width = max(14, min(34, len(c.header) + 6))
        fmt = CELL_FORMATS.get(c.type, "@")
        if fmt != "General":
            for r in range(2, max_rows + 2):
                ws.cell(row=r, column=i).number_format = fmt
        options = c.options()
        if options:
            if options_ws is None:
                options_ws = wb.create_sheet("Lists")
            col = options_ws.max_column + 1 if options_ws["A1"].value else 1
            _put(options_ws, 1, col, c.header, font=Font(bold=True))
            for r, value in enumerate(options, start=2):
                _put(options_ws, r, col, value)
            ref = get_column_letter(col)
            options_ws.column_dimensions[ref].width = 28
            rule = DataValidation(type="list", formula1=f"Lists!${ref}$2:${ref}${len(options) + 1}", allow_blank=True)
            rule.errorTitle, rule.error = c.header[:31], "Choose a value from the list."
            ws.add_data_validation(rule)
            rule.add(f"{letter}2:{letter}{max_rows + 1}")

    info = wb.create_sheet("Instructions", 1)
    _put(info, 1, 1, title, font=Font(bold=True, size=14))
    row = 3
    for note in [
        "Fill the Data sheet, one record per row. Columns marked * are required. Keep the header row as it is.",
        f"Up to {max_rows} rows per file. Save as .xlsx (or .csv) and upload it. The file is checked before anything is saved.",
        *notes,
    ]:
        _put(info, row, 1, f"• {note}")
        row += 1
    row += 1
    for col, text in enumerate(("Column", "Required", "What to enter", "Example"), start=1):
        _put(info, row, col, text, fill=navy, **head)
    for c in columns:
        row += 1
        hint = " ".join(x for x in (c.hint, TYPE_HINTS.get(c.type, ""), "Pick from the list." if c.options() and c.type != "yesno" else "") if x)
        for col, text in enumerate((c.header, "Yes" if c.required else "No", hint, c.example), start=1):
            _put(info, row, col, text, alignment=Alignment(wrap_text=True, vertical="top"))
    for letter, width in (("A", 30), ("B", 11), ("C", 70), ("D", 30)):
        info.column_dimensions[letter].width = width

    for name, (headers, rows) in (lists or {}).items():
        sheet = wb.create_sheet(name[:31])
        for col, text in enumerate(headers, start=1):
            _put(sheet, 1, col, text, font=Font(bold=True))
            sheet.column_dimensions[get_column_letter(col)].width = 28
        for r, values in enumerate(rows, start=2):
            for col, value in enumerate(values, start=1):
                _put(sheet, r, col, value)
        sheet.freeze_panes = "A2"

    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


# ------------------------------------------------------------------ reading

def _norm(header: Any) -> str:
    return re.sub(r"[^a-z0-9]", "", str(header or "").lower())


def _csv_sheets(raw: bytes) -> list:
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1252", errors="replace")
    return [[(r, row) for r, row in enumerate(csv.reader(io.StringIO(text)), start=1)]]


def _xlsx_sheets(raw: bytes, max_rows: int) -> list:
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            if sum(f.file_size for f in z.infolist()) > MAX_UNZIPPED_BYTES:
                raise ApiError(400, "This workbook is too large. Copy only the rows you need into the template.")
        wb = load_workbook(io.BytesIO(raw), read_only=True, data_only=True)
        sheets = []
        for ws in wb.worksheets:
            ws.reset_dimensions()
            rows, empty = [], 0
            for r, row in enumerate(ws.iter_rows(values_only=True), start=1):
                empty = 0 if any(v not in (None, "") for v in row) else empty + 1
                if not empty:
                    rows.append((r, list(row)))
                if empty > 2000 or len(rows) > max_rows + HEADER_SEARCH_ROWS + 1:
                    break
            sheets.append(rows)
        wb.close()
        return sheets
    except ApiError:
        raise
    except Exception:  # noqa: BLE001 - openpyxl raises many types for damaged or protected files
        raise ApiError(400, "This Excel file could not be read. Save it again as .xlsx without a password and retry.")


def _find_header(rows: list, columns: list) -> tuple:
    """(position of the header row, {column index: Column}, [missing required headers]) for the best match."""
    names = {_norm(n): c for c in columns for n in (c.header, c.key, *c.aliases)}
    best = (0, {}, [c.header for c in columns if c.required])
    for pos, (_, row) in enumerate(rows[:HEADER_SEARCH_ROWS]):
        found: dict = {}
        for i, cell in enumerate(row):
            col = names.get(_norm(cell))
            if col and col not in found.values():
                found[i] = col
        if len(found) > len(best[1]):
            best = (pos, found, [c.header for c in columns if c.required and c not in found.values()])
    return best


def read_rows(filename: str, raw: bytes, columns: list, *, max_rows: int = MAX_ROWS, allow_extra: bool = False) -> list:
    """[{row, values: {key: text as typed}, clean: {key: value}, errors: [...]}] for every non-empty row.
    Raises ApiError when the file itself is unusable (wrong type, missing columns, no rows, too many rows)."""
    ext = (filename or "").lower().rsplit(".", 1)[-1]
    if len(raw) > MAX_FILE_BYTES:
        raise ApiError(400, "The file is larger than 4 MB.")
    if ext == "xlsx":
        sheets = _xlsx_sheets(raw, max_rows)
    elif ext == "csv":
        sheets = _csv_sheets(raw)
    elif ext in ("xls", "xlsm", "xlsb", "ods"):
        raise ApiError(400, f".{ext} files are not supported. In Excel use File > Save As and choose Excel Workbook (.xlsx).")
    else:
        raise ApiError(400, "Upload an Excel (.xlsx) or .csv file.")

    matches = [(rows, *_find_header(rows, columns)) for rows in sheets]
    rows, pos, found, missing = max(matches, key=lambda m: len(m[2]), default=([], 0, {}, []))
    if not found:
        raise ApiError(400, "The column headings were not recognised. Use the downloaded template and keep its header row.")
    if missing:
        raise ApiError(400, f"Missing column(s): {', '.join(missing)}. Use the downloaded template and keep its header row.")
    header_row = rows[pos][1]
    extra = [(i, str(h).strip()) for i, h in enumerate(header_row)
             if i not in found and str(h or "").strip() and _norm(h) not in ("errors", "row")]
    if extra and not allow_extra:
        names = ", ".join(f'"{h[:40]}"' for _, h in extra)
        raise ApiError(400, f"Unknown column(s): {names}. Remove them or use the downloaded template, so that nothing is ignored by mistake.")

    # A list with nothing in it yet (e.g. no grades created) cannot restrict values; the row checks still run.
    options = {c: o for c in columns if c.choices for o in [c.options()] if o}
    out = []
    for number, row in rows[pos + 1:]:
        cells = {c: row[i] if i < len(row) else None for i, c in found.items()}
        if all(v is None or not str(v).strip() for v in cells.values()):
            continue
        item = {"row": number, "values": {}, "clean": {}, "errors": []}
        for c in columns:
            raw_value = cells.get(c)
            item["values"][c.key] = display(raw_value, c)
            try:
                item["clean"][c.key] = convert(raw_value, c, options.get(c))
            except ValueError as err:
                item["clean"][c.key] = None
                item["errors"].append(str(err))
        out.append(item)
        if len(out) > max_rows:
            raise ApiError(400, f"At most {max_rows} rows can be uploaded at once. Split the file and upload it in parts.")
    if not out:
        raise ApiError(400, "The file has no filled rows below the header.")
    return out


def display(value: Any, col: Column) -> str:
    """The cell as the user would recognise it."""
    if value is None:
        return ""
    if isinstance(value, datetime):
        if col.type == "month":
            return value.strftime("%Y-%m")
        return value.date().isoformat() if value.time() == time() else value.strftime("%Y-%m-%d %H:%M")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, time):
        return value.strftime("%H:%M")
    if isinstance(value, bool):
        return "Yes" if value else "No"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def _loose(text: str) -> str:
    return re.sub(r"[\s_-]+", " ", text).strip().lower()


def convert(value: Any, col: Column, options: Optional[list] = None) -> Any:
    """Cell -> stored value: text columns give str, number gives float, date/month/time give ISO text,
    yes/no gives bool. An empty cell gives "" (None for numbers, False for yes/no)."""
    text = display(value, col)
    if text.startswith("#") and text.rstrip("!?").upper() in ("#N/A", "#REF", "#VALUE", "#NAME", "#DIV/0", "#NUM", "#NULL"):
        raise ValueError(f"{col.header} contains the Excel error {text}.")
    if not text:
        if col.required:
            raise ValueError(f"{col.header} is required.")
        return {"number": None, "yesno": False}.get(col.type, "")
    kind = col.type
    if kind == "number":
        return _number(value, text, col)
    if kind == "date":
        return _date(value, text, col)
    if kind == "month":
        return _month(value, text, col)
    if kind == "time":
        return _time(value, text, col)
    if kind == "yesno":
        if text.lower() in ("yes", "y", "true", "1"):
            return True
        if text.lower() in ("no", "n", "false", "0"):
            return False
        raise ValueError(f"{col.header} must be Yes or No.")
    if kind == "id":
        if re.fullmatch(r"\d(\.\d+)?[eE]\+?\d+", text) or (isinstance(value, (int, float)) and abs(value) >= 10 ** 15):
            raise ValueError(f"{col.header} was shortened by Excel ({text}). Format the cell as Text and type the full number again.")
    if options is not None:
        match = next((o for o in options if _loose(o) == _loose(text)), None)
        if match is None:
            listed = f" Use one of: {', '.join(options)}." if 0 < len(options) <= 16 else " See the Lists sheet in the template."
            raise ValueError(f'{col.header} "{text[:60]}" was not found.{listed}')
        return match
    return text


def _number(value: Any, text: str, col: Column) -> float:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        number = float(value)
    else:
        bare = re.sub(r"^(rs\.?|inr|₹)\s*", "", text, flags=re.I).replace(",", "").replace(" ", "")
        if not re.fullmatch(r"[+-]?(\d+(\.\d*)?|\.\d+)", bare):
            raise ValueError(f'{col.header} must be a number (found "{text[:40]}").')
        number = float(bare)
    if abs(number) > 1e12:
        raise ValueError(f"{col.header} is too large.")
    return number


def _from_serial(value: Any) -> Optional[datetime]:
    """Excel keeps dates as days since 1899-12-30; a date cell formatted as a number arrives that way."""
    if isinstance(value, (int, float)) and not isinstance(value, bool) and 20000 <= value <= 80000:
        return datetime(1899, 12, 30) + timedelta(days=float(value))
    return None


def _date(value: Any, text: str, col: Column) -> str:
    value = _from_serial(value) or value
    if isinstance(value, datetime):
        found = value.date()
    elif isinstance(value, date):
        found = value
    else:
        found = None
        for fmt in ("%Y-%m-%d", "%Y/%m/%d", "%d-%m-%Y", "%d/%m/%Y", "%d.%m.%Y", "%d-%b-%Y", "%d %b %Y", "%d-%b-%y", "%d %B %Y"):
            try:
                found = datetime.strptime(text, fmt).date()
                break
            except ValueError:
                continue
    if not found or not 1900 <= found.year <= 2200:
        raise ValueError(f'{col.header} must be a valid date such as 2026-04-30 or 30-04-2026 (found "{text[:40]}").')
    return found.isoformat()


def _month(value: Any, text: str, col: Column) -> str:
    value = _from_serial(value) or value
    if isinstance(value, (datetime, date)):
        return value.strftime("%Y-%m")
    for fmt in ("%Y-%m", "%m-%Y", "%m/%Y", "%b-%y", "%b %Y", "%b-%Y", "%B %Y", "%Y-%m-%d"):
        try:
            found = datetime.strptime(text, fmt)
            if 2000 <= found.year <= 2200:
                return found.strftime("%Y-%m")
        except ValueError:
            continue
    raise ValueError(f'{col.header} must be a month such as 2026-04 (found "{text[:40]}").')


def _time(value: Any, text: str, col: Column) -> str:
    if isinstance(value, (datetime, time)):
        return value.strftime("%H:%M")
    if isinstance(value, float) and 0 <= value < 1:  # fraction of a day
        minutes = round(value * 24 * 60) % (24 * 60)
        return f"{minutes // 60:02d}:{minutes % 60:02d}"
    for fmt in ("%H:%M", "%H:%M:%S", "%I:%M %p", "%I:%M%p"):
        try:
            return datetime.strptime(text.upper(), fmt).strftime("%H:%M")
        except ValueError:
            continue
    raise ValueError(f'{col.header} must be a time such as 09:30 (found "{text[:40]}").')
