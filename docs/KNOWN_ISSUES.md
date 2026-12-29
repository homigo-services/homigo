# Known issues

Observed from source and from the 16 December 2026 live-test logs. Hosted rows were not repaired.

## Schema cache

The running server logged:

- `Could not find the 'expires_at' column of 'whatsapp_conversations'`
- `customers.building_name` missing from the schema cache

Migrations `019` and `020` define those columns. The hosted project PostgREST cache did not have them at that time. Chat stores expiry on context `customer_expires_at` and still saves core location fields. Building name may fail to persist on `customers` until 019 is applied. Do not apply it without approval.

## Address and language bugs that the code now targets

These were seen in live logs before the latest source changes. Unit tests cover the repaired rules. A handset retest after a server restart is still required.

- Icebreaker text `business` was stored as the locality and the PIN was cleared.
- A question `Kadhi milel` was stored as an area and cleared PIN 401404 during `worker_assignment`.
- Sending the area after a valid PIN asked for the PIN again.
- Typed `हाच` on a saved-address step moved to PIN collection when the saved profile had no valid PIN. That can be correct behavior after a cleared PIN. It is confusing in the chat.

## Product gaps

- No multi-address book. One customer profile address.
- No separate street or chat-collected customer name column.
- Problem text has no database column. It is copied into `service-request.original_message`.
- Service menu is five names, not categories.
- Admin cannot edit PIN codes in the UI.
- Settings page cannot save.
- Refunds are not implemented.
- AI understanding is unimplemented as a product feature. The client file is a disabled optional path.
- Biome reports format and style issues on large WhatsApp files. The production build still succeeded.
- `src/middleware.ts` is deleted. Anything that still documents middleware as that file is stale. The gate is `src/proxy.ts`.
- Legacy column names `sevice_request_id` and `Payment_mode` are easy to mistype in new queries.

## Live data

A customer conversation on 16 December 2026 was left mid address collection after PIN 401404. This documentation did not change that row. The customer should send the area on WhatsApp if the booking is still open.

## Prompt conflict

A request described a 40-PIN Palghar whitelist and said 410501 is accepted. The JSON file, `isHomigoServiceAreaPincode`, and `/admin/settings` all say the allowlist is `401404` only. Boisar `401501` is an excluded example. `410501` is absent. `400001` is rejected because it is not on the list.
