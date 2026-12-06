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
| GET | `/businesses/{businessId}/dashboard` | `dashboard.read` | Read sales, average order, catalog, and inventory indicators. |
| GET | `/businesses/{businessId}/catalog` | `products.read` | Read categories, brands, and units for product forms and catalog management. |
| POST | `/businesses/{businessId}/catalog/{kind}` | `products.write` | Create a category, brand, or unit. |
| PATCH | `/businesses/{businessId}/catalog/{kind}/{entryId}` | `products.write` | Update a catalog entry at its current version. |
| GET | `/businesses/{businessId}/products` | `products.read` | Search and paginate the catalog. |
| POST | `/businesses/{businessId}/products` | `products.write` | Create a product. |
| GET | `/businesses/{businessId}/products/{productId}` | `products.read` | Read a product. |
| PATCH | `/businesses/{businessId}/products/{productId}` | `products.write` | Apply partial changes using the current record version. |
| DELETE | `/businesses/{businessId}/products/{productId}?version=1` | `products.write` | Archive a product and return the updated record. |

`GET /me` returns `{id,email,fullName,businesses}`. A business contains `{id,name,category,country,currency,timeZone,role,permissions,branches}`. Each branch contains `{id,name,code,warehouses}` and each warehouse contains `{id,name,code}`.

`POST /businesses` requires `name` and `category`. `country`, `currency`, `timeZone`, `branchName`, and `warehouseName` have Pakistan-friendly defaults. It also accepts `address`, `phone`, `email`, `taxNumber`, and `invoicePrefix`. Use ISO 3166-1 alpha-2 country codes, ISO 4217 currency codes, and IANA time zone names. The first version stores PKR and supported two-decimal currencies to two places. The endpoint returns the new business from the same transaction.

`GET /dashboard` accepts optional `branchId` and `days` (`7`, `30`, or `90`, default `7`). It returns `metrics` with `revenue`, `salesCount`, `averageSale`, `productsCount`, and `lowStockCount`, `dailySales` with `date`, `revenue`, and `salesCount`, `recentSales` with `id`, `number`, `total`, `status` and `createdAt`, and `lowStock` with `id`, `name`, `sku`, `stock`, and `reorderLevel`. Day boundaries follow the business time zone. The latest sales list and revenue honor the selected date window.

`GET /catalog` returns `categories`, `brands`, and `units`. Each option contains `id`, `name`, and `version`. Units also include `abbreviation`. Catalog writes accept `name` for every kind and require `abbreviation` for units. Updates require the current `version` and return the changed record with its new version. Names are unique within each kind and business. Unit abbreviations are also unique within a business.

`GET /products` accepts `q`, `page`, `limit`, `status` (`active`, `archived`, or `all`), `warehouseId`, and `categoryId`. The default is page 1, 20 items, and active products. It returns `{items,total,page,limit}`. Product records contain `id`, `name`, `sku`, `barcode`, `description`, `categoryId`, `brandId`, `unitId`, `price`, `cost`, `stock`, `reorderLevel`, `status`, `version`, `createdAt` and `updatedAt`. Writes accept `name`, `sku`, nullable `barcode`, nullable `description`, nullable catalog reference IDs, `price`, `cost`, and `reorderLevel`. `PATCH` requires `version`. Product stock changes through inventory transactions. Clear the product’s remaining stock before archiving it. Product `cost` is `null` for roles without `products.cost`.

## Early cash sale and synchronization contract

| Method | Route | Access | Description |
| --- | --- | --- | --- |
| POST | `/businesses/{businessId}/inventory/receipts` | `inventory.write` | Record an opening stock receipt and its inventory journal. |
| GET | `/businesses/{businessId}/sales` | `sales.read` | List sales with optional `branchId`, `page` and `limit`. |
| GET | `/businesses/{businessId}/sales/{saleId}` | `sales.read` | Read a receipt by sale UUID. |
| POST | `/businesses/{businessId}/sales` | `sales.write` | Complete a cash sale and return its receipt. |

The sale command contains `clientId`, `branchId`, `warehouseId`, `items` (each with `productId`, `quantity`, and `unitPrice`), and `payment` with `method` (`cash`) and `amount`. The caller generates `clientId` once and preserves its payload on retry. A repeated payload returns the existing receipt. Reusing the same identifier for a different payload or cashier returns `409`. Changed prices and insufficient stock require resolution before retrying with a new command. The API recomputes totals, validates scope, and records the sale, stock movements, cash payment, and balanced ledger in a single transaction. The receipt contains `id`, `number`, `total`, `currency`, `status`, `createdAt`, `items` (each with `productId`, `name`, `sku`, `quantity`, `unitPrice` and `total`), and `payment`. This first slice uses cash with exact payment and supports no discounts, taxes, returns, or refunds.

The stock receipt command contains `warehouseId`, `productId`, `quantity`, and `clientId` (idempotency key). It values receipts using the configured product cost, posts a journal when the receipt has positive value, and returns `{ id, productId, warehouseId, quantity, stock }`.
