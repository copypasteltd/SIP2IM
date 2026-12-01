import { ulid } from 'ulid';

export interface AccessSessionView {
  id: string; accountId: string; protocol: 'smpp' | 'sip'; remote: string | null; detail: string; since: number;
}
interface Entry extends AccessSessionView { close(): void }

/** Live SMPP binds and SIP registrations, held in memory only. */
export class AccessSessions {
  private readonly entries = new Map<string, Entry>();

  open(session: Omit<AccessSessionView, 'id' | 'since'> & { close(): void }): string {
    const id = 'ses_' + ulid();
    this.entries.set(id, { ...session, id, since: Date.now() });
    return id;
  }

  /** Replace an entry's description (for example a SIP contact change); unknown ids are ignored. */
  update(id: string, detail: string, remote?: string | null): void {
    const entry = this.entries.get(id);
    if (entry) { entry.detail = detail; if (remote !== undefined) entry.remote = remote; }
  }

  closed(id: string): void { this.entries.delete(id); }

  list(): AccessSessionView[] {
    return [...this.entries.values()].map(({ close: _close, ...view }) => view).sort((a, b) => a.since - b.since);
  }

  countFor(accountId: string, protocol: 'smpp' | 'sip'): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.accountId === accountId && e.protocol === protocol) n++;
    return n;
  }

  kick(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    this.entries.delete(id);
    try { entry.close(); } catch { /* already gone */ }
    return true;
  }

  /** Disconnects every session whose account may no longer authenticate. */
  enforce(stillUsable: (accountId: string) => boolean): number {
    let kicked = 0;
    for (const entry of [...this.entries.values()]) if (!stillUsable(entry.accountId) && this.kick(entry.id)) kicked++;
    return kicked;
  }
}
