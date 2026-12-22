/** One JSON object per line on stdout, ready for any log collector. Never log passwords, tokens, links with credentials or raw addresses. */
export function log(event: string, fields: Record<string, unknown> = {}): void {
  if (process.env.REPOREEL_QUIET === '1') return;
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));
}
