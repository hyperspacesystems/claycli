import { z } from 'zod';

import { ClayError } from './errors.js';

const READ = { readOnlyHint: true, openWorldHint: false };
const AGAIN = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const FOR_GOOD = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true };
const version = z.string().describe('Three numbers, such as 1.4.0');

// Selling an app on hyperclay.com. The hosted MCP server has tools with these names of its own, so hostedTools leaves these out.
export function appTools({ document, site, account }) {
  const app = { document: document.optional(), site: site.optional(), account };
  return [
    {
      name: 'app_status',
      title: 'See how an app sells',
      description: 'Show the price and state of an app, what is still missing before it can be sold, the version on sale, how many buyers have each version, and the number of sales. Call it before sell_app or check_app_release.',
      inputSchema: app,
      annotations: READ,
      read: true,
    },
    {
      name: 'sell_app',
      title: 'Put an app on sale',
      description: 'Put an HTML file on sale for a price, or change its price, name, refund promise or contact address. The first call also freezes the page as version 1.0.0. If something is missing, nothing goes on sale: the answer lists each step that is not done, the problems in the page, and stripeUrl when the person has to make a Stripe account. Give that link to the person, and call this again when they are done. Needs a key made with "Can sell apps". Use only a price the person named.',
      inputSchema: {
        ...app,
        price: z.number().int().min(300).max(50000).describe('In US cents: 900 is $9'),
        name: z.string().max(80).optional().describe('The name buyers see. Leave it out to keep the one it has.'),
        refund_days: z.union([z.literal(0), z.literal(14), z.literal(30)]).optional().describe('Buyers read before they pay that they get a full refund within this many days. 0 promises none. 14 when nothing was chosen yet.'),
        contact: z.string().max(254).optional().describe('Where buyers can write to the seller. Everybody who opens the page can see it, so ask the person which address to show.'),
        version: version.optional(),
        country: z.string().optional().describe("The seller's country as two letters, such as US. Only for a first Stripe account, and it cannot be changed later."),
      },
      annotations: AGAIN,
      read: false,
    },
    {
      name: 'stop_selling_app',
      title: 'Take an app off sale',
      description: 'Stop new sales of an app. Buyers keep their copies and still get new versions. With give_away, the app is free again: whoever signs up gets a copy without paying. Needs a key made with "Can sell apps".',
      inputSchema: { ...app, give_away: z.boolean().optional().describe('Only when the person said that the app should be free') },
      annotations: AGAIN,
      read: false,
    },
    {
      name: 'check_app_release',
      title: 'Check a new version of an app',
      description: 'Freeze the page as it is now under a new version and try it on every version buyers have. Nothing reaches a buyer. The answer says whether it is safe, what each version would lose, what buyers lose because it was given up on purpose (gives), and how many buyers there are. Tell the person what is in gives before you ship. When a value moved, pass moves with the names the answer uses, such as {"api.items[].name": "api.items[].title"}. When a value was dropped on purpose, name it in retired, and only when the person agreed that buyers lose it. In an app of several pages the name of a field on another page starts with that page, as in week.html#api.hours. A page that has a new name goes into moves too, as in {"week.html": "plan.html"}, and a page that was left out on purpose into retired.',
      inputSchema: {
        ...app,
        version,
        notes: z.string().max(2000).optional().describe('What is new, in words for buyers'),
        moves: z.object({}).catchall(z.string()).optional(),
        retired: z.array(z.string()).optional(),
      },
      annotations: AGAIN,
      read: false,
    },
    {
      name: 'ship_app_release',
      title: 'Ship a new version to buyers',
      description: 'Offer a checked version to every buyer and give it to new buyers. No copy changes by itself: each buyer chooses. It cannot be taken back. Pass buyers exactly as check_app_release answered it: if the number changed, nothing is shipped. Ship only when the person said yes to this version. Needs a key made with "Can sell apps".',
      inputSchema: { ...app, version, buyers: z.number().int().min(0) },
      annotations: FOR_GOOD,
      read: false,
    },
    {
      name: 'list_app_sales',
      title: 'List sales',
      description: 'List the sales of the account, newest first, or of one app, 100 at a time. When the answer has a date in before, there are older ones: call it again with that date. Add up money only after the last page, where before is null. Without "Can sell apps" the addresses of buyers are shortened.',
      inputSchema: { document: document.optional(), since: z.string().optional().describe('A date, such as 2026-12-01'), before: z.string().optional().describe('The date an earlier answer gave') },
      annotations: READ,
      read: true,
    },
    {
      name: 'refund_app_sale',
      title: 'Refund a sale',
      description: 'Give a buyer all of their money back and close their copy. It cannot be undone, and Stripe keeps the card fee, which comes out of the seller\'s next payout. Pass the sale and its total exactly as list_app_sales shows them. Refund only a sale the person named. Needs a key made with "Can sell apps".',
      inputSchema: { sale: z.string(), amount: z.number().int().describe('The total of the sale in cents') },
      annotations: FOR_GOOD,
      read: false,
    },
  ];
}

export function appActions({ nodeFor, targetFor, hyperclayAdapterFor, refuseReadOnly }) {
  async function appFor(input) {
    const app = await nodeFor(input);
    if (!app.adapter.offer) throw new ClayError('host-unavailable', 'Apps are sold on hyperclay.com only.');
    return app;
  }

  const changes = (run) => async (input = {}) => {
    refuseReadOnly();
    const { host, adapter, id, ref, kind } = await appFor(input);
    return { ref, host, ...(await run(adapter, kind, id, input)) };
  };

  return {
    async app_status(input = {}) {
      const { host, adapter, id, ref, kind } = await appFor(input);
      return { ref, host, ...(await adapter.offer(kind, id)) };
    },
    sell_app: changes((adapter, kind, id, { price, name, refund_days, contact, version: first, country }) => adapter.setOffer(kind, id, { state: 'on', price, name, refund_days, contact, version: first, country })),
    stop_selling_app: changes((adapter, kind, id, { give_away: free }) => adapter.setOffer(kind, id, { state: free === true ? 'free' : 'off' })),
    check_app_release: changes((adapter, kind, id, { version: next, notes, moves, retired }) => adapter.checkRelease(kind, id, { version: next, notes, moves, retired })),
    ship_app_release: changes((adapter, kind, id, { version: next, buyers }) => adapter.shipRelease(kind, id, next, { buyers })),
    async list_app_sales({ document, since, before } = {}) {
      const { adapter } = hyperclayAdapterFor({}, 'sales');
      return adapter.sales({ app: document ? (await targetFor({ document })).id : undefined, since, before });
    },
    async refund_app_sale({ sale, amount } = {}) {
      refuseReadOnly();
      const { adapter } = hyperclayAdapterFor({}, 'refundSale');
      return adapter.refundSale(String(sale ?? ''), { amount });
    },
  };
}
