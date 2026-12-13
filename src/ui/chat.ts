import {
  Check,
  ChevronDown,
  ImagePlus,
  LockKeyhole,
  RotateCw,
  SendHorizontal,
  UserMinus,
  Users,
  Settings,
  X,
  Plus,
  ArrowLeft,
  TriangleAlert,
  ShieldCheck,
} from "lucide";
import { button, el, icon, brand } from "./elements.ts";
import { buildId, matchesBuild, reloadNotice } from "../build.ts";
import { controller, type Action, type Screen } from "./controller.ts";
import type { Chat, View } from "../protocol/conversation.ts";
import { groupLimit } from "../protocol/session.ts";
import { preparePhoto } from "./photo.ts";

const main = document.querySelector("main")!;
function showNotice(port: MessagePort, message: string) {
  port.postMessage({ mode: "bar" });
  main.className = "bar";
  const notice = el("p", "banner route-warning", message);
  notice.setAttribute("role", "status");
  main.replaceChildren(notice);
}

async function authorize(event: MessageEvent) {
  if (
    event.source !== parent ||
    event.origin !== "https://web.whatsapp.com" ||
    event.ports.length !== 1 ||
    typeof event.data?.token !== "string"
  )
    return;
  const worker = await chrome.runtime.sendMessage({
    type: "verify",
    token: event.data.token,
    build: buildId,
  });
  if (!worker) return;
  window.removeEventListener("message", authorize);
  // Older workers returned true on successful verification. Let that
  // sender display a recovery notice, never give it a new outbox frame.
  if (!matchesBuild(worker)) {
    showNotice(event.ports[0]!, reloadNotice);
    return;
  }
  connect(event.data.chat, event.ports[0]!, event.data.opaque);
}
window.addEventListener("message", authorize);

function connect(chat: Chat, port: MessagePort, opaque: boolean) {
  let collapsed = false,
    details = false;
  let ask: Action | undefined;
  let previous: Screen | undefined;
  let photo: string | undefined;
  let photoBusy = false;
  let localError = "";
  let keysUpdated = false;
  let lastMode = "";
  const input = el("textarea");
  input.placeholder = "Message";
  input.rows = 1;
  input.maxLength = 4096;
  input.spellcheck = false;
  input.autocomplete = "off";
  input.setAttribute("aria-label", "Encrypted message");
  const file = el("input");
  file.type = "file";
  file.accept = "image/jpeg,image/png,image/webp";
  const submit = button(
    "Send encrypted message",
    send,
    SendHorizontal,
    "icon primary",
  );
  const timeline = el("section", "timeline");
  timeline.setAttribute("role", "log");
  timeline.setAttribute("aria-label", "Secure messages");
  const run = controller(chat, port, draw, opaque, (message) => {
    previous = undefined;
    lastMode = "bar";
    showNotice(port, message);
  });
  function execute(cmd: Action) {
    ask = undefined;
    localError = "";
    keysUpdated = false;
    if (cmd.type === "close" || cmd.type === "decline") {
      details = false;
      collapsed = false;
      input.value = "";
      photo = undefined;
    }
    void run(cmd);
  }
  function confirm(cmd: Action) {
    ask = cmd;
    redraw();
  }
  function redraw() {
    if (previous) draw(previous);
  }
  function updateInput() {
    submit.disabled =
      !!previous?.busy || photoBusy || (!input.value.trim() && !photo);
    input.style.height = "auto";
    input.style.height = Math.min(120, input.scrollHeight) + "px";
  }
  input.oninput = updateInput;
  input.onkeydown = (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      send();
    }
  };
  function send() {
    if (submit.disabled || previous?.busy) return;
    const content = { text: input.value, ...(photo ? { image: photo } : {}) };
    localError = "";
    void run({ type: "send", content }).then((applied) => {
      if (applied) {
        input.value = "";
        photo = undefined;
        redraw();
      }
      if (input.isConnected) input.focus();
    });
  }
  async function attach(selected?: File) {
    if (!selected || photoBusy) return;
    photoBusy = true;
    localError = "";
    redraw();
    try {
      photo = await preparePhoto(selected);
    } catch {
      localError = "Choose a JPEG, PNG or WebP up to 12 MB and 40 megapixels.";
    } finally {
      file.value = "";
      photoBusy = false;
      redraw();
      input.focus();
    }
  }
  file.onchange = () => void attach(file.files?.[0]);
  input.onpaste = (event) => {
    const image = event.clipboardData?.files[0];
    if (image) {
      event.preventDefault();
      void attach(image);
    }
  };
  function picture(data: string) {
    const img = el("img");
    img.alt = "Shared photo";
    img.src = "data:image/webp;base64," + data;
    return img;
  }
  function composer() {
    const foot = el("footer");
    if (photo) {
      const preview = el("div", "preview");
      preview.append(
        picture(photo),
        button(
          "Remove photo",
          () => {
            photo = undefined;
            redraw();
          },
          X,
          "icon",
        ),
      );
      foot.append(preview);
    }
    const line = el("div", "compose");
    line.ondragover = (e) => e.preventDefault();
    line.ondrop = (e) => {
      e.preventDefault();
      void attach(e.dataTransfer?.files[0]);
    };
    line.append(
      button("Attach photo", () => file.click(), ImagePlus, "icon"),
      input,
      submit,
    );
    foot.append(line);
    return foot;
  }
  function label(m: View, key: string) {
    if (key === m.self) return "You";
    const member = m.members.find((item) => item.key === key);
    return (
      m.labels[key] ??
      (member ? "Member " + (member.index + 1) : "Former member")
    );
  }
  function messages(m: View, status?: HTMLElement) {
    const bottom =
      timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 50;
    const top = timeline.scrollTop;
    timeline.replaceChildren();
    if (!m.entries.length) {
      const intro = el("div", "intro");
      intro.append(
        icon(ShieldCheck),
        el("h2", "", "Secure chat started"),
        el(
          "p",
          "",
          "Messages and photos sent here are encrypted before they reach WhatsApp.",
        ),
      );
      timeline.append(intro);
    }
    for (const entry of m.entries) {
      const self = entry.sender === m.self;
      const line = el("article", self ? "mine" : "");
      if (!self && chat.mode === "group")
        line.append(el("strong", "", label(m, entry.sender)));
      if (entry.content.image) {
        const data = entry.content.image;
        const expand = button(
          "View photo",
          () => {
            const viewer = el("dialog");
            viewer.append(
              picture(data),
              button("Close photo", () => viewer.close(), X, "icon"),
            );
            viewer.onclose = () => viewer.remove();
            document.body.append(viewer);
            viewer.showModal();
          },
          undefined,
          "icon photo",
        );
        expand.append(picture(data));
        line.append(expand);
      }
      const copy = el("div", "copy", entry.content.text);
      copy.dir = "auto";
      const time = el(
        "time",
        "",
        new Date(entry.time).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
      );
      line.append(copy, time);
      timeline.append(line);
    }
    main.append(timeline, status ?? composer());
    timeline.scrollTop = bottom ? timeline.scrollHeight : top;
    if (!status) updateInput();
  }
  function requests(m: View, parent: HTMLElement) {
    for (const item of m.requests) {
      const row = el("div", "row");
      const text = el("div", "stretch");
      text.append(
        el("strong", "", item.label),
        el(
          "p",
          item.changed ? "warning" : "",
          item.changed
            ? "Identity changed. Confirm with this person before approving."
            : "Wants to join",
        ),
      );
      row.append(
        text,
        button(
          "Deny",
          () => execute({ type: "deny", key: item.key }),
          X,
          "icon",
        ),
        button(
          "Approve",
          () => execute({ type: "approve", key: item.key }),
          Check,
          "primary",
        ),
      );
      parent.append(row);
    }
  }
  function memberList(m: View) {
    const panel = el("section", "members");
    requests(m, panel);
    panel.append(el("h2", "", "Members (" + m.members.length + ")"));
    for (const member of m.members) {
      const row = el("div", "row");
      const name = label(m, member.key);
      const detail = el("div", "stretch");
      detail.append(el("strong", "", name));
      if (member.key === m.owner) detail.append(el("p", "", "Owner"));
      row.append(el("span", "avatar", name.slice(0, 1).toUpperCase()), detail);
      if (
        m.owner === m.self &&
        member.key !== m.self &&
        chat.mode === "group"
      ) {
        row.append(
          button(
            "Remove " + name,
            () => confirm({ type: "remove", key: member.key }),
            UserMinus,
            "icon danger",
          ),
        );
      }
      panel.append(row);
    }
    if (chat.mode === "group")
      panel.append(
        el(
          "p",
          "hint",
          "If someone leaves the WhatsApp group, the owner must also remove them here.",
        ),
      );
    panel.append(
      el(
        "p",
        "hint",
        "Names come from WhatsApp. SecureChat cannot verify who is behind a name.",
      ),
    );
    const controls = el("div", "actions");
    if (m.owner === m.self) {
      if (chat.mode === "group" && m.members.length < groupLimit)
        controls.append(
          button("Invite again", () => execute({ type: "invite" }), Plus),
        );
      if (m.members.length > 1)
        controls.append(
          button(
            "Update encryption keys",
            () => execute({ type: "rotate" }),
            RotateCw,
          ),
        );
    }
    controls.append(
      button(
        "End chat on this device",
        () => confirm({ type: "close" }),
        undefined,
        "danger",
      ),
    );
    panel.append(controls);
    if (keysUpdated) {
      const status = el("p", "hint", "Encryption keys updated.");
      status.setAttribute("role", "status");
      panel.append(status);
    }
    main.append(panel);
  }
  function center(
    title: string,
    description: string,
    ...actions: HTMLElement[]
  ) {
    const box = el("section", "center");
    const line = el("div", "actions");
    line.append(...actions);
    box.append(brand(), el("h2", "", title), el("p", "", description), line);
    main.append(box);
  }
  function draw(screen: Screen) {
    const { model: m, busy, error } = screen;
    if (details && previous?.model.epoch !== m.epoch) {
      keysUpdated = previous?.model.members.length === m.members.length;
    }
    const wasFocused = document.activeElement === input;
    const focusLabel = document.activeElement?.getAttribute("aria-label");
    const changed =
      previous?.model.stage !== m.stage || previous.model.room !== m.room;
    if (previous && previous.model.room !== m.room) {
      input.value = "";
      photo = undefined;
    }
    if (changed) {
      details = false;
      keysUpdated = false;
      ask = undefined;
      collapsed = false;
    }
    previous = screen;
    main.replaceChildren();
    const bar = m.stage === "idle" || collapsed;
    const mode = bar ? "bar" : "panel";
    if (lastMode !== mode) {
      port.postMessage({ mode });
      lastMode = mode;
    }
    main.className = mode;
    if (bar) {
      const fresh = m.stage === "idle";
      const caption = error
        ? "Try SecureChat again"
        : fresh
          ? "Start secure chat"
          : m.stage === "offered"
            ? "View invitation"
            : "Open secure chat";
      main.append(
        button(
          busy ? "Connecting..." : caption,
          () => {
            collapsed = false;
            if (fresh) execute({ type: "start" });
            else redraw();
          },
          LockKeyhole,
          "primary launcher",
        ),
      );
    } else {
      const header = el("header");
      const title = el("div", "stretch");
      const joined = m.stage === "joined";
      title.append(el("strong", "", "SecureChat"), el("p", "", chat.title));
      header.append(brand(), title);
      if (joined && !m.pending && !m.waiting) {
        const toggle = button(
          details ? "Back to chat" : "Members",
          () => {
            details = !details;
            keysUpdated = false;
            ask = undefined;
            redraw();
          },
          details ? ArrowLeft : Users,
          "icon count",
        );
        if (!details) toggle.append(String(m.members.length));
        header.append(toggle);
      }
      header.append(
        button(
          "Settings",
          () => void chrome.runtime.openOptionsPage(),
          Settings,
          "icon",
        ),
      );
      header.append(
        button(
          "Return to WhatsApp",
          () => {
            collapsed = true;
            redraw();
          },
          ChevronDown,
          "icon",
        ),
      );
      main.append(header);
      if (localError || error) {
        const banner = el("div", "banner", localError || error);
        banner.setAttribute("role", "alert");
        banner.prepend(icon(TriangleAlert));
        main.append(banner);
      }
      if (m.pending && !ask) {
        const unconfirmed = screen.outcome === "unconfirmed";
        const heading = unconfirmed
          ? m.setup
            ? "Waiting for a reply"
            : "Send unconfirmed"
          : "Delivery paused";
        const explanation = {
          unconfirmed: "Check WhatsApp before retrying to avoid sending twice.",
          draft:
            "WhatsApp has another draft. Save it elsewhere, then clear the message box.",
          button: "Wait for WhatsApp's Send button to appear, then retry.",
          editor: "Reopen this chat in WhatsApp and try again.",
          render: "Wait for WhatsApp to load the latest messages.",
          changed: "Return to the original chat before retrying.",
          conflict:
            "Scroll to the latest messages so SecureChat can identify this chat.",
          timeout: "Keep this chat open and try again.",
          read: "Refresh WhatsApp Web to reload your messages.",
          insert:
            "WhatsApp didn't accept the encrypted message. Reopen the chat.",
          invalid:
            "SecureChat can't send this message. Check for an extension update.",
          confirmed: "Your message is queued.",
        }[screen.outcome];
        const retry = button(
          "Retry",
          () => execute({ type: "retry" }),
          RotateCw,
          "primary",
        );
        if (m.setup) {
          center(
            heading,
            explanation,
            button("Cancel setup", () => confirm({ type: "close" })),
            retry,
          );
        } else {
          const status = el("footer", "row");
          status.setAttribute("role", "status");
          const detail = el("div", "stretch");
          detail.append(el("strong", "", heading), el("p", "", explanation));
          status.append(detail, retry);
          messages(m, status);
        }
      } else if (ask) {
        const cmd = ask;
        center(
          cmd.type === "remove"
            ? "Remove this member?"
            : m.setup
              ? "Cancel setup?"
              : "End on this device?",
          cmd.type === "remove"
            ? "They can keep past messages. New messages will use different keys."
            : m.setup
              ? "This stops setup on this device. It won't withdraw an invitation already sent."
              : "This deletes the chat history and keys in this browser. Other devices keep their copies.",
          button("Cancel", () => {
            ask = undefined;
            redraw();
          }),
          button(
            cmd.type === "remove"
              ? "Remove"
              : m.setup
                ? "Cancel setup"
                : "End chat",
            () => execute(cmd),
            undefined,
            "danger",
          ),
        );
      } else if (m.waiting || m.stage === "joining") {
        center(
          "Connecting",
          m.waiting
            ? "Waiting for the other person to connect."
            : chat.mode === "group"
              ? "Waiting for the group owner to approve your request."
              : "Waiting for the other person to finish setup.",
          button("Cancel", () => confirm({ type: "close" })),
          button(
            m.waiting ? "Resend setup" : "Resend request",
            () => execute({ type: "resend" }),
            RotateCw,
          ),
        );
      } else if (details) memberList(m);
      else if (m.invite) {
        center(
          m.invite.changed ? "Identity changed" : "Secure chat invitation",
          m.invite.changed
            ? "Confirm the change with " +
                m.invite.label +
                " outside WhatsApp before accepting."
            : m.invite.label +
                " invited you to a secure chat. SecureChat hasn't verified their identity.",
          button("Decline", () => execute({ type: "decline" })),
          button("Accept", () => execute({ type: "accept" }), Check, "primary"),
        );
      } else if (m.stage === "removed")
        center(
          "Access ended",
          "You are no longer a member of this secure chat.",
          button("Dismiss", () => execute({ type: "close" })),
        );
      else if (!joined || m.members.length < 2) {
        if (m.requests.length) memberList(m);
        else
          center(
            "Invitation sent",
            "Waiting for someone to accept.",
            button("Cancel", () => confirm({ type: "close" })),
          );
      } else {
        if (m.requests.length)
          main.append(
            button(
              m.requests.length === 1
                ? "1 pending request"
                : m.requests.length + " pending requests",
              () => {
                details = true;
                redraw();
              },
              Users,
              "request",
            ),
          );
        messages(m);
        if (wasFocused) input.focus();
      }
    }
    if (busy)
      for (const control of main.querySelectorAll("button"))
        control.setAttribute("disabled", "");
    input.readOnly = busy;
    if (!busy && focusLabel && document.activeElement === document.body) {
      Array.from(main.querySelectorAll("button"))
        .find((node) => node.getAttribute("aria-label") === focusLabel)
        ?.focus({ preventScroll: true });
    }
  }
}
