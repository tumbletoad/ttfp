/** Preview identifies the page by content. A change to Terminal alone can leave it identical. */
export function updateFor(current: string, preview: boolean, text: string): string | undefined {
  if (preview) {
    const next = /^(web-v\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?\+[a-f0-9]{16})\n[a-f0-9]{12}\n?$/.exec(text);
    if (next && next[1] !== current) return 'New preview available';
    return;
  }
  // Only offer newer stable releases. An edge cache might still have the previous one.
  const next = /^web-v(\d+\.\d+\.\d+)\n[a-f0-9]{40}\n?$/.exec(text);
  if (!next) return;
  const here = current.split('+')[0].slice(5).split('.').map(Number);
  for (const [i, part] of next[1].split('.').map(Number).entries()) {
    if (part !== here[i]) return part > here[i] ? `v${next[1]} is ready` : undefined;
  }
}

/** Leave an unattended fire alone. Offer a refresh on the next visit to Settings. */
export function updates(gear: HTMLButtonElement, current: string, preview: boolean): (page: HTMLElement) => void {
  const version = current.split('+')[0].slice(4);
  const commit = document.documentElement.dataset.commit!;
  const edition = document.getElementById('edition')!;
  edition.textContent = preview ? `Preview · ${version} · ${commit.slice(0, 7)}` : version;
  const site = preview ? 'https://tumbletoad.github.io/ttfp/' : 'https://fire.ttasks.app/';
  const path = location.origin + location.pathname;
  if (path !== site && path !== site + 'index.html') return () => {};

  const offer = document.getElementById('update')!;
  const period = (preview ? 2 : 15) * 60_000;
  const dismissed = new Set<string>();
  let due = Date.now() + period, timer = 0, shown = '';
  let pending: { id: string; title: string } | undefined;
  function hideOffer() {
    if (offer.contains(document.activeElement)) {
      document.querySelector<HTMLElement>('[role=tab][aria-selected=true]')!.focus();
    }
    offer.hidden = true;
  }
  function mark(next?: typeof pending) {
    pending = next;
    if (next) gear.setAttribute('aria-label', 'Settings · Update available');
    else {
      gear.removeAttribute('aria-label');
      hideOffer();
    }
    gear.classList.toggle('update', !!next);
  }
  async function check() {
    try {
      const response = await fetch('./version.txt', {
        cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) return;
      const text = await response.text();
      const title = updateFor(current, preview, text);
      // The second line is the repository revision. It can change without a new Web build.
      const id = text.split('\n')[0];
      mark(title && !dismissed.has(id) ? { id, title } : undefined);
    } catch { /* Offline or between deployments. Keep the current fire running. */ }
  }
  // An early tick needs only the remaining delay. A hidden tab can wait until it returns.
  function schedule() {
    clearTimeout(timer);
    if (document.hidden) return;
    const now = Date.now();
    if (now >= due) {
      due = now + period;
      void check();
    }
    timer = window.setTimeout(schedule, Math.min(period, due - now));
  }
  schedule();
  document.addEventListener('visibilitychange', schedule);

  document.getElementById('refresh')!.addEventListener('click', () => location.reload());
  document.getElementById('later')!.addEventListener('click', () => {
    dismissed.add(shown);
    if (pending?.id === shown) mark();
    else hideOffer();
  });
  if (preview) document.getElementById('restart')!.textContent = 'Refresh resets the fire and settings.';
  return page => {
    offer.hidden = !pending;
    if (!pending) return;
    shown = pending.id;
    document.getElementById('available')!.textContent = pending.title;
    page.prepend(offer);
  };
}
