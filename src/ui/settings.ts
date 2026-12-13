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
  document.querySelector("#intro")!.textContent = existing
    ? "Your identity lives in this browser profile. Download an encrypted copy for a new device."
    : "Start or accept a secure chat to create an identity, or restore one from a local file before you begin.";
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
      status.textContent = "The passphrases differ.";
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
        status.textContent = "Backup prepared. Check your downloads.";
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
        ? "Could not prepare a backup."
        : "Check the file and passphrase. An existing identity cannot be overwritten.";
    } finally {
      form.reset();
      submit.disabled = false;
    }
  };
}
void setup().catch(() => {
  status.textContent = "Local storage unavailable.";
});
