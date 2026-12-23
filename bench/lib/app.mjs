// Turns what the apps' passive recorders wrote (PLAN D1a) into the record's `app` part.

import { cadence, mean, round, spread } from './stats.mjs';

/** Whether a recorded knob is the asked percent, as the apps read it (60 is 0.6). */
const samePercent = (value, percent) => typeof value === 'number' && Math.abs(value - percent / 100) < 1e-6;

/**
 * `ttfp --record` output (schema ttfp-record-1), cut to the wall-clock span [from, to), and
 * checked against `asked` {cells, glyphs, fps, seed, intensity}. Every setting that defines
 * the work is read from the record, never from what was asked; a difference is a problem,
 * and the rest of the work (grid, knobs, steps) is in `app.work.signature` for the tables.
 * Returns {app, cells, glyphs, tiers, times, firstFrameAt, span, problems}: `tiers` are the
 * rates ttfp ran at in the span, each from the write that began it, as its own record lays
 * its slots; `times` are all its writes.
 */
export function terminalApp(rec, from, to, asked = {}) {
  const problems = [];
  if (rec.schema !== 'ttfp-record-1') problems.push(`unknown record schema ${rec.schema}`);
  const began = Number(rec.started_unix_ms);
  const f = rec.frames;
  const at = f.done_ms.map((ms) => began + ms);
  const idx = at.map((t, i) => i).filter((i) => at[i] >= from && at[i] < to);
  const times = idx.map((i) => at[i]);
  const intervals = times.slice(1).map((t, k) => t - times[k]);
  const counts = {};
  for (const i of idx) counts[f.fps[i]] = (counts[f.fps[i]] ?? 0) + 1;
  // A run at one rate lays its slots from its first write, which scheduled the next one at
  // that rate (terminal/src/record.rs).
  const tiers = [];
  for (let i = 0; i < at.length; i++) {
    if (i && f.fps[i] === f.fps[i - 1]) continue;
    tiers.push({ from: at[i], fps: f.fps[i] });
  }
  const inSpan = tiers.filter((t, k) => (tiers[k + 1]?.from ?? Infinity) > from && t.from <= to);
  // The window's sizes the measured frames were drawn at.
  const sizeAt = (i) => rec.sizes.filter((s) => s.frame <= i).at(-1);
  const sizes = [...new Set(idx.map((i) => sizeAt(i)))].filter(Boolean);
  if (sizes.length > 1) problems.push(`the window changed size in the span: ${sizes.map((s) => s.cells.join('x')).join(', ')}`);
  const errors = (rec.errors?.length ?? 0) + (rec.ended === 'seconds' ? 0 : 1);
  if (rec.ended !== 'seconds') problems.push(`ttfp ended by ${rec.ended}, not by its seconds`);
  if (rec.errors?.length) problems.push(`ttfp reported errors: ${rec.errors.join('; ')}`);

  // The work, as ttfp recorded it, against what was asked.
  const st = rec.start ?? {}, en = rec.end ?? {};
  const KNOBS = ['intensity', 'spread', 'draft', 'chimney', 'sparks'];
  const glyphs = [...new Set(sizes.map((s) => s.glyphs))];
  if (asked.glyphs && (glyphs.length !== 1 || glyphs[0] !== asked.glyphs || st.glyphs !== asked.glyphs)) problems.push(`ttfp drew ${glyphs.join(', then ') || st.glyphs} glyphs, not ${asked.glyphs}`);
  if (asked.fps && (st.fps !== asked.fps || en.fps !== asked.fps)) problems.push(`ttfp ran at frame rate ${st.fps}${en.fps !== st.fps ? ` then ${en.fps}` : ''}, not ${asked.fps}`);
  if (asked.seed !== undefined && (String(st.seed) !== String(asked.seed) || String(en.seed) !== String(asked.seed))) problems.push(`ttfp burned seed ${st.seed}, not ${asked.seed}`);
  if (asked.intensity !== undefined && !samePercent(st.intensity, asked.intensity)) problems.push(`ttfp burned at intensity ${st.intensity}, not ${asked.intensity / 100}`);
  const changed = [...KNOBS, 'seed', 'fps', 'glyphs', 'meter'].filter((k) => st[k] !== en[k]);
  if (changed.length) problems.push(`ttfp's ${changed.join(', ')} changed during the run`);
  if (st.meter && st.meter !== 'off') problems.push(`ttfp showed its meter (${st.meter})`);
  const spanS = (to - from) / 1000;
  const steps = idx.map((i) => f.steps[i]);

  return {
    app: {
      recorder: rec.schema,
      frames: idx.length,
      fps: round(idx.length / spanS, 2),
      frameMs: spread(intervals),
      // Each rate tier against its own rate, from ttfp's own unsnapped write times.
      ...tierCadence(times, inSpan, from, to),
      errors,
      work: {
        fpsTiers: counts,
        tierChanges: Math.max(0, inSpan.length - 1),
        // ttfp's own slot rule, kept beside the shared one.
        missedByApp: idx.reduce((a, i) => a + f.missed[i], 0),
        stepsMean: round(mean(steps), 3),
        bytesMean: round(mean(idx.map((i) => f.bytes[i])), 0),
        busyMs: spread(idx.map((i) => f.busy_ms[i])),
        grid: sizes[0]?.grid ?? null,
        glyphs: glyphs.length === 1 ? glyphs[0] : glyphs,
        signature: {
          cells: sizes[0]?.cells ?? null, glyphs: glyphs.join('+'), grid: sizes[0]?.grid ?? null,
          fps: st.fps ?? null, seed: st.seed ?? null, ...Object.fromEntries(KNOBS.map((k) => [k, st[k] ?? null])),
          stepsPerS: round(steps.reduce((a, b) => a + b, 0) / spanS, 1),
        },
      },
    },
    cells: sizes[0]?.cells ?? null,
    glyphs: sizes[0]?.glyphs ?? null,
    tiers: inSpan,
    firstFrameAt: at[0] ?? null,
    // The stretch of [from, to) the record covers.
    span: at.length ? { from: Math.max(from, at[0]), to: Math.min(to, at.at(-1)) } : null,
    times: at,
    problems,
  };
}

/**
 * `cadence` over each rate tier. The write that begins a tier was scheduled by the tier
 * before (terminal/src/record.rs), so it is the last point of the old tier and the first of the new:
 * the interval into it counts at the old rate.
 */
function tierCadence(times, tiers, from, to) {
  let late = 0, dropped = 0;
  tiers.forEach((tier, k) => {
    const end = tiers[k + 1]?.from ?? Infinity;
    const run = times.filter((t) => t >= tier.from && t < end);
    const next = times.find((t) => t >= end);
    if (next !== undefined) run.push(next);
    const c = cadence(run, { rate: tier.fps, from: k === 0 ? from : undefined, to: k === tiers.length - 1 ? to : undefined });
    late += c.late;
    dropped += c.dropped;
  });
  return { late, dropped };
}

/** The level each pinned quality holds the page at (web/src/main.ts), and so its work. */
export const QUALITY_LEVEL = { high: 0, medium: 2, low: 4 };

/**
 * What `window.ttfp.record(seconds)` returned (web/src/record.ts, schema 2), with the page's
 * `performance.timeOrigin`. `asked` is {viewport: [w, h] device pixels, solver: '2d' | '3d',
 * hz, quality, fps, seed, intensity}: `hz` is the display's refresh rate as the adapter
 * measured it, so the page's own callbacks never set the cadence it is judged by. Every
 * setting that defines the work is read from the record at every state of the span and
 * compared with what was asked; a pinned quality must hold its level throughout. The rest
 * of the work (grid, slices, canvas, volume, flow, knobs, steps) is in `app.work.signature`.
 * Returns {app, gpuMs, solver, volume, viewport, canvas, span: {from, to}, times, problems}.
 */
export function webApp(rec, timeOrigin, asked) {
  const problems = [];
  if (rec?.schema === 1) return { app: null, problems: ['the page\'s record is schema 1, whose GPU time is a sum of passes; the harness reads schema 2 (merge main)'] };
  if (!rec || rec.schema !== 2 || !Array.isArray(rec.frames) || !rec.start || !rec.end || !rec.gpu) {
    return { app: null, problems: [`the page's record is malformed (schema ${rec?.schema})`] };
  }
  const frames = rec.frames;
  const drawn = frames.filter((f) => f.drawn);
  const intervals = drawn.slice(1).map((f, i) => f.t - drawn[i].t);
  // The page's callbacks are reported, not trusted for the cadence.
  const spanMs = rec.seconds * 1000;
  const known = asked.hz > 0;
  if (!known) problems.push('the display\'s refresh rate is unknown, so late and dropped frames are not counted');
  // The callbacks' times are the display's frame times, so snapped to its vsync.
  const target = Math.min(asked.fps === '60' ? 60 : asked.hz, asked.hz);
  const missed = known ? cadence(drawn.map((f) => f.t), { rate: target, quantum: 1000 / asked.hz, from: 0, to: spanMs }) : { late: null, dropped: null };
  const finite = (xs) => xs.filter((x) => typeof x === 'number' && Number.isFinite(x));
  const union = finite(drawn.map((f) => f.gpuMs));
  const sum = finite(drawn.map((f) => f.gpuSumMs));
  const levels = rec.events.filter((e) => e.kind === 'level');
  const states = [rec.start, ...rec.events.filter((e) => e.kind === 'state'), rec.end];
  // The 2D build's record names no solver.
  const solvers = [...new Set(states.map((s) => s.solver ?? '2d'))];
  if (rec.errors.length) problems.push(`the page reported errors: ${rec.errors.join('; ')}`);
  for (const s of [rec.start, rec.end]) if (s.visibility !== 'visible') problems.push(`the page was ${s.visibility}`);
  if (states.some((s) => s.meter)) problems.push('the page showed its meter');
  if (!rec.clock.isolated) problems.push('the page was not cross-origin isolated, so its clock was coarse');
  if (rec.events.some((e) => e.kind === 'relight')) problems.push('the fire was relit during the span');
  if (solvers.length > 1 || solvers[0] !== asked.solver) problems.push(`the page ran the ${solvers.join(', then ')} solver, not the ${asked.solver} one`);
  if (asked.viewport) {
    const wrong = [...new Set(states.map((s) => s.viewport.join('x')))].filter((v) => v !== asked.viewport.join('x'));
    if (wrong.length) problems.push(`the page was ${wrong.join(', ')} device pixels during the span, not ${asked.viewport.join('x')}`);
  }
  // The work, at every state of the span, against what was asked.
  const seen = (k) => [...new Set(states.map((s) => JSON.stringify(s[k])))].map((v) => JSON.parse(v));
  if (asked.fps && seen('fps').some((v) => v !== asked.fps)) problems.push(`the page ran at frame rate ${seen('fps').join(', then ')}, not ${asked.fps}`);
  if (asked.quality && seen('quality').some((v) => v !== asked.quality)) problems.push(`the page ran at quality ${seen('quality').join(', then ')}, not ${asked.quality}`);
  const pinned = QUALITY_LEVEL[asked.quality];
  if (pinned !== undefined && (seen('level').some((v) => v !== pinned) || levels.length)) problems.push(`the page ran at level ${[...new Set([rec.start.level, ...levels.map((e) => e.to)])].join(', then ')}, not the ${asked.quality} quality's level ${pinned} throughout`);
  const fire = rec.fire ?? {};
  if (asked.seed !== undefined && String(fire.seed) !== String(asked.seed)) problems.push(`the page burned seed ${fire.seed}, not ${asked.seed}`);
  if (asked.intensity !== undefined && !samePercent(fire.params?.intensity, asked.intensity)) problems.push(`the page burned at intensity ${fire.params?.intensity}, not ${asked.intensity / 100}`);
  const from = timeOrigin + rec.startedAt;
  const g = rec.gpu;
  return {
    app: {
      recorder: 'web-record-2',
      frames: drawn.length,
      fps: round(drawn.length / rec.seconds, 2),
      frameMs: spread(intervals),
      ...missed,
      errors: rec.errors.length,
      work: {
        rafs: frames.length,
        rafHz: round(frames.length / rec.seconds, 2),
        skipped: frames.length - drawn.length,
        stepsMean: round(mean(drawn.map((f) => f.steps)), 3),
        cpuMs: spread(finite(drawn.map((f) => f.cpuMs))),
        quality: rec.start.quality,
        level: [rec.start.level, rec.end.level],
        levelChanges: levels.length,
        levels: [...new Set([rec.start.level, ...levels.map((e) => e.to)])].sort((a, b) => a - b),
        scale: [rec.start.scale, rec.end.scale],
        grid: rec.start.grid,
        slices: rec.start.slices,
        canvas: [rec.start.canvas, rec.end.canvas],
        fps: rec.start.fps,
        solver: solvers.at(-1),
        fire: fire.params ? { seed: fire.seed, ...fire.params, substeps: fire.substeps } : null,
        // What defines the work. Under Auto the level, and so the grid and canvas, is the
        // governor's answer to the machine, so only a pinned quality fixes them.
        signature: {
          solver: solvers.join('+'), quality: seen('quality').join('+'), fps: seen('fps').join('+'),
          viewport: seen('viewport'),
          ...(pinned !== undefined && { level: seen('level'), scale: seen('scale'), canvas: seen('canvas'), grid: seen('grid'), slices: seen('slices') }),
          ...(rec.start.volume !== undefined && { volume: seen('volume') }),
          ...(rec.start.flow !== undefined && { flow: seen('flow') }),
          seed: fire.seed ?? null, ...(fire.params ?? {}), substeps: fire.substeps ?? null,
          stepsPerS: round(drawn.reduce((a, f) => a + f.steps, 0) / rec.seconds, 1),
        },
        ...(rec.start.volume !== undefined && { volume: [rec.start.volume, rec.end.volume] }),
        ...(rec.start.flow !== undefined && { flow: [rec.start.flow, rec.end.flow] }),
        ...(rec.events.some((e) => e.kind === 'rebuild') && { rebuilds: rec.events.filter((e) => e.kind === 'rebuild').length }),
      },
    },
    gpuMs: union.length ? {
      // A frame's GPU time is the union of its passes' spans; the sum counts side-by-side
      // passes twice, and is kept under its own name.
      basis: 'union of the frame\'s pass spans (record schema 2)',
      mean: round(mean(union), 3), ...pick(spread(union), 'p95', 'p99'),
      sumMean: sum.length ? round(mean(sum), 3) : null,
      recorder: { sumMs: round(g.frame?.sumMs, 3), unionMs: round(g.frame?.unionMs, 3), overlapMs: round(g.frame?.overlapMs, 3) },
      framesTimed: union.length, framesPartial: g.framesPartial ?? 0,
      framesUntimed: drawn.length - union.length - (g.framesPartial ?? 0), quantumNs: g.quantumNs,
    } : null,
    solver: solvers.at(-1),
    volume: rec.start.volume ?? null,
    viewport: rec.start.viewport,
    canvas: rec.start.canvas,
    span: { from, to: from + spanMs },
    times: drawn.map((f) => from + f.t),
    problems,
  };
}

const pick = (o, ...keys) => Object.fromEntries(keys.map((k) => [k, o?.[k] ?? null]));
