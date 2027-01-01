# Changelog

## [Unreleased]

## [0.16.0] - 2026-12-31

### Added
- `claycli server <address>` makes claycli use your own Hyperclay server from now on.
- `claycli app sell` puts an HTML file or `--site` on sale on a server where selling is on, with `--price`, `--name`, `--refund-days`, `--contact`, `--version` and `--country`.
- `claycli app status` shows an app's offer and buyer counts, and `claycli app stop` stops new sales or makes the app free again with `--give-away`, on a server where selling is on.
- `claycli app check` with `--version`, `--notes`, `--move` and `--retire` tests a release against every version buyers have, and `claycli app ship` with `--version` and `--buyers` offers it to buyers on a server where selling is on.
- `claycli app sales` with `--since` and `--before` lists sales, and `claycli app refund <sale> --amount <dollars>` refunds a buyer in full and closes their copy on a server where selling is on.
- `claycli mcp` adds the `app_status`, `sell_app`, `stop_selling_app`, `check_app_release`, `ship_app_release`, `list_app_sales` and `refund_app_sale` tools on a server where selling is on.
- Commands that take a local HTML file, `claycli publish` and `create_document` accept `.hyperclay` files as well as `.htmlclay` and `.html` files.

### Changed
- `claycli server` with no address prints the server in use, and `claycli login`, `claycli status`, error hints and MCP tool descriptions name your connected server instead of `hyperclay.com`.
- Error hints and MCP instructions call the desktop app Hyperclay Desktop instead of HTML Clay.

### Fixed
- `claycli server <address>` and `claycli login` check that a custom server answers as Hyperclay before saving it or sending an agent key.
- Passing a `/_/open/<id>` link from another server stops with an error instead of looking up that file number on the server `claycli` is using.

## [0.15.0] - 2026-12-27

### Added
- `--private` on `claycli create` and `claycli publish` (`visibility: "private"` on `create_document` and `publish_site`) to keep a new page private even inside a site whose `index.html` is public. Passing `--public` and `--private` together is refused.
- `create` now returns `visibility`, and `publish` returns `privatePages`, the paths of pages in that publish that only people with access can open.
- `publish` returns `openFiles` when its pages are private: the paths of the files that are not pages and that anyone with their address can open. A server that does not say who can open a file gets all of them named, and so does a dry run.
- `list_files` returns `visibility` for each page and file, `"public"` or `"private"`, on a server that sends it.
- When an edit matches several places, the error lists `before`, the 80 characters in front of each match (for the first five matches).

### Changed
- New HTML files from `claycli create`, `claycli publish`, `create_document`, and `publish_site` now start private unless added to a site whose `index.html` is already public, where new pages start public so links to them work (or private if the account's email address is not confirmed). The first publish of a new site always starts private when visibility is unset, even when the new folder is inside a site that is already public, and later publishes to that site follow its own `index.html`. Pass `--public` (`visibility: "public"` in MCP) to make any new page open to anyone, or `--private` (`visibility: "private"` in MCP) to keep a new page private in a public site. Replacing an existing page never changes who can open it. An older server that does not recognize the setting would make every new page public, so creating a page there is refused.

### Fixed
- `publish --dry-run` refuses what the real run refuses: a page without an `<html>` element, and a folder that the key cannot reach.
- `claycli list <name>` now says when no account, site, or folder matches that name. Before, it printed an empty list.
- `claycli list` now refuses more than one name.
- `claycli list <your own account>` now works with an agent key that reaches only one folder.

## [0.14.0] - 2026-12-20

### Added
- Remove the `<name>.hyperclay.com` subdomain from an HTML file or a site folder with `claycli subdomain remove (<document> | --site <site>) [--account <name>]` and the `release_subdomain` MCP tool, so the address stops opening it and the name is free again. On a site folder, removing the subdomain also removes the automatic redirect line from `_redirects`. Local hosts refuse subdomain removal with `host-unavailable`.

### Changed
- Domain actions (`claim_subdomain`, `release_subdomain`, `add_domain`, `domain_status`, and `claycli publish --subdomain`) now require an agent key with "Can manage domains", or a "Full access" agent key (which covers every permission, including ones added later). Browser sign-ins do not get "Can manage domains", "Can send newsletters", or "Can move files to Trash".
- `claycli publish --subdomain` and `claycli publish --prune` check permissions up front before uploading anything.
- `claycli status` prints `Can manage domains: yes` or `no` when the key reports it.

## [0.13.0] - Unreleased

### Added
- Read and update a site folder's shared values in `site.json` with `claycli data --site <site>` and `claycli data --site <site> --write <json|-> --if-match <etag> [--replace-all]`, or `read_data` and `write_data` with `site` (and `replace: true`) in MCP. `claycli data` exits `1` when any page fails to take the new values (`pages.failed`).
- Inspect one site in full with `claycli sites <site>` (or `list_sites` with `site`): its address, page count, custom domains, newsletter, comments waiting for review, and the last 7 days of visits.
- Move, list, and restore files inside a site folder through the 30-day Trash: `claycli trash file <path> --if-match <etag>`, `claycli trash list <folder>`, `claycli trash restore <id>`, and the `trash_file`, `list_trash`, and `restore_from_trash` MCP tools. Moving files to the Trash requires an agent key made with "Can move files to Trash"; listing and restoring need Edit HTML files access, from either an agent key or a browser sign-in.
- `claycli publish --prune [--prune-max <n>]` (`publish_site` with `prune: true` and `pruneMax`) moves files that exist only on hyperclay.com to the Trash after every upload succeeds, capped at 25 files by default and up to 100 (`site.json`, `_redirects`, nested sites, collection records, and skipped paths are kept).

### Changed
- Browser sign-ins (`claycli login --browser`) now run every Clay CLI command directly on the hyperclay.com agent API, `claycli publish` and site data included. Moving files to the Trash and sending newsletters still require an agent key with the matching setting.
- `claycli publish` (`publish_site`) now includes the site's `url` in its answer.
- `claycli status` prints `Browser sign-in: "<name>" (<access>, <scope>)` for browser sign-ins, shows `Can send newsletters: yes` or `no` and `Can move files to Trash: yes` or `no`, and always includes `signedIn` and `base` with `--json`.

## [0.12.0] - 2026-12-13

### Added
- `claycli login --browser` signs in through the browser (`--start` and `--wait` split it into two steps for an agent), and calls to hyperclay.com go to its `/mcp` endpoint with that sign-in.
- `claycli analytics` and the `query_analytics` MCP tool report crawler and AI bot visits (`crawlers`).

## [0.11.0] - 2026-12-11

### Added
- `claycli newsletter setup` sets up a newsletter, and `claycli newsletter domain` sets the domain its issues send from.
- `claycli newsletter send` sends an issue now or schedules it for later, and `claycli newsletter cancel` and `claycli newsletter resume` stop a scheduled issue and put it back on.
- `claycli comments mode` sets how comments behave.
- The MCP tools `setup_newsletter`, `set_newsletter_domain`, `send_newsletter_issue`, `cancel_newsletter_issue`, `resume_newsletter_issue` and `set_comment_mode` do the same from an agent session.

## [0.10.0] - 2026-12-08

### Added
- Moderate the public comments visitors leave on an HTML file or site folder: `claycli comments list (<document> | --site <site>) [--status <status>] [--thread <name>] [--after <id>]`, `claycli comments (approve | reject | restore | delete) <document> <id...>`, `claycli comments reply <document> <id> --body <text>`, and the `list_comments`, `moderate_comments` and `reply_to_comment` tools. A listing carries each commenter's private email; a reply that contains any stored commenter email is refused. `claycli mcp --read-only` offers only `list_comments`.
- Draft site newsletter issues and email the owner a test: `claycli newsletter (status | issues | show | draft | update | test)` and the `newsletter_status`, `list_newsletter_issues`, `read_newsletter_issue`, `create_newsletter_draft`, `update_newsletter_draft` and `send_newsletter_test` tools. Agents never send an issue to subscribers; only the owner can, from the dashboard. `claycli mcp --read-only` offers only the three reading tools.
- Added `claycli analytics` and the `query_analytics` MCP tool to query cookieless first-party site analytics reports, source breakdowns, reading depth, page health, and saved or ad-hoc funnels without exposing visitor IDs or addresses.

## [0.9.0] - 2026-12-02

### Added
- Read an HTML file's live view link and edit link, or get one, with `claycli share status <document>`, `claycli share create <document> (view | edit)`, `share_status` and `create_share_link` (`mode`: `view` or `edit`). An existing link is returned unchanged, and agents cannot turn a link off. Both require an edit-access key and are hidden by `claycli mcp --read-only`.
- `claycli read <address>` and every command or tool that takes a `<document>` accept the HTML file's connected custom-domain address, its site folder's connected custom-domain or Hyperclay subdomain address, and `https://hyperclay.com/_/open/<id>`, with or without `?token=…`.

### Fixed
- Passing a pasted share link to a command or tool no longer sends its token to the server in the lookup.

## [0.8.1] - 2026-11-28

### Changed
- No user-facing changes.

## [0.8.0] - 2026-11-27

### Changed
- Clay Agent is now Clay CLI. The package is `@panphora/claycli` and the command is `claycli`. The home page is [claycli.com](https://claycli.com).
- New sign-ins are saved in `~/.config/claycli/credentials.json`.
- The variables are `CLAY_CLI_KEY` and `CLAY_CLI_URL`.
- An MCP client now sees the server as `claycli`.
- Everything set up under the old name keeps working. `npx -y @panphora/clay-agent ...` passes every command to this package at the same version, a key saved by `clay-agent login` still signs you in (and `logout` removes it), and `CLAY_AGENT_KEY` and `CLAY_AGENT_URL` are read when the new variables are not set.

### Fixed
- A malformed key in the saved credentials file is no longer reported as a bad `CLAY_AGENT_KEY`.
- When a credentials file cannot be read, the message names the file.

## [0.7.0] - 2026-11-20

### Added
- `write_data` and `restore_version` answer with `undoVersionId`, the version the write replaced, when the host names one.

## [0.6.1] - 2026-11-14

### Fixed
- HTML requests to a Clay lane are no longer rejected for carrying browser headers.

## [0.6.0] - 2026-11-14

### Added
- HTML Clay documents can be read through the local agent lane. Served folder addresses resolve to the files they point at.
- Data in HTML Clay documents can be saved, restored and written. Each change keeps a single operation id while its outcome is unknown.

### Changed
- HTML Clay's served folders and agent token are now found in its own config folder, not in a Hyperclay Local file.

## [0.5.1] - 2026-11-14

### Added
- Hints on `recovery-unavailable`, `operation-reused` and `save-already-applied` results from the HyperClay host, so a caller can tell these cases apart.

### Changed
- An operation id can be reused when calling the HyperClay host.

## [0.5.0] - 2026-11-14

### Added
- `@panphora/clay-agent/hosted` answers MCP over HTTP inside hyperclay.com, with the same tools as the stdio server except publishing and hosting.
- `create_document` and the `clay-agent create` command make a new `.html` or `.htmlclay` file.

### Changed
- In hosted mode, documents over 100,000 characters are not parsed. Literal text search still works on them, without element paths.
- In hosted mode, `edit_document` stops scanning once a find is known to be ambiguous.
- In hosted mode, at most four regex searches run at a time.

## [0.4.0] - 2026-11-12

### Added
- Publish a local folder as a site with `publish` or the `publish_site` tool. It sends only what changed, never deletes anything on hyperclay.com, and claims the subdomain last.
- Claim a subdomain for a site folder (a folder that holds its own `site.json`), from the CLI with `subdomain --site` or through MCP with `claim_subdomain`.
- List your site folders (`sites` and `list_sites`) and the files in a folder (`files` and `list_files`).
- Add a custom domain to a document or a site folder and check its DNS records and status (`domain add`, `domain status`, `add_domain` and `domain_status`). Agents can add domains, never remove them.
- A clear "hyperclay.com does not offer this yet." answer when hyperclay.com is older than clay-agent.

## [0.2.1] - 2026-11-07

### Changed
- No user-facing changes.

## [0.2.0] - 2026-11-06

### Added
- Claim a subdomain for a document from the CLI or through MCP.

## [0.1.1] - 2026-11-01

### Changed
- No user-facing changes.

## [0.1.0] - 2026-10-31

### Added
- A command line tool for reading and editing Hyperclay documents.
- An MCP server connects Claude Code, Claude Desktop and Cursor to Hyperclay documents so they can read and edit them.
- Access is authorized by a Hyperclay agent key.
- Reading a large document stays bounded: an outline within 8,000 characters, CSS selections and ranges within one budget, and search that is either literal or a regex with a time limit.
- Every write is tied to the version of the document the agent read.
- A write with an unknown outcome is reported as unknown.
- The agent key is only sent over https to the host it belongs to.
- The agent key never appears in output.
