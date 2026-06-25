function readInt(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function loadConfig() {
  return {
    host: process.env.MCBENCH_HOST || '127.0.0.1',
    port: readInt('MCBENCH_PORT', 25565),
    username: process.env.MCBENCH_AGENT_USERNAME || 'mcbench_agent',
    prompt: process.env.MCBENCH_AGENT_PROMPT || '',
    timeoutSec: readInt('MCBENCH_TIMEOUT_SECONDS', 120),
    returnBufferSec: 16,
    searchRadius: 96,
    maxObjectiveAttempts: 6,
  };
}

module.exports = { loadConfig };
