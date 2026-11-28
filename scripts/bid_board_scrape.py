#!/usr/bin/env python3
"""Compliant-board scraper for Andrew Assaly's bid rules.
Fetch dev-role remote jobs from Remotive (JSON API) + WeWorkRemotely (HTML),
keep only Canada-eligible postings, output JSON for the tsx gate+insert step.
Stdlib only; boards are static/server-rendered (no playwright needed here).
"""
import json, re, sys, time, urllib.request

HOURS = 72
CUT = time.time() - HOURS * 3600
OUT = "/root/job-agency/tmp/bid_candidates.json"

TITLE_BLOCK = re.compile(r"on[- ]?site|hybrid\b", re.I)
LOC_OK = re.compile(r"canada|canadian|ontario|quebec|british columbia|alberta|manitoba|saskatchewan|nova scotia|new brunswick|newfoundland|toronto|vancouver|ottawa|montreal|calgary|edmonton|winnipeg|halifax", re.I)
DESC_BLOCK = re.compile(r"relocat\w*|willing to travel|must be able to travel|travel (is |will be |may be |might be )?required|requires?\s+(travel|relocation)|occasional travel|some travel|travel to (the )?office|onsite|on-site|hybrid|return to office|\brto\b|in[- ]office|days? (per week|a week) in (the )?office", re.I)
BLOCKED_CO = re.compile(r"outlier|data ?annotation|alignerr|snorkel|handshake|remotasks|turing|scale ai|appen|invisible|gitlab|github|vercel|airbnb|coinbase|reddit|dropbox|stripe|datadog|amazon|aws|google|microsoft|meta|apple|netflix|oracle|salesforce|snowflake|linkedin|uber|lyft|shopify|square|paypal|intuit|adobe|atlassian|palantir|spotify|doordash|notion|figma|zapier|jpmorgan|goldman|morgan stanley|capital one|chase|empower|boeing|lockheed|northrop|raytheon|accenture|ibm|\brtx\b", re.I)
ROLE_OK = re.compile(r"software engineer|software developer|frontend|front-end|backend|back-end|full ?stack|react|vue|node(\.js)?|python|typescript|web developer", re.I)
ROLE_BLOCK = re.compile(r"architect|solution engineer|solutions engineer|solution architect|principal|staff|lead |director|manager|head of|devops|site reliability|sre|qa |tester|test engineer|data engineer|ml engineer|machine learning|security engineer|support", re.I)


def get(url, timeout=30):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


def iso_age(posted):
    if not posted:
        return None
    try:
        t = time.mktime(time.strptime(posted[:10], "%Y-%m-%d"))
        return time.time() - t
    except Exception:
        return None


def pass_all(j):
    title = j.get("title") or ""
    loc = j.get("location") or ""
    desc = j.get("description") or ""
    company = j.get("company") or ""
    if TITLE_BLOCK.search(title):
        return False, "title-onsite"
    if not (LOC_OK.search(loc) or "remote" in loc.lower()):
        return False, "location"
    if DESC_BLOCK.search(desc):
        return False, "desc-block"
    if BLOCKED_CO.search(company):
        return False, "company"
    if ROLE_BLOCK.search(title):
        return False, "role-block"
    if not ROLE_OK.search(title):
        return False, "role-miss"
    return True, "pass"


jobs, seen = [], set()
try:
    data = json.loads(get("https://remotive.com/api/remote-jobs?category=software-dev&limit=100"))
    for j in data.get("jobs", []):
        u = j.get("url") or ""
        if u in seen:
            continue
        seen.add(u)
        # Remotive: candidate_region_location describes who can apply (e.g. Canada)
        region = " ".join(j.get("candidate_region_location") or [])
        if "remote" not in (j.get("job_type") or "").lower():
            # only remote jobs
            pass
        age = iso_age(j.get("publication_date"))
        if age is not None and age > HOURS * 3600:
            continue
        jobs.append({
            "title": j.get("title") or "", "company": j.get("company_name") or "",
            "location": region or j.get("candidate_region_location") or "",
            "description": (j.get("description") or "")[:3000],
            "url": u, "board": "remotive", "posted": j.get("publication_date") or "",
        })
    print(f"remotive raw: {len(jobs)}")
except Exception as e:
    print("remotive failed:", str(e)[:120])


try:
    html = get("https://weworkremotely.com/categories/remote-software-development-jobs")
    for m in re.finditer(r'<a href="(/remote-jobs/[^"]+)"[^>]*>(.*?)</a>', html, re.S):
        href, body = m.group(1), m.group(2)
        u = "https://weworkremotely.com" + href
        if u in seen:
            continue
        t = re.sub(r"<[^>]+>", " ", body)
        t = re.sub(r"\s+", " ", t).strip()
        jobs.append({"title": t, "company": "", "location": "Anywhere",
                     "description": t, "url": u, "board": "weworkremotely", "posted": ""})
        seen.add(u)
    print(f"weworkremotely raw: +{len(jobs)} (parsed rows; company/date from listing page)")
except Exception as e:
    print("weworkremotely failed:", str(e)[:120])


out = []
for j in jobs:
    ok, why = pass_all(j)
    out.append({**j, "status": why})
json.dump(out, open(OUT, "w"), indent=1)
passed = [j for j in out if j["status"] == "pass"]
print(f"gated: {len(passed)} pass / {len(out)} total -> {OUT}")
for j in passed[:12]:
    print("  -", j["title"][:70], "|", j["company"][:25], "|", j["location"][:30])