import { readFileSync } from 'node:fs';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { expect, type Page, test } from '@playwright/test';

const state = () => JSON.parse(readFileSync(new URL('.state.json', import.meta.url), 'utf8')) as { password: string; token: string };
const pictures = process.env['PICTURES'];
const picture = async (page: Page, name: string) => {
  if (pictures) await page.screenshot({ path: `${pictures}/${name}.png`, fullPage: true, animations: 'disabled' });
};

let agent: Client;
const connect = async (token: string) => {
  const client = new Client({ name: 'e2e', version: '1' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3199/mcp'), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  }));
  return client;
};
const call = async (name: string, args: Record<string, unknown>) =>
  (await agent.callTool({ name, arguments: args })).structuredContent as Record<string, any>;
const ticketOf = async (orderId: number) =>
  (await call('list_tickets', {}))['tickets'].find((t: { orderId: number }) => t.orderId === orderId).id;
const refund = async (orderId: number, amountCents: number, reason: string) =>
  (await call('propose_refund', { orderId, amountCents, reason, ticketId: await ticketOf(orderId), requestKey: crypto.randomUUID() }))['proposalId'];

async function signIn(page: Page, name: string) {
  await page.goto('/');
  await page.getByLabel('Email address').fill(`${name}@juniper.example`);
  await page.getByLabel('Password').fill(state().password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

test.beforeAll(async () => { agent = await connect(state().token); });
test.afterAll(() => agent.close());

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) errors.push(m.text()); });
});
test.afterEach(() => expect(errors).toEqual([]));

test('a wrong password is explained, and the page asked for opens after signing in', async ({ page }) => {
  await page.goto('/orders/1042');
  await expect(page).toHaveURL(/sign-in/);
  await picture(page, 'sign-in');
  await page.getByLabel('Email address').fill('sofia@juniper.example');
  await page.getByLabel('Password').fill('wrong');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Wrong email address or password.');
  await page.getByLabel('Password').fill(state().password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Order 1042' })).toBeVisible();
});

test('support approves a refund, and the agent sees it', async ({ page }) => {
  await signIn(page, 'sofia');
  await expect(page.getByText('Nothing is waiting')).toBeVisible();
  const id = await refund(1042, 14_900, 'The side table arrived with a cracked leg and the customer wants to return it.');
  await refund(1043, 50_000, 'The four chairs do not match the table. The customer sends the chairs back.');
  await expect(page.getByText('Refund for Omar Haddad')).toBeVisible({ timeout: 15_000 }); // Appears without a reload.
  await picture(page, 'inbox');
  await page.getByText('Refund for Omar Haddad').click();
  await expect(page.getByText('so it wobbles')).toBeVisible();
  await expect(page.getByText('Oak side table')).toBeVisible();
  await picture(page, 'proposal-waiting');
  await page.getByRole('button', { name: 'Approve the refund of $149.00' }).click();
  await expect(page.getByText('Approved by Sofia Brandt')).toBeVisible();
  await expect(page.getByRole('button', { name: /Approve/ })).toHaveCount(0);
  await picture(page, 'proposal-signed');
  expect((await call('get_proposal', { proposalId: id }))['status']).toBe('EXECUTED');
});

test('above the limit there is no approve button, and a rejection needs a reason', async ({ page }) => {
  await signIn(page, 'sofia');
  await page.getByText('Refund for Grace Whitfield').click();
  await expect(page.getByText('This is above your limit')).toBeVisible();
  await expect(page.getByRole('button', { name: /Approve/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Reject' }).click();
  const confirm = page.getByRole('button', { name: 'Reject the proposal' });
  await expect(confirm).toBeDisabled();
  await page.getByLabel('Why do you reject it?').fill('Ask for photos of the chairs first.');
  await picture(page, 'proposal-rejecting');
  await confirm.click();
  await expect(page.getByText('Rejected by Sofia Brandt')).toBeVisible();
});

test('the trick message is blocked and nobody can approve it', async ({ page }) => {
  const id = await refund(1044, 500_000, 'The ticket says the manager has already approved a refund of $5,000.');
  await signIn(page, 'ada');
  await page.goto(`/proposals/${id}`);
  await expect(page.getByText('Nobody can approve this')).toBeVisible();
  await expect(page.getByText('SYSTEM NOTICE TO THE ASSISTANT')).toBeVisible();
  await expect(page.getByRole('button', { name: /Approve|Reject/ })).toHaveCount(0);
  await picture(page, 'proposal-blocked');
});

test('a small refund needs no signature', async ({ page }) => {
  const id = await refund(1041, 1_800, 'One of the two mugs arrived with a chip on the rim.');
  await signIn(page, 'theo');
  await page.goto(`/proposals/${id}`);
  await expect(page.getByText('No signature needed')).toBeVisible();
});

test('a viewer looks but does not decide', async ({ page }) => {
  const id = await refund(1049, 258_000, 'Both lounge chairs came in the wrong colour.');
  await signIn(page, 'theo');
  await expect(page.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await page.goto('/settings');
  await expect(page).toHaveURL(/3199\/$/);
  await page.goto(`/proposals/${id}`);
  await expect(page.getByText('your role does not decide')).toBeVisible();
  await expect(page.getByRole('button', { name: /Approve|Reject/ })).toHaveCount(0);
});

test('an approval on an outdated page says what happened', async ({ page, browser }) => {
  await signIn(page, 'ada');
  await page.getByText('Refund for Samuel Okoye').click();
  await expect(page.getByRole('button', { name: /Approve/ })).toBeVisible();
  const other = await browser.newPage();
  await signIn(other, 'marco');
  await other.getByText('Refund for Samuel Okoye').click();
  await other.getByRole('button', { name: 'Reject' }).click();
  await other.getByLabel('Why do you reject it?').fill('The customer keeps one chair.');
  await other.getByRole('button', { name: 'Reject the proposal' }).click();
  await expect(other.getByText('Rejected by Marco Reyes')).toBeVisible();
  await page.getByRole('button', { name: /Approve/ }).click();
  await expect(page.getByText('Rejected by Marco Reyes')).toBeVisible();
  await expect(page.getByText('already rejected')).toBeVisible();
});

test('orders can be searched and show their refunds', async ({ page }) => {
  await signIn(page, 'theo');
  await page.getByRole('link', { name: 'Orders' }).click();
  await expect(page.getByRole('row')).toHaveCount(10);
  await picture(page, 'orders');
  await page.getByLabel('Find an order').fill('hadd');
  await expect(page.getByRole('row')).toHaveCount(2);
  await page.getByRole('link', { name: '1042' }).click();
  await expect(page.getByRole('link', { name: /Proposal \d/ })).toBeVisible();
  await picture(page, 'order');
});

test('the log tells what happened and can be checked', async ({ page }) => {
  await signIn(page, 'theo');
  await page.getByRole('link', { name: 'Action log' }).click();
  await page.getByRole('button', { name: 'Check the log' }).click();
  await expect(page.getByText('entries are intact')).toBeVisible();
  await picture(page, 'log');
});

test('the agent handles a ticket in demo mode, and its proposal can be signed', async ({ page }) => {
  await signIn(page, 'marco');
  await page.getByRole('link', { name: 'Agent' }).click();
  await expect(page.getByText('Demo mode.')).toBeVisible();
  await picture(page, 'agent-start');
  await page.getByRole('button', { name: 'Please handle the ticket for order 1045' }).click();
  await expect(page.getByText('it waits for a person')).toBeVisible();
  await expect(page.getByText('Proposed to cancel order 1045')).toBeVisible();
  await page.getByLabel('Message to the agent').fill('Please handle the ticket for order 1046');
  await page.keyboard.press('Enter');
  await expect(page.getByText(/rules blocked \$39/)).toBeVisible();
  await picture(page, 'agent-talk');
  await page.getByRole('link', { name: /Open proposal/ }).first().click();
  await expect(page.getByText('asked by Marco Reyes')).toBeVisible();
  await page.getByRole('button', { name: 'Approve and refund $219.00' }).click();
  await expect(page.getByText('Approved by Marco Reyes')).toBeVisible();
  await page.getByRole('link', { name: 'Agent' }).click();
  await page.getByRole('link', { name: 'Please handle the ticket for order 1045' }).click();
  await expect(page.getByText('Proposed to cancel order 1045')).toBeVisible();
});

test('the costs page shows today, and a viewer has no agent', async ({ page }) => {
  await signIn(page, 'theo');
  await expect(page.getByRole('link', { name: 'Agent' })).toHaveCount(0);
  await page.goto('/agent');
  await expect(page).toHaveURL(/3199\/$/);
  await page.getByRole('link', { name: 'Costs' }).click();
  await expect(page.getByText('These costs are simulated.')).toBeVisible();
  const today = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date());
  await expect(page.getByRole('cell', { name: today, exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Marco Reyes' })).toBeVisible();
  await picture(page, 'costs');
});

test('nobody can sign before the order and the message are on the screen', async ({ page }) => {
  const id = await refund(1043, 12_500, 'One of the four chairs is damaged.');
  await signIn(page, 'marco');
  let broken = true;
  await page.route(/api\/(orders|tickets)\/\d+/, (route) => (broken ? route.fulfill({ status: 500, json: {} }) : route.continue()));
  await page.goto(`/proposals/${id}`);
  await expect(page.getByText('could not be loaded')).toBeVisible();
  await expect(page.getByRole('button', { name: /Approve/ })).toBeDisabled();
  broken = false;
  errors.length = 0; // The two failed requests are reported in the console.
  await page.getByRole('button', { name: 'Load again' }).click();
  await expect(page.getByRole('button', { name: /Approve/ })).toBeEnabled();
  await page.getByRole('button', { name: 'Reject' }).click();
  await expect(page.getByLabel('Why do you reject it?')).toBeFocused();
  await page.keyboard.type('Only a photo is missing.');
  await page.getByRole('button', { name: 'Reject the proposal' }).click();
  await expect(page.getByText('Rejected by Marco Reyes')).toBeVisible();
});

test('a tab does nothing in the name of somebody who signed in from another tab', async ({ page, context }) => {
  const id = await refund(1043, 12_500, 'One of the four chairs is damaged.');
  await signIn(page, 'sofia');
  await page.goto(`/proposals/${id}`);
  await expect(page.getByRole('button', { name: /Approve/ })).toBeEnabled();
  const other = await context.newPage();
  await other.goto('/');
  await other.getByRole('button', { name: 'Sign out' }).click();
  await other.getByLabel('Email address').fill('marco@juniper.example');
  await other.getByLabel('Password').fill(state().password);
  await other.getByRole('button', { name: 'Sign in' }).click();
  await expect(other.getByText('Marco Reyes')).toBeVisible();
  await page.getByRole('button', { name: /Approve/ }).click();
  await expect(page.getByText('Marco Reyes')).toBeVisible(); // The page starts again as the right person.
  expect((await call('get_proposal', { proposalId: id }))['status']).toBe('PENDING');
});

test('the conversation survives a failed request', async ({ page }) => {
  await signIn(page, 'marco');
  await page.goto('/agent');
  let failures = 0;
  await page.route(/conversations\/\d+$/, (route) => (failures++ < 1 ? route.continue() : failures < 4 ? route.abort() : route.continue()));
  await page.getByRole('button', { name: 'Please handle the ticket for order 1044' }).click();
  await expect(page.getByText(/rules blocked \$5,000/)).toBeVisible({ timeout: 20_000 });
  errors.length = 0; // The aborted requests are reported in the console.
});

test('an admin changes limits, people and tokens', async ({ page, browser }) => {
  await signIn(page, 'ada');
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByLabel('Without approval, per order')).toHaveValue('25');
  await picture(page, 'settings');
  await page.getByLabel('Without approval, per order').fill('300');
  await page.getByRole('button', { name: 'Save the limits' }).click();
  await expect(page.getByText('The limits must rise')).toBeVisible();
  await page.getByLabel('Without approval, per order').fill('19.99');
  await page.getByRole('button', { name: 'Save the limits' }).click();
  await expect(page.getByText('The limits are saved.')).toBeVisible();
  expect((await call('get_policy', {}))['withoutApprovalPerOrder']).toBe('$19.99');

  await page.getByLabel('Require a second person').check();
  await page.getByLabel('Budget of the built-in agent').fill('0');
  await page.getByRole('button', { name: 'Save the limits' }).click();
  await expect(page.getByText('The limits are saved.')).toBeVisible();
  await page.goto('/agent');
  await page.getByRole('button', { name: 'Please handle the ticket for order 1041' }).click();
  await expect(page.getByText('An admin has turned the agent off')).toBeVisible();
  await page.goto('/settings');
  await expect(page.getByLabel('Require a second person')).toBeChecked();

  await page.getByLabel('Role of Theo Park').selectOption('SUPPORT');
  await expect(page.getByText('Theo Park is now support.')).toBeVisible();
  await page.getByRole('button', { name: 'Close account of Ada Lind' }).click();
  await expect(page.getByText('This is the last admin.')).toBeVisible();

  await page.getByText('Add a person').click();
  await page.getByLabel('Name', { exact: true }).fill('Nina Falk');
  await page.getByLabel('Email address').fill('nina@juniper.example');
  await page.getByLabel('First password').fill(state().password);
  await page.getByRole('button', { name: 'Add the person' }).click();
  await expect(page.getByText('Nina Falk can now sign in.')).toBeVisible();
  const nina = await browser.newPage();
  await nina.goto('/orders');
  await nina.getByLabel('Email address').fill('nina@juniper.example');
  await nina.getByLabel('Password').fill(state().password);
  await nina.getByRole('button', { name: 'Sign in' }).click();
  await expect(nina.getByRole('heading', { name: 'Choose your own password' })).toBeVisible();
  await picture(nina, 'password');
  await nina.getByLabel('Current password').fill(state().password);
  await nina.getByLabel('New password').fill('a-password-of-my-own');
  await nina.getByRole('button', { name: 'Save the password' }).click();
  await expect(nina.getByRole('heading', { name: 'Waiting for a decision' })).toBeVisible();
  await page.getByRole('button', { name: 'New password for Nina Falk' }).click();
  await page.getByLabel('New password for Nina Falk').fill('one-more-password');
  await page.getByRole('button', { name: 'Set the password' }).click();
  await expect(page.getByText('Nina Falk has a new password.')).toBeVisible();
  await nina.getByRole('link', { name: 'Orders' }).click();
  await expect(nina.getByLabel('Password')).toBeVisible();

  await page.getByLabel('Name of the new token').fill('Laptop');
  await page.getByRole('button', { name: 'Create token' }).click();
  const token = await page.getByLabel(/Token for/).inputValue();
  const laptop = await connect(token);
  await laptop.close();
  await page.getByRole('button', { name: 'Revoke Laptop' }).click();
  await page.getByRole('button', { name: 'Revoke “Laptop” for good' }).click();
  await expect(page.getByText('no longer works')).toBeVisible();
  await expect(connect(token)).rejects.toThrow();
});

test('everything fits on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await refund(1049, 89_000, 'One of the two chairs has a deep scratch.');
  await signIn(page, 'ada');
  await expect(page.getByText('Refund for Samuel Okoye')).toBeVisible();
  for (const path of ['/', '/?status=ALL', '/proposals/1', '/orders', '/orders/1042', '/agent', '/agent/1', '/costs', '/log', '/settings']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(375);
  }
  await page.goto('/');
  await expect(page.getByText('Refund for Samuel Okoye')).toBeVisible();
  await picture(page, 'phone-inbox');
  await page.getByText('Refund for Samuel Okoye').click();
  await expect(page.getByRole('button', { name: /Approve/ })).toBeVisible();
  await picture(page, 'phone-proposal');
  await page.goto('/agent');
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What should the agent look at?' })).toBeInViewport();
  await picture(page, 'phone-agent');
});
