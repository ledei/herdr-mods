// The environment an agent CLI runs in under the chat host.

/**
 * What the agent gets on top of the host's environment and the host keeps out of its own: the
 * chat's id and state dir and the bin on PATH, for `herdr-chat pin` (main.ts sets it; the
 * host's own hooks never see it).
 */
export const chatEnv: Record<string, string> = {};

/** The host's environment for an agent, with chatEnv. */
export const withChatEnv = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => ({ ...env, ...chatEnv });

/**
 * Marked as run by the host (HERDR_CHAT_HOST), without Herdr's hook variables: the
 * agent's own Herdr hook would report this host's pane status beside our OSC 7501.
 */
export function agentEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...withChatEnv(), HERDR_CHAT_HOST: "1", ...extra };
  delete env.HERDR_PANE_ID;
  delete env.HERDR_SOCKET_PATH;
  delete env.HERDR_ENV;
  return env;
}
