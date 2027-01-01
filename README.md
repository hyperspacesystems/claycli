# @panphora/claycli

Let AI agents read and edit [Hyperclay](https://hyperclay.com) HTML files and publish sites, from the command line or as an MCP server for Claude Code, Claude Desktop and Cursor.

> Works with hyperclay.com. Support for the Hyperclay Desktop and Hyperclay Local desktop apps comes in a later version.

## How it works

You sign in through your browser (`claycli login --browser`) or make an **agent key** in the Hyperclay dashboard (account menu, **Agent keys…**; see [the docs](https://hyperclay.com/docs/agents/)). Either way, you can limit access to one team or folder and choose how much the agent can do: reading, changing content, editing HTML files, or (for agent keys) **Full access** covering every permission, including ones added later. You can revoke a sign-in or key at any time, and **Recent activity** in the Agent keys dialog shows what each one changed. The agent acts as you, with no more access than you have, and every change it makes to an HTML file is kept in the file's version history as "Recorded by you through <key name>", so any change can be restored.

With Edit HTML files access, a browser sign-in or agent key can also create and replace files and folders (HTML files, images, CSS, `site.json`, and `_redirects`), publish a local folder as a site, and list or restore files in the Trash. It can read or get share links, set up a site newsletter and sending domain, read the newsletter and issues, write drafts, and email the owner a test copy. Separate agent key permissions unlock the higher impact actions: **Can manage domains** allows claiming or removing Hyperclay subdomains, adding custom domains, and reading domain status; **Can send newsletters** allows sending, scheduling, canceling, and resuming newsletter issues; and **Can move files to Trash** allows moving files inside a site folder to the Trash for 30 days. A **Full access** agent key covers all of these permissions and any permissions added later. Browser sign-ins do not get these extra permissions. Every file change checks the version the agent read. If the file changed, Hyperclay refuses the write so the agent reads it again. A replaced page is kept in version history, and a replaced file's old bytes are kept as a backup. Agents never see subscriber emails. They never delete for good or empty the Trash, and they cannot move folders, rename or move files to a new path, make a private HTML file public, remove a custom or sending domain, rename a set subdomain in place, or turn a share link off.

## Sign in

Sign in through your browser and pick the access level and folder scope on hyperclay.com:

```bash
npx -y @panphora/claycli login --browser
```

A browser sign-in runs every Clay CLI command on your computer, `publish` and site data included (`--start` and `--wait` split browser sign-in into two steps for an agent). New browser sign-ins do not get **Can manage domains**, **Can send newsletters**, or **Can move files to Trash**, so domain actions, sending newsletters, `trash file`, and `publish --prune` require an agent key made with the matching permission or **Full access**.

To sign in with an agent key instead, run `login` and paste the key when asked:

```bash
npx -y @panphora/claycli login
```

Credentials are saved in `~/.config/claycli/credentials.json`, readable only by you. An agent key is never accepted as a command-line argument (it would end up in your shell history), and it is never printed. `CLAY_CLI_KEY` works instead of a saved key.

```bash
npx -y @panphora/claycli status
npx -y @panphora/claycli logout
```

`status` prints the account, the `Key` or `Browser sign-in: "<name>" (<access>, <scope>)` line, when it expires, `Can send newsletters: yes` or `no`, and `Can move files to Trash: yes` or `no` (`status --json` always includes `signedIn` and `base`).

### Use your own Hyperclay server

If you run Hyperclay on your own server, set its address once and sign in. Every command uses it from then on, including any MCP server you start afterwards:

```bash
npx -y @panphora/claycli server acme.com
npx -y @panphora/claycli login
```

`server` alone prints the server in use, and `server hyperclay.com` goes back. `--hyperclay-url` picks a server for one command, and `CLAY_CLI_URL` picks one for a shell. Each server keeps its own sign-in. A key in `CLAY_CLI_KEY` goes to the server in `CLAY_CLI_URL`, or to hyperclay.com when `CLAY_CLI_URL` is not set.

## Use it as an MCP server

Claude Code:

```bash
claude mcp add clay -- npx -y @panphora/claycli mcp
```

Claude Desktop and Cursor (`claude_desktop_config.json` or `.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "clay": { "command": "npx", "args": ["-y", "@panphora/claycli", "mcp"] }
  }
}
```

If Node is installed through nvm, use the absolute path to `npx` (`which npx`) as the command.

Options: `mcp --read-only` offers only the reading tools and hides both `share_status` and `create_share_link`, because a link lets anyone holding it open the file.

### Tools

| Tool | What it does |
|---|---|
| `list_documents` | HTML files the sign-in or key can reach |
| `read_document` | The whole HTML file when small; otherwise an outline, or the parts you select (`select` by CSS selector, `range` by offset) |
| `outline_document` | The element tree with selector paths and sizes |
| `find_in_document` | Where some text appears, with the element around it |
| `read_data` | An HTML file's structured data through its `api` rules, or with `site`, a site folder's shared values from `site.json` |
| `write_data` | Change an HTML file's structured data, or with `site`, merge top-level keys into `site.json` (`replace: true` replaces the whole object) and update every page in the site |
| `edit_document` | Replace exact text in the version read; each match must be unique. Shared site values come from `site.json` (`write_data` with `site`), or the save puts them back |
| `save_document` | Save a whole HTML file. Shared site values come from `site.json` (`write_data` with `site`), or the save puts them back |
| `create_document` | Create a new HTML file at a path, such as `notes/plan.html`. It starts public in a site whose `index.html` is public and private everywhere else, unless `visibility` is `"public"` or `"private"`. Missing folders are created; refused if anything is already there |
| `list_versions`, `read_version`, `restore_version` | Version history |
| `claim_subdomain` | Give an HTML file or a site folder its public address at `<name>.hyperclay.com`. Version history can't undo it, and renaming in place takes the dashboard |
| `release_subdomain` | Remove the Hyperclay subdomain from an HTML file or a site folder so `<name>.hyperclay.com` stops opening it and the name is free again. On a site folder, also removes the automatic line from `_redirects` |
| `list_sites` | Site folders the sign-in or key can reach (each a folder holding its own `site.json`), or with `site`, one site in full: address, page count, custom domains, newsletter, pending comments, and the last 7 days of visits |
| `list_files` | Folders, HTML files and other files under a folder, with an etag for each |
| `trash_file` | Move one file inside a site folder to the Trash using the `etag` from `list_files`, restorable for 30 days. Never moves a folder, `site.json`, the site's home page, collection files, or a page with its own address or newsletter |
| `list_trash` | Files in the Trash under a folder, newest first, with the `id` for `restore_from_trash` and the `restoreBy` date each is deleted for good |
| `restore_from_trash` | Put a trashed file back at the exact path it had (refused with `parent-missing` or `name-taken` instead of renaming) |
| `add_domain` | Add a custom domain to an HTML file or a site folder and answer the two DNS records to set. Agents can never remove a domain |
| `domain_status` | Each custom domain on an HTML file or a site folder, whether it is active, and the DNS records it needs |
| `share_status` | Live view link and edit link of an HTML file, if it has them, and the address they use |
| `create_share_link` | Get a `view` or `edit` share link for an HTML file (`mode` required). Returns an existing link unchanged; agents cannot turn a link off |
| `list_comments` | Public comments on an HTML file or across a site folder, newest first: status, why a pending one waits, and the commenter's private email. `--status`, `--thread`, `--after` and `--limit` narrow the list |
| `moderate_comments` | `approve`, `reject`, `restore` or `delete` public comments on one HTML file, by id (`op` and `ids` required) |
| `reply_to_comment` | Post a public reply, shown with an Author badge, under a comment (`commentId` and `body` required). A reply holding any commenter's email address is refused |
| `set_comment_mode` | How new public comments are handled on an HTML file (`scope` `page`, the default, or `site` for every page of its site) or on a site folder: `auto-clean` publishes comments with no bot signals and no links at once and holds the rest; `pre-moderate-all` holds every comment until approved |
| `newsletter_status` | A site's newsletter: its name, sender, sending domain and whether that domain is verified, and how many subscribers are confirmed, waiting, unsubscribed, bounced or marked it as spam. Never lists subscriber addresses; `null` when the site has none |
| `list_newsletter_issues` | The issues of a site newsletter, newest first: subject, status (`draft`, `queued`, `sending`, `paused`, `sent`, `failed` or `canceled`), version, and delivery counts once sent |
| `read_newsletter_issue` | One newsletter issue: subject, preview line, format, source and version, and for a draft the email subscribers would get, as html and text |
| `create_newsletter_draft` | Create a draft issue written in Markdown (the default) or HTML, or started from an HTML file in the same site (`fromPage`) |
| `update_newsletter_draft` | Change a draft's subject, preview line, format, source or slug (`issueId` and `version` required). A draft that changed since you read it is refused with `version-conflict` |
| `send_newsletter_test` | Email one test copy of an issue, with `[TEST]` in the subject, to the account owner who pays for the plan (`issueId` required). It never reaches subscribers, and at most 10 go out an hour per key |
| `setup_newsletter` | Start the newsletter of a site folder, or of the site an HTML file belongs to, with `op` `create`, or change its settings with `op` `save`: name, sender name, reply-to address, postal address (required before sending) and the welcome email. Deleting a newsletter stays in the dashboard |
| `set_newsletter_domain` | Set the newsletter's sending domain (`op` `set`, with `domain` and an optional `fromLocalPart` such as `news`) and answer the DNS records the person must add, or check verification again (`op` `verify`). Sending needs a verified domain |
| `send_newsletter_issue` | Send a draft issue to every confirmed subscriber now, or at `sendAt` (an ISO 8601 time up to 60 days ahead). Pass the `version` read_newsletter_issue returned and, to send now, the `audience` newsletter_status returned; if either changed, nothing is sent. Sending reaches real people and cannot be undone |
| `cancel_newsletter_issue` | Cancel a scheduled send before it starts, or stop a send that is going out (`issueId` required); emails already sent stay sent |
| `resume_newsletter_issue` | Resume a paused send (`issueId` required) |
| `query_analytics` | Read cookieless site analytics reports, source breakdowns, reading depth, saved or ad-hoc funnels, and page health without visitor IDs or addresses |
| `publish_site` | Upload a local folder as a site and answer its `url`. Sends only what changed, leaves remote-only files alone unless `prune: true` moves them to the Trash (up to `pruneMax`, default 25, at most 100; never moves `site.json`, `_redirects`, nested sites or skipped paths), and claims the subdomain last |

Large HTML files (up to 8 MB) are read in pieces: an outline first, then the parts the agent needs, and small changes go through `edit_document`.

Sending newsletter issues needs an agent key made with "Can send newsletters". Moving files to the Trash (`trash_file`, and `publish_site` with `prune: true`) needs an agent key made with "Can move files to Trash" (at most 100 files an hour per key; `list_trash` and `restore_from_trash` need Edit HTML files access, from either an agent key or a browser sign-in). Both settings are chosen only when you make the key.

## Use it from the command line

```bash
claycli login [--browser | --start | --wait] [--hyperclay-url <url>]
claycli logout [--hyperclay-url <url>]
claycli status [--hyperclay-url <url>] [--json]
claycli server [<address>]
claycli mcp [--read-only] [--hosts <a,b>]
claycli list [where] [--cursor <id>]
claycli read <document> [--select <css>] [--range <start:length>] [--max-chars <n>]
claycli read <document> --outline [--depth <n>]
claycli read <document> (--find <text> | --regex <pattern>) [--limit <n>]
claycli data <document> [--write <json|-> --if-match <etag>]
claycli data --site <site> [--write <json|-> --if-match <etag> [--replace-all]] [--account <name>]
claycli edit <document> (--find <text> --replace <text> [--occurrence <n>] | --edits <file.json>) --if-match <etag>
claycli save <document> --file <path|-> --if-match <etag>
claycli create <path> --file <path|-> [--public | --private] [--account <name>]
claycli versions <document> [--before <id>]
claycli version <document> <version-id> [--select <css>] [--range <start:length>]
claycli restore <document> <version-id> --if-match <etag>
claycli subdomain (<document> | --site <site>) <name> [--account <name>]
claycli subdomain remove (<document> | --site <site>) [--account <name>]
claycli sites [<site>] [--account <name>] [--cursor <id>]
claycli files <path> [--account <name>] [--cursor <id>]
claycli domain add (<document> | --site <site>) <domain> [--also-www]
claycli domain status (<document> | --site <site>)
claycli share status <document>
claycli share create <document> (view | edit)
claycli comments list (<document> | --site <site>) [--status <status>] [--thread <name>] [--after <id>]
claycli comments (approve | reject | restore | delete) <document> <id...>
claycli comments reply <document> <id> --body <text>
claycli comments mode (<document> | --site <site>) (auto-clean | pre-moderate-all) [--scope page|site]
claycli newsletter (status | issues) (<document> | --site <site>)
claycli newsletter (show | test) (<document> | --site <site>) <issue>
claycli newsletter draft (<document> | --site <site>) [--subject <text>] [--preheader <text>] [--format markdown|html] [--file <path|->] [--from-page <document>]
claycli newsletter update (<document> | --site <site>) <issue> --version <n> [--subject <text>] [--preheader <text>] [--format markdown|html] [--file <path|->]
claycli newsletter setup (<document> | --site <site>) (--create | --save) [--name <text>] [--from-name <text>] [--reply-to <email>] [--postal-address <text>] [--welcome on|off] [--welcome-subject <text>] [--welcome-file <path|->]
claycli newsletter domain (<document> | --site <site>) (set <domain> [--from <local part>] | verify)
claycli newsletter send (<document> | --site <site>) <issue> --version <n> (--audience <n> | --at <ISO time>)
claycli newsletter (cancel | resume) (<document> | --site <site>) <issue>
claycli analytics (<document> | --site <site>) <report> [--days <n> | --from <YYYY-MM-DD> --to <YYYY-MM-DD>] [--dim <name>] [--page <document>] [--steps <file|->] [--window <minutes>]
claycli publish <folder> <account folder> [--public | --private] [--subdomain <name>] [--account <name>] [--prune [--prune-max <n>]] [--dry-run]
claycli trash (list <folder> [--cursor <id>] | file <path> --if-match <etag> | restore <id>) [--account <name>]
claycli app sell (<document> | --site <site>) --price <dollars> [--name <text>] [--refund-days <0|14|30>] [--contact <email>] [--version <1.0.0>] [--country <US>]
claycli app status (<document> | --site <site>)
claycli app stop (<document> | --site <site>) [--give-away]
claycli app check (<document> | --site <site>) --version <1.1.0> [--notes <text>] [--move <old>=<new>]... [--retire <name>]...
claycli app ship (<document> | --site <site>) --version <1.1.0> --buyers <n>
claycli app sales [<document>] [--since <YYYY-MM-DD>] [--before <date>]
claycli app refund <sale> --amount <dollars>
```

Preview a site publish before sending anything, then run it again without `--dry-run`:

```bash
npx -y @panphora/claycli publish ./maya demos/maya --subdomain maya --dry-run
```

New HTML files from `claycli create`, `claycli publish`, `create_document`, and `publish_site` match their site when you leave visibility unset. In a site whose `index.html` is already public, a new page starts public so links to it work; everywhere else, it starts private so only people with access can open it. The first publish of a new site always starts private when visibility is unset, even when the new folder is inside a site that is already public, and later publishes to that site follow its own `index.html`. If the account's email address is not confirmed, a page with no setting chosen starts private instead of being refused. In a public site, a page with no setting chosen also starts private when it goes into a folder that is on for Send to Agent. Pass `--public` (`visibility: "public"` in MCP) to make a new page open to anyone, or `--private` (`visibility: "private"` in MCP) to keep a new page private in a public site; using both flags together is refused. An older server that does not recognize the setting would make every new page public, so creating a page there is refused. Replacing an existing page never changes who can open it, so make an existing private page public under Share on hyperclay.com. `create` returns `visibility`, and `publish` returns `privatePages` with the paths of pages in that publish that only people with access can open. "Private" is a setting for pages: a private publish also returns `openFiles`, the paths of the pictures, tables and other files that anyone with their address can open. `--dry-run` names every file that may be open before anything is sent, refuses a page without an `<html>` element, and refuses a folder that the key cannot reach, as the real run does.

```bash
npx -y @panphora/claycli publish ./maya demos/maya --public
```

An HTML file is `hyperclay:<id>`, its `hyperclay.com` URL, the dashboard's `https://hyperclay.com/_/open/<id>` link, or its connected custom-domain or site-folder address, with or without `?token=…`. A pasted share link's token is never sent to the server in the lookup. A site folder (a folder holding its own `site.json`) is its path in your account such as `demos/maya`, its address, or `hyperclay:<folder id>`. Content changes and `trash file` need `--if-match` with the etag from a read or `files` listing. `data --site <site> --write` updates every page in the site from `site.json` and exits `1` when any page failed (`pages.failed`). `publish` sends only what changed (unchanged pages do not count toward the 60 saves a minute limit), answers the site's `url`, leaves remote-only files alone unless `--prune` moves them to the Trash for 30 days, and claims the subdomain last. A `_redirects` file at the top of a site folder sends visitors from retired addresses to new ones. Add `--json` to any command for machine-readable output.

Exit codes: `0` done, `1` refused or failed, `2` the file changed since it was read (the current etag is printed), `3` the host is not reachable, `4` not signed in, or the key is malformed, revoked or expired, `5` the host may or may not have saved the write (read the file before trying again).

Needs Node 20.18.1 or later.

## Renamed from Clay Agent

This package was `@panphora/clay-agent` through 0.7.0, with the command `clay-agent`. Nothing you set up under that name needs to change:

- `npx -y @panphora/clay-agent ...` keeps working. The old package passes every command to this one and is published again with each release, so it stays current.
- A key saved by `clay-agent login` still signs you in. New sign-ins are saved in `~/.config/claycli/`, and `logout` removes the key from both places.
- `CLAY_AGENT_KEY` and `CLAY_AGENT_URL` still work. `CLAY_CLI_KEY` and `CLAY_CLI_URL` win when both are set.
- An MCP entry named `clay` needs no edit.

## License

MIT
