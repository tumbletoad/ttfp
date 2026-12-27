/** Work that can rest at every `yield`, so a slow phone still draws in between. */
export type Slices<T> = Generator<undefined, T, undefined>;

/** When all of it has to rest again, so many short pieces of work do not run on as one long one. */
let rest = 0;

/** Works through the slices a few milliseconds at a time. */
export async function calmly<T>(work: Slices<T>): Promise<T> {
  for (;;) {
    if (performance.now() > rest) {
      await new Promise(next => setTimeout(next));
      rest = performance.now() + 3;
    }
    const { done, value } = work.next();
    if (done) return value;
  }
}
