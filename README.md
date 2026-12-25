# Food Manufacturing Operations Platform

[Explore the sandbox](https://food-operations-erp-demo.vercel.app/) · [Portfolio](https://aarontagapan.vercel.app/)

This fictional-data sandbox shows how inventory, recipe costs, production, and sales interact in an app I built for a food business. The public version covers selected workflows, uses invented records and runs separately from the private application.

## Try a workflow

1. Open Inventory and note the quantity of a sample product.
2. Use Wholesale POS to log a sale for that product. Check the invoice and return to Inventory to see the stock change.
3. Open Market Events, then Daily Tally. Type what is left on the table and save. The app works out what was sold.
4. Open Books of Accounts. Approve a waiting entry, mark it as written, and download the month as an Excel file.
5. Refresh the page to restore the original sample records. You can also switch between Owner and Staff in the demo banner.

## Owner reports

**Product Analytics** compares price, cost and margin per product. **Consignment** has an analytics tab with sell-through, unsold value and unpaid deliveries per store. **Books of Accounts** holds sales and expenses through review, writing and month close. Staff can open Market Events, Inventory, Pre-Orders, Facility Tasks and Timesheets only.

Open **Sales reports** to compare wholesale invoices and market sales. With an empty session, the report shows a labeled example. Choose **Use session sales** to see only transactions from your tab. After logging a sale, use the sidebar to return without refreshing.

The overview compares channels, the daily tally groups by invoice or event date, and the register lists individual sales. Date, channel, and payment filters carry between views. Export CSV downloads the filtered rows without buyer details. These reports exclude consignment, expenses, refunds, and tips. They are a sales register, not a full accounting system.

## What was tested

On December 25, 2026, version 2.9.2 passed 240 backend tests, 62 helper tests and 16 Chromium checks on a local production build. The browser checks cover every screen on laptop, tablet and phone, owner and staff access, a wholesale sale, a daily tally, a book entry from review to export, the sample downloads and an automated accessibility scan.

The sandbox excludes private integrations. These checks cover the public workflows only.

## How the sandbox works

The frontend sends serialized operations to `/api/demo-workspace`. Each request creates an isolated in-memory SQLite database, restores a bounded sample snapshot, runs the existing ERP business handler, then returns a new snapshot. The snapshot stays in the browser document's memory; refreshing restores fictional seed records. Browser-side requests are serialized to preserve updates. There is no shared demo database, private production connection, or real account login. Sample role selection grants access only to that visitor's fictional data.

The public backend defaults to `PUBLIC_DEMO_MODE=true`, ignores configured production database URLs, and skips production startup migrations. The frontend defaults to `NEXT_PUBLIC_DEMO_MODE=true`. A private deployment must explicitly set both flags to `false` and configure a separate database and JWT secret. Never put production credentials or private records into this portfolio deployment.

Google Sheets connections, outgoing email, push subscriptions, spreadsheet imports and private file/photo uploads are deliberately unavailable in the public sample. Their panels explain the limitation. Existing synthetic timesheet calculator examples remain available. The Market Events journal uses an in-memory IndexedDB implementation in public mode and resets on refresh. Owner-view JSON backups export the complete fictional workspace and omit password and form-token hash fields. Real device printing, native sharing and external account integrations require separate validation.

The public workspace uses fictional records throughout.

## Stack and architecture

- Frontend: Next.js 16.5, React 19.3, TypeScript, Tailwind CSS, SWR.
- Backend: Python 3.12, FastAPI, Pydantic, SQLAlchemy; exact versions in `backend/requirements.txt`.
- Deployment: root `vercel.json` routes `/api/*` to FastAPI and other requests to Next.js.
- Authentication: server-enforced role checks, in-memory access tokens, HttpOnly refresh cookies.
- Stock and financial workflows preserve FIFO handling, immutable sale snapshots and dedicated idempotent Market Event offline handling. Generic mutation replay is prohibited.
- CORS uses an explicit origin allowlist. Public 500-level errors omit internal exception details.
- The timesheet calculator uses fictional JSON examples in `backend/app/resources/demo-timesheets.json`.

These are implementation patterns, not a certification that every inherited feature or external integration is ready for public use.

## Local setup

Use Node.js 24 and Python 3.12. Clone this public repository:

```sh
git clone https://github.com/Aaron840588/food-operations-demo.git
cd food-operations-demo
python -m venv .venv
```

Activate the environment (`.\.venv\Scripts\Activate.ps1` in PowerShell), then:

```sh
pip install -r backend/requirements.txt
cd frontend
npm ci
npm run dev
```

The original demo requires both servers. From the repository root, run `uvicorn backend.app.main:app --reload` in a second terminal with the virtual environment active. The frontend development proxy targets localhost:8000. Public mode creates temporary sample SQLite databases automatically; no database URL or private cloud credentials are needed. Review `.env.example` only when configuring a separate private deployment; credentials must stay in local environment variables and must never be committed.

## Validation

From the root with the virtual environment active (PowerShell):

```powershell
$env:PYTHONPATH = 'backend'
$env:DATABASE_URL = 'sqlite://'
$env:PUBLIC_DEMO_MODE = 'false'
$env:JWT_SECRET = [guid]::NewGuid().ToString() + [guid]::NewGuid().ToString()
python -m unittest discover -s backend/tests -v
python -m pip_audit -r backend/requirements.txt
cd frontend
npm test
npm run lint
npx tsc --noEmit
npm run build
npm audit --omit=dev
```

Install `pip-audit` separately for the dependency scan. Keep `backend/requirements.txt` and `backend/app/requirements.txt` identical. CI verifies both manifests and runs these checks.

The [quality workflow](https://github.com/Aaron840588/food-operations-demo/actions) covers backend tests, frontend helpers, browser workflows, lint, TypeScript, builds, and dependency audits. See [release notes](RELEASE_NOTES.md), [engineering constraints](AGENTS.md), [current context](PROJECT_CONTEXT.md) and [documentation index](docs/README.md).

## Privacy and license

The demo and its tests use invented names, products, prices and records. Never add private payroll, client records or backups to the demo.

This public repository is provided for portfolio review, not represented as an open-source licensed product. Existing copyright/license notices apply.
