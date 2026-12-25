function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a whole number`);
  return value;
}

try {
  process.loadEnvFile();
} catch {
  // No .env file: use the environment as it is.
}

export const config = {
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://countersign:countersign@localhost:5432/countersign',
  host: process.env.HOST ?? '127.0.0.1',
  port: int('PORT', 3100),
  /** Browser origins that may call the API or the MCP endpoint, besides the app's own address. */
  allowedOrigins: (process.env.ALLOWED_ORIGINS ?? 'http://localhost:4200').split(',').map((o) => o.trim()),
  /** How many reverse proxies stand in front of the app, so that it sees the visitor's address and not theirs. */
  proxies: int('TRUST_PROXY', 0),
  secureCookies: process.env.SECURE_COOKIES === 'true',
  /** Without a key, the built-in agent runs in demo mode. */
  anthropicKey: process.env.ANTHROPIC_API_KEY?.trim() || null,
  agentModel: process.env.AGENT_MODEL?.trim() || 'claude-haiku-5-5',
  sessionHours: int('SESSION_HOURS', 12),
};
