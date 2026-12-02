# Customer payment links — release and recovery

This branch adds authenticated customer booking history and optional Razorpay Standard Payment Links for the server-calculated outstanding balance of a completed trip. It does not deploy anything, collect a payment, send customer messages, or change booking/dispatch behavior. Existing native order/verify routes remain unchanged.

## Contract (customer app and future authenticated web clients)

- `GET /api/trips/customer-history?page=1`: Bearer customer JWT from the existing phone OTP login. Returns 20 trips per page and `hasMore`. Trips are selected by the authenticated phone, including phone/CRM bookings recorded against that number. Responses contain only displayed trip fields and bill totals/state/canPayOnline.
- `POST /api/trips/:id/payment/link`: same JWT; the trip phone must match. No client amount. Returns `{success:true,url,amountPaise}`. Creates or reuses one link per bill. The returned HTTPS Razorpay link can be shared via WhatsApp/web, but this change does not add a CRM sending button or send messages.
- `payment_link.paid`: raw-body signature verification runs before processing. Validated link reference, saved amount, currency, captured payment and order association are passed to the existing transactional/idempotent receipt service. Duplicate events use the same provider payment id. Browser return never marks a bill paid.

## Release sequence — not executed

1. Review and merge backend separately from app. Backend main auto-deploys: merging is a production release.
2. Existing `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` must be configured server-side. Never put secrets in app code or chat.
3. Add `payment_link.paid` to the existing `/api/payments/webhook` subscription, keeping `payment.captured`. Confirm the payment receipt indexes are ready.
4. Set `PAYMENT_LINKS_ENABLED=true` only after test-mode acceptance. Without this explicit flag the new endpoint returns 503 and history hides Pay Online. The webhook remains active so disabling creation never drops payments already made.
5. Deploy the app via the project's normal validated release process. No dependencies/native modules were added. Verify OTA runtime compatibility before publishing an update; no OTA or store release was performed here.
6. On an isolated test database with Razorpay TEST keys: pay a completed test trip, verify one receipt and correct outstanding amount; resend webhook, reverse event order, interrupt the app, return from checkout, and verify cash/hospital/waived bills cannot be charged. Then owner-controlled live acceptance, never by changing a real customer's bill to a test amount.

## Failure behavior and known operational limits

- A durable per-bill creation claim prevents concurrent clicks from creating multiple links. If the provider times out or the process dies after claiming, the claim deliberately stays set. Do NOT clear it and blindly retry: look up `paymentLinkReference` in Razorpay, reconcile whether the link exists, and attach its verified id/amount/URL or confirm no link exists before clearing. Webhooks can associate a payment by the reference even if saving the link response failed.
- This first version creates only one link per bill. Expired/cancelled links or a changed balance require operator reconciliation, rather than silently creating another payable link. A stale amount detected when opening a link causes cancellation of that link.
- A link already shared can still race a later cash payment/bill adjustment. Actual captured money is always recorded once; overpayment remains visible through existing reconciliation. Coordinate/cancel outstanding links before manual collection. No automatic refund is introduced.
- `payment.captured` may precede the link event and create an unmatched-order issue. Once the verified link event records the receipt, that specific issue is resolved. Currency/amount/association mismatches remain for owner review.
- History uses the existing phone suffix lookup; older phone strings with formatting inside the last ten digits may need data cleanup to appear.
- Only automated mocked/unit tests were run. Real Razorpay checkout, MongoDB transaction concurrency, device UI and production webhook subscription are still acceptance checks, not verified outcomes.

## Validation

`node node_modules/jest/bin/jest.js tests/paymentLinks.test.js tests/payments.test.js tests/appAuthOtp.test.js tests/tripCalls.test.js --runInBand --forceExit`

The payment-link tests cover ownership/auth, amount source, paid/waived/invoiced bills, duplicate create claims, ambiguous failure, reuse, stale balance cancellation, malicious URLs, history scope, signature verification, callback association and database failure retries. Receipt idempotency uses the existing payment service; a real replica-set concurrency test remains in release acceptance.
