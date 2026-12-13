import { buildId, matchesBuild } from "./build.ts";

const tokens = new Map<number, string>();
const origin = "https://web.whatsapp.com";
chrome.action.onClicked.addListener(() => {
  void chrome.runtime.openOptionsPage();
});
chrome.tabs.onRemoved.addListener((tab) => {
  tokens.delete(tab);
});

// The page can create arbitrary MessageChannels. Bind the port offered to the
// frame to a one-use value registered by our isolated top-level script.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const tab = sender.tab?.id;
  if (
    tab === undefined ||
    sender.id !== chrome.runtime.id ||
    typeof message?.token !== "string" ||
    message.token.length !== 36
  )
    return;
  if (
    sender.frameId === 0 &&
    sender.origin === origin &&
    message.type === "register"
  ) {
    if (!matchesBuild(message.build)) {
      respond(false);
      return;
    }
    tokens.set(tab, message.token);
    respond(buildId);
  } else if (
    sender.frameId !== 0 &&
    sender.url === chrome.runtime.getURL("chat.html") &&
    message.type === "verify"
  ) {
    const ok = tokens.get(tab) === message.token;
    if (ok) tokens.delete(tab);
    respond(ok && matchesBuild(message.build) ? buildId : false);
  }
});
