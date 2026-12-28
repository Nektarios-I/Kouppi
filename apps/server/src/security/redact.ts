/** People paste more than they mean to. */
export function withoutSecrets(text: string): string {
  return text
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[removed]")
    .replace(/\b[A-Z2-9]{4}(?:-[A-Z2-9]{4}){3}\b/gi, "[removed]")
    .replace(/\b(password|passwort|pass|pwd|token|code|κωδικ[οό]ς)\s*[:=]\s*\S+/gi, "$1: [removed]");
}
