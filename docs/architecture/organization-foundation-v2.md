# Organization Foundation v2 — Identity, Multi-Workshop and Sales Network

- **Status:** Accepted canonical contract (implementation in progress under #446)
- **Date:** 2026-08-28
- **Program:** #446
- **Decision record:** [ADR-0006](../adr/0006-membership-lifecycle-and-organization-relationships.md)
- **Extends:** [ADR-0005](../adr/0005-multi-organization-tenancy.md), [ADR-0007](../adr/0007-bounded-revocable-sessions-and-client-credentials.md) and [`docs/multi-organization-distribution-model.md`](../multi-organization-distribution-model.md)

> This document is the canonical architecture and implementation contract for
> Users, Memberships, Organizations, tenant isolation and the Sales Network.
> It distinguishes **implemented today** from **target required by #446**. Code
> and tests remain the authority for what is already implemented; this document
> is the authority for the ordered target and its invariants.

---

## 1. Why this foundation is P0

Granete already has a valuable multi-organization baseline:

- global `User` identities;
- `Membership` records with multiple roles per organization;
- organization-scoped JWTs;
- live revalidation of user, membership and organization state;
- row-level `organization_id` scoping in Go storage;
- platform administrators separated from workshop business access;
- audited, time-boxed support sessions;
- generated OpenAPI lifecycle contracts and typed errors;
- invitation-first onboarding with explicit account, membership and invitation states;
- PostgreSQL RLS enforced through tenant transactions and a non-owner runtime role;
- sales/manufacturing organization fields and manufacturing payload redaction;
- real PostgreSQL integration and cross-organization isolation tests.

Those decisions remain valid. The remaining program work is concentrated in
organization safety and incomplete cross-organization workflows:

- role changes and suspension do not protect the last active administrator;
- organization creation can leave an active organization without a complete
  catalog or bootstrap administrator;
- `parent_organization_id` describes hierarchy but not a commercial
  relationship with status, capabilities, terms, catalog and price policies;
- a normal store seller currently needs a membership in the factory to select
  it as manufacturer;
- a shared mutable `Project` aggregate is being used as the cross-organization
  boundary for sales, manufacturing and installation.

Adding new persisted business families before correcting this would spread the
same ambiguity into FurnitureInstance, DesignRevision, catalog publishing,
orders and later operational modules. Therefore #446 defines two mandatory
readiness gates before the normal roadmap continues.

---

## 2. Scope and bounded contexts

### 2.1 Identity

Owns:

- global user identity;
- authentication credentials and recovery;
- account-level status;
- sessions/devices and MFA enrollment;
- platform administrator flag.

Does **not** own:

- workshop roles;
- production sectors;
- customer/project portfolio;
- organization type;
- factory/store identity.

### 2.2 Organization Access

Owns:

- memberships;
- membership roles and effective capabilities;
- membership status and offboarding;
- organization-scoped sectors;
- invitations;
- seat enforcement;
- last-administrator invariant.

### 2.3 Organizations

Owns:

- organization identity, type and lifecycle;
- license and entitlements;
- atomic provisioning/readiness;
- organization settings and namespaces;
- suspension, offboarding and termination.

### 2.4 Sales Network

Owns:

- explicit relationships between organizations;
- relationship lifecycle, capabilities, terms and territory;
- factory catalog publications and store subscriptions;
- wholesale and retail price policies;
- cross-organization quote submission and order projections;
- installation-organization assignment.

### 2.5 Existing business contexts

This foundation does not absorb existing domain authorities:

- Sales owns customers, commercial quotes and retail outcome;
- Projects owns `Project` and stable physical `FurnitureInstance` identity per
  the Digital Thread #384;
- Design owns immutable `DesignRevision` snapshots;
- Engineering/Production own manufacturing truth and `ProductionRelease`;
- Installation keeps the visits/issues/punch/closeout model completed in #303;
- security audit does not replace project, stock or floor operational ledgers.

---

## 3. Implemented today vs target

| Concern | Implemented today | Required target |
|---|---|---|
| Identity | Global `users`; `active` boolean | Explicit account status; no workshop approval semantics |
| Workshop access | Active memberships with `roles[]` | Explicit membership lifecycle, version and history |
| Onboarding | Public register + legacy approve; invitations | Invitation-first; atomic accept for new/existing user |
| Team administration | Admin-only routes, direct updates | Capability-based commands, last-admin, offboarding, seats |
| Tenant enforcement | Middleware + scoped Go queries + tests | Same defenses plus tenant transactions and FORCE RLS |
| Organization lifecycle | `active` boolean | provisioning/active/suspended/offboarding/terminated/failed |
| Organization creation | Create + clone + membership as separate steps | Idempotent provisioning with readiness and compensation |
| Sales network | `OrganizationRelationship` (#453, not yet used to pick the factory of a project) and cloned catalog | `OrganizationRelationship`, publication, subscription, policies |
| Store→factory | Generic Project ownership fields | Immutable quote submission → factory-owned ManufacturingOrder |
| Installation access | Manufacturer-only routes | Explicit assigned installation organization |
| API contract | Manual Go/TS DTOs and casts | Versioned OpenAPI, generated types/client, runtime validation |
| Concurrency | Partial timestamps/BroadcastChannel | ETag/version + If-Match + idempotency commands |
| Audit | Append-only table written in the command transaction; readable timeline over a declared vocabulary (#461) | Outbox worker for asynchronous consumers, metrics and alerts |
| Web state | Zustand + manual fetch/server snapshots | Tenant-keyed server state; Zustand only for session/local UI |
| Web credential | Bearer JWT persisted client-side | Revocable bounded session with absolute 18-hour lifetime |

Nothing in the target column may be presented as already implemented until its
own issue and readiness gate are complete.

---

## 4. Non-negotiable invariants

### Identity and membership

1. `User` is a global identity, never a factory, store or job title.
2. Business access exists only through an active `Membership` in an active
   `Organization`.
3. Roles and sectors belong to the membership, never to the global user.
4. Account status and membership status are separate dimensions.
5. An organization administrator manages memberships, not arbitrary global
   identities.
6. B2B onboarding is invitation-first.
7. Accepting an invitation to Organization B creates/reactivates only the
   membership in B and enters B directly.
8. Suspending B never disables the user's membership in A.
9. Every active organization has at least one active administrator; the
   invariant is transactionally protected against concurrent changes.

### Tenant isolation

10. Tenant identifiers in request bodies are references to validate, never the
    source of authorization.
11. Cross-organization resource access is indistinguishable from a missing
    resource where existence itself is sensitive.
12. Go authorization and scoped repositories remain mandatory.
13. PostgreSQL RLS is a second barrier; the runtime DB role cannot bypass it.
14. Tenant context is established with `SET LOCAL` inside transactions and
    cannot leak through pool reuse.
15. Every new tenant table is registered in the RLS inventory and direct-SQL
    isolation suite in its first migration.

### Organization lifecycle

16. An organization is not active until provisioning readiness is complete.
17. No API may return an active success while catalog/settings/admin/bootstrap
    steps failed.
18. Create/provision and sensitive commands are idempotent.
19. Suspend/offboard/terminate preserve history and use explicit blockers;
    ordinary lifecycle commands do not hard-delete business data.

### Sales network

20. Cross-organization authorization comes from an active
    `OrganizationRelationship` plus actor capabilities, not from artificial
    memberships in the counterparty.
21. A relationship grants only named capabilities, never general tenant access.
22. Suspending a relationship blocks new operations but does not rewrite or
    delete historical orders.
23. Catalog and price artifacts used by a quote/order are immutable and pinned;
    never resolve accepted work from implicit `latest`.
24. Factory cost, wholesale price and store retail price have different owners
    and visibility rules.
25. Sales, manufacturing and installation do not share one unrestricted mutable
    aggregate.

### API, UI and audit

26. OpenAPI-generated DTOs/client are the Go↔React contract for these surfaces.
27. Behavior is selected by typed error code, not localized message substring.
28. Sensitive writes use expected version and explicit commands.
29. React success appears only after an authoritative commit or a complete
    optimistic mutation with rollback.
30. Every server-state cache key includes organization scope.
31. There are no silent fallbacks from new APIs to legacy APIs.
32. Critical business/security mutation and its audit/outbox record commit
    together.
33. Technical identifiers are English; user-facing copy is Spanish.

---

## 5. Canonical data model

The following shapes express responsibilities. Final SQL/Go/TypeScript names
may vary only if they preserve the same boundaries.

### 5.1 User

```ts
interface User {
  id: string;
  email: string;
  normalizedEmail: string;
  name: string;
  accountStatus: 'active' | 'disabled';
  emailVerifiedAt?: string;
  platformAdmin: boolean;
  lastLoginAt?: string;
  createdAt: string;
  updatedAt: string;
}
```

`User.accountStatus` answers whether the identity can authenticate. It does not
answer which workshop the person can enter.

### 5.2 Membership

```ts
interface Membership {
  id: string;
  organizationId: string;
  userId: string;
  status: 'active' | 'suspended' | 'left';
  roles: UserRole[];
  version: number;
  joinedAt: string;
  suspendedAt?: string;
  suspendedBy?: string;
  suspensionReason?: string;
  leftAt?: string;
  leftBy?: string;
  leaveReason?: string;
}
```

Membership lists include suspended/left records according to authorized
filters. They are not hidden by `WHERE active` and are not represented by the
user account status.

### 5.3 MembershipSector

```ts
interface MembershipSector {
  membershipId: string;
  sector: ProductionSector;
  assignedAt: string;
  assignedBy: string;
}
```

A user's sectors in Factory A do not apply in Factory B. Store/dealer
memberships cannot carry plant sectors.

### 5.4 Invitation

```ts
interface Invitation {
  id: string;
  organizationId: string;
  normalizedEmail: string;
  roles: UserRole[];
  status:
    | 'pending'
    | 'delivered'
    | 'opened'
    | 'accepted'
    | 'expired'
    | 'revoked';
  tokenHash: string;
  expiresAt: string;
  invitedBy: string;
  acceptedBy?: string;
  acceptedAt?: string;
  revokedBy?: string;
  revokedAt?: string;
  revokedReason?: string;
  version: number;
}
```

A raw token is returned/delivered once. Resend rotates it and invalidates the
previous token. Accept is transactional and idempotent.

### 5.5 Organization

```ts
interface Organization {
  id: string;
  slug: string;
  name: string;
  type: 'factory' | 'store' | 'dealer' | 'installation_partner';
  status:
    | 'provisioning'
    | 'active'
    | 'suspended'
    | 'offboarding'
    | 'terminated'
    | 'provisioning_failed';
  licensePlan: LicensePlan;
  version: number;
  createdAt: string;
  updatedAt: string;
}
```

`installation_partner` may be activated when #457 needs a first-class company
rather than forcing it into store/dealer semantics. Adding the type requires
contract and role-policy updates, never an ad-hoc UI flag.

### 5.6 OrganizationEntitlements

```ts
interface OrganizationEntitlements {
  organizationId: string;
  maxActiveMembers: number;
  maxSalesPartners: number;
  sketchupSeats: number;
  manufacturingEnabled: boolean;
  salesNetworkEnabled: boolean;
  advancedAuditEnabled: boolean;
  version: number;
}
```

Entitlements are enforced on the server. UI displays the resulting limits but
is not the gate.

### 5.7 OrganizationRelationship

```ts
interface OrganizationRelationship {
  id: string;
  sourceOrganizationId: string;
  targetOrganizationId: string;
  type:
    | 'sales_channel'
    | 'manufacturer'
    | 'installation_partner'
    | 'service_partner';
  status: 'draft' | 'invited' | 'active' | 'suspended' | 'terminated';
  capabilities: RelationshipCapability[];
  catalogPolicyId?: string;
  pricePolicyId?: string;
  territoryId?: string;
  validFrom: string;
  validTo?: string;
  termsVersion: number;
  version: number;
}
```

`parent_organization_id` is a migration aid only after #453. It cannot remain
the authorization source.

Implemented by #453 (`organization_relationships`, migration 000216):

- **Direction.** `type` says what the target is for the source. The source
  proposes and the target accepts. `sales_channel` (factory to store or dealer)
  and `manufacturer` (any workshop to a factory) are the same commercial link
  seen from each side, so a pair has at most one of them open.
- **Capabilities.** Each one belongs to one party; the other does not gain it:

  | Party | Capabilities |
  | --- | --- |
  | The one that sells | `catalog:consume`, `catalog:receive_updates`, `quote:submit`, `manufacturing_order:create`, `manufacturing_order:view_status`, `commercial_status:share` |
  | The one that manufactures | `quote:view`, `manufacturing_order:review` |
  | Source of `installation_partner` | `installation_order:assign` |
  | Target of `installation_partner` | `installation_order:execute` |

  `service_partner` has none yet.
- **Who does what.** Either party suspends or terminates, with a reason the
  other one reads; only the party that suspended reactivates. Terminating asks
  to confirm the exact number of open projects and changes none of them. The
  table's trigger enforces these rules for any statement of the runtime role.
- **Use.** `AuthorizeRelationshipAction` is the only way to act on the other
  organization. It requires an active membership in the acting one, an active
  relationship within its period, both organizations active without an expired
  license, the exact capability on the acting side and a resource bound to the
  two parties. An organization without a license plan passes: it is how a factory
  creates its stores.
- **Limits.** `sales_network_enabled` and `max_sales_partners` apply to proposals
  only when the platform set them on purpose (`platform_override`).
- **Creation.** A store that a factory creates is born connected, in the same
  transaction. Existing valid parent links became active relationships; the
  migration reports the others as warnings and leaves them unconnected.
- **Audit.** Each change leaves an event in both organizations. The copy of the
  other one does not carry the address of the person.
- **Factory of a project.** Another workshop manufactures only under an active
  relationship that grants `manufacturing_order:create` to the one that sells.
  Belonging to the factory's team or knowing its id is not enough. With one
  factory available the server takes it; with several it answers
  `FACTORY_CHOICE_REQUIRED` and the person chooses; without one, or with an
  unknown id, `FACTORY_NOT_AUTHORIZED`. `GET /manufacturers` lists the available
  ones to whoever creates projects. The project keeps the relationship in
  `manufacturing_relationship_id`, a trigger repeats the rule for the runtime
  role, and ending the relationship does not change existing projects.
- **Changing the terms** (migration 000218). Terms are the capabilities and the
  end of the period, changed only while the relationship is active. Giving
  something up (fewer capabilities, an earlier end) takes effect at once for
  either party and increases `terms_version`. Anything wider stays in
  `pending_*` and grants nothing until the other party accepts that exact
  version; the other party can decline it and its author can replace or withdraw
  it. A period that ended is extended the same way. The table's trigger repeats
  these rules, and existing projects do not change. The events
  `relationship_terms_proposed`, `relationship_policy_updated` and
  `relationship_terms_declined` carry the terms before and after.
- **`parent_organization_id`** is deprecated. It records who created an
  organization and activates that child during its provisioning. The network of
  a factory and the stores that keep it from closing come from the relationships
  of the stores it created; an independent workshop connected by proposal does
  not appear there.
- **Screen** (#459). Settings lists the relationships of the workshop, says what
  each party may do and runs every command. Administrators act, sales managers
  read. The names of who holds each capability are pinned between Go and
  TypeScript by `contracts/relationshipCapabilities.contract.json`.
- **Pending.** `catalogPolicyId`, `pricePolicyId` and `territoryId` (with #454
  and #455) and the rest of the network screens (#459).

### 5.8 CatalogPublication and subscription

```ts
interface CatalogPublication {
  id: string;
  factoryOrganizationId: string;
  version: number;
  status: 'draft' | 'published' | 'retired';
  sourceFingerprint: string;
  manifest: CatalogPublicationManifest;
  publishedAt?: string;
  publishedBy?: string;
}

interface StoreCatalogSubscription {
  id: string;
  relationshipId: string;
  storeOrganizationId: string;
  factoryOrganizationId: string;
  status: 'active' | 'suspended' | 'ended';
  currentPublicationId: string;
  updatePolicy: 'manual' | 'auto_non_breaking';
  version: number;
}
```

Published versions are immutable. Store commercial overlays are separate rows
and cannot mutate factory manufacturing definitions.

Implemented so far (#454, migration 000219): the factory side.

- **Draft.** A factory has at most one. It keeps only which products were chosen
  and shows the catalog of today. Administrators and engineers prepare it; only
  an administrator publishes or retires. A support session reads.
- **Projection.** `engine.BuildCatalogPublication` copies named fields into
  separate types: names, images, measures, presets, parameters without their
  bindings, and the choices of a sale with their active options. Costs, waste,
  suppliers, recipes, formulas, machining, notes and stock have no field to
  travel in. A material role without a curated group offers every active board,
  as in the factory's own screens.
- **Fingerprints.** `content_fingerprint` identifies what the stores receive.
  `source_fingerprint` also covers how the products are built; it is private to
  the factory and is what `review` returns and `publish` must repeat. If the
  catalog moved in between, publishing answers `CATALOG_DRAFT_STALE`.
- **Review.** Compares with the last offered version and separates breaking
  changes: a removed product, preset, parameter, choice or option, a narrower
  range, or something new that is required. A change only in the recipe is
  reported as `manufacturing` to the factory and is not breaking. The review also
  lists what blocks publishing (missing product, measures, definition or options,
  and a draft equal to the last version).
- **Publishing.** Freezes manifest and products in one transaction, over one
  coherent view of the catalog, and takes the next number. A trigger repeats the
  rules for the runtime role: nothing published is edited or deleted.
- **Retiring** needs a reason. The version still resolves.

And the store side (#454, migration 000220):

- **Subscription.** One open row in `store_catalog_subscriptions` per
  relationship. It names the version the store uses. `suspended` is not stored:
  it is derived from the relationship, which is the authority, so a suspension
  takes effect at once. Only the `manual` update policy exists.
- **Permissions.** `catalog:consume` lets the store subscribe and
  `catalog:receive_updates` lets it see and apply newer versions. A store created
  by its factory gets both. A relationship from before 000220 keeps its terms:
  adding the second one is a change of terms that the other party accepts.
- **Who.** The administrator of the store subscribes, applies and ends; every
  member of the store reads. The factory reads which version each store uses. A
  support session only reads.
- **What the store reads.** Never the tables of the factory. The functions
  `store_catalog_publication` and `store_catalog_publication_items` return what
  was published, without `source_fingerprint` or the notes of the factory. They
  answer for the versions the store used (kept in
  `store_catalog_applied_publications`, also after a retirement, a suspension or
  the end) and for newer published ones while the relationship brings updates.
  Before subscribing, a store sees only the number, date and size of the offer.
- **Applying.** The person names the version they reviewed. One transaction moves
  the row and writes the audit of both organizations. A trigger repeats the rules
  and locks relationship and publication, so a suspension or a retirement either
  came before or waits. There is no way back to an older version.
- **Overlays (migration 000221).** `store_catalog_overlays` keeps how a store
  presents a product: name, description, category, order, hidden, not available,
  a reference price and notes. The row has no field about how the product is
  built, and the API refuses unknown fields. Administrators and sales managers of
  the store write it; nobody else reads it, the factory included, and its audit
  stays in the store. It is keyed by store, factory and product, so it survives
  every version. The review of an update names the customized products that
  change or leave. The reference price enters no quote by itself (#455).
- **Copied catalogs (migration 000222).** A store starts with a full copy of the
  catalog of its factory, with other ids. `GET .../copies` compares each piece
  of furniture with the version in use, by code or by its link, and says
  `equivalent`, `commercial` (name, category, appearance or offered options),
  `manufacturing`, `unverified` or `unmatched`. The recipe is compared through
  `recipe_fingerprint`, which names boards, components and hardware by code; the
  database answers yes or no and the fingerprint never reaches the store. A
  version published before 000222 has none and answers `unverified`. The
  definition of each hardware is not compared.
- **Deciding.** The administrator of the store says `linked`, `own` or
  `pending`, all or none of a request. Only `equivalent` and `commercial` copies
  can be linked, and a product is one copy at most. Nothing is decided by the
  system and the copied furniture never changes. A link is not checked again by
  itself: the report shows the class of today next to the decision.
- **Quotes (migration 000223).** Every `QuoteRevision` of a store with an active
  subscription to the factory of the project records, when it is created, the
  relationship, the subscription, the publication and its number
  (`quote_revision_catalogs`), and for each unit the published product, its
  source version, its checksum and the published option of each choice
  (`quote_revision_catalog_items`). The database fills in version and checksum,
  accepts the rows only in the transaction that creates the revision and refuses
  any change later: they leave only with the whole project. Publishing, retiring
  or applying a version never moves a quote; the next revision records the
  version in use then.
- **Units that are not a product.** A unit is pinned only when its furniture is
  linked, still is built like the product of that version and every chosen
  option is offered with it. Otherwise the quote goes on and the unit says why:
  `own_product`, `not_linked`, `copy_changed`, `product_not_published` or
  `option_not_published`. `complete` is true when no unit has a reason. Measures,
  parameters, hardware finishes and changes inside a unit stay in the frozen
  commercial snapshot and are not compared. Revisions from before 000223, work
  that the workshop manufactures itself and stores without a subscription have
  no catalog; nothing is filled in afterwards.
- **Screen of the factory.** Settings → Red de Ventas prepares, reviews, publishes
  and retires, and says which stores use each version. It publishes the source
  fingerprint it showed; when the server refuses it as stale the screen reviews
  again before offering to publish. Migration 000224 only corrects the row
  estimates of the functions behind the list of subscriptions.
- **Screen of the store.** Settings → Talleres vinculados starts using a catalog,
  lists its products, shows what changes before applying a version and stops
  using it. The administration decides on versions; sales management reads them
  and, like it, edits how the store presents each product. The same place compares
  the copies and records which ones are the factory's.
- **Pending.** `priceBookVersion` (#455), retiring the copies, marketing images
  of the store and access to the ones of the factory, the `auto_non_breaking`
  policy and notices. Creating a store still clones the recipes of the factory, for
  the server alone.
- **Copies without costs (migration 000231).** The clone of a store or dealer
  gets zero for boards, edges, hardware and labor, and
  `workshop_settings.catalog_costs_withheld` says that those zeros are not
  costs. The mark has no way back and no settings request changes it. Such a
  store has a retail price or none: its quote answers 409 naming the furniture
  that lacks one, a project does not close, and the live calculation carries
  `price_missing` instead of an amount. Stores created before keep their costs
  until their factory removes them.
- **Removing the costs of an older store (migration 000232).** Only an
  administrator of the factory that created the store, once. The factory never
  reads rows of the store: `store_catalog_costs_review` answers counts and
  whether the store is ready, and `remove_store_catalog_costs` checks it all
  again, needs the number of copied furniture without a price that the person
  saw, writes the zeros and sets the mark of 000231. A row came from the factory
  when it has a code of the factory or was written together with the store; the
  rest is not touched. Quotes and the price history of the store stay, with the
  costs they had.

Decided on 2026-12-31: a store sees the factory's furniture in 3D, and not its
recipe (formulas, joints, drillings, hardware lists, cut lists).

- **The server draws.** `POST /api/furniture/previews` resolves up to 200
  furnitures and answers what a 3D view needs: placed pieces with their final
  size and material, drawn hardware, and mechanical assemblies. It never sends a
  formula, a quantity or an edge band, and a failure gives a general reason
  without quoting the recipe. Web sessions only.
- **Same drawing.** `contracts/furniturePreview3d.contract.json` holds the
  drawing the browser makes with the recipe; the server must return it and the
  web must draw it from the server's answer.
- **The web can ask.** The five 3D views ask the server for each module marked
  `recipeWithheld`.
- **New stores (migration 000242).** The clone keeps the recipe, because the
  server prices, draws and publishes with it, and marks the store with
  `workshop_settings.catalog_recipes_withheld`, which no request takes away.
  With the mark, the catalog reads of modules, structures, components,
  sub-assemblies, hardware drilling, joinery profiles and side assignments leave
  the recipe out, and writing one is refused. The server fails instead of
  answering when it cannot read the mark.
- **Options without the recipe.** Each withheld module carries `option_roles` and
  `agregado_choices`, derived from the recipe;
  `contracts/withheldRecipes.contract.json` pins that the web asks for the same
  groups with either. `resolveBom` refuses a withheld module, so no cut list or
  price comes out of an empty recipe.
- **SketchUp.** The plugin builds real pieces, so `/furniture/definitions`, its
  layout and `/furniture/authoring/resolve` still give a marked store every placed
  piece and the hardware it draws. They leave out operations, derived hardware,
  joinery statuses, profile demand, hardware that is not drawn, relationships the
  client did not send, and the text of the issues that explain a joint. The server
  derives all of it again on each resolve, and the fingerprint, the revision and
  the blocked status stay the same. The answers keep their contract, so installed
  plugins read them: `contracts/withheldAuthoringResolve.contract.json`.
  `/furniture/authoring/preview` is refused.
- **Older stores (migration 000243).** Only an administrator of the factory that
  created the store, once, with the same shape as removing the costs:
  `store_catalog_recipes_review` answers what is missing and
  `withhold_store_catalog_recipes` checks it again and sets the mark of 000242.
  The costs go first, because a store with costs calculates its prices from the
  recipe. The mark covers the whole catalog, so it is refused while the store has
  modules, structures, components or sub-assemblies of its own; the factory learns
  that there are some, not which. `/furniture/definitions` answers another `ETag`
  with the mark, so a client does not keep the copy that had the recipe.

**Setup of a store (#459, migration 000244).** `GET /store-setups` answers, to
both sides of each open relationship, seven steps with their status and who does
them. Nothing is stored: `store_setups()` reads what each side decided, so the
guide cannot disagree with it. `ready` means that the store can quote at least one
product: relationship usable, version in use, a confirmed piece of furniture with a
purchase price, and a retail policy in force. It carries counts, never a price, a
person or a piece of furniture of the other side.

**Summary of the network (#459).** `GET /sales-network` answers, to who may see the
team of a factory, one row per store with an open relationship or with orders that
still count, and the totals of all. Everything is counted from the rows the factory
already reads (`ListSalesNetwork`); there is no stored counter.

- The orders received in the last 90 days are a cohort: accepted, rejected, cancelled
  and pending are how those orders are today and add up to the received ones.
- An answer takes from a submission to the acceptance, rejection or question about it.
  The time of the store does not count. Without answers there is no average.
- Amounts are purchase prices, one per currency and tax rule, and only for who may see
  them. An order without a total is counted apart.
- Late is decided in the time zone of the factory.

### 5.9 Price ownership

```text
FactoryCost             factory-private
FactoryPriceBook        wholesale terms exposed by relationship policy
StoreRetailPricePolicy  store-owned retail rules
QuoteRevisionSnapshot   resolved immutable wholesale + retail snapshots
```

A store must not receive the factory cost stack merely to calculate retail.

**FactoryPriceBook (#455, migration `000225`, `/api/factory-price-books`).** A
price list belongs to one factory and to one exact `CatalogPublication`. Each
published product has one rule: a factor over its cost or a fixed price; a
general factor covers the products without a line. The factor follows the
formula of the workshop's own quotes: it multiplies materials, edges and
hardware, and the labor of the furniture is added as it is. A fixed price covers
the published measures with any option; special measures need another rule.

- `draft → active → retired`. One draft per factory; activating numbers the list
  and freezes its terms. Prices never apply to the past.
- Activation also freezes the recipes and costs it was reviewed with
  (`factory_price_book_bases`), so an active list always gives the same price.
  That row is factory-private and no API answer carries it; the server reads it to
  price a quote of a store (see "Prices of a store's quote").
- It is refused if the version of the catalog was retired, if the factory builds
  a product another way than published, if a product has no rule or no price, or
  if a cost changed after the review.
- Administration and sales management see and prepare lists, because they show
  costs; only administration activates and retires. Stores have no access yet:
  they receive the resulting price through the policy of their relationship,
  never the cost, the factor or the frozen basis.

**PartnerPricePolicy (#455, migration `000226`, `/api/partner-prices`).** The
factory chooses, for each commercial relationship, a price list, a discount, a
minimum over the cost, payment terms, whether tax is included and whether the
sellers of the store see the prices. Without a list the store has no prices.

- Each change is a new version with its date, now or later. The last version
  already started rules; a newer decision replaces one that was waiting. Rows
  are never edited or deleted.
- The factory calculates the price of each product when it saves the version
  (own measures, first option of each required choice) and the row keeps only
  the result. If the discount goes under the minimum, the minimum rules.
- The store reads `/api/store-prices`, served by `store_partner_prices()`: the
  price of the products its version of the catalog has exactly as the list.
  Costs, factors, discounts, minimums and the name of the list do not travel. A
  retired or expired list and a stopped relationship leave it without prices.
- Administration and sales management of the store always see them; sellers, only
  if the factory allows it; nobody else. In the factory, sales management
  previews and only administration commits. The store does not have to accept:
  what it already quoted does not change.
- **Screen of the factory.** Settings → Red de Ventas prepares, reviews, activates
  and retires lists, and gives each store its terms after showing what it would
  pay. Sales management may read the published versions of the catalog for it
  (`RoleCanSeeCatalogPublications`); preparing and publishing them did not change.
- Pending: price of other measures and options inside a store quote, and
  territory.

**StoreRetailPolicy (#455, migration `000227`, `/api/store-retail-policies`).**
The store sets its prices to the public, for each factory: a markup over what it
pays, a markup of its own for some products, rounding up, tax apart or included,
promotions with dates, and the discount sellers and sales management may give
without asking. The factory never reads any of it.

- Versions work as those of the factory: only added, from now or later.
- The price the store wrote for a product (`store_catalog_overlays.retail_price`)
  wins over the calculated one and is not rounded. A price in another currency
  leaves the product without price instead of being converted.
- Promotions do not add up: the best one applies.
- `/api/store-retail-prices` is what sellers read: price, promotion and their
  discount limit, never what the store pays or earns. Only administration and
  sales management see that, in the preview; only administration commits.
- The web shows that list to them in the showcase, tab «Precios», without the
  products the store hides.
- With the relationship stopped there are no prices to quote with; the history
  stays readable.
- Discounts over those limits need somebody else: see "Discounts of a store's quote".
- **Screen of the store.** Settings → Talleres vinculados shows what the store pays
  and defines what it charges, after a preview with the gain of each product.

**Prices of a store's quote (#455, migration `000228`, `storePrices` in the quote
revisions).** Each revision of a store that uses the catalog of a factory keeps
the version of both decisions, and for each active unit what it costs the store
and what the store charges, with its own measures and options. It is written in
the transaction of the revision and never changes.

- Only the store reads it. Inside the store, what it pays is for administration
  and sales management, and for sellers when the factory allowed it in the
  version that was used.
- The server calculates the purchase price with the costs the factory froze in
  its list. `quote_purchase_terms` returns them only inside the transaction that
  writes a quote of the store, while the relationship allows the catalog; no
  answer of the API carries them. The boundary against the store is the server.
- A unit without a price never stops the quote and says why: `not_in_catalog`,
  `no_purchase_price`, `needs_factory_quote` (special measures under a fixed
  price, changes inside, hardware added by the design), `other_currency` or
  `no_retail_prices`. A total with a missing unit is null.
- Quotes made before have no prices, and none are invented. A quote made while the
  relationship is stopped has none either.
- Hardware that depends on a profile is not in the costs of the list, so it is
  not in the calculated price either.
- When every active unit has a price in the currency of the quote, the retail
  price is the sale price of the quote: each line adds its units and the total
  adds the fixed labor of the project. `commercialSnapshot.retail` says so, with
  the version and how taxes go; the PDF and the workbook print the taxes. It
  covers the whole quote or nothing: otherwise the sale price is calculated from
  the store's catalog and margin as before, and `retail` is absent.
- The prices exist only once the revision is written and a snapshot is written
  once, so `CreateQuoteRevision` writes in a savepoint, and writes again at the
  prices it found. A price refresh preview does the same and undoes it.
- The estimate of a design cannot know them and says `retail_prices_need_a_quote`
  instead of another amount.
- A project that is still open has the same price. `POST /projects/{id}/calculate`
  prices one unit of each line as its quote would, writes nothing, and answers
  the total as `sale_price` with `retail_lines` per line; without a price for
  every line it keeps the calculation and leaves `retail_lines` out.
  `project_purchase_terms` (migration `000230`) gives the server the purchase
  terms only for a project of the current store, by the same rule as
  `quote_purchase_terms`. Hardware that a design adds is known once quoted.
- Closing such a project stores that price, whoever saves it: the snapshot of the
  browser is not taken, and the web adopts the one the server answers.
- Pending: the costs of the breakdown are still those of the store's copy of the
  catalog (#454).

**Discounts of a store's quote (#455, migration `000229`,
`:discount` on a quote revision and `/api/quote-discounts`).** A discount is the
next draft revision, `sourceType: discount`: the same units, catalog version and
prices as its source, copied by the database, with a percent off the price of
every furniture. `commercialSnapshot.retail` keeps the percent and the money, and
the PDF and the workbook print them.

- It only takes the last quote of a project, sold at the store's retail prices,
  with the relationship active and not past its validity. Later changes of prices
  do not move it: the discount is over what was quoted. The limits are the ones
  in force when it is given.
- It goes over the price after promotions, rounds each price to cents and leaves
  out the fixed labor. A new discount replaces the earlier one; 0 takes it away.
- Within the limit of the position it is applied at once. Over it, with a reason,
  a row of `quote_discount_requests` waits. Sales management approves up to its
  own limit and administration any; nobody decides their own, rejecting needs a
  note, and only who asked takes it back. The database refuses the rest.
- One request waits per quote. It names one revision, so a later one leaves it
  `expired` and it can no longer be approved. Both the decision and the new quote
  are written in one transaction with their audit event.
- A price refresh or a new quote from the design comes out without the discount.
  Losing the discount alone is not a change of prices.
- Sellers see their own requests, administration and sales management all of
  them. The factory sees neither the requests nor the discount.
- The web gives and asks for discounts next to the commercial cycle of the last
  quote, which no longer needs a design. The home screen lists what waits for a
  decision and, for a week, the answers to who asked. It polls every minute;
  there are no notices outside the application.

### 5.10 Cross-organization work

```ts
interface ManufacturingOrder {
  id: string;
  projectId: string;
  salesOrganizationId: string;
  manufacturingOrganizationId: string;
  relationshipId: string;
  sourceQuoteRevisionId: string;
  catalogPublicationId: string;
  catalogPublicationVersion: number;
  pricePolicyVersion: number;
  furnitureInstanceIds: string[];
  status: ManufacturingOrderStatus;
  version: number;
}
```

The Sales organization owns the customer-facing quote. The factory owns the
ManufacturingOrder and manufacturing subresources. Both may reference the same
Project/FurnitureInstances according to #384, without sharing unrestricted
write authority.

**Implemented so far (#456, migration 000233, `/api/manufacturing-orders`).**

- **What it pins.** A submission keeps the accepted quote, the catalog version,
  the purchase price of each unit and the version of those prices. Each unit
  must be a published product with a purchase price; otherwise the answer names
  the units that stop it. A clarification adds a submission and never edits one.
- **Writing.** Both parties read the four tables and none writes them:
  `submit_manufacturing_order` and `move_manufacturing_order` check the person,
  the side, the step, the version, the relationship and the quote. A project has
  one live order; retries and simultaneous requests end in the same one.
- **Who.** Whoever sells sends, answers and cancels until the factory accepts.
  Administration, sales management and production management of the factory
  review. Engineering only reads. Both workshops keep the audit of each step,
  without prices.
- **Relationship.** Sending needs `quote:submit` and
  `manufacturing_order:create`; reviewing needs `manufacturing_order:review`.
  With the relationship stopped a new order can only be rejected or cancelled, and
  what exists stays readable.
- **A replaced quote.** When the store accepts another quote the order keeps its
  own and says so; the factory cannot accept it and asks for clarification.
- **What the factory reads.** Never what the store charges. Purchase prices go
  to the administration and sales management of the factory, and to the sellers
  of the store only when the factory allows it.
- **Progress (migration 000234).** The factory commits to a day, changes it
  saying why, and marks the order in production, ready and completed. It needs no
  active relationship: what was accepted is finished. It reads and writes nothing
  of the production releases.
- **What the store follows.** With `manufacturing_order:view_status` it sees each
  step, its note and the committed day. Without it the order stays accepted for
  the store, in the order, the list and the audit trail.
- **Cancelling what was accepted.** Only the factory, saying why, until production
  starts (decided on 2026-12-30). The project can then send another order. A store
  that does not follow the progress learns of the cancellation and its reason,
  and not of the schedule before it.
- **Screens.** The store sends, answers, follows and cancels from the quote of the
  project, and its home shows what the factory asked or answered in the last week.
  The server says which actions are possible and names the units that stop it.
  The factory has its own list, `/store-orders`, in the menu once a store has
  sold something, and its home shows the orders waiting for it.
- **Earlier shared projects.** `/manufacturing-orders/missing` lists for the factory
  what a store sold or released and never ordered, with what is recorded: released,
  an accepted quote with or without the published catalog, or only marked as sold.
  It creates no order: those quotes pin neither a catalog version nor purchase
  prices, and inventing them would falsify the history.
- **Release (decided 2026-12-30).** The factory releases the project of a store,
  only while its order is accepted, scheduled or in production, and for the exact
  quote of the order. The design stays the one the store approved; its units are
  resolved as the products of the order, with the live recipes and materials of
  the factory. The release, its manufacturing snapshot, engineering and work
  belong to the factory: the store sees that it was released, never how it is made.
  Inner changes, materials other than the ordered ones and openings of the store
  (recessed grips, rebates) stop the release with a reason.
  The factory releases from the order it accepted; `organization_id` of a release
  says who released it.
- **The store does not release** what another workshop manufactures, in the server
  and in the row policy; what it released before stays. It still approves its design.

```ts
interface InstallationOrder {
  id: string;
  projectId: string;
  manufacturingOrderId: string;
  salesOrganizationId: string;
  manufacturingOrganizationId: string;
  assignedInstallationOrganizationId: string;
  relationshipId: string;
  installationJobId: string;
  status: InstallationOrderStatus;
  version: number;
}
```

The operational `InstallationJob`, visits, issues and punch items remain the
single implementation from #303. This boundary determines who is assigned and
which purpose-scoped data that organization may access.

**Implemented so far (#457, migrations 000237 and 000238, `/api/installation-orders`).**
The assignment, and the work of the assigned workshop. It has no screens yet.

- **Without a live order the manufacturer installs**, as before. Every installation
  that existed is recorded as assigned to it; nobody appears as having done it.
- **Who decides (2026-12-30).** Whoever sold the project: the store in the project of
  a store, the workshop itself in its own. `assigning_organization_id` keeps it.
- **When.** What another workshop makes needs a manufacturing order the factory
  accepted. A project has one live order; a lost, cancelled or closed one, none.
- **Who installs.** The seller, the manufacturer, or a workshop with an active
  `installation_partner` relationship of who decides. The request names the
  relationship and never an organization. Another workshop has to accept; who
  decides does not wait for itself.
- **Taking the work away.** Reassigning, declining and cancelling need a reason and no
  scheduled or started visit. The work done in `projects.installation` is not touched.
- **What an installer from outside reads.** Its order: the names of the project and
  of who gave it, scope and dates. Never the manufacturer, the order to the factory,
  the project, nor the steps of another installer. Once it gives the work back, or
  loses it, it reads nothing; its audit trail keeps what it did.
- **A stopped relationship** does not allow accepting. A live order stays readable and
  can be declined.
- **Who works it.** Only the workshop in charge: the one that accepted, or the
  manufacturer without a live order. While nobody accepted, nobody writes. The two
  workshops of the project keep reading it at `/projects/{id}/installation`; the
  store, from when it says who installs.
- **How one from outside works it.** At `/installation-orders/{id}/work`, over the same
  job and with the same rules. It reads furniture by name and whether it is ready,
  the customer, phone and address, and marks as installed what left the factory. The
  contact is there from accepting until the project is closed. Its events go to the
  history of who gave it the work, with the person.
- **Closing.** The installer completes the installation and records the conformity of
  the customer. Closing the project is of who assigned it, or of the one in charge
  when it is a workshop of the project.
- **Writing.** Only `create_installation_order` and `move_installation_order`, which
  lock the project like the visits do. Nobody edits the history.

---

## 6. Lifecycle machines

### Membership

```text
active ──suspend──> suspended ──reactivate──> active
   └────leave─────> left
```

`left` is historical and normally not reactivated without a new explicit
membership/invitation decision.

### Invitation

```text
pending → delivered → opened → accepted
   │          │          ├────→ expired
   └──────────┴──────────┴────→ revoked
```

Providers may not support delivered/opened initially. Missing telemetry stays
missing; the API does not label every historical record as pending.

### Organization

```text
provisioning → active
      │          ├→ suspended → active
      │          └→ offboarding → terminated
      └→ provisioning_failed → provisioning | terminated
```

### Relationship

```text
draft → invited → active ↔ suspended → terminated
```

Termination is not deletion and cannot silently retarget historical work.

### ManufacturingOrder

```text
submitted → factory_review
factory_review → clarification_required → resubmitted → factory_review
factory_review → accepted | rejected
accepted → scheduled → in_production → ready_to_ship → completed
```

These states do not replace Project stage, ProductionRelease or floor execution.

---

## 7. Authorization model

Every sensitive decision receives an actor context built by the server:

```ts
interface ActorContext {
  userId: string;
  sessionId: string;
  membershipId?: string;
  organizationId?: string;
  roles: UserRole[];
  capabilities: string[];
  supportSessionId?: string;
  platformAdmin: boolean;
}
```

### Organization-local action

Authorization requires:

1. active account;
2. active organization;
3. active membership in that organization;
4. required effective capability;
5. resource ownership/scope;
6. lifecycle and expected-version gates.

### Cross-organization action

Authorization requires all local conditions plus:

1. active relationship;
2. required relationship capability;
3. compatible organization types/status/entitlements;
4. resource bound to that exact relationship/organizations;
5. purpose-specific projection or data grant.

A seller in Store B never receives an artificial membership in Factory A merely
to submit an authorized quote.

### Team-management capabilities

Initial policy:

- admin manages all permitted organization roles;
- sales manager manages sales members only;
- production manager manages production/warehouse members and sectors only;
- no manager can assign admin or roles outside the managed capability set;
- support sessions preserve the real platform actor.

React may use capabilities to present controls, but Go remains the authority.

---

## 8. Tenant transactions and PostgreSQL RLS

### 8.1 Table classification

Every table belongs to one class:

1. tenant-owned;
2. explicitly shared by two/more organizations;
3. platform-global;
4. append-only ledger/audit with its own policy.

A policy inventory is versioned and checked by CI. A new table without a class
and policy fails the gate.

### 8.2 Runtime transaction context

Business transactions set local values from revalidated claims/service
commands:

```sql
SET LOCAL app.organization_id = '<uuid>';
SET LOCAL app.user_id = '<uuid>';
SET LOCAL app.membership_id = '<uuid>';
SET LOCAL app.support_session_id = '<uuid-or-empty>';
```

The app role:

- does not own protected tables;
- does not have `BYPASSRLS`;
- cannot disable row security;
- is separate from the migration role.

### 8.3 Policies

Tenant-owned rows compare the current tenant in both `USING` and `WITH CHECK`.
Shared rows use explicit sales/manufacturing/assigned organization fields or a
validated relationship binding. Platform access does not become an RLS bypass;
support creates one scoped actor context.

### 8.4 No initial-organization fallback

`InitialOrganizationID` may exist only in migration fixtures or explicit legacy
tooling. HTTP/runtime storage operations without organization scope fail loud.

### 8.5 Required tests

- A→B and B→A API operations;
- direct SQL under the app role;
- missing-filter repository mutation;
- pooled connection reuse;
- upsert/conflict targets;
- support/platform behavior;
- shared-resource policies;
- policy inventory and role attributes.

---

## 9. API and command contract

OpenAPI is the source for organization-foundation DTOs and the TypeScript
client. Public contracts avoid `map[string]interface{}`.

### Error envelope

```json
{
  "code": "LAST_ADMIN",
  "message": "La organización debe conservar al menos un administrador activo.",
  "fieldErrors": {},
  "requestId": "req_...",
  "retryable": false,
  "details": {}
}
```

UI behavior uses `code`; `message` is localized presentation.

### Concurrency

Mutable resources expose `version`/ETag. Writes supply `If-Match` or the
canonical equivalent. A stale mutation returns a typed conflict and never
silently overwrites.

### Idempotency

Critical creates/commands require `Idempotency-Key`, including:

- invitation create/resend/accept;
- organization provisioning;
- relationship proposal/accept;
- catalog publish/apply;
- price-book publish;
- quote submission;
- ManufacturingOrder/InstallationOrder creation.

Same key + same command returns the same result. Same key + different payload
returns `IDEMPOTENCY_CONFLICT`.

### Commands instead of generic aggregate PUT

Sensitive transitions use explicit commands, such as:

```text
ChangeMembershipRoles
SuspendMembership
TransferOrganizationAdmin
ProvisionOrganization
SuspendOrganization
ProposeRelationship
PublishCatalog
SubmitQuoteToFactory
AcceptManufacturingOrder
AssignInstallationOrganization
```

A generic `PUT Project` cannot change organization ownership, manufacture an
order submission or overwrite hidden manufacturing fields.

---

## 10. Transaction boundaries and durable events

The application-service layer owns transactions and orchestration. HTTP
handlers parse/authenticate/map errors; storage persists; React does not repeat
business rules.

Critical mutation and audit/outbox commit together:

```text
BEGIN
  validate/lock current state
  apply domain transition
  persist resource/version
  append audit/outbox record
COMMIT
```

Workers are at-least-once and idempotent. External media/email jobs use outbox
or a provisioning saga. They do not require distributed transactions, and an
external failure cannot make an organization appear active prematurely.

### Race-sensitive invariants

Use explicit locks/constraints/version checks for:

- last active administrator;
- invitation accept/replay;
- slug reservation;
- organization/relationship state;
- catalog/price version sequence;
- one ManufacturingOrder per submission key;
- installation assignment/reassignment.

---

## 11. Visibility contract

| Information | Store | Factory | Assigned installer | Platform console |
|---|---:|---:|---:|---:|
| Customer/quote commercial data | yes | purpose-scoped | assigned-site minimum | metadata only |
| Store retail price/margin | yes by role | no unless contract says so | no | no |
| Wholesale price | by policy | yes | no | no |
| Factory cost/margin | no | yes by role | no | no |
| Catalog published assortment | yes | yes | only relevant install refs | metadata only |
| Internal BOM/cut/CNC | no | yes | no | no |
| Production commercial status | summary | full/internal | schedule-relevant summary | metadata only |
| Job costing/suppliers/stock | no | yes by role | no | no |
| Installation visits/issues/punch | relevant project | relevant project | assigned jobs | metadata only |
| Security audit | own authorized scope | own authorized scope | own authorized scope | platform metadata; support scoped detail |

Redaction is server-side with positive/negative serialization tests. Hiding a
field or route only in React is never authorization.

---

## 12. React architecture and UX contract

### 12.1 Generated client

Team, Organization, Platform and Network screens do not issue ad-hoc `fetch`
requests or cast arbitrary JSON. A shared adapter handles auth, request IDs,
typed errors, runtime validation and session expiry.

### 12.2 Server state

Remote data uses tenant-keyed query state, for example:

```text
['organization', organizationId, 'memberships', filters]
['organization', organizationId, 'relationships', filters]
['organization', organizationId, 'manufacturing-orders', filters]
```

Zustand remains appropriate for session state, local UI state and editor
drafts. It is not the authoritative cache for remote organization lists.

Switching organization:

- checks unsaved drafts;
- exchanges/changes session scope;
- removes or isolates old-tenant caches, stores and media URLs;
- recomputes roles/capabilities/navigation;
- navigates to a valid route;
- follows an explicit multi-tab policy.

### 12.3 Honest async states

Screens distinguish:

- loading;
- stale/refetching;
- empty;
- no search results;
- partial endpoint failure;
- permission denied;
- provisioning/syncing;
- suspended;
- conflict;
- offline/retry.

An endpoint failure never becomes an empty list. A new endpoint failure never
triggers a legacy fallback.

### 12.4 Team UX

The final Team workspace includes:

- active/invited/suspended/seat summaries;
- paginated/filterable membership directory;
- account and membership status separately;
- member detail drawer;
- effective permission preview;
- scoped role/sector editor;
- session revoke;
- transfer-admin and offboarding flows;
- invitation state/resend/revoke/copy handling;
- audit timeline.

### 12.5 Sales Network UX

The Network workspace includes:

- partner onboarding/readiness wizard;
- relationships, terms and capabilities;
- catalog publish/subscription/diff;
- wholesale/retail policy;
- quote submission and factory review queue;
- shared commercial order timeline;
- installation assignment;
- actual/provenance-aware metrics.

---

## 13. Session and security contract

The 18-hour workday decision from #441/#445 remains absolute:

```text
absoluteSessionExpiresAt = issuedAt + 18 hours
```

Technical access-token rotation may reduce exposure but cannot extend the
absolute lifetime. Target web architecture uses revocable server sessions,
short-lived access in memory and a protected rotating credential, with CSRF
controls and refresh-reuse detection. Mobile and SketchUp use client-specific
credentials and secure storage/device registration.

**Implemented through SEC-2A; SEC-2B implemented pending review (ADR-0007 / #460):** the
`auth_sessions` registry is the live revocation, absolute-lifetime AND
current-scope authority behind ver5 tokens (sid, typ, iss/aud per client,
sub==user_id, exp/nbf/iat, jti, kid keyring, exact HS256): revocation cuts
unexpired JWTs immediately, a token only validates while its scope equals the
session's current scope (so a select-org switch invalidates the previous
scope's bearers at once), and membership/user/organization coherence is
enforced in PostgreSQL. Ver4 tokens are no longer accepted (SEC-9). Web/mobile sessions receive hash-only opaque refresh families with
single-use atomic rotation, strict concurrent-reuse revocation, non-sliding
absolute expiry and real server-side logout. Generated, bounded directories and
exact revocation now exist for self, organization and platform. Organization
administration requires live `team:revoke_sessions` through fixed-search-path
command functions while auth session/family RLS remains self-or-platform; an
exact or membership-wide revoke commits session, family, credential epoch and
critical audit coherently. Support-session business lifecycle remains separate.
Login, refresh, logout and all session-directory responses are no-store; directory
routes reject query tokens. The generic `?token=<session JWT>` authentication
is removed entirely (SEC-3): session credentials only travel as Authorization
headers, and media reads that need direct URLs use `media_read` grants —
short-lived (3 minutes), signed with the dedicated `MEDIA_SIGNING_KEY`, bound
to one exact canonical media file of one organization, minted only after the
live session/org authorization via `POST /api/media:authorize`, and capped at
the session's absolute expiry. React resolves them through a token-scoped
in-memory cache; SketchUp webviews never see the extension credential (Ruby
exchanges it for per-file URLs and re-mints on expiry). The Web refresh
credential now travels exclusively as the HttpOnly `granete_web_refresh`
cookie (SEC-4A): `HttpOnly; SameSite=Strict; Path=/api/auth`, host-only,
`Secure` in production (fail-closed boot under `GRANETE_ENV=production`),
bounded by the session's absolute expiry, rotated through the same SEC-2A
family with strict reuse detection, and guarded by the CSRF boundary
(exact allowed `Origin` + required `X-Granete-CSRF: 1` header) with
exact-origin credentialed CORS. Web login/refresh/invitation responses carry
no refresh secret in JSON; mobile keeps the body contract; support keeps the
bodyless bearer bridge, now transport-restricted, while SketchUp renews only
from its device secret and has no password login (#1830, ADR-0007 §13); a bodyless refresh
with neither web cookie nor bearer answers the terminal `REFRESH_INVALID`
(#1447) instead of falling into the bridge. The React cutover
is implemented (SEC-4B): the Web access bearer is a 15-minute rolling mint
(`min(now+15m, absolute_expires_at)`, structurally registry-capped on every
web path) that lives ONLY in tab memory behind a canonical credential runtime;
boot discovers the cookie session via a bodyless credentialed refresh +
`/auth/me`; every cookie mutation (refresh/logout/select-org) serializes
cross-tab through `navigator.locks` (non-secret localStorage lease fallback)
and cross-tab signals carry `{ type }` only — tabs re-derive state from the
cookie, never from broadcast tokens; business 401s retry exactly once and
only under the same session+org scope; `granete_token`/`muebles_token` are
destroyed at boot (one explicit re-login for stale Web sessions); support is
a distinct tab-local memory credential with cookie-bootstrap recovery on
exit. Absolute web sessions remain T0+18h (refresh never slides them);
mobile/sketchup lifetimes are untouched until SEC-5/SEC-6. MFA/step-up is
implemented (SEC-7, ADR-0007 §12): TOTP factors with AES-256-GCM sealed
secrets under the dedicated `MFA_ENCRYPTION_KEYS` keyring, single-use keyed
recovery verifiers, atomic replay protection, and a server-side sid-bound
scoped step-up grant (10 minutes) behind one reusable `RequireStepUp`
boundary that runs before the idempotency wrapper — a challenge never
consumes the command's `Idempotency-Key`. Sensitive commands (SketchUp
device approval, platform support entry, MFA management, team authority
changes, org lifecycle, entitlements, global account status) answer a typed
403 (`MFA_REQUIRED`/`STEP_UP_REQUIRED`/`STEP_UP_EXPIRED`) that no client can
mistake for access expiry; MFA proves identity and adds no authority.
Trusted-proxy handling is implemented (SEC-8, #1191): the client IP for rate
limiting and audit is the direct peer by default, and `X-Forwarded-For` /
`X-Real-IP` are honored only from proxies declared in
`GRANETE_TRUSTED_PROXIES` (rightmost-untrusted resolution; an invalid entry
refuses the boot). Attempt limits live in the memory of the single `backend`
process of the current deployment target; more than one process requires shared
counters first (ADR-0007 §15).

Mandatory hardening:

- exact JWT algorithm, issuer, audience, token type and session ID;
- key rotation with `kid`;
- MFA/step-up for platform support and sensitive administrator commands;
- resource-scoped signed media access instead of generic session JWT in query;
- trusted-proxy policy and abuse-resistant rate limiting;
- hashed/single-use recovery/invitation credentials;
- immediate session revocation on membership/organization changes.

---

## 14. Audit and observability

Critical audit is durable, structured and append-only. It records actor,
membership, organization, target, relationship, resource, before/after
allowlisted changes, reason, request/trace IDs and support session.

It never records passwords, bearer/refresh tokens, raw invitation tokens or
unbounded customer payloads.

Human read models render known events as sentences instead of raw UUID/JSON.
Unknown schema versions use a safe fallback.

`backend-go/internal/audit` is the vocabulary: every event type with its
category, its sentence and the details it may carry. A detail that is not
declared is not stored (only its name is, in `undeclared_fields`), and a field
named like a secret rejects the event and rolls the command back.
A structured detail declares its members too. Storage and pilot suites run with
`audit.Strict`, where a real writer with an undeclared detail fails. The server
renders the sentence, so UI and CSV say the same. A platform administrator
outside a support session sees that catalog, sales or production activity
happened, never its content. An event belongs to the organization that wrote
it: when an obra is delegated, the manufacturing organization does not read the
owner's trail nor the other way around. Text is cleaned of credentials again
when read, because SQL functions write some reasons directly. New event families (SketchUp, devices,
pairing, releases) are added by declaring them there.

Required observability:

- request and trace correlation UI→API→DB→outbox;
- auth/RLS/last-admin/invitation metrics;
- provisioning and relationship/order metrics;
- DB pool, slow query and outbox lag metrics;
- separate liveness and readiness;
- readiness verifies DB, migration version, RLS inventory/app role, outbox and
  required storage/config;
- alerts/runbooks for provisioning failure, RLS anomalies, support misuse,
  outbox dead letters and backup/pilot-gate failure.

---

## 15. Migration strategy

Migration must be staged, observable, backwards-safe and finite. Compatibility
bridges have an explicit removal slice; they are not permanent fallbacks.

### Stage A — contract and inventory

- merge this document and ADR-0006;
- introduce OpenAPI/error/version/idempotency contract;
- inventory tenant tables, queries, legacy endpoints and UI callers;
- add upgrade fixture based on current multi-org schema.

### Stage B — tenant barrier

- add runtime/migration DB roles;
- introduce tenant transaction runner;
- enable/force RLS by classified batches;
- remove runtime InitialOrganization fallback;
- prove API + direct-SQL isolation.

### Stage C — identity and organization lifecycle

- add membership/invitation states and versions;
- migrate current active/inactive facts without inventing memberships;
- replace registration/approval with invitation-first;
- add last-admin/offboarding/seat/session commands;
- add organization status/provisioning/readiness;
- migrate Team/Platform React to generated APIs;
- remove `/api/admin/users/*` workshop callers/routes/storage bridges.

### Gate A

Run #462 Foundation Readiness from fresh DB and upgrade fixture. No new
persisted business family proceeds before this gate.

Current executable status (2026-09-02): `pnpm gate:foundation:a` passes the
34/34 matrix with real PostgreSQL/RLS, Go HTTP/auth/MFA and Chromium. **#385
DT-1 may start.** This does not complete #460/#461 or authorize Gate B.

### Stage D — relationship and catalog/pricing

- backfill valid parent links to explicit relationships;
- reconcile cloned catalogs against a publication baseline;
- classify local differences as valid overlay, source-equivalent, conflict or
  orphan; never overwrite ambiguity;
- publish/subscription and price policy become authority;
- deprecate parent/clone runtime authority.

### Stage E — cross-organization work

- create ManufacturingOrder from exact QuoteRevision submission;
- migrate historical cross-org Projects only where events support an honest
  state; otherwise report manual reconciliation;
- add InstallationOrder ownership around existing #303 workflow;
- remove generic Project ownership/handoff writes.

### Gate B

Run full Network Readiness scenario. Only after it passes may Red de Ventas be
called production-operable.

---

## 16. Program order and dependencies

| Slice | Issue | Responsibility |
|---|---:|---|
| Docs | #447 | Canonical contract and ADR |
| API | #448 | Generated contract/errors/version/idempotency |
| Tenant | #449 | Tenant transactions and RLS |
| Identity | #450 | Membership/invitation lifecycle |
| Team | #451 | Last admin/offboarding/seats/sectors |
| Organization | #452 | Lifecycle and provisioning |
| Web foundation | #458 | Session/Team/Platform tenant-safe UX |
| Security | #460 | Bounded sessions/MFA/media/auth |
| Operations | #461 | Audit/outbox/observability |
| Gate A/B | #462 | Executable readiness gates |
| Relationship | #453 | OrganizationRelationship |
| Catalog network | #454 | Publication/subscription/overlay |
| Pricing | #455 | Wholesale/retail policies |
| Handoff | #456 | QuoteRevision → ManufacturingOrder |
| Installation | #457 | Cross-org assignment |
| Web network | #459 | Network operational UX |

#443 remains catalog-local concurrency and consumes #448/#449. #384 remains the
Digital Thread authority; #385/#386 start after Gate A and feed #456.

---

## 17. Required E2E proof

### Gate A

At minimum prove:

- new and existing-user invitation acceptance;
- membership suspension/reactivation across multiple organizations;
- role delegation and no privilege escalation;
- concurrent last-admin protection;
- offboarding blockers/reassignment;
- seat enforcement;
- API and direct-SQL RLS isolation;
- pool-context isolation;
- platform/support boundaries;
- provisioning failure at every step and idempotent retry;
- tenant-safe organization switching in browser/multiple tabs;
- no legacy Team fallback;
- absolute 18-hour session bound and revocation;
- critical audit rollback/outbox behavior.

### Gate B

```text
Provision Factory A
→ provision Store B + active relationship
→ publish Catalog v1 + Price Policy v1
→ invite Seller S into Store B
→ create accepted QuoteRevision pinned to v1
→ submit to Factory A without Seller membership in A
→ exactly one ManufacturingOrder despite retry/double-click
→ clarification and explicit resubmission
→ factory accept/schedule
→ publish v2 without changing v1 work
→ verify Store cannot read BOM/cost/CNC/internal notes
→ assign InstallationOrder to Partner C
→ installer accesses only assigned work
→ reuse #303 visits/issues/punch/closeout
→ suspend relationship and block new submissions without deleting history
```

Both gates use real PostgreSQL, migrations, app role/RLS, real Go router,
outbox/projections and browser E2E. Gate mode never skips because a dependency is
missing.

---

## 18. Definition of Done

The program is complete only when:

- all child issues in #446 are closed by their full DoD;
- ADR/doc/code/OpenAPI/migrations/tests/feature ledger agree;
- Team no longer calls `/api/admin/users/*` or falls back silently;
- global registration/approval no longer assigns workshop access;
- membership history, last admin, offboarding, seats and sessions are proven;
- FORCE RLS protects every tenant table and direct SQL tests pass;
- organization provisioning cannot produce active partial state;
- relationship, publication and price policies are versioned and authoritative;
- a store seller submits to a factory without factory membership;
- SalesQuote, ManufacturingOrder and InstallationOrder have explicit ownership
  and projections;
- React state is tenant-keyed and reports honest commit/conflict/error states;
- critical audit is durable and human-readable;
- Gate A and Gate B are mandatory in CI/deployment;
- no bridge remains with a promise to remove it later.

---

## 19. Rejected anti-patterns

Do not implement:

- `user.companyId`, `user.isFactory`, `user.isStore`;
- global workshop roles on User;
- public registration interpreted as a request to the initial workshop;
- a hidden legacy fallback after a new endpoint fails;
- organization active with failed bootstrap steps;
- last-admin checks outside a transaction;
- tenant authorization from body `organizationId`;
- app runtime DB role with `BYPASSRLS`;
- `SET` tenant context outside transaction/pool-safe boundaries;
- relationship authorization based on every seller joining the factory;
- mutable catalog clone overwrite as a publication mechanism;
- one `marginFactor` for factory cost, wholesale and retail;
- implicit `latest` catalog/price/design/release resolution;
- generic Project PUT as cross-org submission;
- installation permanently restricted to manufacturer organization;
- React casts as proof that backend DTOs match;
- best-effort audit for security-critical mutations;
- success toast before server commit;
- E2E gate that skips when PostgreSQL/browser/RLS is unavailable.
