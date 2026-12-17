"""Job feed builders.

Produces a clean XML feed (Indeed/LinkedIn-compatible <source><job> format with
CDATA) and a JSON feed with standard fields, from the published, open jobs.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Iterable
from xml.sax.saxutils import escape

from app.services.job_boards.base import app_url, env, job_to_payload


def _published_open(jobs: Iterable[dict]) -> list:
    return [j for j in jobs if j.get("status") == "OPEN" and j.get("published") is not False]


def json_feed(jobs: Iterable[dict], source: str = "feed") -> dict:
    items = [job_to_payload(j, source) for j in _published_open(jobs)]
    return {
        "version": "1.0",
        "publisher": env("COMPANY_NAME", "Greenticker"),
        "publisherUrl": app_url(),
        "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "count": len(items),
        "jobs": items,
    }


def _cdata(value) -> str:
    text = "" if value is None else str(value)
    # Guard against a stray ']]>' breaking the CDATA section.
    text = text.replace("]]>", "]]&gt;")
    return f"<![CDATA[{text}]]>"


def xml_feed(jobs: Iterable[dict], source: str = "feed") -> str:
    now = datetime.now(timezone.utc).strftime("%a, %d %b %Y %H:%M:%S GMT")
    publisher = env("COMPANY_NAME", "Greenticker")
    parts = [
        '<?xml version="1.0" encoding="utf-8"?>',
        "<source>",
        f"  <publisher>{escape(publisher)}</publisher>",
        f"  <publisherurl>{escape(app_url())}</publisherurl>",
        f"  <lastBuildDate>{now}</lastBuildDate>",
    ]
    for j in _published_open(jobs):
        p = job_to_payload(j, source)
        parts.append("  <job>")
        parts.append(f"    <title>{_cdata(p['title'])}</title>")
        parts.append(f"    <date>{_cdata(p['postedDate'])}</date>")
        parts.append(f"    <referencenumber>{_cdata(p['reference'])}</referencenumber>")
        if p.get("requisitionId"):
            parts.append(f"    <requisitionid>{_cdata(p['requisitionId'])}</requisitionid>")
        parts.append(f"    <url>{_cdata(p['applyUrl'])}</url>")
        parts.append(f"    <company>{_cdata(p['company'])}</company>")
        parts.append(f"    <city>{_cdata(p['location'])}</city>")
        parts.append(f"    <category>{_cdata(p['department'])}</category>")
        parts.append(f"    <jobtype>{_cdata(p['employmentTypeCode'])}</jobtype>")
        parts.append(f"    <remotetype>{_cdata(p['workplaceType'])}</remotetype>")
        if p.get("salary"):
            parts.append(f"    <salary>{_cdata(p['salary'])}</salary>")
        if p.get("experienceRequired"):
            parts.append(f"    <experience>{_cdata(p['experienceRequired'])}</experience>")
        parts.append(f"    <description>{_cdata(p['description'])}</description>")
        parts.append(f"    <expirationdate>{_cdata(p['expiryDate'])}</expirationdate>")
        parts.append("  </job>")
    parts.append("</source>")
    return "\n".join(parts)
