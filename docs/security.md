# Security and protocol

This document describes the experimental SC1 format and the security boundary of the unpacked build. Do not use it as a production assurance statement.

## Trust boundaries

The protected path starts at the extension composer and ends at the recipient's extension frame. Both the composer and message history render in the DOM of a separate extension origin. An isolated content script alone would still share the page DOM. See [Chrome content scripts](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts) and [messaging security](https://developer.chrome.com/docs/extensions/develop/concepts/messaging).

Only the chat HTML is web-accessible, restricted to WhatsApp Web. A service worker registers a random single-use value from the top-level content script. The embedded frame validates that value for the same tab before accepting a transferred MessagePort. The page supplies untrusted message rows, routing hints and labels. The script receives encoded frames and display mode changes. No private keys or decrypted content cross that port. The manifest restricts scripts to the bundle and grants no general browsing or network permissions.

WhatsApp controls the page. It could hide or replace the panel, capture input through a counterfeit composer, change routes or suppress updates. The controls cannot guarantee secrecy against malicious hosting, browser compromise, other powerful extensions, screen capture, clipboard access, unsafe keyboards or malicious recipients. Minimized panels, disabled extensions and ordinary clients leave the native composer available. This design adds protection only to messages entered in SecureChat.

## Key agreement

Both direct and group conversations use the [MLS protocol](https://www.rfc-editor.org/rfc/rfc9420.html) via [ts-mls](https://github.com/LukaJCB/ts-mls). The selected private-use suite is `MLS_256_XWING_AES256GCM_SHA256_MLDSA65` (0xf017). It combines X25519 and ML-KEM-768 for key establishment, ML-DSA-65 for signatures, HKDF-SHA-256 for derivation and AES-256-GCM for encryption. The application offers no classical downgrade. Implementations of the same draft may use different identifiers or encodings.

[NIST FIPS 203](https://csrc.nist.gov/pubs/fips/203/final) and [FIPS 204](https://csrc.nist.gov/pubs/fips/204/final) standardize ML-KEM and ML-DSA. The [post-quantum MLS suites](https://datatracker.ietf.org/doc/draft-ietf-mls-pq-ciphersuites/) and [X-Wing](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/) are separate work. Their use gives no guarantee against future cryptanalysis, side channels or implementation bugs. The MLS library discloses that it lacks a formal security audit. The SC1 invitation, admission, transport and persistence rules also need independent review.

Each profile uses a signing identity. A new room has a random 32-byte ID. Its MLS basic credential binds that room to the SHA-256 digest of the member's signing key. Public signing keys permit correlation across invitations.

## Local conversation lookup

When WhatsApp embeds an address in each row, the adapter uses the account and consistent conversation address. In layouts with standalone message IDs, it checks the matching `conv-msg-` marker and English contact or group info control. It stores a random local address and up to 320 hashed message IDs per conversation in an encrypted account and mode index. Overlap with one known conversation selects its address. Conflicting matches block the frame. The adapter checks for overlap again before submitting a frame.

Titles never select keys. No overlap can create a fresh, unpinned record even for a previously visited chat. Message IDs, sender labels and account hints are untrusted. Group rows without participant IDs use display labels for request handling, so duplicate or changing names can affect attribution and continuity. An active page can replay routing hints. MLS authenticates its own participants and messages independently of these hints.

## Invitation and membership

1. The creator signs the protocol label, invitation type, mode, room, creation time and public key. The invitation expires after seven days. Receivers allow five minutes of future clock skew.
2. If two direct invitations cross before either has a member or pending approval, the earlier signed creation time wins. The lower room ID breaks ties. The client that yields still requires explicit acceptance. This ordering resolves collisions and does not establish identity. The accepting client generates a fresh signed MLS KeyPackage for that room. It retains the private half until the Welcome is processed or the invitation is abandoned.
3. The creator checks the package and room credential. Direct chats accept the first valid response automatically unless a saved pin differs. Groups require owner approval. First use has no independent identity check. A substituted identity or relayed invitation can misbind a chat.
4. The creator commits the addition locally. Groups receive the MLS commit for existing members and the Welcome for the joiner. In a new direct chat, there are no other existing members, so the creator sends just the Welcome. The joining client checks the room, its own key and the creator at leaf zero. The public outer routing fields are hints. MLS authenticates the inner content.
5. The owner serializes changes. Clients reject other committers, standalone proposals, public traffic in place of private MLS messages, owner removal, unsupported proposal sets and oversize groups. The roster counts SecureChat identities. It does not attest to a person's name, phone number or current WhatsApp membership.

For the direct Welcome packet, the joiner sends an MLS application message containing a single zero byte. The owner blocks sending and rotation until it authenticates this confirmation or valid user content from the admitted key. Neither a local roster entry nor an outgoing WhatsApp row proves the joiner is ready. Group admissions do not wait for this confirmation. New direct setups require both clients to support the Welcome packet. The joiner can still process an older combined commit and Welcome.

The owner retains the encrypted Welcome while waiting. **Resend setup** includes that Welcome and a fresh MLS application message containing byte 1. A recipient who already joined responds again only to a fresh authenticated owner request while awaiting the owner's first message or update. Neither control byte is valid user JSON. **Resend request** reuses the pending public KeyPackage with a new outer identifier. These explicit resends differ from **Retry**, which uses the exact queued frame.

The extension pins observed peer keys on admission. Group owners pin admitted members. Joining members pin the owner and rely on its admission decisions for others. Display labels come from WhatsApp and may be ambiguous or forged. Do not admit an unidentified person. There is no server directory, key transparency, cross-device synchronization or owner failover.

An MLS application message consumes a new generation. Additions, removals and explicit owner rotations advance the epoch. Before the owner's next send after 100 owner sends or seven days, the owner issues a rotation. No background timer forces inactive clients to rotate. The current policy accepts only the current epoch, retains up to 32 skipped generations and limits forward steps to 128. A removal excludes the removed device from the new epoch. Out-of-date senders can still use older keys until they process the change. A removed device can retain old messages. A compromised signing identity requires replacement and new sessions.

## Transport and recovery

[Transport](../src/protocol/transport.ts) bounds packets and validates schema and encoding. Frames carry a prefix, digest, zero-based index, count and base64 slice. The digest detects incomplete or mixed parts. It cannot authenticate an attacker-controlled payload. Application data must pass MLS authentication and [content validation](../src/protocol/content.ts) before display. The private message includes text and optional re-encoded VP8 photo bytes. It carries no original filename. The receiving browser still decodes potentially hostile image data.

The DOM adapter considers the latest 160 rendered rows, capped at three million input characters. It expands recognized collapsed SC1 captions. A packet can span nine frames of 44,000 payload characters each. The open chat retains up to 160 incoming SC1 rows or three million characters in memory across scans. Scrolling can recover earlier parts before eviction. Leaving the chat clears this cache. Virtualization, truncation, filtering, deletion or reordered commits can still prevent recovery.

The controller locks per extension origin with Web Locks, persists the updated state and exact outgoing frames atomically, then hands frames to the adapter. A matching outgoing row acknowledges local submission only. Direct setup confirmation does not provide delivery receipts for user messages. The adapter refuses to replace unrelated drafts and checks the destination again before clicking Send. DOM changes can still race the click. Retry uses queued bytes. A missing echo can cause duplicates. Restoring snapshots of the browser profile can roll back ratchet state and cause key reuse. Never clone a live profile.

The adapter waits for one empty editor or the exact queued draft. For Lexical it first dispatches a paste event containing just the encoded frame, without accessing the system clipboard. It retries insertion only into an empty editor. After focus and again after the draft settles, the adapter checks the original destination. Missing header text or message IDs can pause preparation within its 4.5-second limit. Standalone IDs must overlap the original rows again before the adapter writes or clicks. It checks the exact draft across two polls and requires one enabled Send control. After clicking, the adapter waits for an exact outgoing copy. It does not click again on timeout.

The controller reconciles visible outgoing frames in queue order, including after reload. A late match resumes the rest of the queue. The reader joins split text nodes and ignores display whitespace and direction marks before matching complete frames. A validated KeyPackage bound to the initial invitation can advance the creator's setup even if the invitation echo never appeared. A valid Welcome for the recipient's pending package can likewise complete joining. Authenticated direct setup replies can supersede missing setup echoes. Ordinary messages and later membership changes still require an outgoing match. Canceling an unanswered setup discards only the local setup state and its queued frames.

## Storage and backups

IndexedDB holds a non-extractable AES-256-GCM key and encrypted records with random 96-bit IVs and record names as associated data. Storing the key alongside ciphertext leaves the system vulnerable to profile compromise. JavaScript provides no guarantee of memory erasure. The encrypted chat cache holds up to 100 entries or one million combined text and encoded image characters. The UI timestamps local receipt or submission. Deleting WhatsApp messages does not erase this cache. End locally drops the chat session and history while retaining pins and replay metadata.

The SCB1 file has a four-byte version, 16-byte random salt, 12-byte IV and AES-256-GCM ciphertext including the tag. Authenticate the entire header. Derive 32 bytes with Argon2id at 64 MiB, three passes and four lanes, following the lower-memory profile in [RFC 9106](https://www.rfc-editor.org/rfc/rfc9106.html#section-4). The version fixes the cost. Files cannot request arbitrary work factors. Import checks file size, authentication, strict schema and signing key consistency before adding the profile. An existing identity cannot be replaced. Export excludes live sessions, queued frames and history. A backup can impersonate its owner if decrypted, and old backups can restore outdated trust decisions.

## Release checks

Before broad distribution, the maintainers need evidence for the following items.

- Independently review the library version, suite identifiers, key validation, signature domains, first-contact relay risks, group transitions, persistence and recovery. Track changes in the cited drafts and upstream advisories. Require an explicit migration for incompatible formats.
- Validate with authorized test accounts on supported Chromium and WhatsApp versions. Exercise real message IDs, collapsed rows, rich-text formatting, chat switches, drafts, long frames, reordering, mobile display and loss of connectivity. Confirm no plaintext in WhatsApp inputs, uploads or page-visible previews.
- Review current platform terms, store privacy disclosures and distribution requirements. Verify permissions and bundled code against [Chrome extension security guidance](https://developer.chrome.com/docs/extensions/develop/security-privacy/stay-secure). Establish vulnerability reporting and a tested rollback procedure before deployment.
- Verify keyboard, contrast, focus, screen-reader behavior and localized layouts. The UI uses a primary action hierarchy informed by [Fluent 2](https://fluent2.microsoft.design/components/ios/core/button/usage) and target sizing informed by [WCAG 2.2](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html).
