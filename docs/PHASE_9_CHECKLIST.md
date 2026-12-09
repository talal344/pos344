# Phase 9 implementation checklist

The [Phase 9 requirements](PHASE_9_REQUIREMENTS.md) provide the complete feature inventory and acceptance criteria. Phase 9 is open. The tables record the current scope of working features and the gaps within partially complete workstreams. Each requirement in a listed workstream that is absent from the working column is **Not Started**, unless the status or notes describe work underway or a blocker. Current test evidence is in [PROGRESS.md](../PROGRESS.md).

| Status | Meaning |
| --- | --- |
| Not Started | The workflow has no working implementation in this checkout. |
| In Progress | Part of the workflow is implemented or is being implemented. Other listed requirements remain open. |
| Implemented | Working code exists. Milestone verification is pending. |
| Tested | Working code exists and the relevant checks passed. |
| Blocked | The remaining work requires a specific external input. |

## 9A. Industry configuration

| Requirement | Status | Working scope and remaining work |
| --- | --- | --- |
| Business industry selection and presets | Tested | Onboarding lists the database registry of 22 presets. Authorized settings changes preserve existing records and use a configuration revision. |
| Central feature registry, feature flags, compatible modules | Tested | Persistent module settings gate the working restaurant, apparel and electronics operations in the workspace, API and PostgreSQL. Removal checks cover open restaurant and warranty dependencies. Later modules still need their own route gates and dependency checks. |
| Industry settings, product fields, receipts and inventory rules | In Progress | Existing business-specific product warranties and catalog workflows provide a baseline. Shared module settings and receipt formats remain open. |
| Industry dashboard framework | Not Started | The shared dashboard is available. Module-specific panels and metrics remain open. |

## 9B. Restaurant and recipe inventory

| Requirement | Status | Working scope and remaining work |
| --- | --- | --- |
| Tables, floor plan, held orders and table transfers | Tested | Floor positions and areas, held orders, table transfers and checkout links. Capacity, reservations, assignments, order types, notes, online references, merging and split or combined bills remain open. |
| Menu management | In Progress | Shared products, prices and categories. Subcategories, images, portions, modifiers, add-ons, combos, scheduled and branch menus remain open. |
| Ingredient catalog, stock and purchasing | Tested | Shared SKUs, units, stock documents, supplier purchasing and inventory costing. Product-specific unit conversions remain open. |
| Recipe management and connected sale consumption | Tested | Versioned recipes, batches linked to the sale, eligible ingredient allocation, exact cost transfer, retry, return and stock checks all passed. |
| Advanced recipes and costing views | Not Started | Nested recipes, variants, yields, explicit loss and wastage, recipe cost and profitability views, and offline recipe consumption remain open. |
| Standalone production planning, yield and history | Tested | Schedule warehouse production at a reviewed recipe version, cancel an unposted plan, post actual whole-unit yield, and inspect ingredient batches, finished stock and exact carrying value. Sales draw from prepared inventory before preparing a shortfall. |
| Advanced production controls | Not Started | Semi-finished and nested preparation, dedicated wastage and production reversals, wider planning and production reports. |
| Kitchen tickets, display and station workflow | Tested | Ticket revisions, station routing, preparation and service, superseding tickets and transfers. Timers, priority, cancellation reasons and approvals, printing, and dedicated real-time delivery remain open. |
| Restaurant reports | Not Started | Order types, table and waiter metrics, menu and food cost, ingredients and waste, preparation times, turnover, peak hours and production. |

## 9C. Retail and supermarket

| Requirement | Status | Working scope and remaining work |
| --- | --- | --- |
| Catalog and pricing | In Progress | SKUs, one barcode per SKU, categories, brands, base units, exact decimal quantities, reorder levels, batch and expiry tracking, and existing apparel variants. Extra barcodes, subcategories, conversions, bundles, images, stock maxima, shelf storage, price lists, supplier pricing and price history remain open. |
| Advanced checkout | In Progress | Barcode search and quantity increment, customer selection and walk-in checkout, price and quantity display, split payments, credit, cash change, receipt printing, fixed authorized discounts, and full and partial returns are covered by existing checks. Multiple active carts, retail holds, favorites, fast buttons, mixed-unit checkout, manager price overrides and exchanges remain open. |
| Promotions | Not Started | Scheduling, discount rules, eligibility, stacking, coupons, usage limits, branch availability and minimum prices. |
| Loyalty and store value | Not Started | Points, redemption and reversals, tiers, rewards and expiry, birthday offers, gift cards and store credit. |
| Shelf and stock management | In Progress | Warehouse balances, counts, adjustments and expiry stock lookup. Shelf, rack and aisle stock, replenishment, damage workflows, discrepancy reporting and count approval remain open. |
| Retail reports | In Progress | Daily and grouped sales, average sale, payment method totals, and low-stock and expiry views. Hourly sales, cashier performance, basket and product analysis, promotion, discount and loyalty reports, shelf metrics, slow and dead stock, and shrinkage remain open. |

## 9D. Pharmacy and herbal retail

| Requirement | Status | Working scope and remaining work |
| --- | --- | --- |
| Product information | In Progress | Shared product metadata, base units, costs and prices, SKU and barcode, and batch dates and expiry. Medicine and herbal metadata, restrictions, pack details, origin and applicable price controls remain open. |
| Batch inventory | In Progress | Batch availability, purchase and sales traceability, batch transfers and sales returns, expiry-aware allocation and weighted-average costing. Batch-specific purchase costs and returns, recalls, quarantine and damage controls remain open. |
| Expiry management | In Progress | Batch expiry checks and near-expiry and expired views. Custom alert periods, quarantine, approved write-off and supplier expiry returns remain open. |
| Multiple units and loose quantities | In Progress | Three-decimal base quantities. Pack and strip conversions, mixed-unit purchasing and checkout, and splitting controls remain open. |
| Prescription and restricted transactions | Not Started | Record verification, restricted approvals, protected documents and logs. Jurisdiction-specific compliance claims require identified and verified local requirements. |
| Reports and dashboard | In Progress | Shared batch trace, expiry and low-stock views. Pharmacy KPIs, manufacturer and supplier views, expiry losses, profitability, loose quantities and restricted logs remain open. |

## 9E. Wholesale and distribution

| Requirement | Status | Working scope and remaining work |
| --- | --- | --- |
| Tiered and customer pricing | Not Started | Price lists and history, tiers, minimums, discounts, and customer, branch and effective-date rules. |
| Bulk units | In Progress | Shared exact base units. Bulk conversions and mixed-unit invoices remain open. |
| Orders, reservations and deliveries | In Progress | Existing sale and return invoices, credits and refunds. Quotations, approved orders and reservations, picking, packing, dispatch, backorders, partial deliveries and partial invoicing remain open. |
| Credit management | In Progress | Outstanding balances, partial receipts, and payment and return reversals. Credit limits, terms and due dates, advances and allocations, statements, aging, reminders and overrides remain open. |
| Distribution, routes and collections | Not Started | Routes, territories, staff and vehicles, dispatch, proof of delivery, exceptions, expenses and collection reconciliation. |
| Sales representatives and reports | Not Started | Assignments, targets, commissions, reversals, profitability and wholesale operational reports. |

## 9F. Services

| Requirement | Status | Working scope and remaining work |
| --- | --- | --- |
| Service catalog, pricing and resources | Not Started | Staff, skills, equipment, branch availability, configurable durations and charges, recurring services and material rules. |
| Booking and calendars | Not Started | Availability, conflict guards, status, walk-ins, cancellations, reminders, waiting lists and deposits. |
| Jobs and material consumption | Not Started | Job cards, estimates, costs and approvals, status and media, invoices, consumption and settlement. |
| Packages and memberships | Not Started | Packages, sessions, validity, memberships, renewals, redemption and refunds. |
| Service reports and dashboard | Not Started | Staff, jobs, scheduling, utilization, costs, profitability and retention. |

## 9G. Clothing and electronics

| Requirement | Status | Working scope and remaining work |
| --- | --- | --- |
| Apparel SKU variants | Tested | Styles and independent size and color SKUs, barcodes, prices and stock. Fabric, collection, season, design and variant images remain open. |
| Variant matrix | In Progress | Existing style editor and bulk variant creation, with stock in the shared inventory. Dedicated matrix operations and sold-out view remain open. |
| Fashion operations and reports | Not Started | Seasonal collections and promotions, bundles, clearance, exchanges, reservations, alterations, labels and specialized reporting. |
| Electronics product details | In Progress | Shared catalog, brand, SKU, barcode, costs, prices and warranty period. Device specifications, condition, model, IMEI and warranty provider remain open. |
| Serialized inventory | Tested | Tracked serial stock through sales and returns. Dedicated IMEI uniqueness, device-specific costing and expanded inventory views remain open. |
| Warranties and repair history | Tested | Serial warranty lookup, sale-time term and claim service history. Warranty documents, supplier claims, replacements, and integrated repair jobs, costs and parts remain open. |
| Electronics reports | Not Started | Specialized device, warranty and repair reporting and dashboards. |

## 9H. HR and payroll

| Requirement | Status | Working scope and remaining work |
| --- | --- | --- |
| Employees and organizational structure | Not Started | Profiles, sensitive records, departments and designations, reporting, branch assignments and history. |
| Attendance, shifts and leave | Not Started | Time and break records, approvals, overtime, schedules and conflicts, overnight support, holidays, leave requests and balances. |
| Payroll and payslips | Not Started | Salary structure, approval, cash and liability postings, corrections, and employee-facing payslips. Jurisdiction-specific tax and employment rules require a verified jurisdiction and policy. |
| Loans and advances | Not Started | Approvals, installments, deductions, balances and adjustments. |
| Targets, commissions and performance | Not Started | Configurable earning rules, approval and payout, sales return reversals and manager review. |
| Employee self-service, reports and dashboard | Not Started | Own-record access, attendance, scheduling, reporting, loans, commission and payroll metrics. |

## 9I. Integration and release checks

| Requirement | Status | Working scope and remaining work |
| --- | --- | --- |
| Horizontal navigation and workspace tabs | Tested | Existing responsive menus, overflow and tabs. Wire each new authorized route as it becomes usable. |
| Shared inventory and accounting | In Progress | Existing inventory, checkout and return postings are tested. Verify each new transaction type, protections, reconciliation and recovery. |
| Permissions, tenant isolation and subscriptions | In Progress | Baseline tenant, role, API and database boundaries and checkout licensing are tested. New workflows need corresponding coverage. |
| Offline and cross-device integration | In Progress | Authorized offline cash checkout with review is tested. New industry drafts and permitted transactions, shared-stock constraints and native acceptance remain open. |
| Industry dashboards, reports, exports and demo seed | In Progress | Shared sales, accounting and inventory reports and the idempotent local Cafe recipe demo are verified. Add the remaining industry datasets, dashboards and reports. |
| Final unit, database, API, browser and device regression | In Progress | Milestone tests are recorded in progress. Full Phase 9 acceptance awaits verification of the remaining features on the target platforms. |

## Verification commands

Use the isolated database and Auth environment in [TESTING.md](../TESTING.md).

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm db:migrate
POS_DATABASE_INTEGRATION=1 pnpm --filter @pos-pro/database test:integration
pnpm --filter @pos-pro/api test:integration
POS_E2E_DESKTOP=1 CI=1 PLAYWRIGHT_CHANNEL=chrome POS_E2E_WEB_PORT=5181 POS_E2E_API_PORT=3011 pnpm test:e2e
```

For an interactive check, run `pnpm db:seed` with the existing opt-in local demo settings. Sign in as the demo owner and choose **Kettle Cafe Demo**. **Sales → Transactions → Recipes** lists the seeded recipe. **Table Orders** and **Kitchen Board** show the seeded order.
