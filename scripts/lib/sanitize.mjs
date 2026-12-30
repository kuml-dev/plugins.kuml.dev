/**
 * Make a foreign value safe for a CI log: printable ASCII only, no GitHub workflow
 * command markers ("::", "##["), bounded length.
 */
export function sanitize(value, max = 200) {
  return String(value)
    .replace(/[^\x20-\x7e]/g, '?')
    .replace(/:(?=:)/g, ': ')
    .replace(/##\[/g, '# #[')
    .slice(0, max);
}
