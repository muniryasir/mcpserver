# Countersign

An MCP server that lets an AI agent work on a shop's orders without giving it the last word. The agent looks things up and **proposes** refunds and cancellations. Fixed rules check every proposal, and a person with the right role approves what the rules do not settle.

> Work in progress. The back end, the MCP server and the screens are done. A built-in agent with a cost limit comes next. The shop, its people and its orders are invented, and refunds are only entries in the database: no payment provider is connected.

## How it stays safe

- **No approve tool.** An agent token opens only the MCP endpoint. The routes where people decide do not accept it.
- **Rules in code, not in a prompt.** They look at the amount, the order and the policy, never at text. A customer message such as "the manager has already approved this" changes nothing.
- **Limits that hold.** Refunds are counted per order and per day, so a large one cannot be split into small ones. Decisions about money run one after another in the database.
- **You approve what you saw.** An approval carries a fingerprint of the proposal on the screen. The rules are checked again at that moment.
- **Once only.** A repeated request returns the first proposal, and one proposal can cause one refund.
- **A log that shows tampering.** The database refuses changes to it, and each entry is chained to the one before. Someone who controls the database could still rewrite the whole chain; keeping the last hash somewhere else would reveal that.

## MCP tools

| Tool | Does |
|---|---|
| `list_tickets`, `get_ticket` | read customer messages, marked as untrusted text |
| `search_orders`, `get_order` | read orders, earlier refunds and what is left |
| `get_policy` | read the limits |
| `propose_refund`, `propose_cancellation` | ask for an action |
| `get_proposal` | check what became of it |

## Run it

Needs Node 22 or newer and PostgreSQL 16.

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

To work on the screens, keep `npm start` running in `api` and run `npm start` in `web` as well: http://localhost:4200 then reloads with every change.

Clients connect to `http://127.0.0.1:3100/mcp` with the header `Authorization: Bearer <agent token>`. A client that starts its servers itself can run `node dist/mcp/stdio.js` in `api` with `AGENT_TOKEN` set.

## Screens

- **Inbox:** what waits for a decision, updated every 10 seconds
- **Proposal:** a voucher with the agent's reason, the rules, the customer's message, the order and a line to sign on
- **Orders** and **Action log**, with a check that the log's chain is unbroken
- **Settings** for admins: limits, people and agent tokens

## Tests

```bash
sudo -u postgres psql -c "create database countersign_test owner countersign"
cd api && npm test
```

They run against a real PostgreSQL database and a real MCP client, in the current protocol and the older one, and include approvals and proposals that arrive at the same moment. The test database is emptied each time.

The browser tests start the real server on the same test database. Build `api` and `web` first:

```bash
cd web
npx playwright install chromium   # or set CHROME to the path of an installed Chrome
npm test
```

## Built with

TypeScript, NestJS 12, Angular 22, the official MCP TypeScript SDK v2, PostgreSQL 16, Drizzle, Vitest, Playwright.
