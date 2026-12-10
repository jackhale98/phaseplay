import {
  accessibleAccent,
  accessibleAccentOn,
  contrast,
  fillAccent,
  mix,
  type TeamColors,
} from '@phaseplay/shared';

/** Programme look surfaces (tokens.css): --surface, --surface-2 and --surface-3, light then dark. Accent text
    must pass on these and on a 12% accent tint (Chip tone="accent"), not just plain white/black. */
const PROGRAMME = {
  light: ['#fbf9f4', '#f0ebe0', '#e6e0d2'],
  dark: ['#121a15', '#18211b', '#202a23'],
};

export type ThemePref = 'system' | 'light' | 'dark';

function read(): ThemePref {
  try {
    const t = localStorage.getItem('pp:theme');
    return t === 'light' || t === 'dark' ? t : 'system';
  } catch {
    return 'system';
  }
}

class Theme {
  pref = $state<ThemePref>('system');
  /** Last team colours applied (undefined until the first applyTeam), re-applied on theme change. */
  #colors: TeamColors | null | undefined;
  init() {
    this.pref = read();
    // --accent-text (and so the --sel fill) is nudged per theme: recompute when the system flips.
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (this.pref === 'system') this.#reapply();
    });
  }
  /** Recompute the team colours, e.g. after the look changes. */
  reapply() {
    this.#reapply();
  }
  #reapply() {
    if (this.#colors !== undefined) this.applyTeam(this.#colors);
  }
  set(p: ThemePref) {
    this.pref = p;
    try {
      if (p === 'system') localStorage.removeItem('pp:theme');
      else localStorage.setItem('pp:theme', p);
    } catch {}
    if (p === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = p;
    this.#reapply();
  }
  /** Apply a team's colours as the accent, nudged until text and fills pass WCAG AA. */
  applyTeam(colors: TeamColors | null) {
    this.#colors = colors;
    const root = document.documentElement.style;
    if (!colors) {
      for (const k of [
        '--accent',
        '--on-accent',
        '--accent-text',
        '--secondary',
        '--accent-text-dark',
        '--hoop',
      ])
        root.removeProperty(k);
      try {
        localStorage.removeItem('pp:accent');
      } catch {}
      return;
    }
    const fill = fillAccent(colors.primary);
    const vars: Record<string, string> = {
      '--accent': fill.bg,
      '--on-accent': fill.fg,
      '--secondary': colors.secondary,
      // Programme look: the hoops under the team-colour band. The second colour when it shows up
      // against the band, else the band's own text colour (decorative, so 1.5:1 is enough).
      '--hoop': contrast(colors.secondary, fill.bg) >= 1.5 ? colors.secondary : fill.fg,
    };
    const dark =
      this.pref === 'dark' ||
      (this.pref === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    if (document.documentElement.dataset.look === 'programme') {
      const base = PROGRAMME[dark ? 'dark' : 'light'];
      vars['--accent-text'] = accessibleAccentOn(colors.primary, [
        ...base,
        mix(base[0]!, fill.bg, 0.12),
      ]);
    } else vars['--accent-text'] = accessibleAccent(colors.primary, dark ? '#131915' : '#ffffff');
    for (const [k, v] of Object.entries(vars)) root.setProperty(k, v);
    try {
      localStorage.setItem('pp:accent', JSON.stringify(vars));
    } catch {}
  }
}

export const theme = new Theme();
