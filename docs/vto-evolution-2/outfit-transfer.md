# VTO Evolution 2.1 — Outfit Transfer, Replacement and Wardrobe Gap (source record)

This is the lane record for the 2.1 experiences. It describes what the source
does and what it does not do. It holds no environment state.

## 1. One core, three experiences

| Experience | Input | Core | Generation |
| --- | --- | --- | --- |
| Outfit Transfer ("Recreate a look") | Scanner detection candidates of an inspiration photo | `vtoInspiration.ts` → `vtoLookComposition.ts` | The existing single or paired request |
| Garment Replacement | The Studio's active selection + one closed intent | `vtoReplacement.ts` (PR-B) → `vtoLookComposition.ts` | The existing single or paired request, on explicit customer action |
| Wardrobe Gap | A Complete the Look result around a potential purchase | `vtoWardrobeGap.ts` (PR-C) → `vtoLookComposition.ts` | Only the ONE look the customer selects |

`composeVtoLook` is pure. It validates a selection against the VTO 2.0
selection rules, labels every piece truthfully and returns the request plan.
It never starts a generation.

### Piece statuses

| Status | Meaning |
| --- | --- |
| `exact_product` | The garment is the product itself (the launched product, or a product an existing authority matched exactly) |
| `confirmed_owned` | A Closet item that is itself the piece (an owned anchor, or an owned item a Complete the Look result named) |
| `owned_alternative` | A Closet item standing in for a piece it is not |
| `similar_alternative` | A commerce product standing in for a piece it is not |
| `missing` | A role the look needs that no reviewed piece fills |
| `unsupported` | Cannot be visualized (shoes, bags, jewellery), is an extra layer, or conflicts with a placed piece; never evicts anything |
| `unresolved` | Nothing chosen, or the chosen garment was refused (wrong slot, provenance, unsafe media, category not enabled, inline limit) |

A look is labelled `exact` only when every piece is itself and is visualized.
Otherwise it is `reconstructed`, or `styling_only` when nothing can be
visualized. No percentage match is computed or shown.

## 2. Privacy (Outfit Transfer)

- The inspiration photo is identified by the existing Scanner. Its image path
  runs the shared on-device privacy boundary before any dispatch: face masking,
  plate handling, metadata stripping and verified output, failing closed.
- `vtoInspiration.ts` receives only the Scanner's validated detection
  candidates (id, category, subtype, bounds). A piece keeps id, category, label
  and nothing else. Bounds are used for ordering and then dropped.
- A piece has no garment of its own. Only Closet items and verified commerce
  products can stand in for it, so no pixel of the inspiration image, and
  nothing about the person in it, can reach a try-on request. The try-on keeps
  using the customer's own photo through the existing person-photo authority.
- No body profile, measurement or fit claim is created.

## 3. Resolution order

For each piece, Closet items are listed first, then verified commerce
products. Each group is ranked by a transparent ordering: same VTO category,
then same slot, then shared descriptive words, then input order. Owned items
are always alternatives for an inspiration piece, because a photo of someone
else's outfit cannot prove the customer owns that exact garment. Only the
commerce authority can mark a product exact.

The customer chooses. A choice must be one of the options offered for that
piece, and a caller cannot upgrade an alternative to exact.

## 4. Whole-outfit transfer (research only, not implemented)

The 2.1 directive asks for a requirements record, not an implementation.

| Requirement | Why | Current state |
| --- | --- | --- |
| One request that renders >2 garments (layers, accessories) | A real outfit has more than top + bottom | The approved provider accepts at most one top and one bottom per request |
| No identity transfer from a reference photo | Privacy | Any "reference person to target person" endpoint would need the inspiration image; the current design never sends it |
| Separate privacy review for any reference-image endpoint | The image contains third parties | Not started |
| Cost per request and failure rate | Budget | Unknown. No paid call has been made |
| Quality rubric with independent ratings | Truthfulness | Not run |

Sequential generation (rendering one result onto another) is NOT used: each
pass degrades the image and doubles cost, and it is outside the approved
contract. A provider capable of whole-outfit transfer would be a provider
change, which needs owner approval before any evaluation spend.

## 5. Controls

All four experiences are read from `outfit.experiences` in the existing VTO
operator row. Each is independently switchable, default OFF, and can only be
true while outfits (and therefore VTO) are on. They decide whether a surface
is shown. They never widen what can be generated: every generation still
passes the client gates and then every server gate.
