/** A friendly name for an MCP client ("claude-code" → "Claude Code"). */
export function aiAppName(client: string): string {
  const known: Record<string, string> = { 'claude-code': 'Claude Code', 'claude-ai': 'Claude Desktop' }
  return known[client] ?? client
}
