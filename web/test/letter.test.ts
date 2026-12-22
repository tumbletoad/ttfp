import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SLANT } from '../src/camera';
import { type Hearth, Letter } from '../src/letter';
import { smooth } from '../src/scene';

const DT = 1 / 60;
/** A bed at 18 cm with coals this hot, under wood at 24 cm where the letter lands. */
const hearth = (coals: number, kelvin = 300): Hearth => ({ coals: () => coals, ground: (_x, z) => z < 0.1 ? { y: 0.24, kelvin } : { y: 0.14 } });
/** Flames up to `top` in the picture. */
const feel = (letter: Letter, top: number) => {
  for (let p = 0; p < letter.gas.length; p++) {
    letter.gas[p] = 1200 * smooth((top - letter.at[3 * p + 1] + SLANT * letter.at[3 * p + 2]) / 0.09);
  }
};
const height = (letter: Letter) => letter.at.filter((_, k) => k % 3 === 1);

test('a letter held in the flames catches at the bottom, burns up to the hand and is gone within half a minute', () => {
  for (const seed of [1, 2, 3]) {
    const letter = new Letter({ x: 0, y: 0.42 }, [seed, 5]), wide = letter.paper.length;
    const rows = (part: number[]) => part.reduce((a, b) => a + b) / part.length;
    let caught = 0, loose = 0, seconds = 0;
    for (; seconds < 30 && !letter.gone; seconds += DT) {
      feel(letter, 0.36);
      letter.step(hearth(0.9, 900), DT);
      if (!caught && letter.blaze.power > 0.05) {
        caught = seconds;
        const paper = Array.from(letter.paper);
        assert.ok(rows(paper.slice(wide / 2)) < rows(paper.slice(0, wide / 2)), 'the bottom goes first');
        assert.ok(letter.held);
      }
      if (!loose && !letter.held) loose = seconds;
    }
    assert.ok(caught > 0.5 && caught < 6, `caught after ${caught} s`);
    assert.ok(loose > caught + 0.5, `let go after ${loose} s`);
    assert.ok(letter.gone, `${letter.left} of it is left`);
  }
});

test('above the flames it stays fresh and in one piece, however fast the hand moves', () => {
  const letter = new Letter({ x: 0, y: 0.8 }, [4, 4]);
  for (let i = 0; i < 600; i++) {
    letter.goal.x = 0.4 * Math.sign(Math.sin(i / 9));
    feel(letter, 0.3);
    letter.step(hearth(0.9), DT);
  }
  assert.ok(letter.fresh);
  assert.equal(letter.left, 1);
  assert.ok(letter.at.every(Number.isFinite));
  assert.ok(Math.max(...height(letter)) - Math.min(...height(letter)) < 0.26, 'the sheet does not stretch');
});

test('let go over the fire it lands on the pile, and glowing wood sets it alight', () => {
  const letter = new Letter({ x: 0, y: 0.7 }, [2, 9]);
  letter.drop();
  let seconds = 0, lowest = Infinity, burned = false;
  for (; seconds < 40 && !letter.gone; seconds += DT) {
    letter.step(hearth(0.6, 950), DT);
    if (letter.left === 1) lowest = Math.min(lowest, ...height(letter));
    burned ||= letter.blaze.power > 0.2;
  }
  assert.ok(lowest > 0.13 && lowest < 0.3, `came down to ${lowest} m`);
  assert.ok(burned && letter.gone, `${letter.left} of it is left after ${seconds} s`);
});

test('on a dead hearth it lies for a while and then goes without a flame', () => {
  const letter = new Letter({ x: 0, y: 0.7 }, [2, 9]);
  letter.drop();
  for (let i = 0; i < 20 / DT; i++) letter.step(hearth(0), DT);
  assert.equal(letter.left, 1);
  for (let i = 0; i < 20 / DT; i++) {
    letter.step(hearth(0), DT);
    assert.equal(letter.blaze.power, 0);
  }
  assert.ok(letter.gone);
});
