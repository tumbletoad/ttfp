// Works the sounds of the fireworks out in a thread of its own. build.mjs puts this file into the page as text.

import { clip } from './clips';

onmessage = ({ data }: MessageEvent<Parameters<typeof clip>>) => {
  const made = clip(...data);
  postMessage(made, { transfer: [made.buffer] });
};
