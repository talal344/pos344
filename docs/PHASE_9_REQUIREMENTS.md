# PHASE 9 — COMPLETE INDUSTRY-SPECIFIC MODULES IMPLEMENTATION

Continue implementing Phase 9 of the original Advanced Cross-Platform POS, ERP, and Business Management SaaS Master Development Prompt.

This document is the expanded and authoritative Phase 9 implementation specification.

Save this specification as:

`docs/PHASE_9_REQUIREMENTS.md`

Reference this file in AGENTS.md, ROADMAP.md, and PROGRESS.md for future development sessions.

## 1. Existing Project Instructions

Before implementation:

- Read AGENTS.md, ARCHITECTURE.md, ROADMAP.md, PROGRESS.md, and DATABASE_SCHEMA.md.
- Inspect the current repository.
- Review all previously implemented modules.
- Continue the existing recipe inventory implementation.
- Do not recreate completed modules.
- Reuse existing APIs, database entities, accounting services, inventory services, and shared components.
- Identify missing, partially implemented, and completed features.
- Create a Phase 9 implementation checklist.
- Implement all missing functionality incrementally.
- Preserve existing working functionality.

Maintain the mandatory application design:

- Horizontal top menu bar.
- Main menus.
- Dropdown submenus.
- Nested submenus.
- Internal workspace tabs.
- Full-width working area.
- No permanent left or right navigation sidebar.
- Responsive Windows, web, and Android interfaces.
- One authoritative centralized cloud database.
- Existing offline synchronization architecture.
- Existing multi-tenant security architecture.

Do not create independent applications for individual business industries.

---

# 2. DYNAMIC BUSINESS INDUSTRY CONFIGURATION

Implement an industry-aware business configuration system.

During business registration or authorized business configuration, allow selection of:

- General Retail
- Supermarket
- Grocery Store
- Departmental Store
- Pharmacy
- Medical Store
- Herbal and Pansar Store
- Restaurant
- Cafe
- Bakery
- Fast Food
- Clothing and Boutique
- Cosmetics and Beauty Store
- Electronics Store
- Mobile Shop
- Computer and Accessories Store
- Wholesale and Distribution
- Services Business
- Salon and Spa
- Repair and Maintenance Business
- General Trading
- Custom Business

Allow businesses to enable multiple compatible industry modules.

For example, a supermarket may also sell pharmacy products, or an electronics store may offer repair services.

Based on enabled industry modules:

- Display relevant main menus and submenus.
- Display relevant product fields.
- Enable industry-specific workflows.
- Display relevant dashboard KPIs.
- Enable industry-specific reports.
- Configure appropriate receipt formats.
- Enable suitable inventory tracking methods.
- Enable relevant settings.
- Apply appropriate permissions.

Use a centralized feature registry and feature flags.

Do not duplicate core product, sales, purchase, customer, accounting, or inventory functionality across industries.

Ensure business-type changes do not delete existing data.

Prevent disabling modules when unresolved transactions or dependencies require them.

---

# 3. ADVANCED RETAIL AND SUPERMARKET MODULE

Implement a complete retail and supermarket management system.

## 3.1 Product Management

Support:

- Simple retail products.
- Multiple product barcodes.
- SKU management.
- Categories and subcategories.
- Brands.
- Multiple units of measurement.
- Piece, packet, box, carton, kilogram, gram, liter, and milliliter units.
- Unit conversions.
- Weighted products.
- Product variants.
- Product bundles.
- Product images.
- Shelf and rack locations.
- Minimum and maximum stock.
- Retail and wholesale prices.
- Multiple price lists.
- Product expiry tracking.
- Supplier-specific purchase prices.
- Product purchase and selling price history.

Example:

- 1 carton = 12 boxes.
- 1 box = 10 pieces.
- Selling any supported unit must deduct the correct quantity from base-unit inventory.

Use precise decimal quantities.

## 3.2 Advanced Retail POS

Implement:

- Fast barcode-based billing.
- Continuous barcode scanning.
- Automatic product lookup.
- Automatic quantity increment when scanning the same product.
- Keyboard-based checkout.
- Touchscreen checkout.
- Product search by name, SKU, and barcode.
- Favorite products.
- Frequently sold products.
- Quick product buttons.
- Product price checking.
- Quantity editing.
- Multiple units per sale.
- Weighted product billing.
- Hold and resume transactions.
- Multiple active shopping carts.
- Customer selection.
- Walk-in customers.
- Split payments.
- Credit sales.
- Cash change calculation.
- Receipt printing.
- Refunds and exchanges.
- Manager-authorized price overrides.
- Manager-authorized discounts.

## 3.3 Promotions and Discount Engine

Implement:

- Fixed discounts.
- Percentage discounts.
- Product-level discounts.
- Category-level discounts.
- Brand-level discounts.
- Invoice-level discounts.
- Buy One Get One offers.
- Buy X Get Y offers.
- Quantity-based discounts.
- Bundle offers.
- Minimum purchase discounts.
- Customer-specific promotions.
- Loyalty member discounts.
- Coupon codes.
- Happy-hour promotions.
- Scheduled promotions.
- Start and end dates.
- Usage limits.
- Branch-specific promotions.

Implement promotion priority, compatibility, stacking rules, and automatic eligibility validation.

Prevent invalid discounts and unauthorized selling below configured minimum prices.

## 3.4 Customer Loyalty

Implement:

- Configurable loyalty points.
- Points earned per purchase.
- Points redemption.
- Membership levels.
- Customer reward history.
- Points expiration.
- Birthday offers.
- Customer-specific discounts.
- Gift cards.
- Store credit.
- Loyalty transaction ledger.

Ensure refunded sales correctly reverse earned points and restore redeemed points according to business policy.

## 3.5 Shelf and Stock Management

Implement:

- Shelf locations.
- Rack numbers.
- Aisle numbers.
- Shelf stock.
- Warehouse stock.
- Stock replenishment.
- Reorder suggestions.
- Physical stock counting.
- Damaged products.
- Expired products.
- Stock discrepancy reports.
- Stocktake approval.

## 3.6 Retail Reports

- Daily retail sales.
- Hourly sales.
- Cashier performance.
- Basket size analysis.
- Average transaction value.
- Promotion effectiveness.
- Discount reports.
- Loyalty reports.
- Top-selling products.
- Slow-moving products.
- Dead stock.
- Category profitability.
- Product profitability.
- Shelf replenishment reports.
- Stock shrinkage reports.

---

# 4. PHARMACY, MEDICAL STORE AND HERBAL STORE MODULE

Implement a complete pharmacy, medical store, and herbal retail inventory and billing module.

This module must support medical and herbal retail operations without providing medical diagnoses, prescribing treatment, or making unsupported clinical recommendations.

## 4.1 Medicine and Herbal Product Information

Extend existing product management with optional industry-specific fields:

- Product name.
- Generic name.
- Brand name.
- Manufacturer.
- Distributor.
- Active ingredient.
- Strength.
- Dosage form.
- Product category.
- Product classification.
- Batch number.
- Manufacturing date.
- Expiry date.
- Purchase date.
- Registration or regulatory reference.
- Storage conditions.
- Prescription-required indicator.
- Controlled-product indicator.
- Barcode.
- Pack size.
- Strip size.
- Tablet count.
- Minimum stock.
- Reorder level.
- Purchase price.
- Retail price.
- Maximum retail price where applicable.
- Supplier information.
- Product notes.

For herbal and Pansar stores, additionally support:

- Local product name.
- Urdu product name.
- English product name.
- Botanical name.
- Raw herb.
- Powder.
- Seeds.
- Roots.
- Oils.
- Extracts.
- Ready-made herbal products.
- Loose-weight products.
- Packaged products.
- Supplier and origin information.
- Storage information.

## 4.2 Batch-Wise Inventory

Implement:

- Multiple batches per product.
- Batch-specific purchase prices.
- Batch-specific expiry dates.
- Batch-specific available stock.
- Batch-specific purchase history.
- Batch-specific sales history.
- Batch-specific stock transfers.
- Batch-specific purchase returns.
- Batch-specific sales returns.
- Batch recall management.
- Quarantine stock.
- Damaged batch handling.

Every batch-tracked sale must identify the batch from which stock is deducted.

Use FEFO — First Expiry, First Out — for physical batch selection where applicable.

Keep physical batch selection separate from financial inventory costing methods.

Allow authorized users to change the selected batch.

## 4.3 Expiry Management

Implement configurable alerts for products expiring within:

- 7 days.
- 15 days.
- 30 days.
- 60 days.
- 90 days.
- 180 days.
- Custom periods.

Implement:

- Near-expiry dashboard.
- Expired stock dashboard.
- Batch expiry alerts.
- Expired stock quarantine.
- Expired stock write-off.
- Supplier return of expired products.
- Supplier return of near-expiry products.
- Expiry-related financial adjustments.

Expired products must be blocked from sale.

Do not silently remove expired stock from inventory. Record authorized stock movements and accounting adjustments.

## 4.4 Multiple Units and Loose Quantity Sales

Support:

- Carton.
- Box.
- Pack.
- Strip.
- Tablet.
- Capsule.
- Bottle.
- Sachet.
- Gram.
- Kilogram.
- Milliliter.
- Liter.
- Tola where configured.
- Custom units.

Examples:

- One medicine box contains 10 strips.
- One strip contains 10 tablets.
- One kilogram of herbal product contains 1,000 grams.

Allow purchases and sales in different supported units.

Automatically convert quantities into the base inventory unit.

Track exact remaining stock.

Prevent invalid quantities and unsupported splitting of products.

## 4.5 Prescription and Restricted Product Workflow

Implement optional:

- Prescription reference recording.
- Prescription document upload.
- Prescription date.
- Prescriber reference.
- Authorized staff verification.
- Restricted product transaction logs.
- Product-specific sale restrictions.
- Manager or authorized professional approval where required.

Protect prescription information as sensitive data.

Do not provide automated diagnosis, dosage recommendations, medication substitution advice, or clinical decision-making.

Do not claim regulatory compliance without verifying applicable current legal requirements.

## 4.6 Pharmacy and Herbal Store Reports

- Batch-wise inventory.
- Batch-wise sales.
- Near-expiry products.
- Expired products.
- Expiry-related losses.
- Supplier expiry returns.
- Medicine purchase history.
- Medicine sales history.
- Product profitability.
- Batch profitability.
- Restricted product transaction reports.
- Manufacturer-wise products.
- Supplier-wise products.
- Loose-weight stock report.
- Reorder suggestions.

## 4.7 Industry Dashboard

Display:

- Today's sales.
- Current stock value.
- Total medicines or herbal products.
- Active batches.
- Near-expiry batches.
- Expired batches.
- Low-stock medicines.
- Out-of-stock products.
- Supplier outstanding balances.
- Expiry-related losses.

---

# 5. RESTAURANT, CAFE, BAKERY AND RECIPE INVENTORY MODULE

Continue the existing recipe inventory implementation.

Do not restart or duplicate existing completed restaurant functionality.

## 5.1 Restaurant Management

Implement:

- Restaurant floor management.
- Table management.
- Table capacity.
- Table status.
- Table reservations.
- Table assignment.
- Waiter assignment.
- Dine-in orders.
- Takeaway orders.
- Delivery orders.
- Online order references.
- Customer information.
- Order notes.
- Special instructions.
- Table transfers.
- Table merging.
- Split bills.
- Combined bills.

## 5.2 Menu Management

Implement:

- Menu categories.
- Menu subcategories.
- Menu item images.
- Item variants.
- Portion sizes.
- Add-ons.
- Extras.
- Modifiers.
- Combo meals.
- Meal deals.
- Menu availability.
- Branch-specific menus.
- Scheduled menus.
- Breakfast, lunch, and dinner menus.
- Temporary item unavailability.
- Menu price management.

## 5.3 Recipe and Ingredient Management

Implement:

- Raw ingredients.
- Ingredient units.
- Unit conversions.
- Recipe definitions.
- Bill of materials.
- Recipe quantities.
- Ingredient purchase costs.
- Ingredient inventory.
- Nested recipes.
- Semi-finished products.
- Prepared ingredients.
- Recipe variants.
- Recipe versions.
- Portion-based recipes.
- Preparation yield.
- Cooking loss.
- Expected wastage.
- Actual wastage.
- Recipe cost calculations.
- Food cost percentage.
- Menu item profitability.

Example:

One chicken burger recipe consumes:

- 1 burger bun.
- 150 grams chicken.
- 20 grams mayonnaise.
- 15 grams lettuce.
- 10 grams sauce.
- 1 packaging box when applicable.

When a burger is sold, deduct the appropriate ingredients according to the configured consumption workflow.

Ensure inventory deductions occur only once.

Use transaction-safe recipe consumption records.

Snapshot recipe versions and relevant costing information so historical transactions remain auditable.

## 5.4 Production and Preparation

Implement:

- Production orders.
- Batch preparation.
- Ingredient consumption.
- Semi-finished inventory.
- Finished product inventory.
- Production yield.
- Wastage recording.
- Production cost.
- Production history.
- Bakery production.
- Daily preparation planning.

Avoid deducting ingredients both during production and again during the sale of an already produced finished item.

## 5.5 Kitchen Order Ticket and Kitchen Display

Implement:

- Kitchen Order Tickets (KOT).
- Kitchen Display System (KDS).
- Kitchen stations.
- Pending orders.
- Accepted orders.
- Preparing orders.
- Ready orders.
- Served orders.
- Completed orders.
- Cancelled orders.
- Preparation timers.
- Order priorities.
- Kitchen printing.
- Order modifications.
- Cancellation reasons.
- Manager approval where appropriate.

Support real-time communication between cashier, waiter, and kitchen devices.

## 5.6 Restaurant Reports

- Dine-in sales.
- Takeaway sales.
- Delivery sales.
- Table-wise revenue.
- Waiter performance.
- Menu item sales.
- Food cost percentage.
- Recipe profitability.
- Ingredient consumption.
- Ingredient wastage.
- Kitchen preparation times.
- Table turnover.
- Peak dining hours.
- Production reports.
- Menu engineering reports.

---

# 6. WHOLESALE AND DISTRIBUTION MODULE

Implement a complete wholesale, trading, and distribution management system.

## 6.1 Wholesale Product and Pricing

Support:

- Retail price.
- Wholesale price.
- Distributor price.
- Dealer price.
- Customer-specific price.
- Quantity-based pricing.
- Tiered pricing.
- Bulk purchase discounts.
- Minimum order quantities.
- Minimum selling prices.
- Customer-group price lists.
- Branch-specific prices.
- Effective dates for price lists.
- Price history.
- Promotional wholesale pricing.

Example:

- 1–10 units: Rs. 100 per unit.
- 11–50 units: Rs. 90 per unit.
- 51–100 units: Rs. 85 per unit.
- More than 100 units: Rs. 80 per unit.

Automatically apply the correct price tier according to configured rules.

## 6.2 Bulk Quantity and Unit Management

Support:

- Pieces.
- Packs.
- Boxes.
- Cartons.
- Dozens.
- Bundles.
- Bags.
- Pallets.
- Weight-based quantities.
- Custom units.

Automatically convert quantities using approved product unit conversions.

Support mixed-unit invoices.

## 6.3 Wholesale Sales Workflow

Implement:

- Customer quotations.
- Sales orders.
- Order approval.
- Stock reservations.
- Picking lists.
- Packing lists.
- Dispatch notes.
- Delivery challans.
- Partial deliveries.
- Backorders.
- Sales invoices.
- Partial invoicing.
- Credit sales.
- Sales returns.
- Refunds.
- Customer-specific discounts.

Use controlled document state transitions to prevent duplicate stock movements and duplicate invoices.

## 6.4 Customer Credit Management

Implement:

- Customer credit limits.
- Payment terms.
- Outstanding balances.
- Due dates.
- Credit invoices.
- Partial payments.
- Advance payments.
- Payment allocation.
- Customer statements.
- Aging analysis.
- Overdue payment reminders.
- Credit limit warnings.
- Credit limit blocking policies.
- Authorized credit overrides.

Support configurable aging buckets:

- Current.
- 1–30 days.
- 31–60 days.
- 61–90 days.
- More than 90 days.

## 6.5 Distribution and Delivery

Implement:

- Sales territories.
- Customer routes.
- Delivery routes.
- Delivery vehicles.
- Delivery staff.
- Order assignment.
- Dispatch scheduling.
- Delivery status.
- Partial delivery.
- Failed delivery.
- Proof of delivery.
- Delivery expenses.
- Cash collection.
- Collection reconciliation.

## 6.6 Sales Representative Management

Implement:

- Salesperson assignment.
- Customer assignment.
- Territory assignment.
- Sales targets.
- Collection targets.
- Sales commission.
- Commission by product.
- Commission by invoice.
- Commission by collected payment.
- Salesperson performance.
- Commission reversals for returns.

## 6.7 Wholesale Reports

- Customer-wise wholesale sales.
- Product-wise wholesale sales.
- Salesperson-wise sales.
- Territory-wise sales.
- Outstanding balances.
- Credit aging.
- Due payment reports.
- Price tier analysis.
- Bulk order reports.
- Pending sales orders.
- Backorder reports.
- Delivery reports.
- Collection reports.
- Distributor profitability.

---

# 7. SERVICES BUSINESS MODULE

Implement a complete service-based business management system.

Support businesses such as:

- Salons.
- Spas.
- Workshops.
- Repair centers.
- Cleaning services.
- Professional services.
- Maintenance businesses.
- General appointment-based businesses.

## 7.1 Service Management

Create a configurable service catalog.

Service fields:

- Service name.
- Service category.
- Description.
- Service duration.
- Service price.
- Estimated service cost.
- Tax rate.
- Assigned staff.
- Required skills.
- Required equipment.
- Required materials.
- Branch availability.
- Service status.

Support:

- Fixed-price services.
- Hourly services.
- Quantity-based services.
- Custom-price services.
- Service packages.
- Recurring services.
- Membership packages.
- Subscription services.

Services must not deduct physical stock unless configured consumable materials or products are used.

## 7.2 Appointment and Booking System

Implement:

- Appointment calendar.
- Daily calendar.
- Weekly calendar.
- Monthly calendar.
- Customer appointment booking.
- Staff assignment.
- Service selection.
- Duration management.
- Available time slots.
- Staff availability.
- Equipment availability.
- Booking confirmation.
- Rescheduling.
- Cancellation.
- Walk-in appointments.
- Waiting list.
- Appointment reminders.
- No-show tracking.
- Advance deposits.

Appointment statuses:

- Pending.
- Confirmed.
- Checked in.
- In progress.
- Completed.
- Cancelled.
- No-show.

Prevent conflicting staff or resource bookings.

## 7.3 Work Orders and Job Cards

Implement:

- Job card creation.
- Customer details.
- Service requirements.
- Assigned technician.
- Estimated completion date.
- Estimated cost.
- Labor charges.
- Parts and materials.
- Service notes.
- Job photos.
- Customer approvals.
- Work status.
- Completion confirmation.
- Service invoice.
- Payment collection.

Job statuses:

- Received.
- Inspection.
- Quotation pending.
- Approved.
- In progress.
- Waiting for parts.
- Completed.
- Delivered.
- Cancelled.

## 7.4 Service Material Consumption

Allow service jobs to consume:

- Spare parts.
- Consumables.
- Raw materials.
- Packaged products.
- Other inventory items.

Automatically create inventory movements when materials are officially consumed.

Track labor costs and material costs separately.

Prevent duplicate material consumption.

## 7.5 Service Packages and Memberships

Implement:

- Prepaid service packages.
- Multiple-session packages.
- Package validity.
- Remaining sessions.
- Membership plans.
- Membership renewals.
- Discount benefits.
- Customer package history.
- Session redemption.
- Package cancellation.
- Refund handling.

## 7.6 Service Reports

- Service-wise sales.
- Staff-wise revenue.
- Appointment history.
- Appointment utilization.
- No-show reports.
- Service profitability.
- Labor cost reports.
- Material consumption.
- Pending jobs.
- Completed jobs.
- Customer service history.
- Membership reports.
- Package usage.
- Customer retention.

---

# 8. CLOTHING, BOUTIQUE AND FASHION MODULE

Implement advanced fashion retail functionality.

## 8.1 Product Variants

Support:

- Product styles.
- Sizes.
- Colors.
- Fabric types.
- Collections.
- Seasons.
- Gender categories where relevant.
- Design codes.
- Variant-specific barcodes.
- Variant-specific SKU.
- Variant-specific pricing.
- Variant-specific stock.
- Product images per variant.

Example:

A shirt is available in:

- Sizes: Small, Medium, Large, XL.
- Colors: Black, White, Blue.

Each size-color combination must maintain independent inventory.

## 8.2 Variant Matrix

Create a professional product variant matrix.

Rows represent sizes, and columns represent colors.

Allow authorized users to:

- View available quantities.
- Enter opening stock.
- Enter purchase quantities.
- Update variant prices.
- Perform stock counting.
- Transfer variant stock.
- View sold-out variants.

## 8.3 Fashion Retail Features

- Seasonal collections.
- Collection-specific promotions.
- Product bundles.
- Two-piece and three-piece products.
- Outfit combinations.
- Clearance sales.
- Size exchanges.
- Color exchanges.
- Variant-specific returns.
- Product reservations.
- Barcode label generation.
- Optional alteration service integration.

## 8.4 Fashion Reports

- Size-wise sales.
- Color-wise sales.
- Variant profitability.
- Collection performance.
- Seasonal sales.
- Slow-moving variants.
- Sold-out variants.
- Collection stock valuation.
- Exchange reports.
- Clearance performance.

---

# 9. ELECTRONICS, MOBILE AND COMPUTER STORE MODULE

Implement serial-number-based inventory and electronics management.

## 9.1 Product Information

Support:

- Brand.
- Model.
- Manufacturer.
- SKU.
- Barcode.
- Serial number.
- IMEI 1.
- IMEI 2.
- Storage capacity.
- RAM.
- Color.
- Technical specifications.
- Product condition.
- New or used condition.
- Purchase price.
- Selling price.
- Supplier.
- Warranty period.
- Warranty provider.

## 9.2 Serial and IMEI Inventory

Implement:

- Unique serial number registration.
- Unique IMEI registration.
- Duplicate validation.
- Serial-specific purchase records.
- Serial-specific sales records.
- Serial-specific transfers.
- Serial-specific returns.
- Serial-specific stock status.
- Serial-specific cost tracking.

Track each individual device from purchase to sale and subsequent warranty or return workflows.

Prevent selling the same serial-numbered item twice.

## 9.3 Warranty Management

Implement:

- Warranty start date.
- Warranty expiry date.
- Manufacturer warranty.
- Shop warranty.
- Warranty claims.
- Warranty claim status.
- Supplier warranty claims.
- Replacement products.
- Warranty repair history.
- Warranty documents.
- Warranty lookup by invoice or serial number.

## 9.4 Repair and Service Center

Integrate with the shared Services module.

Implement:

- Device receiving.
- Customer complaint recording.
- Device condition recording.
- Repair job card.
- Technician assignment.
- Repair estimate.
- Customer approval.
- Spare parts consumption.
- Labor charges.
- Repair status.
- Repair history.
- Customer delivery.
- Repair warranty.

## 9.5 Electronics Reports

- Serial-number inventory.
- IMEI inventory.
- Brand-wise sales.
- Model-wise sales.
- Device profitability.
- Warranty expiration.
- Warranty claims.
- Repair profitability.
- Used device inventory.
- Pending repairs.
- Spare parts consumption.

---

# 10. COMPLETE HR AND EMPLOYEE MANAGEMENT MODULE

Implement a comprehensive HR module integrated with existing authentication, permissions, accounting, and branch management.

## 10.1 Employee Profiles

Employee fields:

- Employee ID.
- Full name.
- Profile image.
- Contact number.
- Email.
- Address.
- Emergency contact.
- Department.
- Designation.
- Assigned branch.
- Employment type.
- Joining date.
- Employment status.
- Reporting manager.
- Basic salary.
- Payment method.
- Bank details.
- Employee documents.
- Employment history.

Restrict sensitive employee information to authorized HR and management users.

## 10.2 Department and Designation Management

Implement:

- Departments.
- Designations.
- Organizational hierarchy.
- Reporting managers.
- Department heads.
- Branch-specific assignments.
- Employee transfers.
- Promotion history.

## 10.3 Attendance Management

Implement:

- Manual attendance.
- Clock in.
- Clock out.
- Break start.
- Break end.
- Daily attendance.
- Late arrival.
- Early departure.
- Half day.
- Absent.
- Present.
- Paid leave.
- Unpaid leave.
- Overtime.
- Attendance correction.
- Manager approval.

Prepare optional biometric attendance integration through documented hardware adapters.

Do not claim biometric device compatibility unless tested.

## 10.4 Shift Management

Implement:

- Morning shifts.
- Evening shifts.
- Night shifts.
- Flexible shifts.
- Custom shifts.
- Rotating shifts.
- Weekly schedules.
- Holiday schedules.
- Branch-specific schedules.
- Staff shift assignments.
- Shift swaps.
- Shift approval.
- Overnight shift handling.

Prevent conflicting employee schedules.

## 10.5 Leave Management

Implement:

- Leave types.
- Annual leave.
- Sick leave.
- Casual leave.
- Unpaid leave.
- Custom leave.
- Leave balances.
- Leave requests.
- Manager approval.
- HR approval.
- Leave history.
- Holiday calendar.
- Leave cancellation.
- Leave adjustments.

Make leave policies configurable rather than hardcoding legal entitlements.

## 10.6 Payroll Management

Implement a complete configurable payroll system.

Support:

- Monthly salary.
- Weekly salary.
- Daily wages.
- Hourly wages.
- Basic salary.
- Allowances.
- Bonuses.
- Overtime.
- Sales commissions.
- Salary advances.
- Loans.
- Loan deductions.
- Absence deductions.
- Leave deductions.
- Other authorized deductions.
- Configurable tax deductions.
- Gross salary.
- Total deductions.
- Net salary.
- Payroll approval.
- Payroll processing.
- Salary payments.
- Payslip generation.
- Payroll history.

Example payroll calculation:

- Basic salary: PKR 50,000.
- Allowances: PKR 5,000.
- Overtime: PKR 3,000.
- Commission: PKR 2,000.
- Total earnings: PKR 60,000.
- Authorized deductions: PKR 4,000.
- Net payable: PKR 56,000.

All calculations must use decimal or fixed-point arithmetic.

Payroll must integrate with double-entry accounting.

Prevent duplicate payroll processing for the same employee and payroll period.

Support payroll corrections through controlled adjustments or reversal workflows.

Do not hardcode employment laws, tax rates, or statutory deductions without verifying the applicable jurisdiction.

## 10.7 Employee Loans and Salary Advances

Implement:

- Loan requests.
- Salary advance requests.
- Manager approval.
- Loan amount.
- Repayment schedule.
- Installment amount.
- Outstanding balance.
- Payroll deduction.
- Payment history.
- Early repayment.
- Loan adjustments.

## 10.8 Sales Targets and Commissions

Implement:

- Employee sales targets.
- Daily targets.
- Weekly targets.
- Monthly targets.
- Annual targets.
- Branch targets.
- Fixed commissions.
- Percentage commissions.
- Product-specific commissions.
- Category-specific commissions.
- Target-based commissions.
- Collection-based commissions.
- Commission approval.
- Commission payment.
- Commission reversal for returned sales.

## 10.9 Employee Performance

Implement:

- Sales performance.
- Attendance performance.
- Target achievement.
- Service completion.
- Customer feedback.
- Productivity reports.
- Manager reviews.
- Performance notes.
- Employee warnings.
- Performance history.

## 10.10 Employee Self-Service

Where enabled, allow employees to:

- View their profile.
- View attendance.
- View assigned shifts.
- View leave balance.
- Submit leave requests.
- View payslips.
- View sales commissions.
- View performance targets.
- View assigned appointments or jobs.
- Request attendance correction.

Employees must only access their own authorized records.

## 10.11 HR Reports

- Employee directory.
- Attendance summary.
- Late arrivals.
- Absence report.
- Overtime report.
- Leave balance.
- Leave history.
- Shift report.
- Payroll summary.
- Salary expense.
- Employee loan report.
- Commission report.
- Sales target achievement.
- Employee performance.
- Department-wise expenses.
- Branch-wise employee expenses.

---

# 11. DYNAMIC TOP MENU REQUIREMENTS

Integrate Phase 9 functionality into the existing horizontal top menu system.

Only show enabled and authorized industry modules.

## Restaurant Menu

- Tables and Floor Plan
- Reservations
- Orders
- Kitchen Display
- Menu Management
- Recipes
  - All Recipes
  - Recipe Ingredients
  - Recipe Costing
  - Recipe Versions
- Production
  - Production Orders
  - Batch Preparation
  - Wastage
- Restaurant Reports

## Pharmacy Menu

- Medicines and Herbal Products
- Batch Inventory
- Expiry Management
  - Near Expiry
  - Expired Products
  - Quarantine Stock
  - Supplier Returns
- Prescription Records
- Restricted Product Logs
- Batch Recalls
- Pharmacy Reports

## Wholesale Menu

- Wholesale Orders
- Price Lists
- Customer Credit
- Stock Reservations
- Dispatch Management
- Delivery Challans
- Delivery Routes
- Sales Representatives
- Payment Collections
- Wholesale Reports

## Services Menu

- Service Catalog
- Appointment Calendar
- New Booking
- Work Orders
- Job Cards
- Staff Availability
- Service Packages
- Memberships
- Service Reports

## Electronics Menu

- Serial and IMEI Inventory
- Device Management
- Warranty Management
- Warranty Claims
- Repair Jobs
- Spare Parts
- Electronics Reports

## Fashion Menu

- Collections
- Product Styles
- Variant Matrix
- Size Management
- Color Management
- Seasonal Inventory
- Exchanges
- Fashion Reports

## HR and Employees Menu

- Employees
  - All Employees
  - Add Employee
  - Departments
  - Designations
- Attendance
  - Daily Attendance
  - Clock In and Out
  - Attendance Corrections
  - Overtime
- Shifts
  - Shift Management
  - Staff Scheduling
  - Shift Assignments
- Leave Management
  - Leave Requests
  - Leave Balances
  - Leave Types
  - Holiday Calendar
- Payroll
  - Salary Structure
  - Payroll Processing
  - Payroll Approval
  - Salary Payments
  - Payslips
  - Loans and Advances
- Performance
  - Sales Targets
  - Commissions
  - Employee Reviews
- HR Reports

Reuse the existing navigation registry.

Do not create duplicate routes when an equivalent shared module already exists.

Use aliases or shared route references when appropriate.

Apply permissions and subscription restrictions to every menu item and backend endpoint.

Maintain a top-level More menu when horizontal space is limited.

Never introduce a permanent navigation sidebar.

---

# 12. DATABASE REQUIREMENTS

Inspect the existing Prisma schema or current database schema before adding new tables.

Reuse existing entities wherever possible.

Add or extend entities as necessary for the following functionality.

## Retail

- promotions
- promotion_rules
- promotion_conditions
- promotion_rewards
- promotion_usage
- coupons
- loyalty_programs
- loyalty_memberships
- loyalty_transactions
- gift_cards
- gift_card_transactions
- shelf_locations
- stocktake_sessions
- stocktake_items

## Pharmacy and Herbal Store

- pharmacy_product_details
- herbal_product_details
- product_batches
- batch_movements
- batch_recalls
- expiry_alerts
- quarantine_stock
- prescription_records
- restricted_product_logs
- supplier_expiry_returns

## Restaurant

- restaurant_floors
- restaurant_tables
- table_reservations
- restaurant_orders
- restaurant_order_items
- kitchen_stations
- kitchen_tickets
- kitchen_ticket_items
- menu_categories
- menu_items
- menu_modifiers
- recipes
- recipe_versions
- recipe_ingredients
- recipe_consumptions
- production_orders
- production_items
- production_consumptions
- wastage_records

## Wholesale

- price_lists
- price_list_items
- quantity_price_tiers
- customer_credit_limits
- sales_territories
- delivery_routes
- delivery_vehicles
- dispatch_orders
- dispatch_items
- delivery_records
- collection_records
- sales_commissions

## Services

- service_catalog
- service_categories
- service_packages
- customer_packages
- package_redemptions
- appointments
- appointment_services
- resource_availability
- work_orders
- job_cards
- job_materials
- job_status_history
- memberships

## Fashion

- product_collections
- product_styles
- product_attributes
- product_attribute_values
- product_variants
- variant_images
- seasonal_collections

## Electronics

- serial_number_records
- device_identifiers
- warranty_records
- warranty_claims
- warranty_claim_history
- repair_job_details
- device_inspection_records

## HR

- employees
- departments
- designations
- employee_documents
- employment_history
- employee_attendance
- attendance_corrections
- employee_shifts
- shift_assignments
- employee_schedules
- leave_types
- leave_requests
- leave_balances
- holiday_calendars
- salary_structures
- salary_components
- payroll_periods
- payroll_runs
- payroll_items
- payroll_adjustments
- salary_payments
- payslips
- employee_loans
- loan_repayments
- salary_advances
- commission_rules
- commission_transactions
- employee_targets
- employee_performance_reviews

All tenant-owned entities must enforce tenant isolation.

Include appropriate:

- Tenant identifiers.
- Branch identifiers.
- Foreign keys.
- Unique constraints.
- Indexes.
- Decimal fields.
- Status fields.
- Audit information.
- Record versions.
- Synchronization identifiers.
- Soft deletion where appropriate.

Do not blindly create every listed table if equivalent existing functionality is already available.

Create non-destructive database migrations.

Do not reset or delete existing production data.

---

# 13. ACCOUNTING AND INVENTORY INTEGRATION

All Phase 9 modules must integrate with the existing centralized inventory and double-entry accounting systems.

Do not create separate inconsistent inventory balances.

Required integrations:

- Retail sale updates stock and accounting.
- Pharmacy sale deducts the correct batch.
- Herbal loose-weight sale deducts the correct base quantity.
- Restaurant sale records ingredient consumption according to the configured workflow.
- Production orders convert raw materials into prepared or finished products.
- Wholesale dispatch records appropriate stock movements.
- Service job consumption deducts materials and spare parts.
- Fashion sale deducts the exact product variant.
- Electronics sale records the exact serial number or IMEI.
- Payroll processing records salary expenses and payroll liabilities.
- Salary payment settles the appropriate payroll liability.
- Commission processing records approved commission expenses.
- Returns reverse appropriate stock, revenue, cost, tax, and loyalty transactions.
- Wastage and expired stock generate authorized inventory and financial adjustments.

Use transaction boundaries and idempotency safeguards.

Do not silently modify posted financial transactions.

All financial postings must remain balanced and auditable.

---

# 14. OFFLINE FUNCTIONALITY AND SYNCHRONIZATION

Extend the existing synchronization engine to support eligible Phase 9 workflows.

Support authorized offline operations where practical:

- Retail cash sales.
- Product scanning.
- Pharmacy batch selection from cached valid stock.
- Herbal product sales.
- Restaurant order creation.
- Recipe-based sales and permitted consumption records.
- Wholesale order drafting.
- Service appointment drafts.
- Job card drafts.
- Clothing variant sales.
- Electronics serial-number sales where device-specific stock allocation allows.
- Employee attendance recording.

Require online verification or controlled reconciliation for operations involving global uniqueness, shared appointment capacity, restricted products, credit limits, payroll approvals, and other concurrency-sensitive workflows.

Implement:

- Persistent local transaction queues.
- Local transaction identifiers.
- Idempotency keys.
- Version checks.
- Automatic synchronization.
- Conflict detection.
- Manager reconciliation.
- Retry handling.
- Audit trails.

Never silently discard unsynchronized records.

Clearly identify offline data as potentially outdated.

Do not allow the same serial-numbered product to be allocated to multiple offline terminals without a controlled reservation or reconciliation policy.

---

# 15. INDUSTRY-SPECIFIC DASHBOARDS

Extend the existing dashboard system to support enabled modules.

## Retail Dashboard

- Daily sales.
- Average basket value.
- Top-selling products.
- Active promotions.
- Loyalty members.
- Low-stock products.

## Pharmacy Dashboard

- Expiring batches.
- Expired stock.
- Batch inventory.
- Low-stock products.
- Expiry losses.

## Restaurant Dashboard

- Active tables.
- Pending orders.
- Kitchen preparation status.
- Daily revenue.
- Food cost percentage.
- Ingredient shortages.
- Wastage cost.

## Wholesale Dashboard

- Pending sales orders.
- Dispatch status.
- Customer outstanding balances.
- Overdue payments.
- Sales targets.
- Daily collections.

## Services Dashboard

- Today's appointments.
- Upcoming appointments.
- Pending jobs.
- Completed jobs.
- Staff availability.
- Service revenue.

## Fashion Dashboard

- Collection performance.
- Top-selling variants.
- Low-stock sizes.
- Sold-out colors.
- Seasonal inventory.

## Electronics Dashboard

- Available serialized stock.
- Pending warranty claims.
- Pending repairs.
- Device sales.
- Spare parts stock.

## HR Dashboard

- Total employees.
- Present employees.
- Absent employees.
- Employees on leave.
- Overtime hours.
- Pending leave requests.
- Pending payroll.
- Salary expenses.
- Sales target achievement.

All financial metrics must come from real authorized transactions.

---

# 16. UI AND UX REQUIREMENTS

Apply the existing professional design system to every new module.

Maintain:

- Horizontal top navigation.
- Dropdown and nested submenu functionality.
- Internal multi-tab workspace.
- Full-width tables.
- Contextual toolbars.
- Global search integration.
- Date range filters.
- Branch filters.
- Warehouse filters.
- Status filters.
- Advanced search.
- Server-side pagination.
- Sorting.
- Column customization.
- Export options.
- Print options.
- Bulk actions.
- Permission-based controls.
- Light and dark themes.
- Mobile-responsive layouts.
- Touch-friendly interfaces.
- Keyboard accessibility.

Use appropriate specialized interfaces such as:

- Appointment calendars.
- Restaurant floor plans.
- Kitchen order boards.
- Product variant matrices.
- Employee attendance calendars.
- Payroll processing tables.
- Delivery tracking boards.
- Batch expiry tables.

Do not add inactive placeholder pages to completed modules.

---

# 17. SECURITY AND AUTHORIZATION

Extend the existing permissions system to cover all new Phase 9 features.

Examples:

- retail.promotions.manage
- retail.loyalty.manage
- pharmacy.batches.manage
- pharmacy.expiry.writeoff
- pharmacy.restricted.verify
- restaurant.recipes.manage
- restaurant.production.approve
- restaurant.kitchen.manage
- wholesale.prices.manage
- wholesale.credit.override
- wholesale.dispatch.manage
- services.appointments.manage
- services.jobs.manage
- fashion.variants.manage
- electronics.serials.manage
- electronics.warranty.manage
- hr.employees.manage
- hr.attendance.manage
- hr.leave.approve
- hr.payroll.view
- hr.payroll.process
- hr.payroll.approve
- hr.payroll.pay
- hr.commissions.approve

Use the project's existing permission naming conventions if different.

Enforce permissions at backend and database boundaries.

Do not rely solely on frontend menu visibility.

Protect employee salaries, prescription records, customer documents, payment information, and other sensitive data.

Maintain complete audit logs for sensitive actions.

---

# 18. AUTOMATED TESTING REQUIREMENTS

Create unit, integration, and end-to-end tests for all implemented Phase 9 modules.

## Retail Tests

- Barcode scanning.
- Unit conversions.
- Promotion eligibility.
- Discount stacking.
- Loyalty earning.
- Loyalty redemption.
- Loyalty reversal after returns.
- Gift card balance consistency.

## Pharmacy Tests

- Batch selection.
- FEFO batch allocation.
- Expired product sale blocking.
- Batch-specific stock deductions.
- Loose quantity conversion.
- Expiry stock write-off.
- Restricted product permissions.

## Restaurant Tests

- Recipe ingredient calculations.
- Recipe cost calculations.
- Recipe version history.
- Ingredient deductions.
- Duplicate deduction prevention.
- Production consumption.
- Production yield.
- Kitchen order workflow.
- Table transfers.
- Split bills.

## Wholesale Tests

- Quantity price tiers.
- Customer credit limits.
- Partial deliveries.
- Stock reservations.
- Partial invoice generation.
- Payment allocations.
- Commission calculations.

## Services Tests

- Appointment availability.
- Double-booking prevention.
- Staff scheduling.
- Job card status transitions.
- Material consumption.
- Package redemption.
- Membership expiration.

## Fashion Tests

- Variant stock tracking.
- Variant barcode uniqueness.
- Size and color exchanges.
- Variant-specific returns.

## Electronics Tests

- Serial number uniqueness.
- IMEI uniqueness.
- Duplicate sale prevention.
- Warranty date calculation.
- Warranty claim workflow.
- Repair material consumption.

## HR Tests

- Attendance calculations.
- Overnight shifts.
- Overtime calculation.
- Leave balance calculations.
- Payroll calculations.
- Loan repayments.
- Commission calculations.
- Duplicate payroll prevention.
- Payroll accounting.
- Payroll permissions.

## Cross-Module Tests

- Tenant isolation.
- Branch-level authorization.
- Subscription feature restrictions.
- Offline synchronization.
- Duplicate transaction prevention.
- Financial journal balancing.
- Inventory consistency.
- Responsive top navigation.
- Nested submenu behavior.
- Internal workspace tab preservation.
- Data export authorization.

Run regression tests to ensure previously completed modules remain functional.

---

# 19. DEMO DATA

Extend the dedicated development seed system with industry-specific sample data.

Include:

- Retail products and promotions.
- Loyalty customers.
- Pharmacy medicines.
- Multiple medicine batches.
- Near-expiry and expired demo batches.
- Herbal products with weight-based units.
- Restaurant menu items.
- Raw ingredients.
- Recipes.
- Kitchen orders.
- Wholesale customers.
- Price tiers.
- Credit invoices.
- Delivery orders.
- Service catalog.
- Appointments.
- Work orders.
- Clothing variants.
- Fashion collections.
- Serialized electronics.
- Warranty records.
- Employees.
- Attendance records.
- Shifts.
- Leave requests.
- Payroll records.
- Commissions.

All demo transactions must be internally consistent.

Do not seed demonstration records into existing production businesses.

---

# 20. PHASE 9 IMPLEMENTATION ORDER

Continue the currently active recipe inventory work first.

Then implement remaining modules in the following order, adjusting for dependencies and existing progress.

## Phase 9A — Industry Configuration Foundation

- Business industry selection.
- Feature registry.
- Industry-specific settings.
- Dynamic top menus.
- Module permissions.
- Industry dashboard framework.

## Phase 9B — Restaurant and Recipe Inventory

- Complete existing recipe inventory work.
- Ingredient consumption.
- Recipe costing.
- Recipe versioning.
- Production workflows.
- Kitchen integration.
- Restaurant reports.

## Phase 9C — Retail and Supermarket

- Multiple units.
- Advanced barcode workflows.
- Promotions.
- Discounts.
- Loyalty.
- Gift cards.
- Shelf inventory.
- Retail reports.

## Phase 9D — Pharmacy and Herbal Store

- Industry product fields.
- Batch tracking.
- Expiry management.
- FEFO.
- Loose-weight sales.
- Expiry returns.
- Pharmacy reports.

## Phase 9E — Wholesale and Distribution

- Price lists.
- Quantity pricing.
- Sales orders.
- Customer credit.
- Dispatch.
- Delivery management.
- Collections.
- Wholesale reports.

## Phase 9F — Services

- Service catalog.
- Appointment calendar.
- Staff availability.
- Job cards.
- Work orders.
- Service material consumption.
- Packages and memberships.
- Service reports.

## Phase 9G — Clothing and Electronics

- Fashion variants.
- Variant matrix.
- Fashion collections.
- Serial number tracking.
- IMEI tracking.
- Warranty management.
- Repair integration.

## Phase 9H — HR and Payroll

- Employee management.
- Departments and designations.
- Attendance.
- Shifts.
- Leave.
- Payroll.
- Loans and advances.
- Sales commissions.
- Employee performance.
- HR reports.

## Phase 9I — Final Integration and Verification

- Cross-module accounting.
- Cross-module inventory.
- Permissions.
- Tenant isolation.
- Offline synchronization.
- Dashboard integration.
- Reports.
- Responsive design.
- Regression testing.
- Documentation.

---

# 21. PHASE 9 ACCEPTANCE CRITERIA

Phase 9 is complete only when:

- Businesses can enable relevant industry modules.
- Multiple compatible industry modules can operate within one business.
- Industry-specific top menus work correctly.
- No permanent navigation sidebar exists.
- Retail promotions and loyalty workflows are functional.
- Pharmacy inventory tracks batches and expiry dates correctly.
- Expired products cannot be sold.
- Herbal and retail loose quantities calculate correctly.
- Restaurant recipe consumption is accurate.
- Duplicate ingredient deductions are prevented.
- Restaurant production workflows work correctly.
- Wholesale price tiers calculate correctly.
- Wholesale credit and delivery workflows function.
- Service appointments prevent scheduling conflicts.
- Service job cards and material consumption work.
- Fashion variants maintain independent inventory.
- Electronics serial numbers and IMEI records remain unique.
- Warranty and repair workflows function.
- Employee attendance and shift management work.
- Leave requests and approvals work.
- Payroll calculations are accurate.
- Payroll integrates with double-entry accounting.
- Sales commissions are correctly calculated and reversible.
- Reports use real database records.
- All modules respect tenant isolation.
- All modules enforce backend permissions.
- Permitted offline operations synchronize reliably.
- Windows, web, and Android layouts remain compatible.
- Relevant automated tests pass.
- Database migrations are non-destructive.
- Existing application functionality remains operational.

---

# 22. FINAL EXECUTION INSTRUCTIONS

Do not respond only with a summary of these requirements.

Save this specification to docs/PHASE_9_REQUIREMENTS.md.

Inspect the current implementation and create:

`docs/PHASE_9_CHECKLIST.md`

The checklist must identify each feature as:

- Not Started
- In Progress
- Implemented
- Tested
- Blocked

Mark features as implemented only when actual working code exists.

Mark features as tested only after successful verification.

Continue the current recipe inventory implementation without restarting completed work.

Then systematically implement the remaining Phase 9 modules according to the roadmap.

After each implementation milestone:

1. Inspect existing code.
2. Implement missing functionality.
3. Create required database migrations.
4. Implement backend APIs.
5. Implement frontend pages.
6. Connect functionality to the existing horizontal menu system.
7. Apply tenant isolation.
8. Apply permissions.
9. Integrate accounting and inventory.
10. Run automated tests.
11. Run type checking.
12. Run linting.
13. Run applicable build checks.
14. Fix verified issues.
15. Update PHASE_9_CHECKLIST.md.
16. Update PROGRESS.md.
17. Update ROADMAP.md.
18. Document limitations and blockers.
19. Provide exact commands to verify implemented functionality.
20. Continue to the next safe implementation milestone.

Do not introduce duplicate business logic, duplicate databases, unnecessary dependencies, fake functionality, hardcoded production data, or non-functional buttons.

Do not delete existing data or destructively reset the database.

Preserve the original cross-platform architecture, centralized cloud database, offline synchronization, professional top horizontal navigation, internal workspace tabs, and existing commercial SaaS functionality.

If external credentials, physical hardware, or regulatory specifications are required, document the exact blocker and continue implementing all remaining independent functionality.

BEGIN PHASE 9 IMPLEMENTATION NOW.
