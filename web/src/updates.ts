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
  const tip = gear.querySelector<HTMLElement>('.tip')!;
  const period = (preview ? 2 : 15) * 60_000;
  let last = Date.now(), dismissed = '', pending = '';
  function mark(build: string) {
    pending = build;
    tip.textContent = build ? 'Settings · Update' : 'Settings';
    gear.classList.toggle('update', !!build);
  }
  async function check() {
    if (document.hidden || Date.now() - last < period) return;
    last = Date.now();
    try {
      const response = await fetch('./version.txt', {
        cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) return;
      const text = await response.text();
      mark(text !== dismissed && updateFor(current, preview, text) ? text : '');
    } catch { /* Offline or between deployments. Keep the current fire running. */ }
  }
  window.setInterval(check, period);
  document.addEventListener('visibilitychange', check);

  document.getElementById('refresh')!.addEventListener('click', () => location.reload());
  document.getElementById('later')!.addEventListener('click', () => {
    dismissed = pending;
    mark('');
    offer.hidden = true;
    document.querySelector<HTMLElement>('[role=tab][aria-selected=true]')!.focus();
  });
  if (preview) document.getElementById('restart')!.textContent = 'Refresh resets the fire and settings.';
  return page => {
    offer.hidden = !pending;
    if (!pending) return;
    document.getElementById('available')!.textContent = updateFor(current, preview, pending)!;
    page.prepend(offer);
  };
}
