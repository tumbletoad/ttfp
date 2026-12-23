import { readFileSync } from 'node:fs';

// Keep the checker and the page on the same text, including the separator between files.
export function readWgsl(path, readable) {
  let code = readFileSync(path, 'utf8');
  if (!readable) {
    code = code
      .replace(/\/\/[^\n]*/g, '')
      .replace(/\s+/g, ' ')
      .replace(/ ?([{}()[\],;:=<>+\-*/%&|^!@.]) ?/g, '$1')
      .trim();
  }
  return code + '\n';
}
