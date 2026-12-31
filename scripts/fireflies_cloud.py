"""Manual cloud runner. Uses the existing Fireflies exporter functions."""
import json
import os
from pathlib import Path
import sys
import fireflies as ff

_limits = json.loads(Path(__file__).with_name("fireflies_limits.json").read_text(encoding="utf-8"))
AUDIO_LIMIT_BYTES = _limits["audioLimitBytes"]
RESERVE = _limits["reserveBytes"]
MODES = ('Check only', 'Check and save report', 'Copy missing and verify')


class Budget:
    def __init__(self, client, limit):
        self.client = client
        total = 0
        for page in client.get_paginator('list_objects_v2').paginate(Bucket=ff.BUCKET):
            for obj in page.get('Contents', []):
                if obj.get('StorageClass', 'STANDARD') != 'STANDARD':
                    raise ValueError('Check storage class')
                total += obj['Size']
        self.left = min(limit, AUDIO_LIMIT_BYTES) - total
        if self.left < RESERVE:
            raise ValueError('No space reserved for report')
        self.blocked = False
        self.writes = 0

    def get_paginator(self, name):
        return self.client.get_paginator(name)

    def get_object(self, **kw):
        return self.client.get_object(**kw)

    def put_object(self, **kw):
        size = len(kw['Body'])
        if (self.blocked or kw.get('IfNoneMatch') != '*' or
                kw.get('Bucket') != ff.BUCKET or size > self.left - RESERVE):
            self.blocked = True
            raise BufferError('Write blocked')
        self.left -= size
        result = self.client.put_object(**kw)
        self.writes += 1
        return result

    def save(self, key, body):
        if len(body) > RESERVE:
            raise BufferError('Report too large')
        self.client.put_object(Bucket=ff.BUCKET, Key=key, Body=body,
                               ContentType='text/markdown; charset=utf-8', IfNoneMatch='*')
        if self.get_object(Bucket=ff.BUCKET, Key=key)['Body'].read() != body:
            raise RuntimeError('Report verification failed')


def run():
    mode = os.environ['ARCHIVE_MODE']
    if mode not in MODES:
        raise ValueError('Invalid mode')
    output = mode != MODES[0]
    limit = int(os.getenv('AUDIO_LIMIT_BYTES') or 0) if output else 0
    if output and not 0 < limit < 10_000_000_000:
        print('Writes disabled. Check the private bucket and its storage allowance.')
        return 1
    cfg = ff.credentials()
    client = ff.boto3.client('s3', endpoint_url=cfg['R2_ENDPOINT'], region_name='auto',
                             aws_access_key_id=cfg['R2_ACCESS_KEY_ID'],
                             aws_secret_access_key=cfg['R2_SECRET_ACCESS_KEY'])
    if output:
        client = Budget(client, limit)
    index = ff.archive(client)
    started = ff.dt.datetime.now(ff.SAST)
    rows, issues = {}, {}
    incomplete = 0
    for number, row in enumerate(ff.meetings(cfg['FIREFLIES_API_KEY']), 1):
        uid = row['id']
        rows[uid] = {k: row[k] for k in ('title', 'date')}
        files = index.get(uid, {})
        try:
            if mode != MODES[2] and not {'mp3', 'json'} <= files.keys():
                reasons = ['Missing ' + ext for ext in ('mp3', 'json') if ext not in files]
            else:
                reasons = ff.check(client, row, files, mode == MODES[2])
        except Exception as exc:
            incomplete += 1
            reasons = ['Verification incomplete (' + type(exc).__name__ + ')']
        if reasons:
            issues[uid] = reasons
        if number % 10 == 0:
            print('Processed', number, flush=True)
    if not rows:
        raise RuntimeError('Empty inventory')
    if output:
        key = 'reports/fireflies/' + os.environ['GITHUB_RUN_ID'] + '-' + os.environ['GITHUB_RUN_ATTEMPT'] + '.md'
        note = ('Incomplete checks. Keep originals until reviewed.' if incomplete else
                'Keep the listed recordings and anything added since the scan. No originals deleted.')
        body = ff.report(rows, issues, len(index.keys() - rows.keys()), note, started)
        client.save(key, body.encode('utf-8'))
        print('Report verified in R2.', 'Archive files created:', client.writes)
        if client.blocked:
            print('Storage limit reached. Further copies blocked.')
    print('Processed:', len(rows), 'Review:', len(issues), 'Incomplete:', incomplete)
    return int(bool(incomplete))


if __name__ == '__main__':
    try:
        sys.exit(run())
    except Exception as exc:
        print('Run stopped. Keep all originals.', type(exc).__name__)
        sys.exit(1)
