<script lang="ts">
  import { page } from '$app/state';
  import MemberProfile from '#lib/features/squad/MemberProfile.svelte';
</script>

{#key page.params.id}
  <MemberProfile memberId={page.params.id!} />
{/key}
