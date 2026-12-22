import { smooth } from './scene';

/** Past this lean the flames would lie along the wood, radians. */
const MOST = 0.6;
/** A sensor answers within this time, milliseconds. */
const ANSWER = 1500;

/**
 * Which way is up in the picture, radians clockwise from its top, from the angles of a
 * `deviceorientation` event and of the screen in degrees.
 */
export function lean(beta: number, gamma: number, screen: number): number {
  const rad = Math.PI / 180, b = beta * rad, g = gamma * rad, s = screen * rad;
  // Up in the phone's own frame, toward its right side and its top.
  const x = -Math.cos(b) * Math.sin(g), y = Math.sin(b);
  const right = x * Math.cos(s) - y * Math.sin(s), top = x * Math.sin(s) + y * Math.cos(s);
  // Lying flat, no side of the picture is up.
  const upright = smooth((Math.hypot(right, top) - 0.2) / 0.3);
  return upright * Math.min(MOST, Math.max(-MOST, Math.atan2(right, top)));
}

type Sensor = typeof DeviceOrientationEvent & { requestPermission?(): Promise<string> };

/** Follows how the phone is held, once the visitor asks for it. */
export class Tilt {
  /** As `lean`. */
  up = 0;
  private attempt = 0;
  private heard?: () => void;
  private readonly turn = ({ beta, gamma }: DeviceOrientationEvent): void => {
    if (beta === null || gamma === null) return;
    this.heard?.();
    this.set(lean(beta, gamma, screen.orientation?.angle ?? 0));
  };

  constructor(private readonly changed: (up: number) => void) {}

  /** An iPhone gives its sensor only to a page that asks during a tap. */
  static get asks(): boolean {
    return 'requestPermission' in DeviceOrientationEvent;
  }

  /** Gives the reason it cannot follow, if any. With `wait`, a device that sends no angles counts as one. */
  async follow(on: boolean, wait = false): Promise<'refused' | 'silent' | undefined> {
    // A visitor can switch it off and on again while an earlier attempt still waits.
    const attempt = ++this.attempt;
    if (!on) {
      window.removeEventListener('deviceorientation', this.turn);
      this.set(0);
      return;
    }
    const allowed = await (DeviceOrientationEvent as Sensor).requestPermission?.().catch(() => 'denied') ?? 'granted';
    if (attempt !== this.attempt) return;
    if (allowed !== 'granted') return 'refused';
    window.addEventListener('deviceorientation', this.turn);
    if (!wait) return;
    const answered = await new Promise<boolean>(done => {
      this.heard = () => done(true);
      setTimeout(() => done(false), ANSWER);
    });
    if (answered || attempt !== this.attempt) return;
    await this.follow(false);
    return 'silent';
  }

  private set(up: number): void {
    this.up = up;
    this.changed(up);
  }
}
