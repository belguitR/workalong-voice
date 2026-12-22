import { randomUUID } from "node:crypto";
import type { Speaker } from "./types.js";

export class Session {
  readonly id = randomUUID();
  muted = false;
  readonly allowed = new Map<string, Speaker>();
  constructor(readonly guildId: string, readonly channelId: string, owner: Speaker, participants: Speaker[]) {
    this.allowed.set(owner.id, owner);
    for (const person of participants) this.allowed.set(person.id, person);
  }
  permits(userId: string): boolean { return this.allowed.has(userId); }
}
