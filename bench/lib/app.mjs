// Turns what the apps' passive recorders wrote (PLAN D1a) into the record's `app` part.

import { cadence, mean, median, mode, round, spread } from './stats.mjs';

/**
 * `ttfp --record` output (schema ttfp-record-1), cut to the wall-clock span [from, to].
 * Returns {app, cells, grid, glyphs, sizes, expectedFps, firstFrameAt, problems}.
 */
export function terminalApp(rec, from, to) {
  const problems = [];
  if (!String(rec.schema).startsWith('ttfp-record-')) problems.push(`unknown record schema ${rec.schema}`);
  const began = Number(rec.started_unix_ms);
  const f = rec.frames;
  const at = f.done_ms.map((ms) => began + ms);
  const idx = at.map((t, i) => i).filter((i) => at[i] >= from && at[i] <= to);
  const times = idx.map((i) => at[i]);
  const intervals = times.slice(1).map((t, k) => t - times[k]);
  const missed = idx.map((i) => f.missed[i]);
  const rates = idx.map((i) => f.fps[i]);
  const tiers = {};
  for (const r of rates) tiers[r] = (tiers[r] ?? 0) + 1;
  // The window's sizes the measured frames were drawn at.
  const sizeAt = (i) => rec.sizes.filter((s) => s.frame <= i).at(-1);
  const sizes = [...new Set(idx.map((i) => sizeAt(i)))].filter(Boolean);
  if (sizes.length > 1) problems.push(`the window changed size in the span: ${sizes.map((s) => s.cells.join('x')).join(', ')}`);
  const errors = (rec.errors?.length ?? 0) + (rec.ended === 'seconds' ? 0 : 1);
  if (rec.ended !== 'seconds') problems.push(`ttfp ended by ${rec.ended}, not by its seconds`);
  if (rec.errors?.length) problems.push(`ttfp reported errors: ${rec.errors.join('; ')}`);
  const spanS = (to - from) / 1000;
  return {
    app: {
      frames: idx.length,
      fps: round(idx.length / spanS, 2),
      frameMs: spread(intervals),
      late: missed.filter((m) => m > 0).length,
      dropped: missed.reduce((a, b) => a + b, 0),
      errors,
      work: {
        fpsTiers: tiers,
        stepsMean: round(mean(idx.map((i) => f.steps[i])), 3),
        bytesMean: round(mean(idx.map((i) => f.bytes[i])), 0),
        busyMs: spread(idx.map((i) => f.busy_ms[i])),
        grid: sizes[0]?.grid ?? null,
      },
    },
    cells: sizes[0]?.cells ?? null,
    glyphs: sizes[0]?.glyphs ?? null,
    expectedFps: mode(rates) ?? null,
    firstFrameAt: at[0] ?? null,
    times: at,
    start: rec.start,
    problems,
  };
}

/**
 * What `window.ttfp.record(seconds)` returned (web/src/record.ts, schema 1), with the page's
 * `performance.timeOrigin`. The harness calls it at the span's start, so it covers the span.
 * Late and dropped frames are counted against the cap from the display frames the page saw.
 */
export function webApp(rec, timeOrigin) {
  const problems = [];
  if (!rec || rec.schema !== 1) return { app: null, problems: [`unknown page record schema ${rec?.schema}`] };
  const frames = rec.frames;
  const drawn = frames.filter((f) => f.drawn);
  const intervals = drawn.slice(1).map((f, i) => f.t - drawn[i].t);
  // The display's rate as the page's callbacks came, and the rate the cap aims for.
  const rafMs = median(frames.slice(1).map((f, i) => f.t - frames[i].t));
  const rafHz = rafMs ? 1000 / rafMs : null;
  const target = rec.start.fps === '60' ? 60 : rafHz;
  const missed = rafHz ? cadence(intervals, rafHz, target) : { late: null, dropped: null };
  const gpu = drawn.map((f) => f.gpuMs).filter((x) => x !== null);
  const levels = rec.events.filter((e) => e.kind === 'level');
  if (rec.errors.length) problems.push(`the page reported errors: ${rec.errors.join('; ')}`);
  for (const s of [rec.start, rec.end]) if (s.visibility !== 'visible') problems.push(`the page was ${s.visibility}`);
  if (!rec.clock.isolated) problems.push('the page was not cross-origin isolated, so its clock was coarse');
  if (rec.events.some((e) => e.kind === 'relight')) problems.push('the fire was relit during the span');
  return {
    app: {
      frames: drawn.length,
      fps: round(drawn.length / rec.seconds, 2),
      frameMs: spread(intervals),
      ...missed,
      errors: rec.errors.length,
      work: {
        rafs: frames.length,
        rafHz: round(rafHz, 2),
        skipped: frames.length - drawn.length,
        stepsMean: round(mean(drawn.map((f) => f.steps)), 3),
        cpuMs: spread(drawn.map((f) => f.cpuMs).filter((x) => x !== null)),
        quality: rec.start.quality,
        level: [rec.start.level, rec.end.level],
        levelChanges: levels.length,
        scale: [rec.start.scale, rec.end.scale],
        grid: rec.start.grid,
        slices: rec.start.slices,
        canvas: [rec.start.canvas, rec.end.canvas],
        ...(rec.voxels && { voxels: rec.voxels }),
      },
    },
    gpuMs: gpu.length ? {
      mean: round(mean(gpu), 3), ...pick(spread(gpu), 'p95', 'p99'),
      framesTimed: gpu.length, framesUntimed: drawn.length - gpu.length, quantumNs: rec.gpu.quantumNs,
    } : null,
    viewport: rec.start.viewport,
    canvas: rec.start.canvas,
    times: drawn.map((f) => timeOrigin + rec.startedAt + f.t),
    settings: rec.fire,
    problems,
  };
}

const pick = (o, ...keys) => Object.fromEntries(keys.map((k) => [k, o?.[k] ?? null]));
