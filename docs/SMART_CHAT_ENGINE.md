# Smart chat engine

Homigo does not use a language model in the pilot. Understanding is a pipeline of normalization, regular expressions, alias lists, and the current conversation state. The same words mean different things in different states. `understand-message.ts` may call `ai-understanding-client.ts` only when `WHATSAPP_AI_UNDERSTANDING=true` and a key exists. That client is instructed not to decide PIN validity, price, workers, or database updates. Low confidence is ignored. Leave it disabled.

## Pipeline

1. `parser.ts` produces text plus `inputKind`.
2. `handler.ts` drops delayed messages and maps a button or list id to a token such as `1` or `2` only when the id matches the pending question.
3. `understand-message.ts` normalizes and calls `extractBookingIntent` in `intent-extract.ts`.
4. `booking-intent.ts` classifies cancel, saved address, back, help, and worker questions.
5. `booking-flow.ts` applies the result only if the state allows it.
6. `location-correction.ts` merges area, PIN, flat, and building.
7. `context-builders.ts` writes the next JSON context.
8. `booking-messages.ts` picks en, mr, or hi copy.

Language is `customers.preferred_language`: `mr`, `en`, or `hi`. Detection is menu selection and script hints in the language step, not a statistical detector. Roman Marathi and Hinglish are handled by alias lists, not by translation.

## What the rules recognize

Examples that the deterministic code is written to handle:

| Customer text | Expected result | Mechanism |
|---|---|---|
| `Hi` | Greeting, not an area | greeting check; icebreaker words are non-localities |
| `Mala plumber pahije` | Service Plumber | service alias, not a problem sentence |
| `Bathroom tap leakage` | Problem text, not an area | `looksLikeProblemDescription` strips area |
| `Ho` / `Nahi` | Yes / no for the pending question | `extractYesNo` |
| `Te already dila aahe`, `Dila ahe`, `Pincode varach dila` | Keep the saved PIN | `looksLikePincodeAlreadyProvided` |
| `Same address`, `Toch address use kara` | Use saved address | `USE_SAVED_ADDRESS` |
| `Nahi, dusra service pahije` | Change service, not an area | `looksLikeUnspecifiedServiceChange` |
| `Plumber nako, electrician pahije` | Service becomes Electrician | named service wins over the unspecified-change rule |
| `Udya pathva` | Tomorrow, not an area | date words; `pathva` is an area stop word |
| `Kadhi milel` | Worker status question | `looksLikeArrivalOrStatusQuestion` |
| `Booking cancel kara` | Cancel | cancel intent before location |
| `Hello! I am interested in learning more about your business.` | Ignored as a promotional icebreaker | `looksLikePromotionalIcebreaker` |

`Bathroom madhla nal leak hotoy`, `AC repair karaycha aahe`, `Fan chalu hot nahi`, and `Plumber chahiye` are the kind of sentences the alias and problem lists aim to cover. They are not each asserted by a dedicated test in `scripts/test-whatsapp-hybrid.mjs`. Do not describe untested sentences as verified.

## Keyword dependence

This is not AI. It fails closed or asks again when the lists do not match.

- Service names and Roman/Devanagari aliases live in `intent-extract.ts` and `address-change-intent.ts` (`NAMED_SERVICE_RE`).
- Yes/no is a list: `ho`, `haan`, `ha`, `yes`, `nahi`, `nahin`, `no`, and a few phrases such as `ho tech`.
- Area tokens use a long stop-word list so words like `business`, `please`, and `pathva` are not localities.
- Problem text matches a word list (`leak`, `tap`, `bathroom`, `समस्या`, and similar). A sentence that describes a fault without those words is stored as a free-text problem only while phase is `problem_description`. In other phases it can still be misread if it looks like an address.
- PIN already-sent phrases are a regex. A novel wording will be treated as a missing PIN and Homigo will ask again.
- Ambiguous text should get a clarification. That is true only where a handler checks the intent. There is no general classifier confidence score in the deterministic path.

## Context that changes meaning

- `worker_assignment`: a location payload can update the address. An arrival question is answered and does not update the address.
- `problem_description`: the next non-location sentence is the problem. A PIN in that step is saved and the problem is not invented.
- `confirm_saved_address`: only `saved:yes` / `saved:no` or the text yes/no for that step.
- A greeting must not replace `booking_area`. Icebreaker and chatter return an empty extract.

## Persistence and locking

Context is the JSON column `whatsapp_conversations.context`. Important keys include `phase`, `service_id`, `problem_description`, `booking_area`, `booking_pincode`, `booking_flat_number`, `booking_building_name`, and schedule fields. `preserveCollectedBookingProgress` copies the problem forward. A brand-new service selection starts a fresh service context and does not keep the previous problem.

`conversation-lock.ts` stores `processing_lock` on the context so overlapping webhooks wait. Duplicate Meta retries are stopped earlier by `whatsapp_processed_events`.

## Known limits

- Five services, not a category tree. The list is the menu.
- Street and landmark are not separate extracted columns in the chat merge. Landmark exists on `customers.landmark`. Street stays inside `address_line` when present.
- One saved profile address, not an address book.
- Spelling that misses every alias is not understood.
- The optional AI client must stay disconnected for the zero-cost pilot.
