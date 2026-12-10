/**
 * The "programme" look (docs/design.md §Looks), a per-device preview switch. Off by default: with it
 * off nothing about the app changes. On, <html data-look="programme"> turns on the new tokens and
 * the component overrides written under :global(:root[data-look='programme']). app.html applies a
 * saved choice before first paint, like the theme.
 */
export type Look = 'classic' | 'programme';

import { theme } from './theme.svelte';

const KEY = 'pp:look';

function read(): Look {
  try {
    return localStorage.getItem(KEY) === 'programme' ? 'programme' : 'classic';
  } catch {
    return 'classic';
  }
}

class LookStore {
  value = $state<Look>('classic');
  get programme() {
    return this.value === 'programme';
  }
  init() {
    this.value = read();
  }
  set(v: Look) {
    this.value = v;
    try {
      if (v === 'programme') localStorage.setItem(KEY, v);
      else localStorage.removeItem(KEY);
    } catch {}
    if (v === 'programme') document.documentElement.dataset.look = v;
    else delete document.documentElement.dataset.look;
    // The accent text colour is tuned to each look's surfaces.
    theme.reapply();
  }
}

export const look = new LookStore();
