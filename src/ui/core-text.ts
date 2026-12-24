// Presentation of fixed English messages produced by src/core (errors, verdict details, cleaning reports).
// Core stays language-neutral for the CLI and exported JSON; views translate at render time, so a language switch
// re-renders retained English text correctly. Unknown text is returned unchanged, never hidden.
export function coreText(message: string): string {
  return message;
}
