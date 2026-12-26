# Tidier files — December 26, 2026

- Icons left over from the project template are removed.
- Older release notes no longer describe limits that have been resolved.
- The README says plainly that no reuse license is granted.
- Proof pictures are read as JPEG, PNG or WebP only. Other formats are refused before they are decoded.
- The quality check still fails on an open advisory, but now runs every test as well.
- No screen or calculation rule changes.

---

# Clearer guides and samples — December 25, 2026

- Architecture, business rules and setup guides describe version 2.9.2.
- The code and tests use the same invented product names and prices as the sample workspace.
- Files the demo never used are removed.
- No screen or calculation rule changes.

---

# Newer screens join the demo (2.9.2) — December 25, 2026

- Books of Accounts: record sales and expenses, review them, mark them as written, close the month and download an Excel register.
- Daily Tally: count what is left at the stall and the app works out what was sold.
- Product Analytics: price, food cost, labor, utilities and margin side by side.
- Consignment: an analytics tab with sell-through, stock value and unpaid deliveries for each store.
- Inventory: a suppliers tab, and stock changes that warn when someone else changed the count first.
- Production Planner: a shorter product table and a kitchen list that can be copied.
- Timesheets and closeout show cards on phones instead of wide tables.
- A redesigned owner dashboard and a menu that folds away.
- Staff no longer open consignment, wholesale, recipes, planning or accounting screens. The server refuses these requests too.
- The sample workspace has more products, suppliers, orders and shifts. All of it is invented.
- Sales reports moved to `/reports`.

---

# Fuller sample workspace — December 24, 2026

- The first screen opens with two weeks of fictional store deliveries, so sales, food cost, profit and collectibles have figures to compare.
- Weekly food cost shows its calculated value instead of a pending label.
- Sample spreads and sauces list their jar and label. Each is costed once, and a finished batch uses them up.
- Dashboard icons stay inside their cards when amounts are large.
- Shipment dates and payment labels stay readable on the Consignment screen.
- Wholesale orders need a real calendar date.
- Fields no longer make iPhones zoom in.
- Inherited import tools, reports and screenshots are removed. Examples use sample names only.

---

# Original H+H demo restored — October 27, 2026

Restore the original interface and route it through an isolated fictional SQLite workspace using the existing ERP handlers. Remove the reduced demo interface. Preserve role checks, recipe costing, stock mirrors, sale-time snapshots and production idempotency. Demo state stays in browser memory and resets on refresh. Public mode skips production startup writes and ignores private database configuration.

Fix Vercel asset routing so Next.js scripts and styles load before the legacy catch-all. Add a public deployment asset check and CI browser screenshots. External account connections, push delivery and private uploads remain explicitly unavailable in the public sample.

Validation includes the existing backend suite plus sample-isolation, invalid-state, parallel-visitor, staff-permission and connected stock/wholesale/consignment/production regressions. Browser CI exercises original-screen navigation, tasks, sales and mobile navigation. Production evidence must be checked independently after merging.

Restore complete fictional workspace downloads in the original backup panel, omitting password and form-token hash fields. Keep the public Market Events journal in memory so sample sales reset on refresh. Correct product grouping so sauce/spread samples appear in inventory, and remove inherited contact details from invoice templates.

---

# Fictional interactive demo — October 23, 2026

Replace the public maintenance entry with a browser-only inventory, order and costing simulation. Root and login entry routes redirect to `/demo`; the authenticated application layout never mounts on this route. Synthetic records live only in memory. No database, credentials, API writes, customer uploads or cloud integrations are used.

Order fulfilment validates stock, prevents repeat deductions and retains order-time costs/prices. Reset restores original samples. A batch calculator shows illustrative margins independently of order prices. Responsive navigation, keyboard focus, status/error announcements, reduced motion and browser zoom are supported.

The full backend was not part of this version. It returned on October 27.

---

# Public release — October 22, 2026

Publish an honest maintenance entry, generic backend errors, explicit CORS, security headers and synthetic timesheet examples. Update dependencies. Validation: 156 backend and 8 frontend tests plus lint, types, build and production dependency audits passed.

## Deployment

Publication uses the existing GitHub-to-Vercel integration after merging the reviewed changes into the default branch. Verify the deployment for the merge commit and the actual public URLs; a passing build alone does not prove external service health.
