# Setting up payments (Razorpay)

The Pro plan is a Razorpay subscription in Indian rupees, paid with UPI
Autopay, a card or a bank e-mandate. People type their details into
Razorpay's own checkout window; this app never receives or stores them.

Do everything in **test mode** first. Dashboard steps below follow Razorpay's
documentation as read in November and December 2026; menu names can move.

> **While a public site has test keys, anyone who signs up can get Pro for
> free** with Razorpay's published test payment details, including sandboxes
> that cost you money at Daytona. Test on your own machine where you can, and
> keep the test period on the public site short.

## Part 1: test mode

### 1. Keys

1. Sign in to the Razorpay Dashboard and switch it to **Test** mode.
2. **Account & Settings** > **API Keys** (under Website and app settings) >
   **Generate Key**.
3. Copy the **Key ID** (`rzp_test_...`) and the **Key Secret**. The secret is
   shown only once. Put neither in a file that is committed.

### 2. The Pro plan, in INR

1. **Subscriptions** (under Payment Products) > **Plans** > **+ New Plan**.
   If you can't see Subscriptions, or creating one later fails with "The
   requested URL was not found on the server", ask Razorpay support to enable
   Subscriptions.
2. Name it (for example "Bro Pilot Pro"), billing frequency **monthly**, every
   1 month, billing amount **your price in INR**. Keep it at ₹15,000 or less,
   the limit Razorpay gives for recurring card and UPI payments.
3. **Create Plan**, then copy its ID (`plan_...`). A plan can't be edited or
   deleted: to change the price, create another and change `RAZORPAY_PLAN_ID`.
   The pricing page shows whatever this plan charges.

### 3. Payment methods

1. **Subscriptions** > **Settings**: enable **Card**, **UPI** and
   **eMandate**, as you want to offer them. If UPI isn't offered, ask Razorpay
   to enable it (their FAQ calls UPI subscriptions early access).
2. **Account & Settings** > **Flash Checkout**: make sure it is on. Without it,
   Razorpay's subscription checkout can fail with "Oops! Something went wrong".

### 4. Try a purchase on your machine

1. Add to `.env.local`: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and
   `RAZORPAY_PLAN_ID`. Leave `BILLING_STUB_PLAN` unset, or it overrides the
   real plan.
2. Generate a webhook secret and add it as `RAZORPAY_WEBHOOK_SECRET`:

   ```bash
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

3. `npm run check:env` should show all four as set. Run `npm run dev` and open
   <http://localhost:3000/pricing>: your price and "Test mode" appear.
4. Sign in, press **Upgrade to Pro**, and pay with Razorpay's test details:
   [test cards for subscriptions](https://razorpay.com/docs/payments/payments/test-card-details/)
   or [test UPI IDs](https://razorpay.com/docs/payments/payments/test-upi-details/).
   The page should say you're on Pro within a few seconds. This works without
   webhooks, because the app asks Razorpay directly after the payment.
5. Press **Cancel subscription**: it should say Pro stays on until a date.

### 5. Deploy it, then add the webhook

Webhooks can't reach your machine (and Razorpay refuses several tunnel
services; their docs suggest `zrok`), so renewals and failures are tested on
the deployed site.

1. Vercel > project `bro-pilot` > **Settings** > **Environment Variables** >
   Production: add the four `RAZORPAY_...` variables, marking the secrets as
   Sensitive. The webhook secret must be the same value you give Razorpay.
2. Deploy this version (see "Deploying" in the README). Nothing needs doing to
   the database: the live site uses the database in your `.env.local`, which
   already has the new tables. If you give production its own database, follow
   `docs/database.md`.
3. Check `https://<your site>/api/health`: `features.payments` is `true`.
4. Razorpay Dashboard (Test mode) > **Account & Settings** > **Webhooks** >
   **+ Add New Webhook**:
   - URL: `https://<your site>/api/billing/webhook`
   - Secret: the webhook secret
   - Alert email: yours
   - Active events: `subscription.authenticated`, `subscription.activated`,
     `subscription.charged`, `subscription.pending`, `subscription.halted`,
     `subscription.cancelled`, `subscription.completed`,
     `subscription.paused`, `subscription.resumed`, `subscription.updated`
   In test mode Razorpay asks for a fixed one-time code, given on their
   [validate and test webhooks](https://razorpay.com/docs/webhooks/validate-test/)
   page.

### 6. What to check

On the deployed site, signed in with your own account. Vercel's logs show each
`POST /api/billing/webhook` and its status.

| # | Do | Expect |
| - | -- | ------ |
| 1 | Buy Pro | Pricing page and sidebar say Pro; the Dashboard shows the subscription active; webhook calls answer 200 |
| 2 | Open a bot's screen and Sandbox tab | Pro features work |
| 3 | Dashboard > the subscription > **Charge this now**, choose success | Still Pro; the renewal date moves on |
| 4 | Charge this now, choose failure | Pricing page says the renewal failed and until when Pro stays (3 days) |
| 5 | Keep failing (4 in a row) | The subscription is halted; Pro ends 3 days after the first failure |
| 6 | New subscription, then **Cancel subscription** in the app | Razorpay shows it cancelled at once; the app keeps Pro until the paid date |
| 7 | Cancel a subscription from the Razorpay Dashboard instead, immediately | The app hears of it by webhook, shows it cancelled and keeps Pro until the paid date |
| 8 | On a second test account with Pro: **Your data** > delete the account | Razorpay shows its subscription cancelled |
| 9 | Keep the browser console open during checkout | No `[Report Only]` messages; if there are some, keep them for `docs/csp.md` |

Razorpay says test card tokens last 3 days, so do the charge tests soon after
buying. It also says that in test mode, cancelling a UPI payment still
succeeds.

## Part 2: before live mode

- [ ] Every row above passes.
- [ ] The Razorpay account is activated (KYC): **Account & Settings** >
      **Activation details**.
- [ ] **Account & Settings** > **Business website detail**: your website, with
      links to **About us**, **Contact us**, **Pricing**, **Terms**,
      **Privacy** and **Refunds** pages, a sample invoice, and a test account
      if their reviewer needs to sign in. Razorpay reviews it (they say within
      3 working days), and live keys aren't available until then. The app has
      `/pricing`, `/terms`, `/privacy` and `/refunds`; **About us and Contact
      us pages don't exist yet**.
- [ ] A lawyer has reviewed `/terms`, `/privacy` and `/refunds`, and the DRAFT
      banners are gone.
- [ ] An accountant has told you what GST and invoices a subscription needs.
- [ ] The rest of `docs/launch-checklist.md` is "go" (own domain, Clerk
      production keys, replies running without your laptop).

## Part 3: switching to live

1. Switch the Dashboard to **Live** mode. Generate **live** API keys.
2. Create the plan again in Live mode (test plans don't exist there), and
   repeat step 3 of Part 1.
3. Add a **live** webhook with the same URL and events and a **new** secret.
4. Replace all four `RAZORPAY_...` variables on Vercel and redeploy.
5. `/api/health` shows `features.payments: true`, and `/pricing` shows the
   price without "Test mode".
6. Buy Pro once yourself with a real payment method. Then cancel the
   subscription and refund the payment in the Dashboard (a refund doesn't
   cancel the subscription).

Subscriptions made with test keys stop counting by themselves once the live
keys are in: the app only honours a subscription under the kind of key that
made it.

## How the app treats a subscription

| What happens at Razorpay | In the app |
| ------------------------ | ---------- |
| Activated, charged | Pro until the end of the paid period (plus 3 days' slack if the next charge's news is late) |
| A renewal fails (`pending`, then `halted`) | Pro for 3 days from the first failure, then Free. Razorpay retries and emails the person a link to change how they pay |
| Cancelled in the app | Cancelled at Razorpay at once, so nothing more is charged; Pro until the paid date |
| Cancelled or paused from the person's UPI app, or completed | Pro until the paid date |
| Pro ends | Bots beyond Free's limit are kept but read-only; nothing is deleted |
| Account deleted in the app | The subscription is cancelled first; if that fails, nothing is deleted |
| You refund a payment | Nothing changes: cancel the subscription too |

## If something looks wrong

| Symptom | Likely cause |
| ------- | ------------ |
| "Payments aren't set up" | A variable is missing or has the wrong shape (`npm run check:env`; `/api/health`) |
| Webhook calls answer 400 | The secret in Vercel and in Razorpay differ |
| Webhook calls answer 503 | `RAZORPAY_WEBHOOK_SECRET` isn't set on the server |
| Razorpay emails that the webhook was disabled | It failed for 24 hours: fix the cause, then enable it again on the Webhooks page |
| Paid, but still Free | Check the webhook calls; the pricing page's text says what the app knows |
| Checkout shows "Oops! Something went wrong" | Flash Checkout is off, or the subscription was cancelled or expired |
