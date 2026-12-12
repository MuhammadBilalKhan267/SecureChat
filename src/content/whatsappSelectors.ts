export const selectors = {
  conversation: "#main",
  header: "header",
  info: '[data-testid="conversation-info-header-button"]',
  messages: '[data-testid="conversation-panel-messages"]',
  outgoing:
    '[data-testid="tail-out"], [data-icon="tail-out"], .message-out, [aria-label="You:" i], [aria-label="You" i], [data-testid="msg-meta"] :is([data-icon="msg-check"], [data-icon="msg-dblcheck"], [data-icon="msg-time"])',
  incoming: '[data-testid="tail-in"], [data-icon="tail-in"], .message-in',
  sender: '[data-testid="msg-container"] span[aria-label]:not([aria-hidden])',
  title:
    '[data-testid="conversation-info-header-chat-title"], span[title][dir="auto"], span[title]',
  footer: "footer",
  composer: '[contenteditable="true"][role="textbox"]',
  lexical: '[data-lexical-editor="true"]',
  embeddedDraft: 'img, video, [contenteditable="false"]',
  unavailable:
    ':disabled, [aria-disabled="true"], [aria-hidden="true"], [inert]',
  send: '[data-icon="send"], [data-icon="wds-ic-send-filled"], [data-testid="send"], [data-testid="compose-btn-send"], :is(button, [role="button"]):is([aria-label="Send" i], [aria-label="Send message" i])',
  button: 'button, [role="button"]',
  row: "[data-id]",
  body: 'span.selectable-text, [data-testid="selectable-text"], [data-testid="msg-text"]',
  expand:
    '[data-testid="caption-read-more-button"], [data-testid="read-more"], [data-testid="read-more-button"]',
  readMore: 'button, [role="button"]',
  decorations:
    '[aria-hidden="true"], [data-testid="msg-meta"], [data-testid="msg-time"]',
  metadata: "[data-pre-plain-text]",
  quoted:
    '[data-testid="quoted-message"], [data-testid="quoted-msg"], [data-testid="quoted-msg-container"]',
} as const;
