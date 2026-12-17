import type { AssistSession } from "./client";

export type AssistRoomNamespace = "subaru" | "mitsubishi";

export interface StoredAssistRoom {
  session: AssistSession;
  expiresAt: number;
}

function storageKey(role: "master" | "client", ns: AssistRoomNamespace = "subaru"): string {
  const prefix = ns === "mitsubishi" ? "qhub:mitsubishi-assist" : "qhub:subaru-assist";
  return `${prefix}:${role}`;
}

const memory: Record<string, StoredAssistRoom | null> = {};

export function loadAssistRoom(
  role: "master" | "client",
  ns: AssistRoomNamespace = "subaru",
): StoredAssistRoom | null {
  const key = storageKey(role, ns);
  const cached = memory[key];
  if (cached && cached.expiresAt > Date.now() && cached.session?.roomId && cached.session.accessToken) {
    return cached;
  }
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredAssistRoom;
    if (!parsed?.session?.roomId || !parsed.session.accessToken || !parsed.session.memberId) return null;
    if (!parsed.expiresAt || parsed.expiresAt <= Date.now()) {
      localStorage.removeItem(key);
      memory[key] = null;
      return null;
    }
    memory[key] = parsed;
    return parsed;
  } catch {
    return null;
  }
}

export function saveAssistRoom(
  role: "master" | "client",
  room: StoredAssistRoom,
  ns: AssistRoomNamespace = "subaru",
): void {
  const key = storageKey(role, ns);
  memory[key] = room;
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify(room));
  } catch {
    /* the in-memory copy still keeps the room for this page */
  }
}

export function clearAssistRoom(role: "master" | "client", ns: AssistRoomNamespace = "subaru"): void {
  const key = storageKey(role, ns);
  memory[key] = null;
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}
