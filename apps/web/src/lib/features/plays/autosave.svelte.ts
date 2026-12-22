/**
 * Editor autosave (docs/diagrams.md §Editing model): every change is written to IndexedDB at once
 * (lightly debounced so a drag doesn't write 60 times a second), and synced to the server after
 * 2 s of quiet via the outbox. Saves go out as If-Match against the version that was opened, and
 * follow this device's own saves from there: someone else's save is always a conflict, never
 * something to write over. The draft stays on the device until its save lands.
 */
import { app } from '#lib/data/app.svelte';
import { docDel, docPut } from './persist';
import type { DraftRef } from '#lib/data/idb';

export type SaveState = 'saved' | 'editing' | 'queued';

export class Autosave {
  state = $state<SaveState>('saved');
  /** Two versions are waiting for a choice: keep drafting here, send nothing. */
  private held = $state(false);
  private local: ReturnType<typeof setTimeout> | null = null;
  private remote: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  private base: number | undefined;
  private draftAt = 0;

  constructor(
    private readonly o: {
      key: string;
      snapshot: () => unknown;
      send: (baseVersion: number | undefined, draft: DraftRef) => Promise<void>;
      delay?: number;
    },
  ) {}

  /** The server version of what's now in the editor. */
  open(version: number | undefined) {
    this.base = version;
  }

  /** Call after every change. */
  touch() {
    this.dirty = true;
    this.state = 'editing';
    if (this.local) clearTimeout(this.local);
    this.local = setTimeout(() => void this.writeLocal(), 150);
    if (this.remote) clearTimeout(this.remote);
    this.remote = this.held ? null : setTimeout(() => void this.flush(), this.o.delay ?? 2000);
  }

  private async writeLocal() {
    if (this.local) clearTimeout(this.local);
    this.local = null;
    this.draftAt = Date.now();
    await docPut(this.o.key, {
      ...(this.o.snapshot() as object),
      base: this.base,
      updatedAt: this.draftAt,
    });
  }

  /** Save now (on leave, before export, or after "Keep mine"). */
  async flush(force = false) {
    if (this.remote) clearTimeout(this.remote);
    this.remote = null;
    if (this.local || force) await this.writeLocal();
    if (this.held || (!this.dirty && !force)) return;
    this.dirty = false;
    await this.o.send(this.base, { key: this.o.key, at: this.draftAt });
    this.state = 'queued';
  }

  /** Someone else saved too: send nothing until `keepMine` or `takeTheirs`. */
  hold() {
    this.held = true;
    if (this.remote) clearTimeout(this.remote);
    this.remote = null;
  }
  /** Save what's here over their version, which has now been seen. */
  async keepMine(version: number) {
    this.held = false;
    this.base = version;
    await this.flush(true);
  }
  /** Their version is in the editor now: nothing here is left to save. */
  async takeTheirs(version: number) {
    for (const t of [this.local, this.remote]) if (t) clearTimeout(t);
    this.local = this.remote = null;
    this.held = this.dirty = false;
    this.base = version;
    this.state = 'saved';
    await docDel(this.o.key);
  }

  /** Human label for the header, announced politely. */
  get label(): string {
    if (this.held) return 'Saved on this device';
    if (this.state === 'editing') return 'Saving…';
    if (!app.online) return 'Saved on this device';
    if (app.pending > 0) return 'Syncing…';
    return 'All changes saved';
  }

  dispose() {
    void this.flush();
  }
}
