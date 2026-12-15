"""Fetch the Kehilat Or Hasharon YouTube catalog into data/videos.json.

Runs daily from GitHub Actions. Uses yt-dlp for the full catalog + playlists;
if YouTube blocks it, falls back to the channel RSS feed (latest 15) merged
into the existing JSON so the site still picks up new uploads.
"""
import json
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path

CHANNEL_ID = "UCl2yaj9wY67pWaFXKpHyVtw"
CHANNEL_URL = f"https://www.youtube.com/channel/{CHANNEL_ID}"
OUT = Path(__file__).resolve().parent.parent / "data" / "videos.json"
DATE_RE = re.compile(r"(\d{1,2})/(\d{1,2})/(\d{4})")


def classify(title):
    t = title.strip()
    # "24/10/2026 הלל" - worship videos are just the date + the word הלל
    if re.fullmatch(r"[\d/.\s]*הלל[\s\-|]*", t) or t.endswith(" הלל") or "הלל |" in t:
        return "hallel"
    return "sermon"


def clean_title(title):
    t = DATE_RE.sub("", title, count=1).strip(" -|")
    return t or title


def parse_date(title, fallback=None):
    m = DATE_RE.search(title)
    if m:
        d, mo, y = map(int, m.groups())
        try:
            iso = datetime(y, mo, d).strftime("%Y-%m-%d")
            if not (fallback and iso > fallback):
                return iso
        except ValueError:
            pass
    return fallback


def make_video(vid, title, duration=None, published=None):
    return {
        "id": vid,
        "title": clean_title(title),
        "rawTitle": title,
        "date": parse_date(title, published),
        "type": classify(title),
        "duration": duration,
        "series": [],
    }


def playlist_ids(ydl):
    # yt-dlp's playlists tab skips "course" style playlists, so also scrape the page itself
    ids = []
    info = ydl.extract_info(f"{CHANNEL_URL}/playlists", download=False) or {}
    ids += [p["id"] for p in info.get("entries") or [] if p and p.get("id")]
    req = urllib.request.Request(
        f"{CHANNEL_URL}/playlists",
        headers={"User-Agent": "Mozilla/5.0", "Accept-Language": "he"},
    )
    try:
        html = urllib.request.urlopen(req, timeout=30).read().decode("utf-8")
        ids += re.findall(r'"contentId":"(PL[\w-]+)"', html)
    except Exception as exc:  # noqa: BLE001
        print(f"playlist page scrape failed: {exc}", file=sys.stderr)
    return list(dict.fromkeys(ids))


def fetch_with_ytdlp():
    import yt_dlp

    opts = {"extract_flat": True, "quiet": True, "skip_download": True, "ignoreerrors": True}
    videos = {}
    with yt_dlp.YoutubeDL(opts) as ydl:
        for tab in ("videos", "streams"):
            info = ydl.extract_info(f"{CHANNEL_URL}/{tab}", download=False) or {}
            for e in info.get("entries") or []:
                if e and e.get("id") and e["id"] not in videos:
                    videos[e["id"]] = make_video(e["id"], e.get("title") or "", e.get("duration"))
        if len(videos) < 50:
            raise RuntimeError(f"only {len(videos)} videos returned - probably blocked")

        # titles with no date or a typo'd one (e.g. 2925): use the real upload date
        # (YouTube often hides upload_date from cloud IPs, so prefer a date we already resolved)
        today = datetime.now().strftime("%Y-%m-%d")
        known = {v["id"]: v.get("date") for v in load_existing()["videos"]}
        for v in videos.values():
            if v["date"] and v["date"] <= today:
                continue
            if known.get(v["id"]) and known[v["id"]] <= today:
                v["date"] = known[v["id"]]
                continue
            full = ydl.extract_info(f"https://www.youtube.com/watch?v={v['id']}", download=False) or {}
            up = full.get("upload_date")
            v["date"] = f"{up[:4]}-{up[4:6]}-{up[6:]}" if up else None

        playlists = []
        for pid in playlist_ids(ydl):
            pl = ydl.extract_info(f"https://www.youtube.com/playlist?list={pid}", download=False) or {}
            ids = [e["id"] for e in (pl.get("entries") or []) if e and e.get("id")]
            title = pl.get("title") or ""
            if not ids:
                continue
            if title.strip() == "הלל":
                continue  # worship has its own tab already
            # the cover YouTube shows for the playlist (its chosen video), not just the oldest video
            cover = next((m.group(1) for t in reversed(pl.get("thumbnails") or [])
                          for m in [re.search(r"/vi/([\w-]{11})/", t.get("url") or "")] if m), None)
            playlists.append({"id": pid, "title": title, "videoIds": ids, **({"cover": cover} if cover else {})})
            for vid in ids:
                if vid in videos:
                    videos[vid]["series"].append(title)
    return list(videos.values()), playlists


def load_existing():
    return json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {"videos": [], "playlists": []}


def fetch_rss_merge():
    old = load_existing()
    known = {v["id"]: v for v in old["videos"]}
    url = f"https://www.youtube.com/feeds/videos.xml?channel_id={CHANNEL_ID}"
    root = ET.fromstring(urllib.request.urlopen(url, timeout=30).read())
    ns = {"a": "http://www.w3.org/2005/Atom", "yt": "http://www.youtube.com/xml/schemas/2015"}
    for entry in root.findall("a:entry", ns):
        vid = entry.find("yt:videoId", ns).text
        if vid not in known:
            title = entry.find("a:title", ns).text or ""
            published = entry.find("a:published", ns).text[:10]
            known[vid] = make_video(vid, title, None, published)
    return list(known.values()), old["playlists"]


def best_thumb(vid):
    # a missing size isn't always obvious client-side, so resolve it once here
    for size in ("maxresdefault", "sddefault", "hqdefault"):
        req = urllib.request.Request(f"https://i.ytimg.com/vi/{vid}/{size}.jpg", method="HEAD")
        try:
            urllib.request.urlopen(req, timeout=15)
            return size
        except Exception:  # noqa: BLE001
            continue
    return "mqdefault"


def add_thumbs(videos):
    known = {v["id"]: v.get("thumb") for v in load_existing()["videos"]}
    for v in videos:
        v["thumb"] = known.get(v["id"]) or best_thumb(v["id"])


SCHEDULE_CSV = (
    "https://docs.google.com/spreadsheets/d/e/2PACX-1vRkDNJ_HFYdjU4gqQ7gXajrO01CdF6pHFeaY_aC_Jn2GO3WUvIca15GhM7J6nHx5dl0vMCYLkm5U_3v"
    "/pub?gid=211949928&single=true&output=csv"
)
SCHEDULE_OUT = OUT.parent / "schedule.json"


def track_schedule():
    # Google doesn't expose the sheet's modified time, so record when its content last changed — overall ("changed")
    # and per meeting date ("rows": {iso: {place, day, at}}, "removed": {iso: at}). schedule.js uses the per-date
    # times for "the latest change wins": an edit on the site (duty_roster.updated_at) beats the sheet only if newer.
    import csv, hashlib, io, re

    try:
        body = urllib.request.urlopen(SCHEDULE_CSV, timeout=30).read()
    except Exception as exc:  # noqa: BLE001
        print(f"schedule fetch failed: {exc}", file=sys.stderr)
        return
    digest = hashlib.sha256(body).hexdigest()
    old = json.loads(SCHEDULE_OUT.read_text(encoding="utf-8")) if SCHEDULE_OUT.exists() else {}
    if old.get("hash") == digest and "rows" in old:
        return
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    # first run with per-date tracking: date the existing rows to the day the sheet last changed
    base = old.get("changed", now[:10]) + "T00:00:00+00:00" if "rows" not in old else now
    rows = {}
    for r in csv.reader(io.StringIO(body.decode("utf-8"))):
        r = (r + [""] * 5)[:5]
        m = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{2,4})$", r[3].strip())
        if not m:
            continue
        y = int(m[3]) + (2000 if len(m[3]) == 2 else 0)
        iso = f"{y:04d}-{int(m[2]):02d}-{int(m[1]):02d}"
        rows[iso] = {"place": r[2].strip(), "day": r[4].strip()}
    prev, removed = old.get("rows", {}), dict(old.get("removed", {}))
    for iso, r in rows.items():
        o = prev.get(iso)
        r["at"] = o["at"] if o and o.get("place") == r["place"] and o.get("day") == r["day"] else base
        removed.pop(iso, None)
    for iso in prev:
        if iso not in rows:
            removed[iso] = now
    SCHEDULE_OUT.write_text(
        json.dumps({"hash": digest, "changed": now[:10] if old.get("hash") != digest else old.get("changed", now[:10]),
                    "tracked": old.get("tracked", base), "rows": rows, "removed": removed},
                   ensure_ascii=False, indent=1),
        encoding="utf-8",
    )
    print("schedule changed")


def main():
    track_schedule()
    try:
        videos, playlists = fetch_with_ytdlp()
        source = "yt-dlp"
    except Exception as exc:  # noqa: BLE001
        print(f"yt-dlp failed ({exc}); falling back to RSS", file=sys.stderr)
        videos, playlists = fetch_rss_merge()
        source = "rss"

    add_thumbs(videos)
    videos.sort(key=lambda v: (v["date"] or "", v["type"] == "sermon"), reverse=True)
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(
        json.dumps(
            {
                "updated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "source": source,
                "videos": videos,
                "playlists": playlists,
            },
            ensure_ascii=False,
            indent=1,
        ),
        encoding="utf-8",
    )
    print(f"{source}: {len(videos)} videos, {len(playlists)} playlists")


if __name__ == "__main__":
    main()
