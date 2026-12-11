// The Chrome the tools launch, and the flags this system needs for WebGPU on its real GPU.

import { existsSync } from 'node:fs';

const PLACES = {
  win32: ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'],
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
  linux: ['/usr/bin/google-chrome'],
};

// Without these, headless Chrome on Linux gives WebGPU its CPU adapter, SwiftShader, which
// compiles shaders without the driver and is too slow for the checks.
const FLAGS = {
  linux: ['--enable-features=Vulkan', '--use-angle=vulkan'],
};

/**
 * `chosen` (a tool's --chrome), else CHROME, else this system's usual place, and the flags
 * this system needs: {executablePath, args}. Each tool adds its own flags to `args`.
 */
export function chrome(chosen) {
  const executablePath = [chosen, process.env.CHROME, ...(PLACES[process.platform] ?? [])].find((p) => p && existsSync(p));
  return { executablePath, args: FLAGS[process.platform] ?? [] };
}
