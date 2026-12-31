"""Manual incremental Fireflies export. Archive presence is not deletion clearance."""
import csv
import hashlib
import math
from contextlib import closing
import io
import json
import os
import re
import sys
import time
from tempfile import SpooledTemporaryFile

from botocore.exceptions import ClientError
import fireflies as ff
from fireflies_cloud import AUDIO_LIMIT_BYTES, Budget, RESERVE

KEY = "fireflies_inventory.csv"
PARTS = {"mp3": ("audio_status", "r2_audio"), "json": ("metadata_status", "r2_metadata")}


def graphql(query, variables):
    for attempt in range(3):
        time.sleep((1.1, 5, 15)[attempt])
        try:
            response = ff.requests.post(
                "https://api.fireflies.ai/graphql",
                headers={"Authorization": "Bearer " + os.environ["FIREFLIES_API_KEY"]},
                json={"query": query, "variables": variables}, timeout=90)
            response.raise_for_status()
        except ff.requests.HTTPError as exc:
            if attempt == 2 or exc.response is None or exc.response.status_code not in (502, 503, 504):
                raise
        except (ff.requests.Timeout, ff.requests.ConnectionError):
            if attempt == 2:
                raise
        else:
            result = response.json()
            if result.get("errors"):
                raise RuntimeError("Fireflies query failed")
            return result["data"]
        print("Temporary Fireflies connection failure. Retrying the same request.", flush=True)


# Fireflies has no general transcript revision field. Compare text in pages,
# retaining only compact markers, not hundreds of transcripts or signed URLs.
SCAN = """id title date duration
    sentences { index speaker_name speaker_id text raw_text start_time end_time }
    summary { keywords action_items outline shorthand_bullet overview bullet_gist
              gist short_summary short_overview meeting_type topics_discussed transcript_chapters }"""
AUDIT = """meeting_sast audit_result audio_checked audio_bytes_match playback
    text_checked transcript summary inventory_sast mp3_bytes mp3_etag json_bytes
    json_etag audio_duration text_signature audio_issue text_issue
    source_recording source_transcript source_summary moved_sast moved_estimated
    display_name last_success""".split()


def signature(detail):
    fields = {k: detail[k] for k in ("id", "title", "date", "duration", "sentences", "summary")}
    fields["date"] = int(fields["date"])
    fields["duration"] = float(fields["duration"]) if fields["duration"] is not None else None
    raw = json.dumps(fields, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(raw.encode()).hexdigest()


def source_flags(detail):
    def flag(value):
        return "Present" if value else "Missing"
    summary = detail["summary"] or {}
    return dict(source_recording=flag(detail["audio_url"]),
                source_transcript=flag(any((s.get(k) or "").strip()
                                           for s in detail["sentences"] or [] for k in ("text", "raw_text"))),
                source_summary=flag(any(str(summary.get(k) or "").strip() for k in
                                        ("overview", "short_summary", "short_overview", "outline", "gist", "bullet_gist"))))


def iso(moment):
    return moment.astimezone(ff.dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def inventory(start, end):
    meetings = []
    seen = set()
    skip = 0
    while True:
        # Fireflies excludes fromDate. Include the first millisecond of [start, end).
        page = graphql("""query Inventory($skip: Int!, $start: DateTime!, $end: DateTime!) {
            transcripts(fromDate:$start, toDate:$end, limit:10, skip:$skip) { audio_url """ + SCAN + """ }
        }""", {"skip": skip, "start": iso(start - ff.dt.timedelta(milliseconds=1)),
               "end": iso(end)})["transcripts"]
        if not isinstance(page, list):
            raise ValueError("Incomplete meeting list")
        for meeting in page:
            when = ff.dt.datetime.fromtimestamp(int(meeting["date"]) / 1000, ff.SAST)
            if not start <= when < end:
                continue
            if not re.fullmatch(r"[A-Za-z0-9_-]+", meeting["id"]):
                raise ValueError("Invalid ID")
            if meeting["id"] in seen:
                raise RuntimeError("Inventory changed during pagination; restart the scan.")
            seen.add(meeting["id"])
            meetings.append(dict(id=meeting["id"], title=meeting["title"], date=int(meeting["date"]),
                                 duration=meeting["duration"], signature=signature(meeting),
                                 flags=source_flags(meeting)))
        if len(page) < 10:
            break
        skip += len(page)
    return sorted(meetings, key=lambda m: (m.get("date") or 0, m["id"]), reverse=True)


CSV_FIELDS = [
    "number", "id", "title", "date", "fireflies_status",
    "audio_status", "metadata_status", "r2_audio", "r2_metadata", "issue",
]


class Inventory:
    """Update one R2 CSV only if nobody has changed it since our last read."""

    def __init__(self, client):
        self.client = client
        self.rows = {}
        self.etag = None
        self.previous = b""
        self.fields = CSV_FIELDS + ["transfer_issue"] + AUDIT
        try:
            obj = client.get_object(Bucket=ff.BUCKET, Key=KEY)
        except ClientError as exc:
            if exc.response["Error"]["Code"] != "NoSuchKey":
                raise
            return
        self.etag = obj["ETag"]
        self.previous = obj["Body"].read()
        reader = csv.DictReader(io.StringIO(self.previous.decode("utf-8-sig"), newline=""))
        fields = reader.fieldnames or []
        if not set(CSV_FIELDS) <= set(fields) or len(fields) != len(set(fields)):
            raise ValueError("Unexpected inventory columns")
        self.fields.extend(k for k in fields if k not in self.fields)
        for row in reader:
            if None in row or None in row.values() or not row["id"] or row["id"] in self.rows:
                raise ValueError("Invalid inventory row")
            self.rows[row["id"]] = row

    def save(self):
        stream = io.StringIO(newline="")
        writer = csv.DictWriter(stream, fieldnames=self.fields)
        writer.writeheader()
        writer.writerows(self.rows.values())
        data = stream.getvalue().encode("utf-8-sig")
        if data == self.previous:
            return
        if len(data) > RESERVE:
            raise BufferError("Inventory exceeds reserved space")
        condition = {"IfMatch": self.etag} if self.etag else {"IfNoneMatch": "*"}
        result = self.client.put_object(Bucket=ff.BUCKET, Key=KEY, Body=data,
                                        ContentType="text/csv; charset=utf-8", **condition)
        self.etag = result["ETag"]
        self.previous = data


def reconcile(previous, current, archive):
    if not current:
        raise ValueError("Empty Fireflies scan")
    rows = []
    for uid in previous.keys() | current.keys() | archive.keys():
        files = archive.get(uid, {})
        row = dict(previous.get(uid, {}))
        source = current.get(uid)
        if source:
            row.update(title=source["title"], date=source["date"], **source.get("flags", {}))
        elif files and not row:
            row["title"] = next(iter(files.values()))[0]["Key"].rsplit(" - ", 1)[0]
        row.update(id=uid, fireflies_status="Present" if source else "Absent")
        problems = []
        for ext, (status, location) in PARTS.items():
            matches = files.get(ext, [])
            row[location] = " | ".join(sorted(x["Key"] for x in matches))
            if not matches:
                row[status] = "Pending" if source else "Missing"
                if not source:
                    problems.append("Missing " + ext)
            elif len(matches) != 1 or not matches[0]["Size"]:
                row[status] = "Review"
                problems.append("Duplicate or empty " + ext)
            else:
                row[status] = "Complete"
        row["transfer_issue"] = " | ".join(problems)
        rows.append(row)
    rows.sort(key=lambda r: (int(r.get("date") or 0), r["id"]), reverse=True)
    for number, row in enumerate(rows, 1):
        row["number"] = number
    return {r["id"]: r for r in rows}


def pending(row):
    if "Review" in (row["audio_status"], row["metadata_status"]):
        return []
    return [ext for ext, (status, _) in PARTS.items() if row[status] == "Pending"]


def detail_for(row, missing):
    fields = ff.FIELDS if "json" in missing else "id title"
    if "mp3" in missing:
        fields += " audio_url"
    query = "query Meeting($id:String!){transcript(id:$id){" + fields + "}}"
    detail = graphql(query, {"id": row["id"]})["transcript"]
    if not detail or detail.get("id") != row["id"]:
        raise ValueError("Meeting unavailable or mismatched")
    return detail


def identity(obj):
    tag = obj["ETag"].strip('"')
    if not tag or obj["Size"] <= 0:
        raise ValueError("Invalid object metadata")
    return str(obj["Size"]), tag


def unchanged(old, files, ext):
    status, location = PARTS[ext]
    matches = files.get(ext, [])
    if len(matches) != 1 or not matches[0].get("ETag") or not matches[0]["Size"]:
        return False
    return (old.get(status) == "Complete" and old.get(location) == matches[0]["Key"]
            and (str(old.get(ext + "_bytes")), old.get(ext + "_etag")) == identity(matches[0]))


def needs_checks(old, source, files):
    # Evidence is independent. A missing summary must never force an MP3 download.
    same_meeting = (old.get("fireflies_status") == "Present" and
                    str(old.get("date")) == str(source["date"]))
    duration = old.get("audio_duration")
    # The migrated audit predates the duration column. Check it against the
    # original JSON on the first text comparison before reusing that evidence.
    audio_ok = (same_meeting and unchanged(old, files, "mp3") and
                old.get("audio_checked") and old.get("audio_bytes_match") == "Yes" and
                old.get("playback") == "Passed" and not old.get("audio_issue") and
                (float(duration) == source["duration"] if duration else
                 unchanged(old, files, "json") and not old.get("text_signature")))
    text_ok = (same_meeting and unchanged(old, files, "json") and
               old.get("text_checked") and old.get("transcript") == "Matched" and
               old.get("summary") == "Matched" and not old.get("text_issue") and
               old.get("text_signature") == source["signature"])
    return {ext for ext, ok in (("mp3", audio_ok), ("json", text_ok)) if not ok}


def upload(budget, key, body, size, content_type):
    if not size or size > budget.left - RESERVE:
        raise BufferError("Empty file or insufficient space")
    budget.left -= size
    result = budget.client.put_object(Bucket=ff.BUCKET, Key=key, Body=body, ContentLength=size,
                                      ContentType=content_type, IfNoneMatch="*")
    budget.writes += 1
    return result["ETag"]


def read_archived(client, row, ext, etag):
    status, location = PARTS[ext]
    obj = client.get_object(Bucket=ff.BUCKET, Key=row[location], IfMatch=etag)
    with closing(obj["Body"]) as body:
        size, tag = identity({"Size": obj["ContentLength"], "ETag": obj["ETag"]})
        if tag != etag.strip('"'):
            raise ValueError("Object changed during verification")
        row[ext + "_bytes"], row[ext + "_etag"] = size, tag
        row[status] = "Complete"
        return body.read() if ext == "json" else compare_stream(body, int(size))


def compare_stream(body, size):
    # Digest the R2 stream without retaining another full recording in memory.
    digest = hashlib.sha256()
    count = 0
    while chunk := body.read(1024 * 1024):
        count += len(chunk)
        digest.update(chunk)
    if count != size:
        raise ValueError("Short R2 read")
    return digest.digest()


def verify_text(client, row, source, etag, expected):
    raw = read_archived(client, row, "json", etag)
    stored = json.loads(raw)
    row["text_checked"] = ff.dt.datetime.now(ff.SAST).date().isoformat()
    row["text_signature"] = signature(stored)
    problems = []
    if expected is not None and raw != expected:
        problems.append("JSON read-back differs")
    if row["text_signature"] != source["signature"]:
        problems.append("Archived JSON differs from Fireflies")
        row.update(transcript="Review", summary="Review")
    else:
        sentences = stored["sentences"] or []
        summary = stored["summary"] or {}
        text = any((s.get(k) or "").strip() for s in sentences for k in ("text", "raw_text"))
        has_summary = any(str(summary.get(k) or "").strip() for k in
                          ("overview", "short_summary", "short_overview", "outline", "gist", "bullet_gist"))
        row["transcript"] = "Matched" if text else "Missing"
        row["summary"] = "Matched" if has_summary else "Missing"
        if not text:
            problems.append("Missing transcript")
        if not has_summary:
            problems.append("Missing summary")
    row["text_issue"] = " | ".join(problems)
    return stored.get("duration")


def verify_audio(client, budget, row, source, url, etag):
    if not url or not url.startswith("https://"):
        raise ValueError("Audio unavailable")
    digest = hashlib.sha256()
    with SpooledTemporaryFile(max_size=8 * 1024 * 1024) as audio:
        with ff.requests.get(url, stream=True, timeout=(30, 120),
                             headers={"Accept-Encoding": "identity"}) as response:
            response.raise_for_status()
            length = int(response.headers.get("Content-Length", 0))
            for chunk in response.iter_content(1024 * 1024):
                if etag is None and audio.tell() + len(chunk) > budget.left - RESERVE:
                    raise BufferError("Insufficient space")
                audio.write(chunk)
                digest.update(chunk)
        size = audio.tell()
        if not size or (length and size != length):
            raise ValueError("Incomplete download")
        audio.seek(0)
        seconds = 0
        try:
            with ff.av.open(audio, mode="r") as media:
                seconds = sum(frame.samples / frame.sample_rate for frame in media.decode(audio=0))
            minutes = float(source["duration"])
            if not math.isfinite(minutes) or minutes <= 0 or seconds <= 0:
                raise ValueError("Missing duration")
            row["playback"] = ("Passed" if abs(seconds - minutes * 60) <= max(10, seconds * .03)
                               else "Duration differs")
        except Exception:
            row["playback"] = "Review"
        if etag is None:
            if row["playback"] != "Passed":
                row["audio_issue"] = "Check playback or duration. MP3 withheld"
                return
            audio.seek(0)
            etag = upload(budget, row["r2_audio"], audio, size, "audio/mpeg")
    match = read_archived(client, row, "mp3", etag) == digest.digest()
    row["audio_checked"] = ff.dt.datetime.now(ff.SAST).date().isoformat()
    row["audio_bytes_match"] = "Yes" if match else "No"
    row["audio_duration"] = source["duration"]
    problems = []
    if not match:
        problems.append("Audio differs")
    if row["playback"] != "Passed":
        problems.append("Check audio playback or duration")
    row["audio_issue"] = " | ".join(problems)


def mark_pending(row, checks):
    row["audit_result"] = "Pending"
    row["issue"] = "Verification pending"
    if "mp3" in checks:
        row.update(audio_checked="", audio_bytes_match="", playback="", audio_duration="",
                   audio_issue="Audio not verified")
    if "json" in checks:
        row.update(text_checked="", text_signature="", transcript="", summary="",
                   text_issue="Text not verified")


def finish(row):
    problems = [row.get(k) for k in ("transfer_issue", "audio_issue", "text_issue") if row.get(k)]
    for ext, (status, location) in PARTS.items():
        if row[status] != "Complete":
            problems.append(ext + " " + row[status].lower())
    if not problems and not (row.get("audio_checked") and row.get("text_checked")
                             and row.get("audio_bytes_match") == "Yes" and row.get("playback") == "Passed"
                             and row.get("transcript") == row.get("summary") == "Matched"):
        problems.append("Incomplete verification")
    row["issue"] = " | ".join(problems)
    row["audit_result"] = "Review" if problems else "Passed"


def process(book, budget, row, source, files, checks, copy):
    missing = pending(row)
    existing = row["r2_audio"] or row["r2_metadata"]
    title = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "-", row["title"] or "Untitled").strip(" .")
    stem = existing.rsplit(".", 1)[0] if existing else title + " - " + row["id"]
    for ext in ("json", "mp3"):
        if ext not in checks or (ext in missing and not copy):
            continue
        creating = ext in missing
        status, location = PARTS[ext]
        try:
            etag = None if creating else files[ext][0]["ETag"]
            if creating:
                row[location] = stem + "." + ext
            if ext == "json":
                raw = None
                if creating:
                    detail = detail_for(row, ["json"])
                    detail.pop("audio_url", None)
                    if signature(detail) != source["signature"]:
                        raise ValueError("Source changed during scan")
                    raw = json.dumps(detail, ensure_ascii=False, indent=2).encode()
                    etag = upload(budget, row[location], raw, len(raw), "application/json")
                minutes = verify_text(book.client, row, source, etag, raw)
                if "mp3" not in checks and not row.get("audio_duration"):
                    if minutes and minutes == source["duration"]:
                        row["audio_duration"] = minutes
                    else:
                        checks.add("mp3")
                        mark_pending(row, {"mp3"})
            else:
                detail = detail_for(row, ["mp3"])
                verify_audio(book.client, budget, row, source, detail.get("audio_url"), etag)
        except Exception as exc:
            # Only the exception class is safe for public logs and private CSVs.
            cause = type(exc).__name__
            if ext == "mp3":
                row["audio_issue"] = "Audio check incomplete: " + cause
            else:
                row["text_issue"] = "Text check incomplete: " + cause
                if not row.get("audio_duration"):
                    row["audio_issue"] = "Duration not confirmed"
            if creating:
                row["transfer_issue"] = ext + " transfer incomplete: " + cause
            if isinstance(exc, BufferError):
                finish(row)
                book.save()
                raise
        if creating and budget:
            if row[status] != "Complete":
                row[location] = ""
            book.save()
    finish(row)


REPORT_KEY = "Fireflies anomalies.md"
REPORT_OWNER = "fireflies-incremental"


def report_condition(client):
    """Only replace our own report, and only if it stays unchanged during the run."""
    try:
        obj = client.get_object(Bucket=ff.BUCKET, Key=REPORT_KEY)
    except ClientError as exc:
        if exc.response["Error"]["Code"] != "NoSuchKey":
            raise
        return {"IfNoneMatch": "*"}
    with closing(obj["Body"]):
        if obj.get("Metadata", {}).get("generator") != REPORT_OWNER:
            raise RuntimeError("Existing report has a different owner")
        return {"IfMatch": obj["ETag"]}


def markdown_cell(value):
    # Keep titles on one row and prevent embedded links or markup.
    plain = " ".join(str(value).split())
    return re.sub(r"[\\\x60*_\[\]|<>!&~]", lambda m: f"&#{ord(m[0])};", plain)


def reason_to_keep(row):
    reasons = []
    labels = {"mp3": "Audio", "json": "Transcript and summary file"}
    for ext, (status, _) in PARTS.items():
        if row[status] in ("Pending", "Missing"):
            reasons.append(labels[ext] + " missing from R2")
    for reason in (row.get("issue") or "").split(" | "):
        if not reason or reason in ("mp3 pending", "json pending"):
            continue
        if ((reason == "Audio not verified" and row["audio_status"] == "Pending") or
                (reason == "Text not verified" and row["metadata_status"] == "Pending")):
            continue
        if reason not in reasons:
            reasons.append(reason)
    return ". ".join(reasons) or "Verification pending"


def anomaly_report(rows, started, incomplete):
    """Use only meetings still present in Fireflies, in inventory date order."""
    present = [row for row in rows.values() if row["fireflies_status"] == "Present"]
    keep = [row for row in present if row["audit_result"] != "Passed"]
    lines = [
        "# Keep in Fireflies", "",
        started.strftime("Scan started %d %B %Y at %H:%M:%S SAST"), "",
        f"**{len(keep)} of {len(present)} inventoried recordings need review.** "
        f"{len(present) - len(keep)} passed the archive checks.", "",
    ]
    if incomplete:
        lines.extend([f"**{incomplete} checks incomplete.** Review the run before deleting anything.", ""])
    lines.extend(["Earlier meetings retain their last checks. Only the latest interval was scanned. "
                  "Keep any recordings added after the scan started. "
                  "Use the report only if its date matches your latest completed run.", ""])
    if not keep:
        lines.append("No exceptions found in this scan.")
    else:
        lines.extend(["| Date (SAST) | Open recording | Reason to keep | Meeting ID |",
                      "|---|---|---|---|"])
        for row in keep:
            uid = row["id"]
            if not re.fullmatch(r"[A-Za-z0-9_-]+", uid):
                raise ValueError("Invalid report ID")
            title = markdown_cell(row.get("display_name") or row["title"]) or "Untitled"
            link = f"[{title}](https://app.fireflies.ai/view/{uid})"
            reason = markdown_cell(reason_to_keep(row))
            lines.append(f"| {row['meeting_sast']} | {link} | {reason} | `{uid}` |")
    return ("\n".join(lines) + "\n").encode("utf-8")


def save_report(book, condition, started, incomplete):
    data = anomaly_report(book.rows, started, incomplete)
    if len(data) + len(book.previous) > RESERVE:
        raise BufferError("Inventory and report exceed the storage reserve")
    result = book.client.put_object(
        Bucket=ff.BUCKET, Key=REPORT_KEY, Body=data, ContentType="text/markdown; charset=utf-8",
        CacheControl="private, no-store", Metadata={"generator": REPORT_OWNER}, **condition)
    saved = book.client.get_object(Bucket=ff.BUCKET, Key=REPORT_KEY, IfMatch=result["ETag"])
    with closing(saved["Body"]) as body:
        if body.read() != data:
            raise RuntimeError("Report read-back failed")
    print("Verified report in R2:", REPORT_KEY)


def checkpoint(rows):
    # Never bootstrap by downloading the entire account if the private CSV disappears.
    stamps = {r["last_success"] for r in rows.values() if r.get("last_success")}
    if len(stamps) > 1:
        raise ValueError("Inconsistent inventory checkpoint")
    if stamps:
        start = ff.dt.datetime.fromisoformat(stamps.pop())
    else:
        start = max(ff.dt.datetime.fromisoformat(r["inventory_sast"]) for r in rows.values())
        # The original inventory scan was not a finished transfer. Resume at its first gap.
        for row in rows.values():
            if row["fireflies_status"] == "Present" and pending(row):
                start = min(start, ff.dt.datetime.fromtimestamp(int(row["date"]) / 1000, ff.SAST))
    if start.tzinfo is None:
        raise ValueError("Missing checkpoint time zone")
    return start


def export(client, mode, limit=0, batch=0):
    copy = mode in ("Copy missing", "Copy missing and verify")
    save = mode != "Check only"
    if mode not in ("Check only", "Save inventory", "Verify and save", "Check and save report") and not copy:
        raise ValueError("Invalid export mode")
    if batch < 0 or (save and not 0 < limit < 10_000_000_000):
        raise ValueError("Check storage or batch settings")
    budget = Budget(client, limit) if save else None
    book = Inventory(client)
    condition = report_condition(client) if save else None
    started = ff.dt.datetime.now(ff.SAST).replace(microsecond=0)
    previous = book.rows
    start = checkpoint(previous)
    if start >= started:
        raise ValueError("Check inventory time")
    print("Meeting window", iso(start), "to", iso(started), flush=True)
    current = {m["id"]: m for m in inventory(start, started)}
    archive = ff.archive(client) if current else {}
    merged = dict(previous)
    if current:
        merged.update(reconcile({k: previous[k] for k in current if k in previous}, current,
                                {k: archive[k] for k in current if k in archive}))
    ordered = sorted(merged.values(), key=lambda r: (int(r.get("date") or 0), r["id"]), reverse=True)
    book.rows = {r["id"]: r for r in ordered}
    work = []
    stamp = started.isoformat(timespec="seconds")
    for number, row in enumerate(ordered, 1):
        row.update(number=number, last_success=start.isoformat())
        uid = row["id"]
        if uid not in current:
            continue
        old = previous.get(uid, {})
        files = archive.get(uid, {})
        row["inventory_sast"] = stamp
        if row.get("date"):
            row["meeting_sast"] = ff.dt.datetime.fromtimestamp(
                int(row["date"]) / 1000, ff.SAST).strftime("%Y-%m-%d %H:%M")
        if pending(row):
            row.update(moved_sast="", moved_estimated="")
        if row["transfer_issue"]:
            row.update(audit_result="Review", issue=row["transfer_issue"])
            continue
        checks = needs_checks(old, current[uid], files)
        if checks:
            mark_pending(row, checks)
            work.append((uid, checks))
        else:
            finish(row)
    # New transfers first. Never retain a stale pass if the job is interrupted.
    work.sort(key=lambda item: not bool(pending(book.rows[item[0]])))
    print("Fireflies:", len(current), "Checks needed:", len(work), flush=True)
    if save:
        book.save()
    selected = work[:batch] if batch else work
    for number, (uid, checks) in enumerate(selected, 1):
        process(book, budget, book.rows[uid], current[uid], archive.get(uid, {}), checks, copy)
        row = book.rows[uid]
        if (row["audio_status"] == row["metadata_status"] == "Complete"
                and any(ext not in archive.get(uid, {}) for ext in PARTS)):
            row.update(moved_sast=ff.dt.datetime.now(ff.SAST).isoformat(timespec="seconds"), moved_estimated="")
        if save and (copy and any(ext not in archive.get(uid, {}) for ext in checks)
                     or number % 10 == 0 or number == len(selected)):
            book.save()
        if number % 10 == 0 or number == len(selected):
            print("Processed", number, "of", len(selected), flush=True)
    if save:
        saved = Inventory(client)
        if saved.previous != book.previous:
            raise RuntimeError("Inventory read-back failed")
        print("Archive files created:", budget.writes)
    passed = sum(book.rows[uid]["audit_result"] == "Passed" for uid in current)
    incomplete = sum(bool(pending(book.rows[uid])) or book.rows[uid]["audit_result"] == "Pending" or
                     bool(book.rows[uid]["transfer_issue"]) or
                     "incomplete:" in book.rows[uid]["issue"] for uid in current)
    print("Passed:", passed, "Keep:", len(current) - passed, "Incomplete:", incomplete)
    if save:
        save_report(saved, condition, started, incomplete)
        if not incomplete:
            for row in book.rows.values():
                row["last_success"] = stamp
            book.save()
            if Inventory(client).previous != book.previous:
                raise RuntimeError("Checkpoint read-back failed")
    return int(bool(incomplete))


def main():
    mode = os.getenv("ARCHIVE_MODE", "Check only")
    for name in ("FIREFLIES_API_KEY", "R2_ENDPOINT", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"):
        if not os.getenv(name):
            raise ValueError("Missing environment setting")
    cfg = ff.credentials()
    client = ff.boto3.client("s3", endpoint_url=cfg["R2_ENDPOINT"], region_name="auto",
                             aws_access_key_id=cfg["R2_ACCESS_KEY_ID"],
                             aws_secret_access_key=cfg["R2_SECRET_ACCESS_KEY"])
    # A repository variable can lower the ceiling. Local writes still require an explicit limit.
    default_limit = AUDIO_LIMIT_BYTES if os.getenv("GITHUB_ACTIONS") == "true" else 0
    return export(client, mode, int(os.getenv("AUDIO_LIMIT_BYTES") or default_limit),
                  int(os.getenv("BATCH_SIZE") or 0))


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print("Export stopped. Keep originals.", type(exc).__name__)
        sys.exit(1)
