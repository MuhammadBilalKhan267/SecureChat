import {
  test,
  expect,
  chromium,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import path from "node:path";
import { cp, readFile, writeFile } from "node:fs/promises";

const extension = path.resolve("dist");
const contexts: BrowserContext[] = [];
async function launch(
  group = false,
  opaque = false,
  channel = "chromium",
  bundle = extension,
) {
  const browser = await chromium.launchPersistentContext("", {
    channel,
    headless: true,
    args: [
      "--disable-extensions-except=" + bundle,
      "--load-extension=" + bundle,
      "--disable-background-networking",
      "--disable-sync",
      "--no-first-run",
    ],
  });
  contexts.push(browser);
  await browser.route("**/*", async (route) => {
    if (route.request().url().startsWith("chrome-extension://"))
      return route.continue();
    if (route.request().url() === "https://web.whatsapp.com/") {
      const fixture = await readFile(
        opaque ? "tests/opaque.html" : "tests/whatsapp.html",
        "utf8",
      );
      return route.fulfill({
        body: group
          ? fixture
              .replaceAll("12002@c.us", "123-456@g.us")
              .replaceAll("Pia Ahmed", "Design team")
          : fixture,
        contentType: "text/html",
      });
    }
    return route.abort();
  });
  const page = await browser.newPage();
  await page.goto("https://web.whatsapp.com/");
  const ui = page.frameLocator("iframe");
  return { ui, page, browser };
}

test.afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close();
});

for (const stale of ["manifest.json", "content.js", "chat.js", "worker.js"]) {
  test(`a stale ${stale} blocks the composer before any draft is written`, async ({}, info) => {
    const mixed = info.outputPath("mixed");
    await cp(extension, mixed, { recursive: true });
    const file = path.join(mixed, stale);
    if (stale === "manifest.json") {
      // Older installations have the same package version but no build stamp.
      await cp("public/manifest.json", file);
    } else {
      const manifest = JSON.parse(
        await readFile(path.join(mixed, "manifest.json"), "utf8"),
      );
      const script = await readFile(file, "utf8");
      expect(script.includes(manifest.version_name)).toBe(true);
      await writeFile(
        file,
        script.replaceAll(manifest.version_name, "0.1.0+previous"),
      );
    }
    const { page, ui } = await launch(false, true, "chromium", mixed);
    await expect(page.getByRole("status")).toHaveText(
      "SecureChat: Reload the extension, then refresh this tab.",
    );
    await expect(ui.getByRole("button")).toHaveCount(0);
    await expect(page.locator("footer [contenteditable]")).toBeEmpty();
    await expect(page.locator("[data-id]")).toHaveCount(1);
  });
}

async function relay(from: Page, to: Page, peer?: string) {
  const rows = await from
    .locator('[data-id^="true_"]:not([relayed])')
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        node.setAttribute("relayed", "");
        return node.textContent!;
      }),
    );
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.every((text) => text.startsWith("SC1."))).toBeTruthy();
  await to.evaluate(
    ({ wires, peer }) => {
      for (const wire of wires) {
        const row = document.createElement("div");
        row.dataset.id = peer
          ? "false_123-456@g.us_" + crypto.randomUUID() + "_" + peer + "@lid"
          : "false_12002@c.us_" + crypto.randomUUID();
        if (peer)
          row.dataset.prePlainText =
            "[12:35] " + (peer === "991" ? "Pia Ahmed" : "Ravi Lee") + ": ";
        const text = document.createElement("span");
        text.dataset.testid = "selectable-text";
        text.textContent = wire.slice(0, 800);
        const expand = document.createElement("button");
        expand.dataset.testid = "caption-read-more-button";
        expand.onclick = () => {
          text.textContent = wire;
          expand.remove();
        };
        row.append(text, expand);
        document.querySelector("#messages")!.append(row);
      }
    },
    { wires: rows, peer },
  );
  return rows;
}

test("unpacked extension exchanges only ciphertext and recovers from a blocked composer", async ({}, info) => {
  const a = await launch(),
    b = await launch();
  const start = a.ui.getByRole("button", { name: "Start secure chat" });
  await expect(start).toBeVisible();
  await start.click();
  await expect(a.ui.getByText("Invitation sent")).toBeVisible();
  await a.page.locator("[contenteditable]").focus();
  await a.page.keyboard.type("must stay out");
  await expect(a.page.locator("[contenteditable]")).toBeEmpty();
  await relay(a.page, b.page);
  await expect(b.ui.getByText("Secure chat invitation")).toBeVisible();
  await b.page.screenshot({ path: info.outputPath("invitation.png") });
  await b.ui.getByRole("button", { name: "Accept" }).click();
  await expect(b.ui.getByText("Connecting", { exact: true })).toBeVisible();
  await relay(b.page, a.page);
  await expect(
    a.ui.getByRole("button", { name: "Resend setup" }),
  ).toBeVisible();
  await expect(a.ui.getByRole("textbox")).toHaveCount(0);
  expect(await relay(a.page, b.page)).toHaveLength(1);
  const input = b.ui.getByRole("textbox");
  await expect(input).toBeVisible();
  expect(await relay(b.page, a.page)).toHaveLength(1);
  await expect(a.ui.getByText("Secure chat started")).toBeVisible();
  await input.fill("Should we meet at five?");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await expect(b.page.locator("body")).not.toContainText("meet at five");
  await relay(b.page, a.page);
  await expect(a.ui.getByText("Should we meet at five?")).toBeVisible();
  await a.page
    .locator("[contenteditable]")
    .evaluate((node) => (node.textContent = "untouched draft"));
  await input.fill("While you were sending");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  const answer = a.ui.getByRole("textbox");
  await answer.fill("Five works for me.");
  await answer.press("Enter");
  // The page expands a reply and then virtualizes it away before the
  // outgoing draft finishes. The reader must retain this intermediate row.
  await expect(answer).toHaveJSProperty("readOnly", true);
  await relay(b.page, a.page);
  await expect(a.page.locator("#messages > :last-child button")).toHaveCount(0);
  await a.page.locator("#messages > :last-child").evaluate(async (row) => {
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    row.remove();
  });
  await expect(a.ui.getByText("Delivery paused")).toBeVisible();
  await expect(a.ui.getByText("While you were sending")).toHaveCount(1);
  await expect(a.ui.getByText(/another draft/)).toBeVisible();
  await expect(a.ui.getByText("Should we meet at five?")).toBeVisible();
  await expect(a.page.locator("[contenteditable]")).toHaveText(
    "untouched draft",
  );
  await a.page
    .locator("[contenteditable]")
    .evaluate((node) => node.replaceChildren());
  await a.ui.getByRole("button", { name: "Retry" }).click();
  await expect(answer).toBeVisible();
  expect(await relay(a.page, b.page)).toHaveLength(1);
  await expect(b.ui.getByText("Five works for me.")).toBeVisible();
  const picker = b.page.waitForEvent("filechooser");
  await b.ui.getByRole("button", { name: "Attach photo" }).click();
  const png = await b.page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 520;
    c.height = 260;
    const ctx = c.getContext("2d")!;
    const image = ctx.createImageData(c.width, c.height);
    for (let i = 0; i < image.data.length; i += 4) {
      image.data[i] = i % 251;
      image.data[i + 1] = i % 198;
      image.data[i + 2] = 127;
      image.data[i + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    return c.toDataURL().split(",")[1]!;
  });
  await (
    await picker
  ).setFiles({
    name: "private-name.png",
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  });
  await expect(
    b.ui.getByRole("button", { name: "Remove photo" }),
  ).toBeVisible();
  // Withhold the first photo echo past the ack timeout. Only that exact
  // outgoing copy may release the remaining pieces, without another click.
  await b.page.evaluate(() => {
    document.querySelector("footer button")!.addEventListener(
      "click",
      () => {
        const text = document.querySelector("#messages > :last-child span")!;
        const wire = text.textContent!;
        text.textContent = wire.slice(0, 100);
        window.addEventListener(
          "reveal",
          () => {
            text.textContent = wire;
            const draft = document.querySelector("[contenteditable]")!;
            draft.textContent = wire;
            setTimeout(() => draft.replaceChildren(), 300);
          },
          { once: true },
        );
      },
      { once: true },
    );
  });
  await b.ui.getByRole("button", { name: "Send encrypted message" }).click();
  await expect(b.ui.getByText("Send unconfirmed")).toBeVisible();
  await b.page.evaluate(() => window.dispatchEvent(new Event("reveal")));
  await expect(b.ui.getByRole("textbox")).toBeVisible();
  await expect(b.ui.locator(".banner")).toHaveCount(0);
  await expect(b.ui.getByRole("button", { name: "Remove photo" })).toHaveCount(
    0,
  );
  const parts = await relay(b.page, a.page);
  expect(parts.length).toBeGreaterThan(1);
  expect(new Set(parts).size).toBe(parts.length);
  expect(parts.join("")).not.toContain("private-name");
  const image = a.ui.getByRole("img", { name: "Shared photo" });
  await expect(image).toBeVisible();
  await expect
    .poll(() =>
      image.evaluate((node) => (node as HTMLImageElement).naturalWidth),
    )
    .toBe(520);
  await a.page.screenshot({ path: info.outputPath("chat.png") });
  await a.page.setViewportSize({ width: 350, height: 600 });
  await a.page.screenshot({ path: info.outputPath("compact.png") });
  await a.page.reload();
  await expect(a.ui.getByText("Five works for me.")).toBeVisible();
  await a.ui.getByRole("button", { name: "Settings" }).click();
  await expect
    .poll(() =>
      a.browser.pages().some((page) => page.url().endsWith("/settings.html")),
    )
    .toBeTruthy();
  const settings = a.browser
    .pages()
    .find((page) => page.url().endsWith("/settings.html"))!;
  await expect(
    settings.getByRole("button", { name: "Download backup" }),
  ).toBeVisible();
  await expect(settings.locator(".warning")).toHaveCount(0);
  await settings.screenshot({ path: info.outputPath("settings.png") });
});

test("group owner approves an identified request, rotates and removes a member", async ({}, info) => {
  const a = await launch(true),
    b = await launch(true);
  await a.page.setViewportSize({ width: 360, height: 620 });
  await a.page.emulateMedia({ colorScheme: "dark" });
  await a.ui.getByRole("button", { name: "Start secure chat" }).click();
  await expect(a.ui.getByText("Invitation sent")).toBeVisible();
  await relay(a.page, b.page, "991");
  await b.ui.getByRole("button", { name: "Accept" }).click();
  await expect(b.ui.getByText("Connecting", { exact: true })).toBeVisible();
  await relay(b.page, a.page, "992");
  await expect(a.ui.getByText("Ravi Lee")).toBeVisible();
  await expect(a.ui.getByRole("textbox")).toHaveCount(0);
  await a.ui.getByRole("button", { name: "Approve" }).click();
  await expect(a.ui.getByRole("textbox")).toBeVisible();
  await relay(a.page, b.page, "991");
  await expect(b.ui.getByRole("textbox")).toBeVisible();
  await a.ui.getByRole("button", { name: "Members" }).click();
  await a.page.screenshot({ path: info.outputPath("members.png") });
  await a.ui.getByRole("button", { name: "Update encryption keys" }).click();
  await expect(a.ui.getByRole("status")).toHaveText("Encryption keys updated.");
  await relay(a.page, b.page, "991");
  await a.ui.getByRole("button", { name: "Back to chat" }).click();
  const input = a.ui.getByRole("textbox");
  await input.fill("After the key update");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await relay(a.page, b.page, "991");
  await expect(b.ui.getByText("After the key update")).toBeVisible();
  await a.ui.getByRole("button", { name: "Members" }).click();
  await a.ui.getByRole("button", { name: "Remove Ravi Lee" }).click();
  await a.ui.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(
    a.ui.getByRole("heading", { name: "Members (1)" }),
  ).toBeVisible();
  await relay(a.page, b.page, "991");
  await expect(b.ui.getByText("Access ended")).toBeVisible();
  await expect(b.ui.getByRole("textbox")).toHaveCount(0);
});

test("standalone message IDs survive new rows and never select a same-name chat by title", async ({}, info) => {
  const a = await launch(false, true),
    b = await launch(
      false,
      true,
      process.env.SECURECHAT_TEST_EDGE === "1" ? "msedge" : "chromium",
    );
  const start = a.ui.getByRole("button", { name: "Start secure chat" });
  await expect(start).toBeVisible();
  await a.page.screenshot({ path: info.outputPath("launcher.png") });
  async function forward(from: Page, to: Page) {
    const wires = await from
      .locator("[data-id]:not([relayed])")
      .evaluateAll((nodes) =>
        nodes.flatMap((node) => {
          if (!node.querySelector('[data-icon="msg-dblcheck"]')) return [];
          node.setAttribute("relayed", "");
          const value = node.querySelector(
            '[data-testid="selectable-text"]',
          )?.textContent;
          return value?.startsWith("SC1.") ? [value] : [];
        }),
      );
    expect(wires.length).toBeGreaterThan(0);
    await to.locator("#messages").evaluate((list, wires) => {
      for (const wire of wires) {
        const id = crypto.randomUUID().replaceAll("-", "").toUpperCase();
        const row = document.createElement("div");
        row.dataset.id = id;
        row.dataset.testid = "conv-msg-" + id;
        const body = document.createElement("div");
        body.dataset.testid = "msg-container";
        const label = document.createElement("span");
        label.setAttribute("aria-label", "Example:");
        const time = document.createElement("span");
        time.setAttribute("aria-label", "12:45 PM");
        const text = document.createElement("span");
        text.dataset.testid = "selectable-text";
        text.textContent = wire.slice(0, 120) + "...";
        const more = document.createElement("span");
        more.setAttribute("role", "button");
        more.textContent = "Read more";
        more.onclick = () => {
          text.textContent = "\u200e" + wire.slice(0, 120);
          const rest = document.createElement("span");
          rest.dataset.testid = "selectable-text";
          rest.textContent = "\u200b" + wire.slice(120);
          more.replaceWith(rest);
        };
        body.append(time, label, text, more);
        row.append(body);
        list.append(row);
      }
    }, wires);
  }
  await start.click();
  await expect(a.ui.getByText("Invitation sent")).toBeVisible();
  await forward(a.page, b.page);
  await expect(b.ui.getByRole("button", { name: "Decline" })).toBeVisible();
  // On this profile, focusing the editor and expanding an encoded draft
  // both trigger a render. The draft must survive both without a second paste.
  await b.page.evaluate(() => {
    const title = document.querySelector<HTMLElement>(
      '[data-testid="conversation-info-header-chat-title"]',
    )!;
    const footer = document.querySelector("footer")!;
    footer.addEventListener(
      "focusin",
      (event) => {
        if (
          !(event.target instanceof HTMLElement) ||
          !event.target.isContentEditable
        )
          return;
        const label = title.textContent;
        title.textContent = "";
        setTimeout(() => {
          title.textContent = label;
        }, 140);
      },
      { once: true },
    );
    footer.dataset.pastes = "0";
    footer.addEventListener("paste", () => {
      footer.dataset.pastes = String(Number(footer.dataset.pastes) + 1);
      // Send can be ready while the header is still being rendered. A
      // synchronous second lookup at that instant fails just like the first.
      const label = title.textContent;
      title.textContent = "";
      setTimeout(() => {
        title.textContent = label;
      }, 600);
      const list = document.querySelector("#messages")!;
      const previous = Array.from(list.children);
      const placeholder = previous[0]!.cloneNode(true) as HTMLElement;
      placeholder.dataset.id = crypto.randomUUID();
      placeholder.dataset.testid = "conv-msg-" + placeholder.dataset.id;
      list.append(placeholder);
      // First render overlaps. By the time Send appears only the new row
      // is visible. The original rows return after the editor settles.
      setTimeout(() => {
        for (const row of previous) row.remove();
      }, 100);
      setTimeout(() => {
        list.prepend(...previous);
        requestAnimationFrame(() =>
          requestAnimationFrame(() => placeholder.remove()),
        );
      }, 350);
    });
    const send = footer.querySelector("button")!;
    send.dataset.clicks = "0";
    send.addEventListener(
      "click",
      (event) => {
        send.dataset.clicks = String(Number(send.dataset.clicks) + 1);
        if (
          document.activeElement !== footer.querySelector("[contenteditable]")
        )
          event.stopImmediatePropagation();
      },
      true,
    );
  });
  await b.ui.getByRole("button", { name: "Accept" }).click();
  await expect(b.ui.getByText("Connecting", { exact: true })).toBeVisible();
  await forward(b.page, a.page);
  await expect(a.ui.getByText("Connecting", { exact: true })).toBeVisible();
  await expect(a.ui.getByRole("textbox")).toHaveCount(0);
  await forward(a.page, b.page);
  const input = b.ui.getByRole("textbox");
  await expect(input).toBeVisible();
  await forward(b.page, a.page);
  await expect(a.ui.getByText("Secure chat started")).toBeVisible();
  await b.page
    .locator("footer")
    .evaluate((node) => node.setAttribute("data-wait-for-focus", ""));
  for (const text of [
    "First reply",
    "Second reply",
    "Only in this conversation",
  ]) {
    await input.fill(text);
    await input.press("Enter");
    await expect(input).toHaveValue("");
    await forward(b.page, a.page);
    await expect(a.ui.getByText(text, { exact: true })).toHaveCount(1);
  }
  await expect(b.page.locator("footer button")).toHaveAttribute(
    "data-clicks",
    "5",
  );
  await expect(b.page.locator("footer")).toHaveAttribute("data-pastes", "5");
  await expect(b.page.locator("footer")).not.toHaveAttribute(
    "data-expanded",
    "true",
  );
  await expect
    .poll(() => b.page.evaluate(() => document.adoptedStyleSheets.length))
    .toBe(0);
  // A new conversation can reuse the same title, header and native editor.
  // Replace every message ID during focus, before the pending write.
  await b.page.locator("footer").evaluate((footer) => {
    footer.addEventListener(
      "focusin",
      () => {
        const list = document.querySelector("#messages")!;
        const other = list.firstElementChild!.cloneNode(true) as HTMLElement;
        other.dataset.id = "ABCD000000000000000099";
        other.dataset.testid = "conv-msg-" + other.dataset.id;
        list.replaceChildren(other);
      },
      { once: true },
    );
    footer.addEventListener("paste", () =>
      footer.setAttribute("data-pasted", "true"),
    );
  });
  await input.fill("Do not cross conversations");
  await input.press("Enter");
  await expect(
    b.ui.getByRole("button", { name: "Start secure chat" }),
  ).toBeVisible();
  await expect(b.page.locator("footer")).not.toHaveAttribute(
    "data-pasted",
    "true",
  );
  await expect(b.page.locator("[contenteditable]")).toHaveText("");
  await expect(b.page.locator("footer button")).toHaveAttribute(
    "data-clicks",
    "5",
  );
  const message = a.ui.getByText("Only in this conversation");
  await expect(message).toBeVisible();
  await a.page.locator("#messages").evaluate((list) => {
    const recent = list.lastElementChild as HTMLElement;
    sessionStorage.setItem("recent", recent.dataset.id!);
    list.firstElementChild?.remove();
  });
  await a.page.reload();
  await expect(message).toBeVisible();
  await a.page.locator("[data-id]").evaluate((row) => {
    row.setAttribute("data-id", "ABCD000000000000000009");
    row.setAttribute("data-testid", "conv-msg-ABCD000000000000000009");
  });
  await expect(start).toBeVisible();
  await expect(message).toHaveCount(0);
  // A second window of history has no local session. Loading rows for the
  // saved session must resolve it even if a provisional address was assigned.
  const loadRecent = () =>
    a.page.locator("#messages").evaluate((list) => {
      const row = list.firstElementChild!.cloneNode(true) as HTMLElement;
      row.dataset.id = sessionStorage.getItem("recent")!;
      row.dataset.testid = "conv-msg-" + row.dataset.id;
      list.append(row);
    });
  await loadRecent();
  await expect(message).toBeVisible();
  await a.page
    .locator("#messages > :last-child")
    .evaluate((row) => row.remove());
  await expect(a.ui.getByText("Load recent messages")).toBeVisible();
  await loadRecent();
  await expect(message).toBeVisible();
  await expect(a.ui.getByRole("textbox")).toBeVisible();
  await a.page.evaluate(() => localStorage.removeItem("last-wid-md"));
  await a.page.reload();
  await expect(a.page.getByRole("status")).toContainText(
    "Can't identify your account",
  );
  await expect(a.page.locator("iframe")).toHaveCount(0);
});

test("a filled draft survives a permanent window shift without a manual retry", async () => {
  const { page, ui } = await launch(false, true);
  await page.evaluate(() => {
    const footer = document.querySelector("footer")!;
    const list = document.querySelector("#messages")!;
    const first = list.firstElementChild!;
    const send = footer.querySelector("button")!;
    footer.dataset.pastes = "0";
    footer.dataset.clicks = "0";
    footer.addEventListener("paste", () => {
      footer.dataset.pastes = String(Number(footer.dataset.pastes) + 1);
      const next = first.cloneNode(true) as HTMLElement;
      next.dataset.id = "ABCD000000000000000021";
      next.dataset.testid = "conv-msg-" + next.dataset.id;
      list.append(next);
      sessionStorage.setItem("recent", next.dataset.id);
      // While Send is disabled WhatsApp advances from A to A+B to B.
      requestAnimationFrame(() => requestAnimationFrame(() => first.remove()));
    });
    send.addEventListener("click", () => {
      footer.dataset.clicks = String(Number(footer.dataset.clicks) + 1);
    });
  });
  await ui.getByRole("button", { name: "Start secure chat" }).click();
  await expect(ui.getByText("Invitation sent")).toBeVisible();
  const footer = page.locator("footer");
  await expect(footer).toHaveAttribute("data-pastes", "1");
  await expect(footer).toHaveAttribute("data-clicks", "1");
  await page.reload();
  await expect(ui.getByText("Invitation sent")).toBeVisible();
});

test("a filled draft requires saved ID evidence when the entire visible window changes", async () => {
  const { page, ui } = await launch(false, true);
  const start = ui.getByRole("button", { name: "Start secure chat" });
  await expect(start).toBeVisible();
  // Save a second set of IDs in the same chat, then reload on the first row.
  await page.locator("#messages").evaluate((list) => {
    const row = list.firstElementChild!.cloneNode(true) as HTMLElement;
    row.dataset.id = "ABCD000000000000000022";
    row.dataset.testid = "conv-msg-" + row.dataset.id;
    list.append(row);
  });
  await start.click();
  await expect(ui.getByText("Invitation sent")).toBeVisible();
  await page.reload();
  await expect(ui.getByText("Invitation sent")).toBeVisible();
  await ui.getByRole("button", { name: "Cancel", exact: true }).click();
  await ui.getByRole("button", { name: "Cancel setup", exact: true }).click();
  await expect(start).toBeVisible();
  async function replaceOnPaste(id: string) {
    await page.locator("footer").evaluate((footer, id) => {
      footer.addEventListener(
        "paste",
        () => {
          const list = document.querySelector("#messages")!;
          const row = list.firstElementChild!.cloneNode(true) as HTMLElement;
          row.dataset.id = id;
          row.dataset.testid = "conv-msg-" + id;
          list.replaceChildren(row);
        },
        { once: true },
      );
      footer.querySelector("button")!.addEventListener("click", () => {
        footer.setAttribute("data-clicked", "true");
      });
    }, id);
  }
  await replaceOnPaste("ABCD000000000000000022");
  await start.click();
  await expect(ui.getByText("Invitation sent")).toBeVisible();
  await expect(page.locator("footer")).toHaveAttribute("data-clicked", "true");
  await page.reload();
  await ui.getByRole("button", { name: "Cancel", exact: true }).click();
  await ui.getByRole("button", { name: "Cancel setup", exact: true }).click();
  await expect(start).toBeVisible();
  await replaceOnPaste("ABCD000000000000000099");
  await start.click();
  await expect(page.locator("[contenteditable]")).toHaveText(/^SC1\./);
  await expect(page.getByRole("status")).toContainText("Load a message first");
  await expect(page.locator("footer")).not.toHaveAttribute(
    "data-clicked",
    "true",
  );
});

test("a delayed Send control submits the original draft without a second paste or user retry", async () => {
  const { page, ui } = await launch(false, true);
  await page.locator("footer").evaluate((footer) => {
    const button = footer.querySelector("button")!;
    footer.setAttribute("data-pastes", "0");
    footer.setAttribute("data-clicks", "0");
    footer.addEventListener("paste", () => {
      footer.setAttribute(
        "data-pastes",
        String(Number(footer.getAttribute("data-pastes")) + 1),
      );
      button.setAttribute("aria-disabled", "true");
      // The old 4.5 second submission window closes before Send is ready.
      setTimeout(() => button.removeAttribute("aria-disabled"), 5100);
    });
    button.addEventListener("click", () => {
      footer.setAttribute(
        "data-clicks",
        String(Number(footer.getAttribute("data-clicks")) + 1),
      );
    });
  });
  await ui.getByRole("button", { name: "Start secure chat" }).click();
  await expect(ui.getByText("Invitation sent")).toBeVisible();
  await expect(page.locator("footer")).toHaveAttribute("data-pastes", "1");
  await expect(page.locator("footer")).toHaveAttribute("data-clicks", "1");
});

test("Enter can submit a verified draft only when the Send control is missing", async () => {
  const { page, ui } = await launch(false, true);
  await page.evaluate(() => {
    const footer = document.querySelector("footer")!;
    const button = footer.querySelector("button")!;
    footer.dataset.enters = "0";
    footer.dataset.clicks = "0";
    const submit = button.onclick!;
    button.onclick = () => {
      footer.dataset.clicks = "1";
    };
    footer.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || document.activeElement !== event.target)
        return;
      footer.dataset.enters = String(Number(footer.dataset.enters) + 1);
      submit.call(button, new PointerEvent("click"));
    });
    footer.addEventListener("paste", () => {
      button.setAttribute("aria-disabled", "true");
    });
  });
  await ui.getByRole("button", { name: "Start secure chat" }).click();
  await expect(ui.getByText("Delivery paused")).toBeVisible();
  const footer = page.locator("footer");
  await expect(footer).toHaveAttribute("data-enters", "0");
  await page.locator("footer button").evaluate((button) => button.remove());
  await ui.getByRole("button", { name: "Retry" }).click();
  await expect(ui.getByText("Invitation sent")).toBeVisible();
  await expect(footer).toHaveAttribute("data-enters", "1");
  await expect(footer).toHaveAttribute("data-clicks", "0");
});

test("a delayed outgoing bubble releases the saved invitation once without a retry", async () => {
  const { page, ui } = await launch();
  await page.evaluate(() => {
    const send = document.querySelector("footer button")!;
    send.addEventListener(
      "click",
      (event) => {
        event.stopImmediatePropagation();
        const draft = document.querySelector("[contenteditable]")!;
        const wire = draft.textContent!;
        draft.replaceChildren();
        const row = document.createElement("div");
        row.dataset.id = "true_12002@c.us_late";
        const body = document.createElement("span");
        body.className = "selectable-text";
        body.textContent = wire.slice(0, -1) + "!";
        row.append(body);
        document.querySelector("#messages")!.append(row);
        window.addEventListener(
          "reveal",
          () => {
            body.textContent = wire;
          },
          { once: true },
        );
      },
      true,
    );
  });
  await ui.getByRole("button", { name: "Start secure chat" }).click();
  await expect(ui.getByText("Waiting for a reply")).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("reveal")));
  await expect(ui.getByText("Invitation sent")).toBeVisible();
  await expect(page.locator('[data-id^="true_"]')).toHaveCount(1);
});

test("acceptance completes setup when neither profile sees its own first outgoing bubble", async () => {
  const owner = await launch(),
    peer = await launch();
  for (const { page } of [owner, peer]) {
    await page.evaluate(() => {
      const send = document.querySelector("footer button")!;
      send.addEventListener(
        "click",
        (event) => {
          event.stopImmediatePropagation();
          const draft = document.querySelector("[contenteditable]")!;
          const row = document.createElement("div");
          row.dataset.id = "true_12002@c.us_unexpanded";
          // The relay has the full payload, but the rendered row lacks the text selector.
          row.textContent = draft.textContent;
          draft.replaceChildren();
          document.querySelector("#messages")!.append(row);
        },
        { capture: true, once: true },
      );
    });
  }
  await owner.ui.getByRole("button", { name: "Start secure chat" }).click();
  await expect(owner.ui.getByText("Waiting for a reply")).toBeVisible();
  await relay(owner.page, peer.page);
  await expect(peer.ui.getByRole("button", { name: "Decline" })).toBeVisible();
  await expect(peer.page.locator('[data-id^="true_"]')).toHaveCount(0);
  await peer.ui.getByRole("button", { name: "Accept" }).click();
  await expect(peer.ui.getByText("Waiting for a reply")).toBeVisible();
  await relay(peer.page, owner.page);
  const resend = owner.ui.getByRole("button", { name: "Resend setup" });
  await expect(resend).toBeVisible();
  await expect(owner.ui.getByRole("textbox")).toHaveCount(0);
  // The first Welcome is visible to the owner but never reaches the peer.
  await owner.page
    .locator('[data-id^="true_"]:not([relayed])')
    .evaluate((node) => node.setAttribute("relayed", ""));
  await owner.page.reload();
  await resend.click();
  await expect(resend).toBeEnabled();
  expect(await relay(owner.page, peer.page)).toHaveLength(1);
  await expect(peer.ui.getByRole("textbox")).toBeVisible();
  await expect(peer.page.locator('[data-id^="true_"]')).toHaveCount(2);
  // Lose the return confirmation as well. Repeating setup must elicit a
  // fresh authenticated response without rejoining or resetting history.
  await peer.page
    .locator('[data-id^="true_"]:not([relayed])')
    .evaluate((node) => node.setAttribute("relayed", ""));
  await resend.click();
  await expect(resend).toBeEnabled();
  expect(await relay(owner.page, peer.page)).toHaveLength(1);
  await expect(peer.page.locator('[data-id^="true_"]')).toHaveCount(3);
  await relay(peer.page, owner.page);
  await expect(owner.ui.getByText("Secure chat started")).toBeVisible();
});
