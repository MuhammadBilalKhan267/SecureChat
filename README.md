# SecureChat

SecureChat is a local Chromium extension for encrypted text and photos in existing WhatsApp Web conversations. Both sides need the extension. There is no SecureChat server, account, QR step or key entry.

**Experimental. Use disposable test data.** The browser tests use a simulated WhatsApp page. Live transport compatibility, resistance to active attacks and suitability for sensitive conversations have not been established. Read [Security and protocol](docs/security.md) before testing.

## Build and load

Use Node 24.14 or later in the 24.x line and npm. From the repository root, run

```sh
npm ci --ignore-scripts
npm run build
```

1. In Chromium, go to `chrome://extensions` and enable Developer mode.
2. Select **Load unpacked** and choose the generated `dist` directory. The manifest requires Chromium 128 or later.
3. Open or reload WhatsApp Web. Use a separate browser profile for each test account.
4. To restore an identity, open the extension toolbar action before starting or accepting a conversation.

Rebuild after changing source files. Reload the unpacked extension, then reload the WhatsApp tab. Back up your identity before removing the extension or clearing its data.

## Start a conversation

Open an existing conversation that has a visible message history. Only one person needs to select **Start secure chat**. The recipient opens the same chat and selects **Accept** or **Decline** on the verified invitation. Keep both Web tabs on that conversation until the secure composer appears. Setup messages are visible to other clients.

For direct chats, update both extensions before starting. After acceptance the recipient confirms the session automatically. The sender's composer unlocks when the recipient's confirmation or first authenticated message arrives.

In groups, each participant accepts the invitation and the creator approves each request. Check the names in **Members** before sending. The owner can invite again, rotate keys or remove a member. SecureChat supports up to 16 identities including the owner. The owner must remove departed WhatsApp members separately, before sending any more sensitive messages.

Type only in the SecureChat panel. Enter sends and Shift+Enter inserts a line break. Attach, paste or drop a JPEG, PNG or WebP into the secure composer. The extension resizes and re-encodes photos. Use ordinary WhatsApp only for content that can travel without the extra layer. Minimizing the secure panel returns to ordinary WhatsApp.

Other clients see encoded control traffic and ciphertext. Message timing, sizes and WhatsApp participants remain visible. Native WhatsApp search, reactions, replies, disappearing messages, deletion and edits do not manage the local SecureChat history.

## Recovery

- **No button**. Reload SecureChat in `chrome://extensions`, then refresh the WhatsApp Web tab. Open a conversation with a visible message. The launcher sits above the composer on the right. If SecureChat shows a status instead, report only that short message. Keep page source and browser storage private.
- **Chat ID or account warning**. The extension cannot safely associate this view with a local session. Reopen the conversation. On layouts with standalone message IDs, the adapter recognizes English contact and group info labels and needs at least one previously associated message to recover a session. Load recent history if an existing session looks new. Never test encryption by typing secrets in the native editor.
- **Waiting for a reply** or **Send unconfirmed**. SecureChat could not read back the full outgoing message. Check WhatsApp before retrying. If the invitation already appears there, have the recipient open the conversation and accept. Keep the setup messages in view and expand any collapsed SecureChat text. The extension rechecks visible outgoing copies without resending them.
- **Delivery paused**. If the WhatsApp editor still contains the queued `SC1.` draft, leave it in place. Do not send it manually. If there is no outgoing copy, reopen SecureChat in the same conversation and select **Retry**. SecureChat reuses the draft only if it matches the queued frame. Preserve any unrelated draft before clearing the editor. A late matching WhatsApp message releases the next queued part automatically.
- **Connecting**. Keep both chats open and load the recent setup messages. If the sender still sees **Invitation sent** after acceptance, the recipient can select **Resend request**. If the sender sees **Resend setup**, use it once and wait for the automatic reply. This keeps the original session.
- **Older build stuck after acceptance**. Reload the extension and the WhatsApp tab on both devices. Scroll through the original setup messages on the recipient's device. If the sender already has a composer and the recipient still cannot join, the older sender may no longer have the setup message to resend. Only if you can discard this local session, cancel on the recipient and choose **Members > End locally** on the sender, then start once and accept again. Ending locally erases that device's SecureChat history and session keys.
- **Both people pressed Start**. In a direct chat, the earlier signed invitation takes priority during initial setup. One person should see **Accept**. If the two devices are still stuck in initial setup, cancel setup on both devices and have only one person start again. Canceling setup leaves existing WhatsApp messages in place.
- **Identity changed**. Stop if the change was unexpected. Confirm independently who controls the account before approving a new identity. A malicious first exchange can defeat automatic trust.
- **Missing updates**. Load older rows in ordinary WhatsApp and reopen the panel. If the necessary messages have expired or the session cannot recover, coordinate a new session. Each device must end the old conversation locally. This erases its local chat history and session state. The owner should issue a fresh invitation.
- **New profile**. Use the toolbar action to download an encrypted identity backup. Store the file and a long, unique passphrase separately. Restore only into an empty profile. Start new sessions and retire the old profile. A lost passphrase or deleted local history cannot be recovered.

## Verify changes

```sh
npm run lint
npm run check
npm test
npx --no-install playwright install chromium --no-shell
npm run e2e
npm audit --audit-level=high
```

The browser tests use disposable Chromium profiles. Playwright intercepts the WhatsApp URL with [a local fixture](tests/whatsapp.html), allows extension resources and aborts other routed requests. No login is required. Screenshots go to `test-results`. [CI](.github/workflows/ci.yml) runs the checks on Linux. It does not publish the extension.

## Code map

| Location | Responsibility |
| --- | --- |
| [src/content](src/content) | WhatsApp selectors, conversation reads, composer writes and frame lifetime |
| [src/worker.ts](src/worker.ts) | Bind a frame to the isolated content script and open settings |
| [src/protocol](src/protocol) | MLS, invitations, membership policy, media validation and frame assembly |
| [src/storage](src/storage) | IndexedDB transactions, local encryption and identity backup |
| [src/ui](src/ui) | Conversation commands, rendering, photo conversion and settings |
| [public](public) | MV3 manifest, HTML, styles and visual assets |
| [scripts/build.mjs](scripts/build.mjs) | Bundle local code, check imports and collect third-party notices |
| [tests](tests) | Protocol, persistence and Chromium integration tests |
