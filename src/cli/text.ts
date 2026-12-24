// Argument and output text rules shared by the CLI commands.
export interface CliIO {
  out(text: string): void;
  err(text: string): void;
}

/**
 * Leading `--json` and `--` for commands that take them. Any other `--` option is a usage error rather than a path, so
 * a typo cannot silently be read as a file name; `--` lets a following path start with `--`.
 */
export function options(args: readonly string[]): { json: boolean; rest: string[] } | null {
  let json = false;
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') { i++; break; }
    if (a === '--json' && !json) { json = true; continue; }
    if (a.startsWith('--')) return null;
    break;
  }
  return { json, rest: args.slice(i) };
}

/**
 * `sha256sum -c` reads no escape for the other C0 controls, DEL or U+0080–U+009F, and skips a line it cannot read with
 * only a warning and exit status 0, so a checksum list would leave that file unchecked. Printed raw, a backspace or
 * escape sequence could rewrite the fingerprint on the terminal. Such a name is refused before the file is read. TAB
 * is printed as is, like sha256sum does; it cannot move the cursor back over the fingerprint.
 */
export function printableName(name: string): boolean {
  for (const ch of name) {
    const c = ch.charCodeAt(0);
    if ((c < 0x20 && ch !== '\t' && ch !== '\n' && ch !== '\r') || (c >= 0x7f && c <= 0x9f)) return false;
  }
  return true;
}

/** Result lines name each file, so a newline or carriage return could forge another file's result line. */
export const lineSafe = (name: string): boolean => printableName(name) && !name.includes('\n') && !name.includes('\r');
