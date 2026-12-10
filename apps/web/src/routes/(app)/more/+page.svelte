<script lang="ts">
  import { app } from '#lib/data/app.svelte';
  import { page } from '$app/state';
  import { theme, type ThemePref } from '#lib/stores/theme.svelte';
  import { look, type Look } from '#lib/stores/look.svelte';
  import Segmented from '#lib/components/Segmented.svelte';
  import {
    IconTimer,
    IconKey,
    IconSettings,
    IconShield,
    IconClipboard,
    IconCalendar,
    IconBell,
    IconChevronRight,
    IconInfo,
    IconChart,
  } from '#lib/icons';

  let pref = $state<ThemePref>(theme.pref);
  $effect(() => theme.set(pref));
  /**
   * The new look is a per-device preview (docs/design.md §Looks). Owners and admins see the switch;
   * anyone else only with /more?preview=look, or once it's on (so they can turn it off again).
   */
  let lookPref = $state<Look>(look.value);
  $effect(() => look.set(lookPref));
  const showLook = $derived(
    app.role === 'owner' ||
      app.role === 'admin' ||
      look.programme ||
      page.url.searchParams.get('preview') === 'look',
  );
  const links = $derived([
    { href: '/practice', label: 'Practice plans', icon: IconTimer, show: true },
    { href: '/kit', label: 'Kit', icon: IconClipboard, show: true },
    { href: '/stats', label: 'Season stats', icon: IconChart, show: true },
    { href: '/settings/calendar', label: 'Team calendar', icon: IconCalendar, show: true },
    { href: '/settings/notifications', label: 'Notifications', icon: IconBell, show: true },
    { href: '/settings/account', label: 'Account and passkeys', icon: IconKey, show: true },
    { href: '/settings/team', label: 'Team settings', icon: IconSettings, show: true },
    { href: '/settings/roles', label: 'Roles and permissions', icon: IconShield, show: true },
    {
      href: '/settings/audit',
      label: 'Audit log',
      icon: IconClipboard,
      show: app.can('audit.view'),
    },
    { href: '/privacy', label: 'Privacy', icon: IconShield, show: true },
  ]);
</script>

<svelte:head><title>More · Phaseplay</title></svelte:head>

<div class="page narrow">
  <h1>More</h1>
  <ul class="list card menu">
    {#each links.filter((l) => l.show) as l (l.href)}
      <li>
        <a href={l.href}><l.icon /><span class="grow">{l.label}</span><IconChevronRight /></a>
      </li>
    {/each}
  </ul>
  <section class="card pad">
    <span class="lbl">Appearance</span>
    <Segmented
      label="Appearance"
      bind:value={pref}
      options={[
        { value: 'system', label: 'Auto' },
        { value: 'light', label: 'Light' },
        { value: 'dark', label: 'Dark' },
      ]}
    />
  </section>
  {#if showLook}
    <section class="card pad look" aria-labelledby="look-h">
      <div class="grow">
        <h2 id="look-h" class="lbl">New look <span class="tag">Preview</span></h2>
        <p class="subtle">Only changes this device. Everyone else keeps the current look.</p>
      </div>
      <Segmented
        label="Look"
        bind:value={lookPref}
        options={[
          { value: 'classic', label: 'Current' },
          { value: 'programme', label: 'New' },
        ]}
      />
    </section>
  {/if}
  <p class="ver subtle">
    <IconInfo /> Phaseplay {__APP_VERSION__.slice(0, 7)} · built {__APP_BUILT_AT__.slice(0, 10)}
  </p>
</div>

<style>
  .narrow {
    max-width: 680px;
  }
  h1 {
    margin-bottom: var(--s-5);
  }
  .menu {
    overflow: hidden;
  }
  .menu a {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    min-height: 56px;
    padding: 0 var(--s-4);
    color: var(--text);
    text-decoration: none;
    font-weight: 600;
    border-bottom: 1px solid var(--border);
  }
  .menu li:last-child a {
    border-bottom: 0;
  }
  .menu a:hover {
    background: var(--surface-2);
  }
  .menu :global(svg) {
    width: 20px;
    height: 20px;
    color: var(--text-2);
  }
  .pad {
    margin-top: var(--s-4);
    padding: var(--s-4);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    flex-wrap: wrap;
  }
  .lbl {
    font-weight: 600;
  }
  h2.lbl {
    font-size: var(--t-16);
    letter-spacing: 0;
  }
  .tag {
    margin-left: var(--s-1);
    padding: 1px 6px;
    border: 1px solid var(--border-strong);
    border-radius: var(--r-sm);
    font-size: var(--t-12);
    font-weight: 700;
    color: var(--text-2);
    vertical-align: 2px;
  }
  .ver {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: var(--s-6);
  }
  .ver :global(svg) {
    width: 14px;
    height: 14px;
  }
  /* Programme look (docs/design.md §Looks): ruled lists and sections with wide-caps headings
     instead of boxes. */
  :global(:root[data-look='programme']) .menu {
    background: transparent;
    border: 0;
    border-radius: 0;
    box-shadow: none;
    border-top: 2px solid var(--rule);
  }
  :global(:root[data-look='programme']) .menu a {
    padding-inline: var(--s-1);
    border-color: var(--rule-soft);
  }
  :global(:root[data-look='programme']) .pad {
    padding: var(--s-3) 0 0;
    background: transparent;
    border: 0;
    border-top: 2px solid var(--rule);
    border-radius: 0;
    box-shadow: none;
  }
</style>
