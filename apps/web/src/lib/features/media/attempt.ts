/**
 * One opening of an upload sheet, and the play or drill it's making. A save can outlive the sheet
 * (closed, or its page left, on a slow connection), so it holds on to this rather than reading the
 * sheet's state: it mustn't carry on in the next opening, and still has to clean up after itself.
 */
import { uuidv7, type MediaOwner } from '@phaseplay/shared';
import type { Drafts } from './drafts.svelte';
import { discardEmpty } from './upload';

export class Attempt {
  /** Kept until everything is in, so saving again carries on where a failed save stopped. */
  id: string | null = null;
  /** The server has said it has it. */
  created = false;
  /** The sheet is gone: closed, or its page left. */
  closed = false;
  private saving = false;

  constructor(
    private readonly kind: MediaOwner,
    readonly drafts: Drafts,
  ) {}

  /** A save starts. Says whether an earlier one got as far as sending the play or drill. */
  begin(): { id: string; again: boolean } {
    this.saving = true;
    const again = !!this.id;
    return { id: (this.id ??= uuidv7()), again };
  }
  /** Everything is in: there's nothing left to clean up. */
  done() {
    this.id = null;
  }
  /** The save is over, however it went. */
  async end() {
    this.saving = false;
    if (this.closed) await this.discard();
  }
  close() {
    this.closed = true;
    this.drafts.cancelAll();
    if (!this.saving) void this.discard(); // otherwise once that has stopped
  }
  /** Nothing uploaded: don't leave an empty play or drill behind. */
  private async discard() {
    const id = this.id;
    this.id = null;
    if (id) await discardEmpty(this.kind, id);
  }
}
