// Picks this OS's adapter. Each one exports what adapters/interface.mjs lists.

import { check } from './interface.mjs';

export async function adapter() {
  const file = { darwin: './macos.mjs', win32: './windows.mjs', linux: './linux.mjs' }[process.platform];
  if (!file) throw new Error(`no adapter for ${process.platform}`);
  const os = await import(file);
  const missing = check(os);
  if (missing.length) throw new Error(`${file} lacks ${missing.join(', ')}`);
  return os;
}
