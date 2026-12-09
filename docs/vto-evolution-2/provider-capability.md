# VTO Evolution 2.0 — Provider capability and outfit contract

Status: **SOURCE IMPLEMENTED, default-OFF.** Not deployed, not enabled, no paid
call made. Authority base: `rebuild/backend-authority-v2` @ `95bbbf1d`.

## 1. What changed

`vto-generate` accepts an additive, versioned **outfit** request beside the
existing single-garment request:

```json
{
  "requestId": "…",
  "origin": "commerce_product",
  "person": { "dataUri": "data:image/jpeg;base64,…" },
  "requestGeneration": "…",
  "outfit": {
    "version": 1,
    "garments": [
      { "slot": "top",    "garment": { "productRef": "…", "imageUrl": "https://…", "category": "oxford shirt" } },
      { "slot": "bottom", "garment": { "source": { "type": "closet_item", "closetItemId": "<uuid>" } } }
    ]
  }
}
```

A request **without** `outfit` takes the unchanged single-garment path. A
request with **both** `garment` and `outfit` is refused (`invalid_garment_input`,
stage `outfit_ambiguous`).

Success responses for an outfit add:

```json
"outfit": { "version": 1, "shape": "top_bottom",
  "garments": [ { "slot": "top", "productRef": "…", "source": { "type": "commerce_product" } },
                { "slot": "bottom", "productRef": "closet_item:<uuid>", "source": { "type": "closet_item", "closetItemId": "<uuid>" } } ] }
```

so every generated look stays bound to the exact identities that produced it.

## 2. Authority rules (all enforced before any reservation or paid call)

| Rule | Failure | Stage |
|---|---|---|
| `outfit` control off / absent / malformed | `feature_disabled` | `outfit_feature_control` |
| version ≠ 1, 0 or >2 entries, unknown slot, repeated slot, non-object entry | `invalid_garment_input` | `outfit_shape` / `outfit_slot_conflict` |
| full-body garment combined with any other slot | `unsupported_category` | `outfit_slot_conflict` |
| bottom-only while `allowBottomOnly` is false | `unsupported_category` | `outfit_bottom_only` |
| more than one inline (`user_supplied_garment`) entry | `invalid_garment_input` | `outfit_shape` |
| foreign / deleted / not-ready Closet item | `invalid_garment_input` | `outfit_owned_garment` |
| unsafe garment URL (RFC1918, loopback, metadata, non-https) per garment | `invalid_garment_input` | `outfit_garment_url_safety` |
| declared slot ≠ server-derived slot (e.g. trousers labelled `top`) | `invalid_garment_input` | `outfit_slot_mismatch` |
| category outside the slot's allowlist | `unsupported_category` | `outfit_category` |
| same productRef or same media in both slots | `invalid_garment_input` | `outfit_duplicate_garment` |
| selected provider does not declare the needed capability | `unsupported_category` | `outfit_provider_capability` |

Then the existing chain runs unchanged: K+ recheck at the paid boundary,
attempt reservation (one per outfit), exactly-once dispatch, accepted-task
recovery, attempt-scoped settlement, result validation.

The idempotency identity for an outfit is slot-ordered
(`outfit:v1|top=<ref>|bottom=<ref>`), so the same outfit in either entry order
collapses to one paid job, while a different outfit, an explicit Retry, or a
single-garment request for one of its pieces is a distinct intent.

No new failure code was added: the released client taxonomy is unchanged.

## 3. Feature control

Same governed row, no migration: `app_config.vto_generation.value.outfit`.

```json
"outfit": { "enabled": true, "bottomCategories": ["pants", "skirt"], "allowBottomOnly": false }
```

* Absent, non-object, `enabled` not literally `true`, or a malformed
  `bottomCategories` → **disabled**.
* It cannot turn VTO on: the parent `enabled` is checked first.
* `bottomCategories` is separate from `supportedCategories` on purpose:
  putting `pants` in `supportedCategories` would make a single-garment bottom
  eligible, which the provider cannot serve.
* `allowBottomOnly` is a second switch. Even when true, a provider that does
  not declare `bottomOnly` refuses.

Nothing in this change writes `app_config`; outfits stay off until an operator
adds the `outfit` object through the governed process.

## 4. Provider contract evidence (AILabTools Try On Clothes Pro)

Read-only documentation review, 2026-12-09. No API call was made.

| Question | Direct API docs (ailabtools.com / mintlify) | RapidAPI listing in use | Adapter decision |
|---|---|---|---|
| Upper + lower in one request | Documented: "Provide both to replace both upper- and lower-body clothing" | Recorded 2026-08-30 contract: `top_garment` required, `bottom_garment` optional | **`pairedTopBottom: true`** |
| Bottom-only | Current OpenAPI schema: `anyOf` top or bottom — bottom-only admitted | Recorded contract requires `top_garment`; current listing page is JS-rendered and could not be read | **`bottomOnly: false`** — not assumed from direct docs |
| Dress | "provide the garment as `top_garment` only" | same (existing adapter behaviour) | unchanged |
| Billing | "Each successful API request consumes 30 credits"; failed requests not billed | per-request; `usage.image_count` observed = 1 for one single-garment generation | **UNVERIFIED for paired requests** — see §6 |
| Polling | `/api/common/query-async-task-result` | `/api/rapidapi/query-async-task-result` (proven) | unchanged |
| Retention | Uploads deleted after processing; result URLs 24 h, not used for training | not independently confirmed | unchanged; K Scan stores no result |
| Limits | person/garment ≤ 10 MB, < 4096×4096 | 5 MB / 4096 recorded earlier | unchanged guarded fetch caps (8 MB fetch, payload ceilings) |

The paired request is **one** submit with both `top_garment` and
`bottom_garment`. There is no sequential two-call substitute anywhere in the
code. The lower garment goes through the same guarded fetch (per-hop SSRF
revalidation, content-type allowlist, capped read, container integrity check)
as the upper garment.

Sources read: the try-on-clothes-pro API and overview pages, the async-task
result page, the try-on-clothes-refiner page, the file-storage policy and the
price page on ailabtools.com / ailabtools.mintlify.app. The RapidAPI listing page returned
only its title.

## 5. Refinement API — evaluated, NOT implemented

`try-on-clothes-refiner` (direct API) takes `person_image`, `top_garment`,
optional `bottom_garment`, `coarse_image` (a prior try-on result) and a
**required `gender` field** (`woman`/`man`), `task_type=async`, ≤ 5 MB,
150–4096 px, and requires a full-body front pose with hands visible.

Not implemented because:

1. It is a **second paid generation** per look; cost and latency are not
   published on the refiner page.
2. It is not confirmed on the RapidAPI subscription in use.
3. `gender` would have to be **asked of the customer** — K Scan must not infer
   it from a photo — which is a new data-collection and consent decision.
4. It re-uploads the customer's photo plus the first result to the vendor: a
   new retention/disclosure surface.
5. The full-body/hands-visible pose requirement would reject many legitimate
   AI Photo inputs.

Re-evaluate only with: listing confirmation, a published price, a product
decision on asking for `gender`, a consent-copy update, and an approved cost cap.

## 6. Paid certification matrix (NOT RUN — needs an approved hard cap)

Staging only, synthetic or consented engineering images, mock-free real provider.

| # | Shape | Garments | Runs | Measures |
|---|---|---|---|---|
| 1 | top | commerce top | 2 | baseline latency, `usage.image_count` |
| 2 | full_body | commerce dress | 2 | dress path |
| 3 | top_bottom | commerce top + commerce trousers | 3 | **billed units per paired request**, latency, top/bottom fidelity |
| 4 | top_bottom | owned top + commerce trousers | 2 | owned-media signing path end to end |
| 5 | top_bottom | commerce top + owned skirt | 1 | skirt category |
| 6 | bottom | — | 0 | blocked: listing contract unconfirmed |

Total ≈ 10 successful generations. At the documented 30 credits/request the
nominal cost is small (the earlier single run was recorded at ≈ $0.008), but
the per-credit API price is **not confirmed** and paired billing is unknown,
so the cap must be set on the account, not inferred. **Proposed hard cap: US$5
and 15 submits**, owner-approved before run #1. Rows 3–5 decide whether one
paired request = one billed unit; until then outfit cost must be modelled as
up to 2 units.

## 7. Activation plan (owner-gated; nothing here is done)

1. Merge PR, Staging controlled deploy of `vto-generate` via the governed workflow.
2. Staging `app_config.vto_generation.value.outfit = { "enabled": true }`.
3. Run the paid matrix (§6) under the approved cap.
4. Record billed units, latency and the visual-quality rubric results.
5. Production: same governed deploy; outfit control stays OFF until a mobile
   build that sends `outfit` is approved and the owner flips it.
