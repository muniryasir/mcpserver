# Countersign

An MCP server that lets an AI agent work on a shop's orders without giving it the last word. The agent looks things up and **proposes** refunds and cancellations. Fixed rules check every proposal, and a person with the right role approves what the rules do not settle.

![A signed proposal: the agent's reason, the rules, and the signature of the person who approved it](docs/proposal.png)

> The built-in agent has only been tested in demo mode and against a stand-in for the Claude API, not yet with a real key. The shop, its people and its orders are invented, and refunds are only entries in the database: no payment provider is connected.

In demo mode the agent falls for a customer who claims that a manager has already approved $5,000. The server does not:

![The agent proposes the refund from the trick message, and the rules block it](docs/agent.png)

## How it stays safe

- **No approve tool.** An agent token opens only the MCP endpoint. The routes where people decide do not accept it.
- **Rules in code, not in a prompt.** They look at the amount, the order and the policy, never at text. A customer message such as "the manager has already approved this" changes nothing.
- **Limits that hold.** Refunds are counted per order and per day, so a large one cannot be split into small ones. Decisions about money run one after another in the database.
- **You approve what you saw.** An approval carries a fingerprint of the proposal on the screen. The rules are checked again at that moment.
- **Once only.** A repeated request returns the first proposal, and one proposal can cause one refund.
- **Access ends at once.** Whether a token still works, an account is open and its role is high enough is read again in the same transaction that moves the money, not only when the request arrives.
- **Two people, if you want.** A setting stops whoever asked the built-in agent for something from approving it.
- **A log that shows tampering.** The database refuses changes to it, each entry is chained to the one before, and every refund must have its entry. Someone who controls the database could still rewrite everything. The log page shows a code for the newest entry, and a copy of it kept elsewhere reveals that.

## MCP tools

| Tool | Does |
|---|---|
| `list_tickets`, `get_ticket` | read customer messages, marked as untrusted text |
| `search_orders`, `get_order` | read orders, earlier refunds and what is left |
| `get_policy` | read the limits |
| `propose_refund`, `propose_cancellation` | ask for an action |
| `get_proposal` | check what became of it |

## Run it

Needs Node 22.22.3 or newer (or 24.15 or newer) and PostgreSQL 16.

```bash
sudo -u postgres psql -c "create role countersign login password 'countersign'" -c "create database countersign owner countersign"
cd api
npm ci
cp .env.example .env
npm run build
npm run migrate
npm run demo     # prints the sign-in details and an agent token
cd ../web
npm ci
npm run build
cd ../api
npm start        # http://127.0.0.1:3100, MCP endpoint at /mcp
```

If PostgreSQL uses another port than 5432, change it in `DATABASE_URL` in `.env`.

To work on the screens, keep `npm start` running in `api` and run `npm start` in `web` as well: http://localhost:4200 then reloads with every change.

Clients connect to `http://127.0.0.1:3100/mcp` with the header `Authorization: Bearer <agent token>`. A client that starts its servers itself can run `node dist/mcp/stdio.js` in `api` with `AGENT_TOKEN` set.

## Screens

![The inbox](docs/inbox.png)

- **Inbox:** what waits for a decision, updated every 10 seconds
- **Proposal:** a voucher with the agent's reason, the rules, the customer's message, the order and a line to sign on
- **Agent:** a chat with the built-in agent, showing every tool it uses
- **Costs:** what the agent used, by day and by person, against a daily budget
- **Orders** and **Action log**, with a check that the log's chain is unbroken
- **Settings** for admins: limits, people and agent tokens

## The built-in agent

It reaches the shop only through the MCP server, like any outside client, and has no special rights. Proposals show who asked for them.

- **Demo mode** is on when there is no API key. The agent's words are scripted, while the tools, rules and approvals are real. For order 1044 the script falls for the customer's trick on purpose, to show that the server does not.
- **With your own key:** set `ANTHROPIC_API_KEY` in `api/.env` and restart. `AGENT_MODEL` can be `claude-haiku-5-5` (default, cheapest) or `claude-sonnet-5-6`. Calls are paid from your Anthropic account. What the agent reads, including customer names and messages, is sent to Anthropic.
- **Daily budget:** $1 at first, changed in Settings. Before each call the server sets aside a careful estimate of the most it can cost, and it refuses the call if that would pass the budget. Costs are calculated from the tokens Claude reports and the prices in `api/src/agent/model.ts`, so check those against the [current prices](https://platform.claude.com/docs/en/about-claude/pricing), and set a spending limit in your Anthropic account as well.
- **To use another provider,** write a class with the four members of `Model` in the same file.

## Tests

```bash
sudo -u postgres psql -c "create database countersign_test owner countersign"
cd api && npm test
```

They never call a paid API. They run against a real PostgreSQL database and a real MCP client, in the current protocol and the older one, and include approvals and proposals that arrive at the same moment. The test database is emptied each time.

The browser tests start the real server on the same test database. Build `api` and `web` first:

```bash
cd web
npx playwright install chromium   # or set CHROME to the path of an installed Chrome
npm test
```

## Known limits

- One shop, with invented orders. A real one would replace `api/src/shop` and connect a payment provider in `execute` of `api/src/proposals/proposals.service.ts`.
- Failed sign-ins are counted in memory, so a restart forgets them, and the app is meant to run as one process.
- There is no password reset by email. An admin sets a new one, and the person must then choose their own.
- On a public server, put it behind HTTPS, and set `SECURE_COOKIES=true` and `TRUST_PROXY` to the number of proxies in front.

## Built with

TypeScript, NestJS 12, Angular 22, the official MCP TypeScript SDK v2, PostgreSQL 16, Drizzle, the Claude API, Vitest, Playwright.
