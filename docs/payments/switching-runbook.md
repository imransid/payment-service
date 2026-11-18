# Runbook: switching gateways (Kashier, Telr)

For admins. All calls need `x-admin-key`. Add `x-admin-actor: <your name>` to every call, so the audit log names you (the kill switch refuses without it).

Two levers:

| Lever | Scope | Use it for |
|---|---|---|
| Connection settings (`priority`, `isEnabled`, `isFallback`, `supportedCurrencies`) | one client app | moving an app to another gateway, or one currency |
| Kill switch (`PUT /v1/admin/providers/:provider/status`) | every client app | a gateway outage or incident |

**Old payments never move.** A payment keeps the gateway and connection it started on, for status checks, webhooks, reconciliation and refunds. Switching only changes where **new** payments go.

## 1. Look before you switch

```bash
curl -s "$BASE/v1/admin/client-apps/$APP_ID/routing?mode=live&currency=AED" -H "x-admin-key: $ADMIN_KEY" | jq '{connections: [.connections[] | {provider, priority, isFallback}], error}'
```
Shows what a new live AED payment would try now: the primary first, then fallbacks. `error` explains when nothing fits (for example `NO_GATEWAY_AVAILABLE`).

## 2. Move one app to another gateway

Give the new gateway's connection a better (lower) priority than the old one:

```bash
curl -s -X PATCH $BASE/v1/admin/client-apps/$APP_ID/gateway-connections/$TELR_CONN_ID -H "x-admin-key: $ADMIN_KEY" -H "x-admin-actor: $ME" -H 'content-type: application/json' -d '{"priority":1}' | jq '{provider, priority, isEnabled}'
```

Other choices:
- `{"isEnabled": false}` on the old connection: it stops taking new payments at once.
- `{"isFallback": true}` on the old connection: it is tried only when the primary fails to create a checkout.
- Per currency: limit `supportedCurrencies`, or add a second connection with another priority.

Then run step 1 again to confirm.

## 3. Check the audit entry

```bash
curl -s "$BASE/v1/admin/audit-logs?entityType=gateway_connection&entityId=$TELR_CONN_ID" -H "x-admin-key: $ADMIN_KEY" | jq '.items[0] | {actor, action, before, after}'
```
Every connection change is logged with before and after (credentials masked).

## 4. Kill switch (gateway outage)

```bash
curl -s -X PUT $BASE/v1/admin/providers/telr/status -H "x-admin-key: $ADMIN_KEY" -H "x-admin-actor: $ME" -H 'content-type: application/json' -d '{"enabled":false,"reason":"Telr outage"}' | jq .
```
- New payments of **every** app skip Telr; each app's next connection by priority takes over.
- A payment that names `"provider": "telr"` fails fast with `PROVIDER_NOT_AVAILABLE`.
- An app whose only gateway is Telr gets `NO_GATEWAY_AVAILABLE` until Telr is back.
- `GET /v1/admin/providers` shows `isEnabled: false` and the reason. The audit log has `provider.disabled` (entity `provider`, id `telr`).

## 5. What happens to old payments

Nothing changes for them, on purpose (money may already have moved):
- the return page and reconciliation still ask Telr;
- Telr's Transaction Advice is still verified and applied;
- refunds still go to Telr;
- a held Telr payment (`pendingReason: ON_HOLD`) stays pending until the merchant decides in Telr Merchant Admin.

## 6. Undo

- Connection change: PATCH the old values back (the audit entry's `before` has them).
- Kill switch: `{"enabled": true}` on the same endpoint. The reason is cleared.

## Not allowed

- Replacing a connection's credentials with another merchant account (another Kashier `merchantId` or Telr `storeId`) once it has payments: 409 `GATEWAY_ACCOUNT_CHANGE_NOT_ALLOWED`. Old payments must keep using the old account. Create a new connection instead. A new key for the same account (rotation) is fine.
- Deleting a connection that has payments: 409 `GATEWAY_CONNECTION_IN_USE`. Disable it instead.
