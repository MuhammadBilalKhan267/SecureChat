import { Download, Upload } from "lucide";
import { brand, el, icon } from "./elements.ts";
import { buildId, matchesBuild } from "../build.ts";
import { backup, decryptBackup, maxBackup } from "../storage/backup.ts";
import { getProfile, restore } from "../storage/vault.ts";
import { ensure } from "../protocol/codec.ts";

document.querySelector("header")!.prepend(brand());
if (!matchesBuild(buildId)) {
  document
    .querySelector("main")!
    .prepend(
      el(
        "p",
        "warning",
        "Reload SecureChat on the browser's Extensions page, then refresh WhatsApp Web.",
      ),
    );
}
const status = document.querySelector<HTMLElement>("[role=status]")!;
const form = document.querySelector("form")!;
const submit = form.querySelector("button")!;
const file = form.querySelector<HTMLInputElement>("input[type=file]")!;
const pass = form.querySelector<HTMLInputElement>("input[type=password]")!;
const repeat = form.querySelector<HTMLInputElement>("#repeat input")!;

async function setup() {
  ensure(self === top);
  const existing = await getProfile();
  document.querySelector("h1")!.textContent = existing
    ? "Back up your identity"
    : "Restore your identity";
  document.querySelector("#intro")!.textContent = existing
    ? "Choose a unique passphrase to encrypt your backup."
    : "Restore a backup before starting a chat. If you're new to SecureChat, your first chat creates your identity automatically.";
  file.parentElement!.hidden = !!existing;
  file.required = !existing;
  repeat.parentElement!.hidden = !existing;
  repeat.required = !!existing;
  submit.append(
    icon(existing ? Download : Upload),
    existing ? "Download backup" : "Restore identity",
  );
  form.hidden = false;
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    status.className = "";
    if (existing && pass.value !== repeat.value) {
      status.textContent = "The passphrases don't match.";
      return;
    }
    submit.disabled = true;
    status.textContent = existing
      ? "Encrypting backup..."
      : "Checking backup...";
    try {
      if (existing) {
        const current = await getProfile();
        ensure(current);
        const data = await backup(current, pass.value);
        const link = document.createElement("a");
        link.href = URL.createObjectURL(
          new Blob([data], { type: "application/octet-stream" }),
        );
        link.download =
          "securechat-" + new Date().toISOString().slice(0, 10) + ".scbackup";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        status.textContent = "Check your Downloads folder for the backup.";
      } else {
        const selected = file.files?.[0];
        ensure(selected && selected.size <= maxBackup);
        await restore(
          await decryptBackup(
            new Uint8Array(await selected.arrayBuffer()),
            pass.value,
          ),
        );
        status.textContent =
          "Identity restored. Reload WhatsApp Web before starting a chat.";
        form.hidden = true;
      }
    } catch {
      status.className = "warning";
      status.textContent = existing
        ? "Couldn't create the backup. Reopen Settings and try again."
        : "Check the backup file and passphrase. You can only restore into a profile without a SecureChat identity.";
    } finally {
      form.reset();
      submit.disabled = false;
    }
  };
}
void setup().catch(() => {
  status.textContent =
    "Can't access this browser's storage. Reopen Settings and try again.";
});
