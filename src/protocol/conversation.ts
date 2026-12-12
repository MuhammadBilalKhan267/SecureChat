import { bytes, ensure, hash, utf8 } from "./codec.ts";
import { deserialize, serialize, type Content } from "./content.ts";
import {
  change,
  checkRequest,
  enter,
  groupLimit,
  open,
  read,
  requestKey,
  roster,
  seal,
  start,
  ticket,
  type Mode,
  type Session,
  type Ticket,
} from "./session.ts";
import {
  renew,
  frames,
  invitation,
  lifetime,
  verifyInvitation,
  type Incoming,
  type Invite,
  type Packet,
} from "./transport.ts";
import type { Profile } from "../storage/vault.ts";

export type Chat = { address: string; mode: Mode; title: string };
type Offer = { invite: Invite; author: string; label: string; key: string };
type Candidate = {
  request: string;
  author: string;
  key: string;
  label: string;
};
type Stage =
  | { kind: "idle" }
  | { kind: "offered"; offer: Offer }
  | { kind: "joining"; offer: Offer; ticket: Ticket }
  | { kind: "joined"; session: Session; invite: Invite }
  | { kind: "removed" };
type Entry = { sender: string; time: number; content: Content };

export type Conversation = {
  stage: Stage;
  labels: Record<string, string>;
  requests: Candidate[];
  entries: Entry[];
  seen: string[];
  declined: string[];
  outbox: string[];
  lastRotation: number;
  sent: number;
};

export function initial(): Conversation {
  return {
    stage: { kind: "idle" },
    labels: {},
    requests: [],
    entries: [],
    seen: [],
    declined: [],
    outbox: [],
    lastRotation: 0,
    sent: 0,
  };
}
export type Command =
  | { type: "start" | "accept" | "decline" | "rotate" | "close" | "invite" }
  | { type: "approve" | "deny" | "remove"; key: string }
  | { type: "send"; content: Content };

export function myKey(profile: Profile) {
  return hash(bytes(profile.id.publicKey));
}
export function pinKey(chat: Chat, author: string) {
  return hash(
    utf8.encode(
      JSON.stringify([chat.address, chat.mode === "direct" ? "peer" : author]),
    ),
  );
}
export function pinChanged(
  profile: Profile,
  chat: Chat,
  peer: Offer | Candidate,
) {
  const pin = profile.pins[pinKey(chat, peer.author)];
  return !!pin && pin !== peer.key;
}
function pin(
  state: Conversation,
  profile: Profile,
  chat: Chat,
  peer: Offer | Candidate,
) {
  profile.pins[pinKey(chat, peer.author)] = peer.key;
  state.labels[peer.key] = peer.label;
}
function append(state: Conversation, entry: Entry) {
  state.entries.push(entry);
  let characters = 0;
  for (let i = state.entries.length - 1; i >= 0; i--) {
    const content = state.entries[i]!.content;
    characters += content.text.length + (content.image?.length ?? 0);
    if (characters > 1000000 || state.entries.length - i > 100) {
      state.entries.splice(0, i + 1);
      break;
    }
  }
}
function enqueue(state: Conversation, p: Packet) {
  state.outbox.push(...frames(p));
}

type Joined = Extract<Stage, { kind: "joined" }>;

// Before the first commit there is no message history or membership update
// to discard. All later epochs must preserve their durable outbox.
function creating(state: Conversation): boolean {
  return (
    state.stage.kind === "joined" &&
    read(state.stage.session).groupContext.epoch === 0n
  );
}

function settingUp(state: Conversation) {
  return state.stage.kind === "joining" || creating(state);
}

export function canReceive(state: Conversation, packet: Packet) {
  if (!state.outbox.length) return true;
  const stage = state.stage;
  if (stage.kind === "joining")
    return packet.type === "change" && packet.room === stage.offer.invite.room;
  if (stage.kind !== "joined" || !creating(state)) return false;
  return (
    (packet.type === "request" && packet.room === stage.session.room) ||
    (packet.type === "invite" &&
      stage.session.mode === "direct" &&
      !state.requests.length)
  );
}

function earlier(a: Invite, b: Invite) {
  return a.created < b.created || (a.created === b.created && a.room < b.room);
}

async function rekey(
  state: Conversation,
  active: Joined,
  action: Parameters<typeof change>[1],
  now: number,
) {
  const result = await change(active.session, action);
  enqueue(state, {
    type: "change",
    room: active.session.room,
    commit: result.commit,
    welcome: result.welcome,
    target: "add" in action ? requestKey(action.add) : null,
  });
  active.session = result.session;
  state.lastRotation = now;
  state.sent = 0;
}

async function admit(
  state: Conversation,
  active: Joined,
  profile: Profile,
  chat: Chat,
  peer: Candidate,
  now: number,
) {
  ensure(active.invite.created + lifetime > now);
  await rekey(state, active, { add: peer.request }, now);
  pin(state, profile, chat, peer);
  state.requests = state.requests.filter(
    (item) => item.author !== peer.author && item.key !== peer.key,
  );
}

export async function act(
  state: Conversation,
  profile: Profile,
  chat: Chat,
  command: Command,
  now: number,
) {
  const current = state.stage;
  ensure(
    !state.outbox.length || (command.type === "close" && settingUp(state)),
  );
  if (command.type === "close" || command.type === "decline") {
    state.outbox = [];
    const room =
      current.kind === "joined"
        ? current.session.room
        : current.kind === "offered" || current.kind === "joining"
          ? current.offer.invite.room
          : null;
    if (room && chat.mode === "direct")
      state.declined = [...state.declined, room].slice(-64);
    state.stage = { kind: "idle" };
    state.entries = [];
    state.labels = {};
    state.requests = [];
    return;
  }
  if (command.type === "start") {
    ensure(current.kind === "idle" || current.kind === "removed");
    const invite = await invitation(profile.id, chat.mode, now);
    const session = await start(invite.room, profile.id, chat.mode);
    state.stage = { kind: "joined", session, invite };
    state.lastRotation = now;
    state.sent = 0;
    enqueue(state, invite);
    return;
  }
  if (command.type === "accept") {
    ensure(current.kind === "offered");
    const { offer } = current;
    await verifyInvitation(offer.invite, chat.mode, now);
    const local = await ticket(offer.invite.room, profile.id);
    state.stage = { kind: "joining", offer, ticket: local };
    enqueue(state, {
      type: "request",
      room: offer.invite.room,
      request: local.request,
    });
    return;
  }
  ensure(current.kind === "joined");
  const { session } = current;
  const owner = session.owner === myKey(profile);
  if (command.type === "send") {
    const data = serialize(command.content);
    if (owner && (state.sent >= 100 || now - state.lastRotation >= lifetime))
      await rekey(state, current, { rotate: true }, now);
    const sealed = await seal(current.session, data);
    current.session = sealed.session;
    enqueue(state, { type: "data", room: session.room, packet: sealed.packet });
    append(state, {
      sender: myKey(profile),
      time: now,
      content: command.content,
    });
    state.sent++;
    return;
  }
  ensure(owner);
  switch (command.type) {
    case "invite": {
      ensure(chat.mode === "group");
      const fields = { ...current.invite, created: now };
      current.invite = await renew(fields, profile.id);
      enqueue(state, current.invite);
      break;
    }
    case "approve":
    case "deny": {
      const peer = state.requests.find((item) => item.key === command.key);
      ensure(peer);
      if (command.type === "approve")
        await admit(state, current, profile, chat, peer, now);
      else state.requests = state.requests.filter((item) => item !== peer);
      break;
    }
    case "remove": {
      const target = roster(session).find(
        (member) => member.key === command.key,
      );
      ensure(target);
      await rekey(state, current, { remove: target.index }, now);
      break;
    }
    case "rotate":
      await rekey(state, current, { rotate: true }, now);
  }
}

// Callers discard the working copy on failure. No protocol change is durable
// until its pending frames can be written in the same transaction.
export async function receive(
  state: Conversation,
  profile: Profile,
  chat: Chat,
  incoming: Incoming,
  now: number,
) {
  const { packet, author, label } = incoming;
  const stage = state.stage;
  ensure(canReceive(state, packet));
  if (packet.type === "invite") {
    if (state.declined.includes(packet.room)) return;
    // Both peers may have pressed Start before the other invite was visible.
    // Resolve the collision identically on both devices, then require consent.
    if (
      stage.kind !== "idle" &&
      !(
        stage.kind === "joined" &&
        chat.mode === "direct" &&
        !state.requests.length &&
        creating(state) &&
        packet.room !== stage.session.room &&
        earlier(packet, stage.invite)
      )
    )
      return;
    const key = await verifyInvitation(packet, chat.mode, now);
    ensure(key !== myKey(profile));
    state.outbox = [];
    state.stage = {
      kind: "offered",
      offer: { invite: packet, author, label, key },
    };
    return;
  }
  if (stage.kind === "joining") {
    const { offer } = stage;
    if (
      packet.type !== "change" ||
      packet.room !== offer.invite.room ||
      packet.target !== myKey(profile) ||
      !packet.welcome ||
      author !== offer.author
    )
      return;
    const session = await enter(
      { room: packet.room, owner: offer.key, mode: chat.mode },
      stage.ticket,
      packet.welcome,
    );
    // A validated Welcome proves the owner received our one-use KeyPackage.
    state.outbox = [];
    pin(state, profile, chat, offer);
    state.stage = { kind: "joined", session, invite: offer.invite };
    return;
  }
  if (stage.kind !== "joined" || stage.session.room !== packet.room) return;
  const { session } = stage;
  if (packet.type === "request") {
    if (
      session.owner !== myKey(profile) ||
      stage.invite.created + lifetime <= now
    )
      return;
    const peers = roster(session);
    if (
      peers.length >= (chat.mode === "direct" ? 2 : groupLimit) ||
      state.requests.length >= groupLimit
    )
      return;
    const key = requestKey(packet.request);
    if (
      peers.some((p) => p.key === key) ||
      state.requests.some((p) => p.key === key || p.author === author)
    )
      return;
    await checkRequest(session, packet.request);
    // A validated room-bound request confirms the initial invitation.
    state.outbox = [];
    const candidate = { request: packet.request, author, label, key };
    if (chat.mode === "direct" && !pinChanged(profile, chat, candidate)) {
      await admit(state, stage, profile, chat, candidate, now);
    } else state.requests.push(candidate);
    return;
  }
  const result = await open(
    session,
    packet.type === "data" ? packet.packet : packet.commit,
  );
  if (result.kind === "removed") {
    state.stage = { kind: "removed" };
    state.requests = [];
    state.entries = [];
    return;
  }
  if (result.kind === "data") {
    ensure(packet.type === "data");
    const content = deserialize(result.data);
    state.labels[result.sender] ??= label;
    append(state, { sender: result.sender, time: now, content });
  } else ensure(packet.type === "change");
  stage.session = result.session;
}

export function view(state: Conversation, profile: Profile, chat: Chat) {
  const { stage } = state;
  const session = stage.kind === "joined" ? stage.session : null;
  const self = myKey(profile);
  const members = session ? roster(session) : [];
  return {
    chat,
    self,
    room:
      session?.room ??
      (stage.kind === "joining" || stage.kind === "offered"
        ? stage.offer.invite.room
        : null),
    owner: session?.owner,
    epoch: session ? String(read(session).groupContext.epoch) : null,
    members,
    stage: stage.kind,
    labels: state.labels,
    entries: state.entries,
    invite:
      stage.kind === "offered"
        ? {
            label: stage.offer.label,
            changed: pinChanged(profile, chat, stage.offer),
          }
        : null,
    requests: state.requests.map((peer) => ({
      label: peer.label,
      key: peer.key,
      changed: pinChanged(profile, chat, peer),
    })),
    pending: state.outbox.length,
    setup: settingUp(state),
  };
}
export type View = ReturnType<typeof view>;
