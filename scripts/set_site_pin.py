"""Set or rotate the dashboard PIN from a private interactive terminal."""
from getpass import getpass, GetPassWarning
import hashlib
import hmac
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import warnings


def main():
    if not sys.stdin.isatty():
        raise SystemExit("Open this in an interactive terminal.")
    warnings.simplefilter("error", GetPassWarning)
    cli = shutil.which("wrangler.cmd" if os.name == "nt" else "wrangler")
    if not cli:
        raise SystemExit("Wrangler was not found.")
    print("Parishka Automations | automations.parishka.com")
    print("Choose 6 to 12 digits. Anyone with this PIN can use the connected controls.")
    print("The digits stay hidden. Changing this PIN ends existing sessions.")
    while True:
        pin = getpass("New site PIN (Enter alone cancels): ")
        if not pin:
            return 1
        if not re.fullmatch(r"[0-9]{6,12}", pin):
            print("Please enter 6 to 12 digits.")
            continue
        if pin == getpass("Confirm PIN: "):
            break
        print("The entries differed. Try again.")
    # A new random session key revokes old cookies, even if a PIN is reused.
    key = secrets.token_bytes(32)
    tag = hmac.new(key, ("pin:" + pin).encode("ascii"), hashlib.sha256).hexdigest()
    del pin
    # Neither the PIN nor the Worker secret appears in command arguments or a file.
    outcome = subprocess.run(
        [cli, "secret", "put", "SITE_AUTH", "--name", "parishka-automations-api",
         "--config", "wrangler.fireflies.toml"],
        cwd=Path(__file__).resolve().parents[1],
        input=(key.hex() + "." + tag).encode("ascii"),
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        env={**os.environ, "WRANGLER_LOG": "error", "WRANGLER_SEND_METRICS": "false"})
    if outcome.returncode:
        print("Cloudflare did not confirm the update. Check Wrangler sign-in.")
        return 1
    print("Cloudflare saved the site PIN. You may close this window.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
