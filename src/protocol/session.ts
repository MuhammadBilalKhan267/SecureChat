import {
  clientStateDecoder,
  clientStateEncoder,
  createGroup,
  createCommit,
  createApplicationMessage,
  defaultCapabilities,
  defaultCredentialTypes,
  defaultKeyPackageEqualityConfig,
  defaultLifetimeConfig,
  defaultPaddingConfig,
  defaultProposalTypes,
  encode,
  generateKeyPackageWithKey,
  getCiphersuiteImpl,
  getGroupMembers,
  getLeafNodeAt,
  getOwnLeafNode,
  joinGroup,
  keyPackageDecoder,
  keyPackageEncoder,
  mlsMessageEncoder,
  mlsMessageDecoder,
  privateKeyPackageDecoder,
  privateKeyPackageEncoder,
  processKeyPackage,
  processMessage,
  wireformats,
  type ClientState,
  type CredentialWithKey,
  type MlsContext,
  type Proposal,
} from "ts-mls";
import { b64, bytes, ensure, hash, unpack, utf8 } from "./codec.ts";

const suite = getCiphersuiteImpl("MLS_256_XWING_AES256GCM_SHA256_MLDSA65");
export type Identity = { secret: string; publicKey: string };
export type Ticket = { request: string; privateKeys: string };
export type Mode = "direct" | "group";
export const groupLimit = 16;

export async function identity(): Promise<Identity> {
  const pair = await (await suite).signature.keygen();
  return { secret: b64(pair.signKey), publicKey: b64(pair.publicKey) };
}

export async function sign(id: Identity, value: string) {
  return b64(
    await (await suite).signature.sign(bytes(id.secret), utf8.encode(value)),
  );
}

export async function verify(key: string, value: string, signature: string) {
  ensure(
    await (
      await suite
    ).signature.verify(bytes(key), utf8.encode(value), bytes(signature)),
  );
}

// A credential binds one signing key to one invitation. WhatsApp labels have no role in MLS.
function credentialId(room: string, key: Uint8Array) {
  return utf8.encode("sc1/" + room + "/" + hash(key));
}

function valid(
  room: string,
  { credential, signaturePublicKey }: CredentialWithKey,
) {
  return (
    "identity" in credential &&
    credential.credentialType === defaultCredentialTypes.basic &&
    b64(credential.identity) === b64(credentialId(room, signaturePublicKey))
  );
}

async function context(room: string): Promise<MlsContext> {
  return {
    cipherSuite: await suite,
    authService: {
      batchSize: groupLimit,
      async validateCredentialBatch(batches) {
        for (const item of batches.flat()) {
          if (
            !valid(room, item) ||
            (item.oldCredential &&
              hash(item.oldCredential.signaturePublicKey) !==
                hash(item.signaturePublicKey))
          ) {
            return { kind: "error", error: "Credential mismatch" };
          }
        }
        return { kind: "ok" };
      },
    },
    clientConfig: {
      keyRetentionConfig: {
        retainKeysForEpochs: 0,
        retainKeysForGenerations: 32,
        maximumForwardRatchetSteps: 128,
      },
      keyPackageEqualityConfig: defaultKeyPackageEqualityConfig,
      lifetimeConfig: defaultLifetimeConfig,
      paddingConfig: defaultPaddingConfig,
    },
  };
}

async function issue(room: string, id: Identity) {
  const publicKey = bytes(id.publicKey);
  const cipherSuite = await suite;
  return generateKeyPackageWithKey({
    cipherSuite,
    signatureKeyPair: { signKey: bytes(id.secret), publicKey },
    credential: {
      credentialType: defaultCredentialTypes.basic,
      identity: credentialId(room, publicKey),
    },
    capabilities: { ...defaultCapabilities(), ciphersuites: [cipherSuite.id] },
  });
}

export async function ticket(room: string, id: Identity): Promise<Ticket> {
  const pair = await issue(room, id);
  return {
    request: b64(encode(keyPackageEncoder, pair.publicPackage)),
    privateKeys: b64(encode(privateKeyPackageEncoder, pair.privatePackage)),
  };
}

export function requestKey(request: string) {
  return hash(unpack(keyPackageDecoder, request).leafNode.signaturePublicKey);
}

export type Session = {
  room: string;
  mode: Mode;
  owner: string;
  state: string;
};
export function read(s: Session) {
  const state = unpack(clientStateDecoder, s.state);
  ensure(b64(state.groupContext.groupId) === s.room);
  return state;
}

function update(s: Omit<Session, "state">, state: ClientState): Session {
  const members = getGroupMembers(state);
  ensure(
    state.groupActiveState.kind === "active" &&
      b64(state.groupContext.groupId) === s.room,
  );
  ensure(hash(getLeafNodeAt(state, 0).signaturePublicKey) === s.owner);
  ensure(members.length <= (s.mode === "direct" ? 2 : groupLimit));
  ensure(members.every((leaf) => valid(s.room, leaf)));
  ensure(
    new Set(members.map((leaf) => hash(leaf.signaturePublicKey))).size ===
      members.length,
  );
  return { ...s, state: b64(encode(clientStateEncoder, state)) };
}

export function roster(s: Session) {
  return read(s).ratchetTree.flatMap((node, index) =>
    node && "leaf" in node
      ? [{ index: index / 2, key: hash(node.leaf.signaturePublicKey) }]
      : [],
  );
}

export async function start(room: string, id: Identity, mode: Mode) {
  const pair = await issue(room, id);
  const state = await createGroup({
    context: await context(room),
    groupId: bytes(room),
    keyPackage: pair.publicPackage,
    privateKeyPackage: pair.privatePackage,
  });
  return update({ room, mode, owner: hash(bytes(id.publicKey)) }, state);
}

export async function enter(
  invite: Omit<Session, "state">,
  local: Ticket,
  welcome: string,
) {
  const msg = unpack(mlsMessageDecoder, welcome);
  ensure(
    msg.wireformat === wireformats.mls_welcome &&
      msg.welcome.cipherSuite === (await suite).id,
  );
  const state = await joinGroup({
    context: await context(invite.room),
    welcome: msg.welcome,
    keyPackage: unpack(keyPackageDecoder, local.request),
    privateKeys: unpack(privateKeyPackageDecoder, local.privateKeys),
  });
  ensure(
    hash(getOwnLeafNode(state).signaturePublicKey) ===
      requestKey(local.request),
  );
  return update(
    { room: invite.room, mode: invite.mode, owner: invite.owner },
    state,
  );
}

export async function checkRequest(s: Session, request: string) {
  const keyPackage = unpack(keyPackageDecoder, request);
  ensure(
    keyPackage.cipherSuite === (await suite).id &&
      valid(s.room, keyPackage.leafNode),
  );
  return processKeyPackage({
    context: await context(s.room),
    state: read(s),
    keyPackage,
  });
}

type Change = { add: string } | { remove: number } | { rotate: true };
export async function change(s: Session, action: Change) {
  const state = read(s);
  ensure(hash(getOwnLeafNode(state).signaturePublicKey) === s.owner);
  const extraProposals: Proposal[] = [];
  if ("add" in action) {
    ensure(
      getGroupMembers(state).length < (s.mode === "direct" ? 2 : groupLimit),
    );
    extraProposals.push(await checkRequest(s, action.add));
  } else if ("remove" in action) {
    ensure(
      s.mode === "group" &&
        action.remove > 0 &&
        Number.isInteger(action.remove),
    );
    extraProposals.push({
      proposalType: defaultProposalTypes.remove,
      remove: { removed: action.remove },
    });
  }
  const result = await createCommit({
    context: await context(s.room),
    state,
    extraProposals,
    ratchetTreeExtension: true,
    wireAsPublicMessage: false,
  });
  const welcome = result.welcome
    ? b64(encode(mlsMessageEncoder, result.welcome))
    : null;
  return {
    session: update(s, result.newState),
    commit: b64(encode(mlsMessageEncoder, result.commit)),
    welcome,
  };
}

export async function seal(s: Session, data: Uint8Array) {
  const state = read(s);
  ensure(getGroupMembers(state).length > 1);
  const result = await createApplicationMessage({
    context: await context(s.room),
    state,
    message: data,
  });
  return {
    session: update(s, result.newState),
    packet: b64(encode(mlsMessageEncoder, result.message)),
  };
}

export async function open(s: Session, packet: string) {
  const message = unpack(mlsMessageDecoder, packet);
  const state = read(s);
  ensure(
    message.wireformat === wireformats.mls_private_message &&
      message.privateMessage.epoch === state.groupContext.epoch,
  );
  const result = await processMessage({
    context: await context(s.room),
    state,
    message,
    callback: (incoming) => {
      if (
        incoming.kind !== "commit" ||
        incoming.senderLeafIndex !== 0 ||
        incoming.proposals.length > 1
      )
        return "reject";
      return incoming.proposals.every(
        ({ proposal }) =>
          s.mode === "group" &&
          ("add" in proposal ||
            ("remove" in proposal && proposal.remove.removed !== 0)),
      )
        ? "accept"
        : "reject";
    },
  });
  if (result.kind === "applicationMessage") {
    const sender = hash(
      getLeafNodeAt(state, result.senderLeafIndex).signaturePublicKey,
    );
    return {
      kind: "data" as const,
      session: update(s, result.newState),
      data: result.message,
      sender,
    };
  }
  ensure(result.actionTaken === "accept" && result.senderLeafIndex === 0);
  if (result.newState.groupActiveState.kind === "removedFromGroup")
    return { kind: "removed" as const };
  return { kind: "change" as const, session: update(s, result.newState) };
}
