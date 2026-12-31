"""Manual Fireflies archive. Only create missing objects, never delete or replace."""
import argparse
import ast
import datetime as dt
import io
import json
import os
from pathlib import Path
import re
import sys
import time

import av
import boto3
import requests

FIELDS = """
    id title date dateString duration host_email organizer_email
    participants transcript_url meeting_link
    speakers { id name }
    sentences { index speaker_name speaker_id text raw_text start_time end_time }
    meeting_info { fred_joined silent_meeting summary_status }
    meeting_attendees { displayName email phoneNumber name location }
    meeting_attendance { name join_time leave_time }
    summary { keywords action_items outline shorthand_bullet overview
              bullet_gist gist short_summary short_overview meeting_type
              topics_discussed transcript_chapters }
"""

BUCKET = "audio"
SAST = dt.timezone(dt.timedelta(hours=2))
DEFAULT = Path.home() / "Documents/From Xia/Outputs/Fireflies anomalies.md"
EXPORT = Path.home() / "Downloads/2027 automations/Fireflies Exporter - Copy/fireflies_export_final.py"


def credentials():
    names = ("FIREFLIES_API_KEY", "R2_ENDPOINT", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY")
    if os.getenv("GITHUB_ACTIONS") or any(os.getenv(n) for n in names):
        values = {name: os.environ[name] for name in names}
    else:
        # Read only the four literal settings, without executing the exporter.
        values = {n.targets[0].id: ast.literal_eval(n.value)
                  for n in ast.parse(EXPORT.read_text(encoding="utf-8-sig")).body
                  if isinstance(n, ast.Assign) and isinstance(n.targets[0], ast.Name)
                  and n.targets[0].id in names}
    if not re.fullmatch(r"https://[a-z0-9.-]+\.r2\.cloudflarestorage\.com/?", values["R2_ENDPOINT"]):
        raise ValueError("Unexpected endpoint")
    return values


def meetings(token):
    seen = set()
    while True:
        time.sleep(1.1)
        response = requests.post("https://api.fireflies.ai/graphql",
            headers={"Authorization": "Bearer " + token},
            json={"query": "query Page($skip:Int!){transcripts(limit:10,skip:$skip) {"
                  + FIELDS + " audio_url }}", "variables": {"skip": len(seen)}}, timeout=120)
        response.raise_for_status()
        data = response.json()
        if data.get("errors"):
            raise RuntimeError("Incomplete response")
        page = data["data"]["transcripts"]
        for row in page:
            uid = row["id"]
            if not re.fullmatch(r"[a-zA-Z0-9_-]+", uid) or uid in seen:
                raise ValueError("Invalid inventory")
            seen.add(uid)
            yield row
        if len(page) < 10:
            if not seen:
                raise ValueError("Empty inventory")
            return


def archive(client):
    index = {}
    for page in client.get_paginator("list_objects_v2").paginate(Bucket=BUCKET):
        for obj in page.get("Contents", []):
            key = obj["Key"]
            if "/" in key or " - " not in key:
                continue
            uid, _, ext = key.rsplit(" - ", 1)[1].rpartition(".")
            if ext in ("mp3", "json"):
                index.setdefault(uid, {}).setdefault(ext, []).append(obj)
    return index


def readback(client, files, stem, ext, data, copy):
    matches = files.get(ext, [])
    if len(matches) > 1:
        raise ValueError("Duplicate")
    if matches:
        key = matches[0]["Key"]
    elif copy:
        key = stem + "." + ext
        client.put_object(Bucket=BUCKET, Key=key, Body=data, IfNoneMatch="*",
                          ContentType="audio/mpeg" if ext == "mp3" else "application/json")
    else:
        raise FileNotFoundError()
    return client.get_object(Bucket=BUCKET, Key=key)["Body"].read()


def check(client, row, files, copy):
    meta = dict(row)
    url = meta.pop("audio_url")
    title = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "-", meta["title"] or "Untitled").strip(" .")
    stem = title + " - " + meta["id"]
    issues = []
    if any(len(v) != 1 or not v[0]["Size"] for v in files.values()):
        return ["Duplicate or empty archive file"]
    if files:
        stem = next(iter(files.values()))[0]["Key"].rsplit(".", 1)[0]
    if not url or not url.startswith("https://"):
        return ["Source audio unavailable"]
    with requests.get(url, timeout=180) as response:
        response.raise_for_status()
        audio = response.content
        if not audio or len(audio) != int(response.headers.get("Content-Length", len(audio))):
            return ["Incomplete source audio"]
    try:
        with av.open(io.BytesIO(audio)) as media:
            seconds = sum(frame.samples / frame.sample_rate for frame in media.decode(audio=0))
        if seconds <= 0 or abs(seconds - meta["duration"] * 60) > max(10, seconds * .03):
            issues.append("Check audio duration")
    except Exception:
        issues.append("Check audio playback")
    if issues and "mp3" not in files:
        return issues + ["MP3 withheld"]
    if readback(client, files, stem, "mp3", audio, copy) != audio:
        return ["Audio differs"]
    raw = json.dumps(meta, ensure_ascii=False, indent=2).encode()
    stored = json.loads(readback(client, files, stem, "json", raw, copy))
    for field in ("id", "date", "duration", "title", "sentences", "summary"):
        if field not in stored or stored[field] != meta[field]:
            issues.append(field + " differs")
    if not any((s.get("text") or s.get("raw_text") or "").strip() for s in meta["sentences"] or []):
        issues.append("Missing transcript")
    if not any((meta["summary"] or {}).get(k) for k in
               ("overview", "short_summary", "short_overview", "outline", "gist", "bullet_gist")):
        issues.append("Missing summary")
    return issues


def report(rows, exceptions, extra, note, started):
    lines = ["# Keep in Fireflies", "", started.strftime("%d %B %Y - %H:%M SAST"),
             "", f"**{len(exceptions)} of {len(rows)} current recordings need review.** "
             + f"{len(rows)-len(exceptions)} passed. R2 only - {extra}.",
             "", note, "", "| Date (SAST) | Open recording | Reason to keep | Meeting ID |",
             "|---|---|---|---|"]
    for uid, reasons in exceptions.items():
        row = rows[uid]
        date = dt.datetime.fromtimestamp(row["date"]/1000, SAST).strftime("%Y-%m-%d %H:%M")
        title = re.sub(r"[\[\]|<>\r\n\\]", " ", row["title"] or "Untitled")
        lines.append(f"| {date} | [{title}](https://app.fireflies.ai/view/{uid}) | "
                     + ", ".join(reasons) + f" | `{uid}` |")
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--copy", action="store_true")
    parser.add_argument("--output", type=Path, default=DEFAULT)
    args = parser.parse_args()
    config = credentials()
    client = boto3.client("s3", endpoint_url=config["R2_ENDPOINT"], region_name="auto",
                          aws_access_key_id=config["R2_ACCESS_KEY_ID"],
                          aws_secret_access_key=config["R2_SECRET_ACCESS_KEY"])
    rows = {}
    started = dt.datetime.now(SAST)
    index = archive(client)
    exceptions = {}
    failures = 0
    for number, row in enumerate(meetings(config["FIREFLIES_API_KEY"]), 1):
        uid = row["id"]
        rows[uid] = {key: row[key] for key in ("title", "date")}
        try:
            issues = check(client, row, index.get(uid, {}), args.copy)
        except Exception as error:
            issues = ["Verification incomplete (" + type(error).__name__ + ")"]
            failures += 1
        if issues:
            exceptions[uid] = issues
        print(f"Checked {number}", flush=True)
    text = report(rows, exceptions, len(index.keys() - rows.keys()),
                  "Checked audio bytes, playback, duration, transcript and summary. "
                  "Keep anything recorded after this scan. No originals deleted.", started)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    tmp = args.output.with_suffix(".md.tmp")
    tmp.write_text(text, encoding="utf8")
    tmp.replace(args.output)
    print(f"{len(exceptions)} exceptions, {failures} incomplete checks.")
    return int(bool(failures))


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:
        print("Run stopped. Do not rely on an older report.", type(error).__name__)
        sys.exit(1)
