"""Set or rotate the dashboard PIN privately. Use --window for a masked dialog."""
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
    cli = shutil.which("wrangler.cmd" if os.name == "nt" else "wrangler")
    if not cli:
        raise SystemExit("Wrangler was not found.")
    if sys.argv[1:] == ["--window"]:
        return dialog(cli)
    if not sys.stdin or not sys.stdin.isatty():
        raise SystemExit("Open this in an interactive terminal.")
    warnings.simplefilter("error", GetPassWarning)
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
    if not save_secret(cli, pin):
        print("Cloudflare did not confirm the update. Check Wrangler sign-in.")
        return 1
    print("Cloudflare saved the site PIN. You may close this window.")
    return 0


def save_secret(cli, pin):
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
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        env={**os.environ, "WRANGLER_LOG": "error", "WRANGLER_SEND_METRICS": "false"})
    return outcome.returncode == 0


def dialog(cli):
    import tkinter as tk
    from tkinter import ttk
    root = tk.Tk()
    root.title("Parishka Automations | Site PIN")
    root.resizable(False, False)
    panel = ttk.Frame(root, padding=24)
    panel.pack()
    ttk.Label(panel, text="automations.parishka.com", font=("Segoe UI", 16)).pack(anchor="w")
    ttk.Label(panel, text="Choose 6 to 12 digits. Anyone with the PIN can use the controls.\n"
              "Saving signs out all sessions and updates the Cloudflare Worker.").pack(anchor="w", pady=10)
    fields = []
    for label in ("New site PIN", "Confirm PIN"):
        ttk.Label(panel, text=label).pack(anchor="w")
        entry = ttk.Entry(panel, show="•", font=("Segoe UI", 14), exportselection=False)
        entry.pack(fill="x", pady=(3, 10))
        fields.append(entry)
    status = ttk.Label(panel, text="")
    status.pack(anchor="w", pady=(2, 10))

    def submit():
        pin = fields[0].get()
        if not re.fullmatch("[0-9]{6,12}", pin):
            status.config(text="Enter 6 to 12 digits.")
            return
        if pin != fields[1].get():
            status.config(text="The two PINs differ. Try again.")
            return
        for field in fields:
            field.delete(0, "end")
        submit_button.config(state="disabled")
        status.config(text="Saving privately to Cloudflare…")
        root.update_idletasks()
        try:
            success = save_secret(cli, pin)
        except OSError:
            success = False
        if success:
            status.config(text="PIN saved. You can now unlock the site.")
            submit_button.config(text="Close", state="normal", command=root.destroy)
            for field in fields:
                field.config(state="disabled")
        else:
            status.config(text="Cloudflare did not confirm the update. Check Wrangler sign-in.")
            submit_button.config(state="normal")

    submit_button = ttk.Button(panel, text="Save PIN", command=submit)
    submit_button.pack(side="right")
    fields[0].bind("<Return>", lambda _: fields[1].focus_set())
    fields[1].bind("<Return>", lambda _: submit_button.invoke())
    root.update_idletasks()
    root.geometry("+%d+%d" % ((root.winfo_screenwidth()-root.winfo_width())//2,
                              (root.winfo_screenheight()-root.winfo_height())//2))
    root.attributes("-topmost", True)
    root.after(1500, lambda: root.attributes("-topmost", False))
    fields[0].focus_set()
    root.mainloop()


if __name__ == "__main__":
    sys.exit(main())
