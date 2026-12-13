# How SecureChat works

SecureChat runs in your browser. It uses WhatsApp Web to exchange invitations, setup messages and encrypted content. There is no separate SecureChat account or server.

## Sending and reading messages

1. You write a message or choose a photo in the SecureChat panel. The panel is separate from the WhatsApp message box.
2. SecureChat encrypts the content locally and puts the encoded result in the WhatsApp message box. It checks the conversation again before sending. It won't replace an unrelated draft.
3. When the recipient opens the conversation, SecureChat reads the encoded messages that WhatsApp loads. It checks and decrypts them in the recipient's browser, then displays them in the panel.

Photos are compressed and converted to WebP before encryption. The original filename and photo metadata are not included. A photo can travel as several messages. The recipient needs all the parts to open it.

When SecureChat finds a matching outgoing message in WhatsApp, it marks the send as complete. This does not confirm that anyone received or read it.

## Who can read a chat?

Each browser profile has its own SecureChat identity. When someone accepts an invitation, the extensions exchange public keys and establish the chat automatically. Invitations expire after seven days.

**The first connection does not prove who the other person is.** SecureChat remembers the identity it first accepts. A different identity can mean a contact changed browsers or someone else answered the invitation. Confirm unexpected changes through another channel before accepting.

In a group, the owner decides who joins. Other members rely on those decisions. Names come from WhatsApp and may not be unique. Check **Members** before sharing anything with the group.

## How keys change

SecureChat uses Messaging Layer Security (MLS) for both direct and group chats. Each message uses a new encryption key. Adding or removing a member changes the chat keys. New members cannot use those keys to read earlier messages.

The owner can select **Update encryption keys** in **Members**. After the owner sends 100 messages or seven days pass, SecureChat updates the keys before the owner's next message. An idle chat does not update on a timer.

Removing a member only protects messages sent with the new keys. A device that has not received the change can still send with the old keys. Removing someone from the WhatsApp group alone does not change SecureChat access.

## What stays on this device?

SecureChat stores its keys, pending messages and recent chat history in encrypted browser storage. It keeps up to 100 messages per chat. Photos and long messages can reduce that number. History does not sync across devices.

Deleting a message in WhatsApp or turning on disappearing messages does not erase the SecureChat copy. **Members > End chat on this device** deletes this browser's history and keys for the chat. It does not delete other people's copies or your SecureChat identity.

An [identity backup](../README.md#back-up-or-restore-your-identity) contains your identity and saved contact key information. It cannot restore past conversations. Anyone with the file and passphrase can impersonate you.

## What remains visible?

WhatsApp still sees which accounts participate, when messages are sent and how large they are. Setup messages contain public information that can link invitations from the same SecureChat identity.

SecureChat cannot protect against a compromised browser, a counterfeit message box, screen capture or a recipient who shares a copy. The regular WhatsApp message box does not apply SecureChat encryption.
