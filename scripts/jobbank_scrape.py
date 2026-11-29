#!/usr/bin/env python3
"""JobBank.gc.ca scrape for the bid-rules pipeline.
Canada's national job bank: server-rendered HTML, no login, telework flags
(Remote|Hybrid|On site|On the road) + posted dates + locations. Filters:
Remote telework + dev-role titles + <= 7 days. Writes tmp/jobbank_candidates.json.
"""
import json, re, sys, time, urllib.request, urllib.parse
from html.parser import HTMLParser

OUT = "/root/job-agency/tmp/jobbank_candidates.json"
KEYWORDS = ["developer", "software+engineer", "frontend+developer", "backend+developer", "full+stack+developer", "python+developer", "react+developer"]
PAGES_PER_KW = 10
MAX_DAYS = 7

DEV_RE = re.compile(r"software engineer|software developer|frontend|front-end|backend|back-end|full[\s-]?stack|fullstack|web developer|python|react|node", re.I)
NONDEV_RE = re.compile(r"lead |principal|architect|manager|director|head of|qa |tester|data (entry|analyst)|sales|support|technician", re.I)


def get(url: str, tries: int = 3) -> str:
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0"})
            with urllib.request.urlopen(req, timeout=25) as r:
                return r.read().decode("utf-8", "replace")
        except Exception as e:
            last = e
            time.sleep(2)
    raise last


class ArticleParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.in_article = 0
        self.cur = None
        self.stack = []
        self.articles = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        cls = a.get("class", "")
        if tag == "article":
            self.in_article += 1
            self.cur = {"title": "", "date": "", "company": "", "location": "", "telework": "", "url": ""}
            self.cur["_t"] = None
            self._field_el = None
            return
        if self.cur is None:
            return
        if tag == "span" and "noctitle" in cls:
            self.cur["_t"] = "title"; self._field_el = "span"
        elif tag == "li" and "date" in cls:
            self.cur["_t"] = "date"; self._field_el = "li"
        elif tag == "li" and "location" in cls:
            self.cur["_t"] = "location"; self._field_el = "li"
        elif tag == "span" and "telework" in cls:
            self.cur["_t"] = "telework"; self._field_el = "span"
        elif tag in ("h3", "p") and "title" in cls:
            self.cur["_t"] = "company"; self._field_el = tag
        elif tag == "a" and self.cur.get("_t") == "title" and not self.cur["url"]:
            self.cur["url"] = "https://www.jobbank.gc.ca" + a.get("href", "")

    def handle_data(self, data):
        if self.cur is None or self.cur.get("_t") is None:
            return
        t = self.cur["_t"]
        txt = " ".join(data.split())
        if not txt:
            return
        if t == "title":
            self.cur["title"] += txt + " "
        elif t == "date":
            self.cur["date"] = txt
        elif t == "location":
            self.cur["location"] += txt + " "
        elif t == "telework":
            self.cur["telework"] = txt
        elif t == "company":
            self.cur["company"] += txt if len(self.cur["company"]) < 200 else ""

    def handle_endtag(self, tag):
        if self.cur is not None and self._field_el and tag == self._field_el:
            self.cur["_t"] = None
            self._field_el = None
        if tag == "article" and self.cur is not None:
            self.cur["title"] = " ".join(self.cur["title"].split())
            self.cur["location"] = " ".join(self.cur["location"].split())
            if self.cur["title"]:
                self.articles.append(self.cur)
            self.cur = None
            self.in_article = max(0, self.in_article - 1)


MONTHS = {m: i + 1 for i, m in enumerate(
    ["January","February","March","April","May","June","July","August","September","October","November","December"])}


def parse_date(s: str):
    m = re.match(r"([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})", s or "")
    if not m:
        return None
    mm = MONTHS.get(m.group(1))
    if not mm:
        return None
    return time.mktime((int(m.group(3)), mm, int(m.group(2)), 0, 0, 0, 0, 0, -1))


seen, jobs = set(), []
for kw in KEYWORDS:
    for page in range(1, PAGES_PER_KW + 1):
        url = f"https://www.jobbank.gc.ca/jobsearch/jobsearch?searchstring={kw}&sort=73&language=en&page={page}"
        try:
            html = get(url)
        except Exception as e:
            print(f"[warn] {kw} p{page}: {str(e)[:80]}", file=sys.stderr)
            continue
        p = ArticleParser()
        try:
            p.feed(html)
        except Exception:
            pass
        for a in p.articles:
            key = (a["title"].lower(), a["location"].lower())
            if key in seen:
                continue
            seen.add(key)
            age = parse_date(a["date"])
            if age is None or (time.time() - age) > MAX_DAYS * 86400:
                continue
            if a.get("telework", "").strip().lower() != "remote":
                continue
            t = a["title"]
            if not DEV_RE.search(t) or NONDEV_RE.search(t):
                continue
            jobs.append({
                "title": t, "company": a["company"].strip() or "JobBank posting",
                "location": re.sub(r"^location\s*", "", a["location"].strip(), flags=re.I) or "Canada",
                "telework": "Remote", "posted": a["date"],
                "url": a["url"], "board": "jobbank",
            })
    time.sleep(1.5)

json.dump(jobs, open(OUT, "w"), indent=1)
print(f"JobBank candidates: {len(jobs)} -> {OUT}")
for j in jobs[:8]:
    print("  -", j["title"][:60], "|", j["company"][:22], "|", j["location"][:28], "|", j["posted"])