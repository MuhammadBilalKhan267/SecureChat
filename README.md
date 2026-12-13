# SecureChat

SecureChat adds a second layer of encryption to text and photos in WhatsApp Web. Each participant needs the extension. On a phone or in a browser without SecureChat, the same messages appear as encoded text.

**Use the SecureChat panel for encrypted messages.** The regular WhatsApp message box does not add this extra protection.

SecureChat is experimental. Avoid sensitive conversations until it has been independently reviewed. See [How SecureChat works](docs/security.md) for details about identity, encryption and local history.

## Install

Use Chrome or Edge 128 or later on a computer. Use a separate browser profile for each WhatsApp account.

<details>
<summary>Starting with the source files instead of an extension folder?</summary>

Install Node.js 24.14 or later in the 24.x series. Open a terminal in the folder containing `package.json` and run:

```sh
npm ci --ignore-scripts
npm run build
```

This creates the `dist` folder for the next step.

</details>

1. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge.
2. Turn on **Developer mode**, select **Load unpacked** and choose the `dist` folder.
3. Open or refresh [WhatsApp Web](https://web.whatsapp.com/).

**Moving to a new browser?** [Restore your identity](#back-up-or-restore-your-identity) before starting or accepting a chat.

## Start a chat

1. Open an existing WhatsApp conversation with at least one visible message.
2. One person selects **Start secure chat**. Everyone else opens the same conversation and selects **Accept**.
3. Keep the chat open until the SecureChat message box appears. In a group, the person who started the chat must first approve each request.

Accept only invitations you expect. SecureChat remembers contacts after the first connection but cannot verify who sent the first invitation. If an identity changes, confirm it with the person outside WhatsApp before continuing.

## Send messages and photos

Type in the SecureChat panel. Press **Enter** to send or **Shift+Enter** for a new line. To send a photo, select **Attach photo**, paste it or drop it into the message box. SecureChat accepts JPEG, PNG and WebP images up to 12 MB and 40 megapixels. It compresses photos before encrypting them.

Select **Return to WhatsApp** to minimize the panel. Select **Open secure chat** to return.

## Manage a group

A secure chat supports up to 16 members, including the owner. Select **Members** to see who has access. The owner can approve requests, invite people again, update encryption keys and remove members.

**Removing someone from WhatsApp does not remove them from SecureChat.** The owner must remove them under **Members** as well. A removed member may keep earlier messages.

## Back up or restore your identity

Open **Settings** in SecureChat or select the extension in the browser toolbar.

- **Back up:** Choose a unique passphrase of at least 16 characters and select **Download backup**. Store the file and passphrase separately.
- **Restore:** In a browser profile without a SecureChat identity, choose the `.scbackup` file, enter the passphrase and select **Restore identity**. Refresh WhatsApp Web and start new secure chats.

The backup does not include messages, photos or active chats. SecureChat cannot recover your passphrase.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| SecureChat asks you to reload | On the browser's extensions page, select **Reload** on the SecureChat entry. Refresh WhatsApp Web. Do not uninstall the extension or clear its data. |
| The chat is missing or shows **Start secure chat** again | Scroll to recent encrypted messages in WhatsApp. Reopen the chat before starting a new one. Some layouts require WhatsApp Web to be set to English. |
| Setup stays on **Connecting** | Keep the conversation open on both devices. In a group, check for a pending request. In a direct chat, select **Resend request** or **Resend setup** if available. |
| Delivery is paused or unconfirmed | Check WhatsApp for an outgoing copy. If it is already there, do not resend. Otherwise, leave the encoded draft in place and select **Retry**. Save any unrelated draft before clearing it. |
| A message or photo is missing | Scroll back in WhatsApp to load earlier messages. A photo may need several parts. Missing or deleted parts can prevent recovery. |
