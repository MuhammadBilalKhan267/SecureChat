export const selectors = {
  conversation: "#main",
  header: "header",
  title:
    '[data-testid="conversation-info-header-chat-title"], span[title][dir="auto"], span[title]',
  footer: "footer",
  composer: '[contenteditable="true"][role="textbox"]',
  send: '[data-icon="send"], [data-icon="wds-ic-send-filled"], [data-testid="send"]',
  button: 'button, [role="button"]',
  row: "[data-id]",
  body: 'span.selectable-text, [data-testid="selectable-text"], [data-testid="msg-text"]',
  expand: '[data-testid="caption-read-more-button"]',
  metadata: "[data-pre-plain-text]",
  quoted:
    '[data-testid="quoted-message"], [data-testid="quoted-msg"], [data-testid="quoted-msg-container"]',
} as const;
