# POS Pro API

The backend exposes JSON at `/api`. Local development uses `http://localhost:3000/api`. Swagger UI is available at `/api/docs` in development, with JSON at `/api/docs-json`.

For authenticated requests, send `Authorization: Bearer <Supabase access token>`. Supabase Auth handles registration, email verification, login, refresh, and password recovery. The API verifies the bearer token with Supabase Auth and uses its authenticated UUID as the only source of caller identity.

Successful operations return `{ "data": … }`. Errors return `{ "error": { "code": "…", "message": "…" } }` with validation details when applicable. Validation failures are `400`, missing or invalid authorization is `401`, missing permissions are `403`, missing or inaccessible businesses and records are `404`, and state or unique-key conflicts are `409`. Supabase availability failures return `503`. All IDs are UUIDs. Timestamps are UTC ISO 8601 strings. The first milestone supports currencies with two fractional digits. Monetary amounts use decimal strings with up to two fractional digits on input and exactly two digits in output. Quantities accept up to three decimal places.

## Foundation endpoints

| Method | Route | Access | Description |
| --- | --- | --- | --- |
| GET | `/health` | Public | Verify API and PostgreSQL reachability. |
| GET | `/me` | Authenticated | Read the caller and authorized businesses, branches, warehouses and effective permissions. |
| POST | `/businesses` | Authenticated | Create an organization, business, default branch and warehouse, and owner membership in one transaction. |
| PUT | `/businesses/{businessId}/checkout-tax` | `settings.manage` | Update the business-wide tax-exclusive checkout rate. |
| GET | `/businesses/{businessId}/profile` | `settings.manage` | Read the editable business profile. |
| PUT | `/businesses/{businessId}/profile` | `settings.manage` | Update the business profile at its current version. |
| GET | `/businesses/{businessId}/receipt-settings` | `settings.manage` | Read invoice and receipt settings. |
| PUT | `/businesses/{businessId}/receipt-settings` | `settings.manage` | Update invoice and receipt settings at their current version. |
| GET | `/businesses/{businessId}/payment-methods` | `settings.manage` | Read which checkout payment methods are enabled. |
| PUT | `/businesses/{businessId}/payment-methods` | `settings.manage` | Enable or disable card, bank transfer and on-account checkout. |
| GET | `/businesses/{businessId}/audit-logs` | `settings.manage` | List audit log entries within the inclusive `from` and `through` dates, optionally by `actorId`, `action` and `entityType`. |
| GET | `/businesses/{businessId}/branches` | `settings.manage` | List branches with contact details and warehouse counts. |
| POST | `/businesses/{businessId}/branches` | `settings.manage` | Create a branch with its first warehouse. |
| PATCH | `/businesses/{businessId}/branches/{branchId}` | `settings.manage` | Update branch name, code and contact details. |
| GET | `/businesses/{businessId}/members` | `settings.manage` | List business members with roles and status. |
| POST | `/businesses/{businessId}/members` | `settings.manage` | Add an existing POS Pro user to the business by email. |
| PATCH | `/businesses/{businessId}/members/{userId}` | `settings.manage` | Change a member role or suspend/reactivate the membership. |
| GET | `/businesses/{businessId}/roles` | `settings.manage` | List roles, their permissions and the permission catalog. |
| POST | `/businesses/{businessId}/roles` | `settings.manage` | Create a custom role. |
| PATCH | `/businesses/{businessId}/roles/{roleId}` | `settings.manage` | Rename a custom role or replace its permissions. |
| DELETE | `/businesses/{businessId}/roles/{roleId}` | `settings.manage` | Delete an unused custom role. |
| GET | `/businesses/{businessId}/dashboard` | `dashboard.read` | Read sales, average order, catalog, and inventory indicators. |
| GET | `/businesses/{businessId}/dashboard/sales-forecast` | `dashboard.read` | Read branch sales history and net-revenue estimates. |
| GET | `/businesses/{businessId}/catalog` | `products.read` | Read categories, brands, and units for product forms and catalog management. |
| POST | `/businesses/{businessId}/catalog/{kind}` | `products.write` | Create a category, brand, or unit. |
| PATCH | `/businesses/{businessId}/catalog/{kind}/{entryId}` | `products.write` | Update a catalog entry at its current version. |
| GET | `/businesses/{businessId}/products` | `products.read` | Search and paginate the catalog. |
| GET | `/businesses/{businessId}/products/export` | `products.read` | Export a snapshot of product name, SKU, barcode, retail price and status. |
| POST | `/businesses/{businessId}/products` | `products.write` | Create a product. |
| POST | `/businesses/{businessId}/products/import/preview` | `products.write` | Validate bulk import rows without writing. |
| POST | `/businesses/{businessId}/products/import` | `products.write` | Import products with opening stock in one transaction. |
| GET | `/businesses/{businessId}/products/{productId}` | `products.read` | Read a product. |
| PATCH | `/businesses/{businessId}/products/{productId}` | `products.write` | Apply partial changes using the current record version. |
| DELETE | `/businesses/{businessId}/products/{productId}?version=1` | `products.write` | Archive a product and return the updated record. |

`GET /me` returns `{id,email,fullName,platformAdministrator,businesses}`. A business contains `{id,name,category,modules,country,currency,timeZone,taxRateBps,checkoutAccess,role,permissions,branches}`. The checkout access object contains `state` (`active`, `paused` or `expired`) and `offline` (boolean). Each branch contains `{id,name,code,warehouses}` and each warehouse contains `{id,name,code}`.

Any authenticated user can read `GET /industry-presets` for the preset and module catalogs. `GET /businesses/{businessId}/industry` returns the current `category`, registry `preset`, `modules` and configuration `version`. `PUT` at the same path accepts `{preset,modules,version}`, includes the preset's primary module and returns the saved `version`. Both business routes require `settings.manage`. Open dependencies or a stale version return `409`.

`GET /profile` within a business returns `{name,country,currency,timeZone,address,phone,email,taxNumber,invoicePrefix,version}`. `PUT` accepts the same fields except `currency`, which is fixed at onboarding because recorded amounts are stored in its minor units, and returns the saved profile with its incremented `version`. Optional contact fields accept `null` to clear them. A stale `version` produces `409 PROFILE_CHANGED`. A new invoice prefix applies to future sales only.

`GET /receipt-settings` within a business returns `{header,footer,showContact,paperWidth,version}`. `PUT` accepts the same fields and returns the saved settings with the incremented `version`; a stale `version` produces `409 RECEIPT_SETTINGS_CHANGED`. Header and footer text and the optional contact block (address, phone, email and tax number from the business profile) render on sale and return receipts, printed receipts and receipt emails. `paperWidth` is `58` or `80` and is the default for Android Bluetooth printing.

`GET /payment-methods` within a business returns `{methods:[{method,enabled}]}` for `cash`, `card`, `bank_transfer` and `on_account`. `PUT` accepts `{card,bankTransfer,onAccount}` booleans and returns the saved state. Cash is always enabled because offline checkout is cash-only. Disabled methods are hidden at checkout and rejected with `400 PAYMENT_METHOD_DISABLED`; the database insert policy enforces the same rule on every sale path. Refunds still return to the original tender.

`GET /audit-logs` within a business requires `from` and `through` (at most 366 business-local dates) and accepts `actorId`, `action`, `entityType`, `page` and `limit`. It returns `{items,total,page,limit,actors,actions,entityTypes}` newest first; each item contains `id`, `actorId`, `actorName`, `actorEmail`, `action`, `entityType`, `entityId`, `details` and `createdAt`. The `actors`, `actions` and `entityTypes` lists populate filter choices.

Branch records contain `{id,name,code,address,phone,warehouses}`. `POST /branches` accepts `{name,code,address,phone,warehouseName}` and creates the branch and its first warehouse in one transaction (warehouse codes are unique per business, so the warehouse takes the branch code, suffixed if already used); `warehouseName` defaults to `Main Warehouse`. `PATCH` accepts `{name,code,address,phone}`. Codes are unique per business; a duplicate returns `409 BRANCH_CODE_USED`. There is no branch deactivation: the model has no branch-status concept.

Members contain `{userId,name,email,roleId,roleName,status,isSelf,createdAt}`. `POST /members` accepts `{email,roleId}`; the person must already have a POS Pro account because the API holds no Supabase admin credentials for invites, and an unknown email returns `404 USER_NOT_FOUND`. `PATCH /members/{userId}` accepts `roleId` and/or `status` (`active` or `suspended`); suspending yourself returns `400 CANNOT_SUSPEND_SELF`. Roles contain `{id,name,system,memberCount,permissions}` and `GET /roles` also returns the `permissions` catalog. Built-in roles cannot be renamed or deleted (`409 SYSTEM_ROLE`), a role with members cannot be deleted (`409 ROLE_IN_USE`), Business Owner must keep `settings.manage` (`400 OWNER_PERMISSION_REQUIRED`), and any change that would leave no active member able to manage settings returns `409 LAST_SETTINGS_ADMIN`. Member and role changes are audited.

`PUT /checkout-tax` within a business accepts `{taxRateBps,expectedTaxRateBps}` and returns `{taxRateBps}`. Both rates are integer basis points from 0 to 10000. A rate of 825 represents 8.25%, and the default of 0 disables tax. A stale expected rate produces `409 TAX_RATE_CHANGED`. Rate changes affect future sales across every branch.

`POST /businesses` requires `name` and `category`. `country`, `currency`, `timeZone`, `branchName`, and `warehouseName` have Pakistan-friendly defaults. It also accepts `address`, `phone`, `email`, `taxNumber`, and `invoicePrefix`. Use ISO 3166-1 alpha-2 country codes, ISO 4217 currency codes, and IANA time zone names. The first version stores PKR and supported two-decimal currencies to two places. The endpoint returns the new business from the same transaction.

`GET /dashboard` accepts optional `branchId` and `days` (`7`, `30`, or `90`, default `7`). It returns `metrics` with `revenue`, `salesCount`, `averageSale`, `productsCount`, and `lowStockCount`, `dailySales` with `date`, `revenue`, and `salesCount`, `recentSales` with `id`, `number`, `total`, `status` and `createdAt`, and `lowStock` with `id`, `name`, `sku`, `stock`, and `reorderLevel`. Day boundaries follow the business time zone. Revenue and average sale exclude tax and reflect discounts. Recent sales show the final receipt total.

`GET /dashboard/sales-forecast` requires `branchId` and accepts `days` of `7` or `14` (default `7`). It returns `{status,horizon,hasFullWindow,minimumSalesDays,salesDays,history,estimates,estimatedTotal}`. History contains `{date,revenue,salesCount}` for the last 28 completed business-local dates. Revenue excludes tax and applies returns on their posting date. A full window requires a sale on or before its first date. When the window is full and at least seven dates contain sales, `status` is `estimate`. Each estimate contains `{date,revenue}` and starts at the current business-local date. The estimate averages the four historical values for the same weekday and rounds half away from zero to one minor unit. The total sums the returned daily estimates. For `insufficient_history`, `estimates` is an empty array and `estimatedTotal` is null.

`GET /catalog` returns `categories`, `brands`, and `units`. Each option contains `id`, `name`, and `version`. Units also include `abbreviation`. Catalog writes accept `name` for every kind and require `abbreviation` for units. Updates require the current `version` and return the changed record with its new version. Names are unique within each kind and business. Unit abbreviations are also unique within a business.

`GET /products` accepts `q`, `page`, `limit`, `status` (`active`, `archived`, or `all`), `warehouseId`, and `categoryId`. The default is page 1, 20 items, and active products. It returns `{items,total,page,limit}`. Product records contain `id`, `name`, `sku`, `barcode`, `description`, `categoryId`, `brandId`, `unitId`, `price`, `cost`, `stock`, `reorderLevel`, `status`, `version`, `createdAt` and `updatedAt`. Writes accept `name`, `sku`, nullable `barcode`, nullable `description`, nullable catalog reference IDs, `price`, `cost`, and `reorderLevel`. `PATCH` requires `version`. Product stock changes through inventory transactions. Clear the product’s remaining stock before archiving it. Product `cost` is `null` for roles without `products.cost`.

With `warehouseId`, `stock=low` selects positive physical balances at or below the reorder level. `stock=empty` selects products with zero physical stock in that warehouse. The export endpoint accepts the product `status` filter and returns up to 10,000 rows. Larger result sets return `409 PRODUCT_EXPORT_LIMIT`. The export fields omit purchase cost. Bulk import accepts up to 1,000 raw CSV rows (`name`, `sku`, `barcode`, `retailPrice`, `cost`, `openingStock`, `category`, `brand`, `unit`, `status`) plus a `warehouseId`; preview returns per-row `ready`/`skip`/`error` results with CSV line numbers and writes nothing. Confirm re-validates and imports in one transaction: category, brand and unit names auto-create, duplicate SKUs are skipped and reported (never overwritten), duplicate barcodes are row errors, and opening stock posts through the opening-stock receipt path into the selected warehouse. Setting cost requires `products.cost`; receiving opening stock requires `inventory.write`.

## Apparel catalog

Routes follow `/businesses/{businessId}/apparel/styles` and require the clothing or apparel industry.

| Method | Route | Access | Description |
| --- | --- | --- | --- |
| GET | `/` | `products.read` | List styles and variant counts. Accepts `q` for style name or code and `page`. |
| POST | `/` | `products.write` | Create a style with `name` and `code`. |
| PATCH | `/{styleId}` | `products.write` | Update style name and code with the current `version`. |
| GET | `/{styleId}/variants` | `products.read` | List size, color, SKU, barcode, price, status and physical stock for `warehouseId`. Accepts `page`. |
| POST | `/{styleId}/variants` | `products.write` | Create and link the product for `size`, `color`, `sku`, optional `barcode`, and `price`. Accepts optional `cost` and `reorderLevel`. |
| POST | `/{styleId}/variants/link` | `products.write` | Link an active existing `productId` with `size` and `color`. |
| POST | `/{styleId}/variants/bulk` | `products.write` | Create variant `items` in one transaction. Send 1 to 30 ordinary variant inputs. |

Lists return `{items,hasMore}` with 20 rows per page. The variant list also returns the style. Variant creation returns `{productId}` and records the style name, size and color in the initial product label. The returned ID works with existing product, receiving and checkout endpoints. Positive cost requires `products.cost`. Duplicate combinations return `409 APPAREL_VARIANT_EXISTS` and roll back the SKU insert.

Style responses include `version`. An edit with an earlier version returns `409 APPAREL_STYLE_CHANGED`. Existing SKU labels and prices are retained when a style is renamed or an existing product is linked. A bulk response returns `{productIds}` in input order. Any conflict rolls back the entire batch.

## Electronics warranties

Product create and update requests accept optional `warrantyDays`, a whole number from 0 to 3650. An electronics product with a positive term creates a warranty record when a serialized sale posts. Zero leaves future serialized sales without a warranty record. The posted receipt day is day one in the business time zone. Editing terms affects future sales.

`GET /businesses/{businessId}/electronics/warranties?serial=SER-01&page=1` requires an electronics business and `sales.read`. The serial match is exact and ignores case. The response is `{items,hasMore}` with up to 20 records. Each item returns `{saleId,receiptNumber,productName,sku,serial,soldOn,coveredThrough,warrantyDays,status}`. Status is `active`, `expired`, `returned`, or `unrecorded`. A returned serial is identified by the return allocation for that sale. Historical sales with unrecorded coverage have null coverage end and duration.

Under `/businesses/{businessId}/electronics/claims`, send `POST /` with the original `saleId`, `sku`, `serial`, a stable `clientId` and a `reason`. Intake requires `sales.write` and a covered serial without a return or an existing open claim on the warranty. An identical retry returns the same claim. `GET /` requires `sales.read` and accepts `q` for an exact serial or receipt number, `state` (`open`, `resolved`, `rejected`, or `all`), and `page`. `GET /{claimId}` includes ordered service events.

`POST /{claimId}/status` requires `sales.write` and the current `version`, desired `status`, and service `note`. A received claim can move to `in_repair`, `resolved`, or `rejected`. An in-repair claim can be resolved or rejected. Every accepted change appends a service event in the same transaction. The claim workflow records service history. Financial returns remain in the existing sales return routes.

## Restaurant tables and orders

Routes follow `/businesses/{businessId}/restaurant` and require the restaurant module.

| Method | Route | Access | Description |
| --- | --- | --- | --- |
| GET | `/tables?branchId={branchId}` | `sales.read`, `sales.write`, or `settings.manage` | List branch tables as `{items}`. Each entry has `id`, `name`, nullable open `orderId` and `warehouseId`, and nullable `lastSaleId`. Order status is available with a sales grant. |
| POST | `/tables` | `settings.manage` | Add a table by `branchId` and `name`. Returns `{id,name}`. |
| PATCH | `/tables/{tableId}` | `settings.manage` | Save `branchId`, `name`, dining `area`, floor `column` and `row` at the current `version`. |
| GET | `/orders/{orderId}?warehouseId={warehouseId}` | `sales.read` or `sales.write` | Read an order and its lines with current product prices and available stock in the order warehouse. |
| POST | `/orders` | `sales.write` | Hold an order with `branchId`, `warehouseId`, `tableId`, and 1 to 50 distinct `items` of `{productId,quantity}`. Send `order: {id,version}` when editing. |
| POST | `/orders/cancel` | `sales.write` | Cancel an open order using its current `{id,version}`. Returns `{id}`. |
| POST | `/orders/transfer` | `sales.write` | Move an open order to a free `tableId` in its branch using `{id,version,tableId}`. |

Table creation also accepts optional `area`, `column`, and `row`. Set both coordinates together or leave both null. Columns run from 1 to 8 and rows from 1 to 30. Positions are unique within a named area and branch. Tables without positions appear as unplaced in the floor plan. Table responses include the layout fields and version. Order reads include the latest `kitchenTicket` or null.

`GET /recipes` lists recipes and accepts `page` and `limit`. `GET /recipes/{productId}` returns a recipe or null, and both reads require `products.read`. `PUT /recipes/{productId}` requires `products.read` and `products.write` and accepts `{version,ingredients}`. Use revision `0` for a new recipe and the saved revision for edits. Each ingredient has `productId` and `quantity` in its base inventory unit for one whole item. Send an empty ingredient list to disable an existing recipe. The update returns `{productId,version}`. Connected sales prepare any shortfall and record exact ingredient movements and costs in the sale transaction. Use `forCheckout=true` with a warehouse when listing products to include recipe availability in `sellableStock`. Normal stock views report physical stock.

Production routes are under `/businesses/{businessId}/restaurant/production`. All require `inventory.read` and the Restaurant module. Write routes also require `inventory.write`.

| Method | Route suffix | Behavior |
| --- | --- | --- |
| GET | `/` | List warehouse orders by scheduled date with `warehouseId`, optional `status`, `page` and `limit`. |
| GET | `/recipes` | Find active recipes by optional product name or SKU search `q`. |
| GET | `/{orderId}` | Read the plan, yield and linked ingredient and finished stock movements. |
| POST | `/` | Plan production with `{clientId,warehouseId,productId,recipeVersion,quantity,scheduledDate}`. |
| POST | `/{orderId}/post` | Record the actual yield with `{quantity}` and post stock. |
| POST | `/{orderId}/cancel` | Cancel an unposted plan. |

Both quantities are strings representing positive whole units. `scheduledDate` uses `YYYY-MM-DD`. Posting consumes ingredients for the planned quantity and transfers their carrying value to the actual yield. Replaying a successful write with the same actor and inputs returns the original order ID. Stale recipes, insufficient ingredients and conflicting resolutions return `409`. Cost fields require `products.cost` and are null for other readers.

Kitchen routes follow `/businesses/{businessId}/restaurant/kitchen`.

| Method | Route | Access | Purpose |
| --- | --- | --- | --- |
| GET | `/stations?branchId={branchId}` | Sales read, sales write or settings manage | List the branch's stations. |
| POST | `/stations` | `settings.manage` | Create a station using `{branchId,name}`. |
| GET | `/tickets` | `sales.read` or `sales.write` | List tickets and previous snapshots. Requires `branchId` and accepts `stationId` and `page`. |
| POST | `/tickets` | `sales.write` | Dispatch `{orderId,version,stationId}`. Retrying the same dispatch returns the original ticket. |
| POST | `/tickets/{id}/advance` | `sales.write` | Advance from the supplied `expected` status. |

Ticket statuses progress from `queued` to `preparing`, `ready`, and `served`. Editing or transferring the order supersedes its outstanding ticket. Canceling the order cancels the outstanding ticket. Staff can dispatch the new revision to a station and compare it with the prior dispatch. A paid order's current ticket can finish service.

Read and hold return `{id,tableId,tableName,status,version,saleId,items}`. Status is `open`, `paid`, or `canceled`. Each item has `product` and a decimal `quantity`. Held orders reserve no stock. Connected checkout accepts `restaurantOrder: {id,version}` in the ordinary sale command and requires exact saved product quantities. Replaying the same client command returns the original receipt. A stale, canceled or paid order returns `409 RESTAURANT_ORDER_CHANGED`. A quantity or product mismatch returns `409 RESTAURANT_ORDER_ITEMS_CHANGED` and rolls back the posting.

## Customers

| Method | Route | Access | Description |
| --- | --- | --- | --- |
| GET | `/businesses/{businessId}/customers` | `customers.read` | Search and paginate customers using `q`, `status`, `page` and `limit`. Defaults to active customers. |
| GET | `/businesses/{businessId}/customers/{customerId}` | `customers.read` | Read a customer record. |
| POST | `/businesses/{businessId}/customers` | `customers.write` | Create a customer with a required `name` and optional `phone`, `email`, `address`, `taxNumber` and `notes`. |
| PUT | `/businesses/{businessId}/customers/{customerId}` | `customers.write` | Save the customer details at the current `version`. Send null to clear an optional detail. |
| DELETE | `/businesses/{businessId}/customers/{customerId}?version=1` | `customers.write` | Archive a customer at the current version. |

## Sales and synchronization

| Method | Route | Access | Description |
| --- | --- | --- | --- |
| POST | `/businesses/{businessId}/inventory/receipts` | `inventory.write` | Record an opening stock receipt and its inventory journal. |
| GET | `/businesses/{businessId}/sales` | `sales.read` | List sales with optional `branchId`, `customerId`, `page` and `limit`. Filtering by customer also requires `customers.read`. |
| GET | `/businesses/{businessId}/sales/{saleId}` | `sales.read` | Read a receipt by sale UUID. |
| POST | `/businesses/{businessId}/sales` | `sales.write` | Complete a single or split payment sale and return its receipt. Linking a customer also requires `customers.read`. |
| GET | `/businesses/{businessId}/held-transactions?branchId={branchId}` | `sales.write` | List held (parked) carts for a branch, newest first. |
| POST | `/businesses/{businessId}/held-transactions` | `sales.write` | Hold the current cart (items, optional customer/label/discount) without posting stock, journal, or report entries. A discount also requires `sales.discount`; a customer also requires `customers.read`. |
| GET | `/businesses/{businessId}/held-transactions/{heldId}` | `sales.write` | Read a held cart with current product prices and sellable stock for resume. |
| DELETE | `/businesses/{businessId}/held-transactions/{heldId}` | `sales.write` | Delete a held cart. |
| GET | `/businesses/{businessId}/quick-sale/products?branchId={branchId}&warehouseId={warehouseId}&limit={limit}` | `sales.write` | Quick Sale grid: active products ranked by sale frequency at the branch over the last 90 days (sale lines, quantity, recency), remaining slots filled from the catalog, with current price and sellable stock for the warehouse. `limit` defaults to 24, maximum 48. Completing a quick sale uses the normal `POST /sales` cash command. |
| GET | `/businesses/{businessId}/promotions` | `promotions.manage` | List promotions, newest first, with category/product names. |
| GET | `/businesses/{businessId}/promotions/active` | `sales.write` | List promotions that can apply at checkout now (active and inside their validity window), oldest first. |
| POST | `/businesses/{businessId}/promotions` | `promotions.manage` | Create a promotion. |
| PUT | `/businesses/{businessId}/promotions/{promotionId}` | `promotions.manage` | Replace a promotion's definition, including its active flag. |
| DELETE | `/businesses/{businessId}/promotions/{promotionId}` | `promotions.manage` | Delete a promotion, or deactivate it once it has applied to a sale (the response says which). |
| GET | `/businesses/{businessId}/quotations?branchId={branchId}&customerId={customerId}&status={status}&page={page}&limit={limit}` | `sales.read` or `sales.write` | List quotations, newest first, with effective status (`expired` is derived from `validUntil`). |
| POST | `/businesses/{businessId}/quotations` | `sales.write` | Create a quotation for a customer without posting stock, journal, or report entries. Selecting the customer also requires `customers.read`; quoted prices that differ from the catalog, or a discount, also require `sales.discount`. |
| GET | `/businesses/{businessId}/quotations/{quotationId}` | `sales.read` or `sales.write` | Read a quotation with quoted prices, current catalog prices, and sellable stock per line. |
| PUT | `/businesses/{businessId}/quotations/{quotationId}` | `sales.write` | Replace a draft or sent quotation (customer, items, prices, discount, validity, notes); the quoted tax rate refreshes to the current checkout rate. |
| POST | `/businesses/{businessId}/quotations/{quotationId}/status` | `sales.write` | Mark a quotation `sent`, `accepted`, or `cancelled` following the status flow. |
| DELETE | `/businesses/{businessId}/quotations/{quotationId}` | `sales.write` | Delete a draft or cancelled quotation. |

The sale command contains `clientId`, `branchId`, `warehouseId`, an optional active `customerId`, and `items` with `productId`, `quantity`, and `unitPrice`. Send either a single `payment` or a `payments` array of one to ten entries. Each payment has a positive `amount` and a `method` of `cash`, `card`, or `bank_transfer`. The payment sum must equal the positive sale total. Cash takes no reference and appears at most once. Card and bank transfer each require a `reference` for the confirmed external transaction. A reference is case-sensitive and may contain up to 64 ASCII letters, digits, dots, slashes, underscores, and hyphens, starting with a letter or digit. The API trims surrounding whitespace. Card and bank transfer authorization and settlement occur outside POS Pro.

Optional `discount` is a fixed amount in the business currency and defaults to zero. Applying a nonzero amount requires `sales.discount`, and the discount must be less than the subtotal. `taxRateBps` is the rate accepted at checkout and defaults to zero for legacy clients. An unposted command whose rate differs from the current business rate returns `409 TAX_RATE_CHANGED`. Each extended line is rounded half up to minor units before summing. One tax charge is rounded half up on the discounted subtotal. The final payment equals subtotal minus discount minus promotion discount plus tax.

Promotions are standing offers managed with `promotions.manage` (granted to Business Owner, Business Admin, and Branch Manager) and applied automatically at checkout; applying one needs no permission beyond `sales.write`, because the cashier cannot change its amount. A promotion has a `name`, a `kind` (`percent` with `percentBps` 1–10000, `fixed` with a positive `amount`, or `buy_x_get_y` with `buyQuantity`/`getQuantity`), a `scope` (`all`, `category` with `categoryId`, or `product` with `productId`; buy-X-get-Y is product-scoped), an optional `minSubtotal` basket threshold checked against the pre-discount subtotal, optional `startsAt`/`endsAt` validity instants (start inclusive, end exclusive), and `isActive`. Eligible promotions stack: each is computed on the original scoped line totals (percentage rounded half up, fixed capped at the scoped total, buy-X-get-Y free units per complete group of whole units at the current unit price), applied oldest first, and trimmed so revenue stays at least one minor unit. The sale command carries the previewed total as optional `promotionDiscount` (default zero); the server recomputes it from the active offers and an unposted command whose preview differs returns `409 PROMOTION_CHANGED`, so a stale preview never charges a different amount than shown — including an offline sale synced after an offer started or ended, which goes to review like a price change. The promotion discount is recorded separately from the manual discount (`promotionDiscount` plus a `promotions` snapshot of name and amount per applied offer on the receipt), and revenue, tax, and the journal are net of both. Partial returns prorate the manual and promotion discounts together, so a returned promoted item refunds what was actually paid; full returns reverse the sale exactly.

A quotation is a priced offer to one customer: `branchId`, `warehouseId`, `customerId`, `validUntil` (a business-local date, not in the past), optional `notes` and `discount`, and 1–100 `items` with `productId`, `quantity`, and quoted `unitPrice`. Numbers are per business (`QT-000001`). The server snapshots product name/SKU, the currency, and the current checkout tax rate, and computes subtotal, discount, tax, and total in exact minor units like a sale. Statuses flow `draft → sent → accepted → converted`, with `cancelled` reachable from any open state; `expired` is derived when an open quotation passes `validUntil` and is never stored, so extending the date while draft or sent revives it. Draft and sent quotations are editable, accepted ones are frozen, and only draft or cancelled quotations can be deleted. Creating or editing posts nothing: no stock movement, journal, or report entry exists until conversion. Quoting a price that differs from the catalog, or any discount, requires `sales.discount` — the same gate as discounting at the till.

Converting an accepted, unexpired quotation uses the normal sale command with `quotationId` added (connected checkout only; it cannot combine with a table order). Inside the sale transaction the quotation is locked and the sale must match it exactly — branch, warehouse, customer, discount, and lines at the quoted prices — or the command returns `409 QUOTATION_CHANGED`; a quotation that is not accepted (including expired) returns `409 QUOTATION_NOT_ACCEPTED`. Quoted prices are honored even if the catalog price moved after the quote, stock is re-validated by the normal path, tax is charged at the current checkout rate, and promotions never apply to a conversion (a nonzero previewed `promotionDiscount` returns `409 PROMOTION_CHANGED`), so the converted total is the quoted total at the current tax rate. The sale records `quotation_id` (unique per business) and the quotation settles to `converted` with the sale id in the same transaction, so a quotation can never convert twice or half-convert; an idempotent retry of the same sale command returns the original receipt.

Generate `clientId` once and preserve the payload on retry. An equivalent command from the same cashier returns the existing receipt. Payment order and equivalent decimal spellings do not affect equivalence. An array containing one payment is equivalent to the original `payment` form. Reusing the command ID with different allocation or other payload changes returns `409 IDEMPOTENCY_CONFLICT`. A different command that attempts to reuse an external reference for the same method and business returns `409 PAYMENT_REFERENCE_USED`. Changed prices and insufficient stock require resolution before submitting a new command.

The API recomputes totals, validates scope, and records the sale, stock movements, payments, and balanced ledger in one transaction. The receipt includes `id`, `number`, `subtotal`, `discount`, `promotionDiscount`, `promotions`, `tax`, `taxRateBps`, `total`, `currency`, `status`, `createdAt`, `customerId`, `customerName` as recorded at checkout, `items` with the undiscounted line totals, and `payments` with each amount, method, and applicable external reference. Single-payment receipts also include the legacy `payment` field. A sale with a full return reports `status: "returned"` and includes the related `returnId`.

The stock receipt command contains `warehouseId`, `productId`, `quantity`, and `clientId` (idempotency key). It values receipts using the configured product cost, posts a journal when the receipt has positive value, and returns `{ id, productId, warehouseId, quantity, stock }`.

### Full-sale returns

| Method | Route within the business | Access | Description |
| --- | --- | --- | --- |
| GET | `/sale-returns` | `sales.read` | List returns with optional `branchId`, `page` and `limit`. |
| GET | `/sale-returns/preview/{saleId}` | `sales.return` | Look up original payment IDs, amounts, references, restocking warehouse and any eligibility blocker. |
| POST | `/sale-returns/sales/{saleId}` | `sales.return` | Post one full return and return its receipt. |
| GET | `/sale-returns/{returnId}` | `sales.read` | Retrieve a return receipt. |

The command accepts `clientId`, `reason`, and a `refunds` array containing `paymentId` and a distinct external `reference` for each original noncash payment. For cash, omit the reference entry. The API derives amounts and quantities from the original sale, including discounts, tax, payments, and original inventory cost. The same command can be retried. A new command for an already returned sale or a reused refund reference returns `409`. Archived products and serials already back in stock also block the return. The checkout processing channel issues any external refund. The return endpoint records the confirmed transaction.

Dashboard revenue is net of tax and posted returns. Returns reduce the revenue of the return date in the business time zone. Sales count and average sale reflect original sales in the selected period.

Partial returns use `GET /sale-returns/sales/{saleId}/remaining`, `POST /sale-returns/sales/{saleId}/partial/quote`, and `POST /sale-returns/sales/{saleId}/partial` with `sales.return`. Submit item `productId`, `quantity` and original batch or serial allocations as `tags` of `tagId` and `quantity`. The quote returns the current version and exact refund breakdown. Posting takes the same items and version, a `clientId`, a reason, and a reference for each external refund. Returns through the final remaining item restore the exact original inventory and tender allocations.

## Analytics and integrations

The following routes are scoped under `/businesses/{businessId}`.

| Method | Route | Access | Purpose |
| --- | --- | --- | --- |
| GET | `/reports/sales` | `sales.read` | Group up to 366 inclusive business-local dates by day, ISO week starting Monday, month, year or branch. |
| GET | `/reports/payment-methods` | `sales.read` | Summarize posted sale and return tender amounts by method, with an optional branch filter. |
| GET | `/reports/transactions` | `sales.read` | Read a paginated feed of posted sales and returns for the selected range. |
| GET | `/reports/sales-by-product` | `sales.read` | Sold/returned/net quantity and line totals per product. |
| GET | `/reports/sales-by-category` | `sales.read` | Sold/returned/net quantity and line totals per category (`Uncategorized` when unset). |
| GET | `/reports/sales-by-cashier` | `sales.read` | Sale/return counts and amounts per cashier who made the sale. |
| GET | `/reports/sales-by-customer` | `sales.read` | Sale/return counts and amounts per customer; walk-in sales grouped as `Walk-in`. |
| GET | `/reports/income` | `accounting.read` | Recorded income, reversals and net per income account. |
| GET | `/reports/expenses` | `accounting.read` | Recorded expenses, reversals and net per expense account. |
| GET | `/reports/discounts` | `sales.read` | Manual and promotion discount totals, discounts reversed by returns, net discount, and gross discount per promotion. |
| GET | `/receipt-email` | `sales.read` | Check whether receipt email is configured and the caller also has `sales.write`. |
| POST | `/receipt-email/{saleId}` | `sales.read` and `sales.write` | Send the original sale receipt using `{recipient,confirmed:true}`. |

Reports require `from` and `through` as `YYYY-MM-DD` and accept optional `branchId`. The sales report accepts `groupBy` (default `day`) and returns `items` and `totals` with sales and return counts, sales and returns before tax, net discounts, net revenue, net tax and the final net total. Returns use their posting date. A partial period includes transactions only within the submitted dates.

The product and category breakdowns use the undiscounted, pre-tax line totals shown on receipts, so their net does not include checkout discounts or tax. Full returns reverse every line; partial returns prorate the line total by returned quantity, matching the partial-return quote. Returns use their posting date. The cashier report uses the same amounts as the sales report and attributes a return to the cashier who made the original sale; a cashier who is no longer an active member is labelled `Former team member`. The customer report uses the same amounts as the sales report, labels rows from the customer name snapshot on each sale, groups sales without a customer as `Walk-in`, and attributes a return to the original sale's customer. The expense report groups by expense account over `expense_date`, counts original entries, and subtracts reversals to give the net; the income report mirrors it over `income_date` by income account. All six accept the same `from`, `through` and optional `branchId` filters and return `items` plus `totals`.

The payment method report uses an inclusive range of up to 366 business-local dates. Each `items` row contains `method` (`cash`, `card`, `bank_transfer` or `on_account`), `sales`, `returns` and `net`. The `totals` object sums those amounts across methods. Each split tender contributes its recorded amount, including any discount and tax already applied at checkout. Returns contribute their original-method allocations on the return posting date. Credit sales and return credits appear under `on_account`. Customer collections are reported in Receivables.

The transaction feed returns `{items,next}`. Supply the opaque `next` as `after` with the same date and branch filters to fetch the following page. `limit` defaults to 20 and accepts 1 to 100. A row contains `id`, `type` (`sale` or `return`), the original `saleId` and receipt `number`, `branchId`, UTC `postedAt` with six decimal places for stable ordering, `currency`, `total`, `discount`, `tax`, and `netRevenue`. Return amounts are signed reductions. For incremental consumers, overlap date windows and deduplicate by event type and ID so that late commits are imported. The feed contains financial totals and excludes customer details and payment references.

Receipt email sends a plain-text snapshot of the original sale. The same sale and address reuse the original provider request. `{accepted:true}` confirms provider acceptance. An unconfirmed request can be retried with the same address during the first 23 hours. After that it requires delivery review with the provider. Sensitive payment references are excluded. [Resend send API](https://resend.com/docs/api-reference/emails/send-email) · [Resend idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys)

## Accounting and registers

The routes below are scoped under `/businesses/{businessId}`.

| Method | Route | Access | Purpose |
| --- | --- | --- | --- |
| GET | `/accounting/accounts` | `accounting.read` | Read the business chart with account code, name, type, `manualPostingAllowed`, `expenseAllowed` and `incomeAllowed`. |
| GET | `/accounting/journals` | `accounting.read` | List posted journals, newest first. |
| GET | `/accounting/journals/{journalId}` | `accounting.read` | Read the posted entry, its account lines and total debits and credits. |
| POST | `/accounting/journals` | `accounting.read` and `accounting.write` | Post a balanced manual journal on an open business-local date. |
| POST | `/accounting/journals/{journalId}/reverse` | `accounting.read` and `accounting.write` | Post an exact reversal of a manual journal and link the two entries. |
| GET | `/accounting/bank-reconciliation` | `accounting.read` | Read paginated statement history, the latest active statement and the reviewed revision. |
| GET | `/accounting/bank-reconciliation/movements` | `accounting.read` | List unmatched Bank Transfers postings within the inclusive `from` and `through` dates. |
| GET | `/accounting/bank-reconciliation/{statementId}/matches` | `accounting.read` | Read paginated matched journal amounts, including those on a reopened statement. |
| POST | `/accounting/bank-reconciliation` | `accounting.read` and `accounting.write` | Save a bank statement with exact matches. |
| POST | `/accounting/bank-reconciliation/{statementId}/reopen` | `accounting.read` and `accounting.write` | Reopen the latest active statement and restore its movements to the list of unmatched postings. |
| GET | `/accounting/expenses` | `accounting.read` | List expenses and reversals within the inclusive `from` and `through` dates, optionally by `branchId`, with the net period total. |
| POST | `/accounting/expenses` | `accounting.read` and `accounting.write` | Record an expense against an expense-category account, paid from cash (`1000`) or bank (`1020`), posting a balanced journal atomically. Idempotent by `clientId`. |
| POST | `/accounting/expenses/{expenseId}/reverse` | `accounting.read` and `accounting.write` | Record an exact reversal of an expense with a reason; the original stays in history. |
| GET | `/accounting/income` | `accounting.read` | List other income and reversals within the inclusive `from` and `through` dates, optionally by `branchId`, with the net period total. |
| POST | `/accounting/income` | `accounting.read` and `accounting.write` | Record other income against an income-category account, received into cash (`1000`) or bank (`1020`), posting a balanced journal atomically. Idempotent by `clientId`. |
| POST | `/accounting/income/{incomeId}/reverse` | `accounting.read` and `accounting.write` | Record an exact reversal of an income entry with a reason; the original stays in history. |
| GET | `/accounting/petty-cash` | `accounting.read` | List petty cash transactions and reversals within the inclusive `from` and `through` dates, optionally by `branchId`, with every branch float balance. |
| POST | `/accounting/petty-cash` | `accounting.read` and `accounting.write` | Record a petty cash `top_up` or `return` against cash (`1000`) or bank (`1020`), or `spend` against an expense-category account, posting a balanced journal against the float (`1030`) atomically. Spending and returns cannot exceed the branch float. Idempotent by `clientId`. |
| POST | `/accounting/petty-cash/{transactionId}/reverse` | `accounting.read` and `accounting.write` | Record an exact reversal of a petty cash transaction with a reason; the original stays in history. |
| GET | `/accounting/customer-ledger` | `accounting.read` | List customers with outstanding credit balances (positive means the customer owes the business), searchable by name, phone or email, with the total outstanding. |
| GET | `/accounting/customer-ledger/{customerId}` | `accounting.read` | Read a customer statement within the inclusive `from` and `through` dates, optionally by `branchId`: opening balance, credit sales, payments and returns from Accounts Receivable (`1100`) oldest first with running balance, and closing balance. |
| GET | `/accounting/supplier-ledger` | `accounting.read` | List suppliers with outstanding payable balances (positive means the business owes the supplier), searchable by name, phone or email, with the total payable. |
| GET | `/accounting/supplier-ledger/{supplierId}` | `accounting.read` | Read a supplier statement within the inclusive `from` and `through` dates: opening balance, invoices, payments and reversals from Accounts Payable (`2000`) oldest first with running balance, and closing balance. Payable documents carry no branch, so there is no branch filter. |
| GET | `/accounting/ledger` | `accounting.read` | Read one account's movements and running balance, oldest first. |
| GET | `/accounting/report?from=YYYY-MM-DD&through=YYYY-MM-DD` | `accounting.read` | Trial balance, period profit and loss, and balance sheet as of the end date. |
| GET | `/accounting/periods` | `accounting.read` | Period close history. |
| POST | `/accounting/periods/close` | `accounting.close` | Close existing accounting dates through the submitted business-local date. |
| GET | `/payables/receipts` | `accounting.read` | Find positive-value unbilled goods receipts. |
| GET | `/payables/invoices`, `/payables/invoices/{invoiceId}` | `accounting.read` | Supplier invoices, exact outstanding balances and settlement history. |
| POST | `/payables/invoices`, `/payables/invoices/{invoiceId}/payments`, `/payables/documents/{documentId}/reverse` | `accounting.write` | Post invoice, payment or reversal. |
| GET | `/receivables/sales`, `/receivables/sales/{saleId}` | `accounting.read` | Credit sales, collection and return credits. |
| POST | `/receivables/sales/{saleId}/payments`, `/receivables/payments/{paymentId}/reverse` | `accounting.write` | Record or reverse a collection. |
| GET | `/cash-registers/shifts` | `cash.register` or `accounting.read` | Read branch shifts. Cashiers see their own shifts. |
| POST | `/cash-registers/shifts`, `/cash-registers/shifts/{shiftId}/close` | `cash.register` | Open a drawer and close it with a counted cash value. |
| GET | `/cash-registers/shifts/{shiftId}/transfers` | `cash.register` or `accounting.read` | Page through visible drawer movements and their reversals. |
| POST | `/cash-registers/shifts/{shiftId}/transfers` | `cash.register` | Record cash moved between the operator's open drawer and the reserve. |
| POST | `/cash-registers/shifts/{shiftId}/transfers/{transferId}/reverse` | `cash.register` | Post one opposite movement on the same open shift. |
| GET | `/cash-reserves/{branchId}` | `accounting.read` | Read the current reserve balance and paginated count history. |
| GET | `/cash-reserves/{branchId}/counts/{openingCountId}/movements` | `accounting.read` | Page through drawer movements since the specified opening count, up to the next count if one exists. |
| POST | `/cash-reserves/{branchId}/counts` | `accounting.read` and `accounting.write` | Record a physical reserve count against the reviewed revision. |

Credit checkout sends `on_account` as the single tender with `customerId`, `sales.write`, and `accounting.write`. Credit returns apply to the outstanding balance. An operator records a payment reversal before returning a settled amount. Supplier invoices take receipt IDs from the same supplier, a reference, a due date and a command ID. Cash and confirmed bank transfers can settle invoices or credit sales in installments. All settlements and reversals take a `clientId`. Reversals record a reason in `note`.

Journal and ledger lists require `from` and `through` and accept `page` and `limit`. The inclusive window spans at most 366 business-local dates. The ledger also requires an `account` code. It returns `account`, `opening`, `debit`, `credit`, `balance`, `items` and `total`. Each item groups the selected account's lines for one posted journal and carries its running `balance`. Report totals and running balances include relevant entries on preceding pages. Debit balances are positive. Cashbook requests account `1000`. All amounts are exact decimal strings.

Post a manual journal with `{clientId,postingDate,description,lines}` and 2 to 50 lines in `{account,debit,credit}` form. Use an account code with `manualPostingAllowed=true` and decimal strings with one positive side per line. Debits and credits must total the same amount. The posting date is a business-local `YYYY-MM-DD` through today. Reverse an original manual journal with `{clientId,postingDate,reason}` on an open date on or after the original. The API derives opposite lines and retains the original. Both endpoints return `{id}`. A replay of the same command and details returns the same ID, including after a period close. Reordering identical lines preserves the original command. The detail response for manual journals adds `manual` with `postingDate`, `recordedAt`, `reversesId` and `reversedById`. Posting or reversing a closed date returns `409 ACCOUNTING_PERIOD_CLOSED`.

Close a bank statement with `{clientId,revision,through,ending,journalIds}`. Include `first: {from,opening}` when there is no active statement. Later statements inherit their opening balance and start the day after the previous one. Use the summary revision and send the first statement date as the lower bound for movement searches, including when reviewing later statements. Balances accept negative decimal strings. Choose up to 2,000 unique journal IDs, with an empty list allowed when the opening and ending balances agree. The opening balance plus the selected movements must equal the ending balance. Reopen the latest active statement with `{clientId,reason}`. Each command returns `{id}` and replays with the same payload return the original ID. A changed statement revision returns `409 STATEMENT_CHANGED`. Lists accept `page` and `limit`.

Closing a register compares opening cash plus posted cash sales and Cash In less cash refunds and Cash Out against the count. The cashier who opened the shift records the count. The close stores expected and counted cash, returns counted cash minus expected cash as the variance, and is safe to retry with the same command.

Register lists accept `active=true`, `mine=true` or `closedOn=YYYY-MM-DD`. The closing date uses the business time zone. Every filter operates within the caller's existing register visibility.

Post a transfer with `{direction,amount,reason,clientId}`. Use `in` or `out` for `direction` and a positive decimal amount. Reverse a transfer with `{reason,clientId}`. The server derives the amount and opposite direction and retains the original. A Cash Out beyond expected drawer cash returns `409 INSUFFICIENT_DRAWER_CASH`. Shift totals `cashIn` and `cashOut` include posted reversals in their recorded direction. Retrying with the original command ID and payload returns the same transfer, including after shift close. New movements require an open shift owned by the caller.

The reserve reads return pagination fields `items`, `total`, `page` and `limit`. The branch report also returns `current` with `revision`, `openingCountId`, `openedAt`, `opening`, `received`, `issued` and `expected`. The opening and totals are null until the first count. The movement feed uses drawer-side directions, so `out` increases the reserve and `in` reduces it. Reversals appear as their recorded opposite movement, with `reversesId` pointing to the original. Each count includes `previousCountId`, which identifies the opening count for its movement history.

Post `{expectedRevision,counted,reason?,clientId}` using `current.revision` and the counted amount as strings. The first count establishes opening cash. Each following count records expected cash from the last count plus receipts from drawers less issues to drawers. A difference requires a reason and returns `400 VARIANCE_REASON_REQUIRED` when omitted. A transfer or another count after review returns `409 RESERVE_CHANGED` and requires a fresh review. Retrying a successful request with the same payload and command ID returns the original count. Each count becomes the next opening cash and leaves general ledger postings to the drawer transfer and reversal workflows.

## Offline device authorization

Within `/businesses/{businessId}/offline-sync`, `GET /devices` lists the caller's registrations and `POST /devices` registers a browser's public key using `sales.write`. Managers with `settings.manage` list all registrations and approve or revoke through `PUT /devices/{deviceId}`. An approved cashier uses `POST /prepare` with `deviceId` and `warehouseId` to get a signed catalog and authorization. A lease lasts up to eight hours and ends by business-local midnight. A signed offline sale carries `offline.leaseId`, `offline.signedAt` and `offline.signature` with the original walk-in cash command.

`GET /conflicts` reads recorded conflicts for the cashier, or all business conflicts for a manager. `POST /conflicts` records a command ID, amount and reason. `PUT /conflicts/{clientId}` records a manager's disposition and blocks another attempt to post that command. Device registration, preparation and replay require an authenticated session online.

## Platform subscriptions

| Method | Route | Access | Description |
| --- | --- | --- | --- |
| GET | `/platform/access` | Verified account | Check the caller's platform grant. |
| GET | `/platform/subscriptions` | Platform administrator | List up to 20 businesses with subscription metadata. Accepts `q` for name or ID and `page`. |
| PUT | `/platform/subscriptions/{businessId}` | Platform administrator | Save subscription terms at the supplied version and record the reason. |
| GET | `/platform/subscriptions/{businessId}/history` | Platform administrator | Read the latest 30 changes with actor, timestamp and before and after values. |

Updates accept `{plan,status,validThrough,version,reason}`. Plan is `standard` or `offline`. Status is `active` or `paused`. A `validThrough` date includes the entire day in UTC. Send null for no expiry. A stale update returns `409 SUBSCRIPTION_CHANGED`.

New sales and offline preparation return `403 CHECKOUT_UNAVAILABLE` for paused or expired subscriptions. Offline preparation and replay return `403 OFFLINE_PLAN_REQUIRED` on the Standard plan. Replaying an already posted sale command returns the original receipt. Existing offline devices may work against their saved lease until they learn of an entitlement change. The server checks current access before accepting the queued sale.

## Support cases

The business base path is `/businesses/{businessId}/support/cases` and requires `settings.manage`. The platform base path is `/platform/support/cases` and requires the platform administrator grant.

| Method | Suffix | Description |
| --- | --- | --- |
| GET | Base path | List `open`, `resolved` or `all` cases with `status` and `page`. The default is `open`. |
| POST | Business base path | Open a case with `{id,subject,message}`. Reuse the same UUID and contents after an uncertain response. |
| GET | `/{caseId}` | Read a case, its version and the latest 50 events. Pass `before` using `nextBefore` to fetch the previous page. |
| POST | `/{caseId}/events` | Append a `message`, `resolve` or `reopen` event using `{requestId,version,action,message}`. A stale or incompatible change returns `409 SUPPORT_CASE_CHANGED`. |

Case histories show the recorded author role. A platform administrator can reply and change the case status from the platform console. The case endpoint can be used while checkout is paused.

## Purchasing and inventory

Routes in this table follow `/businesses/{businessId}`.

| Method | Route | Access | Description |
| --- | --- | --- | --- |
| GET | `/purchases/suppliers` | `purchases.read` | Search suppliers using `q`, `status`, `page`, and `limit`. |
| POST | `/purchases/suppliers` | `purchases.write` | Save a supplier with a name and optional contact and tax details. |
| PUT | `/purchases/suppliers/{supplierId}` | `purchases.write` | Save supplier details and active or archived status at the supplied `version`. |
| GET | `/purchases/orders` | `purchases.read` | Search numbered orders by supplier or reference with `q`, `page`, and `limit`. |
| POST | `/purchases/orders` | `purchases.write` | Create an order for `supplierId` and `warehouseId` with positive product quantities and exact unit costs. |
| GET | `/purchases/orders/{orderId}` | `purchases.read` | Read ordered, received and remaining quantities, unit costs, and goods received notes. |
| POST | `/purchases/orders/{orderId}/receipts` | `purchases.write` and `inventory.write` | Post a full or partial goods received note against that order. |
| POST | `/purchases/orders/{orderId}/cancel` | `purchases.write` | Cancel an order's unreceived quantities. Previously posted receipts stay in history. |
| GET | `/inventory/documents` | `inventory.read` | List documents with optional `kind`, `warehouseId`, `page`, and `limit`. |
| GET | `/inventory/documents/{documentId}` | `inventory.read` | Read posted lines, recorded counts, and tracked stock allocations. |
| POST | `/inventory/documents` | `inventory.write` | Post a stock transfer, adjustment, or count with a reason. |
| GET | `/inventory/movements` | `inventory.read` | List warehouse movements with optional product and pagination filters. |
| GET | `/inventory/trace` | `inventory.read` | List batch and serial balances for a warehouse with expiry, availability, search, and product filters. |
| GET | `/inventory/trace/{tagId}/movements` | `inventory.read` | Follow a batch or serial across all locations and its related references. |
| GET | `/inventory/valuation` | `inventory.read` and `products.cost` | Reconcile selected warehouse balances to movements and the business stock value to the general ledger. |
| POST | `/inventory/warehouses` | `settings.manage` | Create a warehouse in an existing branch using a distinct code. |

Order creation, goods receiving and stock document writes require a unique `clientId`. Keep it and the request data for a retry. A receipt line accepts `productId`, `quantity`, and optional `batch`, `expiresOn` as a date, and `serials`. Send one serial per whole unit if serials are present. The API uses the order's unit cost and rejects receipts above its remaining quantity. The quantity and value post together with the receiving journal.

A transfer takes `warehouseId`, `destinationId`, and item quantities. An adjustment takes item `direction` of `increase` or `decrease` and a positive quantity. A count takes `expectedQuantity` and `countedQuantity`; a stale expected balance returns `409 COUNT_STALE`. Increases can accept trace details and an optional `unitCost` from roles with `products.cost`. Transfers and decreases can select one `tagId` per line or allocate available stock automatically. One occurrence of a product is accepted per document. Use separate goods received notes for further batches of the same item.

With warehouse-scoped product searches, `stock` is physical stock and `sellableStock` excludes expired inventory. The expiry date is valid through the end of that day in the business time zone. Checkout automatically assigns eligible tracked stock. A sale receipt includes `tracking` when it consumes a batch or serial. Inventory reports support an expiry filter of `all`, `expired`, or `soon` for the next 30 days and can include depleted tags. Cost fields on stock documents and movements are hidden from roles without `products.cost`.
