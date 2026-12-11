# @panphora/claycli

Let AI agents read and edit [Hyperclay](https://hyperclay.com) HTML files and publish sites, from the command line or as an MCP server for Claude Code, Claude Desktop and Cursor.

> Works with hyperclay.com. Support for the HTML Clay and Hyperclay Local desktop apps comes in a later version.

## How it works

You make an **agent key** in the Hyperclay dashboard (account menu, **Agent keys…**; see [the docs](https://hyperclay.com/docs/agents/)): a named key that can be limited to one team or folder, and to reading, changing content, or full editing. You can revoke it at any time, and **Recent activity** in the Agent keys dialog shows what each key changed. The agent acts as you, with no more access than you have, and every change it makes to an HTML file is kept in the file's version history as "Recorded by you through <key name>", so any change can be restored.

With edit access, a key can also create and replace files and folders (HTML files, images, CSS, and `site.json`) and publish a local folder as a site. It can claim subdomains for HTML files and site folders, add custom domains, read their status and DNS records, and read or get share links. It can set up a site newsletter and sending domain, read the newsletter and issues, write drafts, and email the owner a test copy. A key made with "Can send newsletters" can send, schedule, cancel, and resume issues. Every file change checks the version the agent read. If the file changed, Hyperclay refuses the write so the agent reads it again. Replacing a file keeps its old bytes as a backup. Agents never see subscriber emails. They cannot delete, rename, or move anything, make a private HTML file public, remove a custom or sending domain, change a set subdomain, or turn a share link off.

## Sign in

```bash
npx -y @panphora/claycli login
```

Paste the key when asked. It is saved in `~/.config/claycli/credentials.json`, readable only by you. The key is never accepted as a command-line argument (it would end up in your shell history), and it is never printed. `CLAY_CLI_KEY` works instead of a saved key.

```bash
npx -y @panphora/claycli status
npx -y @panphora/claycli logout
```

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
| `list_documents` | HTML files the key can reach |
| `read_document` | The whole HTML file when small; otherwise an outline, or the parts you select (`select` by CSS selector, `range` by offset) |
| `outline_document` | The element tree with selector paths and sizes |
| `find_in_document` | Where some text appears, with the element around it |
| `read_data` | The page's structured data, through its `api` rules |
| `write_data` | Change that data |
| `edit_document` | Replace exact text in the version read; each match must be unique |
| `save_document` | Save a whole HTML file |
| `create_document` | Create a new HTML file at a path, such as `notes/plan.html`. Missing folders are created; refused if anything is already there |
| `list_versions`, `read_version`, `restore_version` | Version history |
| `claim_subdomain` | Give an HTML file or a site folder its public address at `<name>.hyperclay.com`. Version history can't undo it, and a different name takes the dashboard |
| `list_sites` | Site folders the key can reach (each a folder holding its own `site.json`), with each one's address, home page and page count |
| `list_files` | Folders, HTML files and other files under a folder, with an etag for each |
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
| `publish_site` | Upload a local folder as a site. Sends only what changed, never deletes files that exist only on hyperclay.com (lists them as `remoteOnly`), and claims the subdomain last |

Large HTML files (up to 8 MB) are read in pieces: an outline first, then the parts the agent needs, and small changes go through `edit_document`.

Sending newsletter issues needs a key made with "Can send newsletters", chosen only when you make the key.


## Use it from the command line

```bash
claycli list
claycli read hyperclay:123 --outline
claycli read hyperclay:123 --select 'main > section'
claycli edit hyperclay:123 --find 'Draft' --replace 'Final' --if-match <etag>
claycli create notes/plan.html --file ./plan.html
claycli versions hyperclay:123
claycli subdomain hyperclay:123 my-tool
claycli subdomain (<document> | --site <site>) <name> [--account <name>]
claycli sites [--account <name>] [--cursor <id>]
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
claycli publish <folder> <account folder> [--subdomain <name>] [--account <name>] [--dry-run]
```

Preview a site publish before sending anything, then run it again without `--dry-run`:

```bash
npx -y @panphora/claycli publish ./maya demos/maya --subdomain maya --dry-run
```

An HTML file is `hyperclay:<id>`, its `hyperclay.com` URL, the dashboard's `https://hyperclay.com/_/open/<id>` link, or its connected custom-domain or site-folder address, with or without `?token=…`. A pasted share link's token is never sent to the server in the lookup. A site folder (a folder holding its own `site.json`) is its path in your account such as `demos/maya`, its address, or `hyperclay:<folder id>`. Content changes need `--if-match` with the etag from a read. `publish` sends only what changed, never deletes files that exist only on hyperclay.com, and claims the subdomain last. Add `--json` to any command for machine-readable output.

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
