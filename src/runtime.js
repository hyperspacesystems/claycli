import { createActions } from './actions.js';
import { baseUrl, readCredential } from './credentials.js';
import { discover } from './discovery.js';
import { ClayError } from './errors.js';
import { htmlClayAdapter, htmlClayClient } from './hosts/htmlclay.js';
import { hyperclayAdapter } from './hosts/hyperclay-adapter.js';
import { hyperclayClient } from './hosts/hyperclay.js';
import { browserSignIn, forwardHyperclay, hostedMcpCaller } from './hosts/hyperclay-mcp.js';
import { resolveTarget } from './target.js';

const DEFAULT_HOSTS = ['hyperclay', 'htmlclay', 'local'];

export async function buildActions({
  env,
  cwd,
  readOnly = false,
  explicitEtag = false,
  hosts = DEFAULT_HOSTS,
  hyperclayUrl = null,
  fetchImpl = fetch,
} = {}) {
  const base = baseUrl({ flag: hyperclayUrl, env });
  const adapters = {};
  const discovered = await discover(env);
  const signIn = browserSignIn({ base, env, fetchImpl });
  const credential = () => readCredential(base, env);

  if (hosts.includes('hyperclay')) {
    // An agent key as it is, or a browser sign-in's access token, refreshed before it expires and
    // once more when the agent API refuses it.
    const getKey = async () => {
      const saved = await credential();
      if (saved?.kind === 'oauth') return (await signIn.fresh()).accessToken;
      return saved?.kind === 'key' ? saved.key : null;
    };
    const renewKey = async (used) => (used.startsWith('hcat_') ? (await signIn.renew(used)).accessToken : null);
    const client = hyperclayClient({ base, getKey, renewKey, fetchImpl });
    adapters.hyperclay = hyperclayAdapter(client);
  }

  if (hosts.includes('htmlclay') && discovered.htmlClay) {
    adapters.htmlclay = htmlClayAdapter(
      htmlClayClient({ port: discovered.htmlClay.port, token: discovered.htmlClay.token }),
    );
  }

  async function resolve(document, { host } = {}) {
    const target = await resolveTarget(document, {
      cwd,
      env,
      discovered,
      hostOverride: host ?? null,
      hyperclayBase: base,
    });
    if (!hosts.includes(target.host)) {
      throw new ClayError('host-not-allowed', `This server was started without access to ${target.host}.`, {
        hint: 'Add it to --hosts.',
      });
    }
    return target;
  }

  const actions = createActions({ adapters, resolve, readOnly, explicitEtag, cwd });
  if (!hosts.includes('hyperclay')) return actions;
  const call = hostedMcpCaller({ base, env, fetchImpl, signIn });
  const isBrowserSignIn = async () => (await credential().catch(() => null))?.kind === 'oauth';
  const agentApiTakesSignIn = async () => (await signIn.agentApi()) !== null;
  return forwardHyperclay(actions, { call, resolve, isBrowserSignIn, agentApiTakesSignIn, readOnly, explicitEtag });
}
